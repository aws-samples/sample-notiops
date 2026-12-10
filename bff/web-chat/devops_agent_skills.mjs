/**
 * 世界 B 打通：把 NotiOps 的 Skill 上传到 AWS DevOps Agent 的 Agent Space（Asset API）。
 *
 * 背景：
 *   - NotiOps 自己的 Skills = 世界 A（S3 里的 prompt-template，注入 NotiOps agent）。
 *   - DevOps Agent 的 skill = 世界 B（后端 Asset，深度调查时按 description 自动激活）。
 *   本模块让一个 skill 从世界 A 一键**发布**到世界 B：把 SKILL.md（+ references/ 附属文档）
 *   打成 zip，调 aidevops:CreateAsset(assetType=skill) 上传；已上传过则 UpdateAsset 覆盖。
 *
 * 目标 Agent Space 两种：
 *   1) 本部署账号自己的 Agent Space（DEVOPS_AGENT_SPACE_ID，默认凭证直接调）。
 *   2) 跨 payer 成员账号：读 da#<acct> 记录，AssumeRole 进 trigger_role_arn
 *      （ExternalId=accountId），用成员账号的 agent_space_id 调 Asset API。
 *
 * 约束：zip ≤6MB、≤100 文件、无 scripts（skills.mjs 导入时已剥离）。read-only 边界不受影响
 *   ——这里只是把「文档型 skill」装进 Agent Space，激活由 DevOps Agent 自行判断。
 */
import { deflateRawSync } from "node:zlib";
import * as zlib from "node:zlib";
import { getSkill, getSkillWithFiles, buildSkillMd, setSkillDevopsStatus } from "./skills.mjs";
import { withSkillMarker } from "./devops_skill.mjs";
// userError：这些 message 都是手写的短码（skill_not_found / too_many_files …），
// 显式标记成可外显，errBody 才不会把它们压成 "bad_request" 一句空话。
import { userError } from "./safe_err.mjs";

const REGION = process.env.AWS_REGION || "us-east-1";
// 未被部署流程替换的 `__FOO__` 占位符按"未配置"处理（与 devops_investigate.mjs 的 envClean、
// core/devops_agent.py 同策略），否则会拿字面占位符当 space id 去调 API。
const SELF_AGENT_SPACE = (() => {
  const v = (process.env.DEVOPS_AGENT_SPACE_ID || "").trim();
  return v.startsWith("__") && v.endsWith("__") ? "" : v;
})();
/**
 * 部署账号 ID —— 回答「我自己是谁」。**异步解析 + 缓存。**
 *
 * 🔴 原来是 `const SELF_ACCOUNT = LOCKED_ACCOUNT_ID || AWS_ACCOUNT_ID || ""`，
 *    两个都可能是空：
 *
 * ```
 * LOCKED_ACCOUNT_ID   orgMode ? "" : <账号>   ← **多账号模式下就是空的**
 *                     （它的语义是闸门「只允许这个账号」，解锁 = 留空）
 * AWS_ACCOUNT_ID      不是 Lambda 的标准注入变量，CDK 里也没注入
 * ```
 *
 * 空串的后果在 `resolveTarget()` 里：`id === SELF_ACCOUNT` 恒不成立，
 * 于是**传部署账号自己的 ID 会走跨账号分支** —— 去 `da#<部署账号>` 拿
 * `trigger_role_arn` 然后 assume 自己，还带上 `ExternalId`。
 * 那个角色的信任策略里未必有 ExternalId 条件，所以可能直接失败：
 * 「从 UI 选『本账号』发布 skill」在 org 模式下会报错。
 *
 * 现在的顺序：`DEPLOY_ACCOUNT_ID`（CDK 注入，恒有值）→ `LOCKED_ACCOUNT_ID`
 * （存量部署）→ `AWS_ACCOUNT_ID` → **STS 兜底**。
 *
 * ⚠️ 与 `SELF_AGENT_SPACE` / `localAgentSpaceProbe()` **是两件事**：
 *    这个回答「我是哪个账号」，那个回答「本账号有没有 Agent Space」。
 *    2026-09-03 合并 main 时两边各修了其中一件 —— 都要留。
 */
let _selfAccountCache = null;
async function selfAccount() {
  if (_selfAccountCache !== null) return _selfAccountCache;
  const fromEnv = (process.env.DEPLOY_ACCOUNT_ID
    || process.env.LOCKED_ACCOUNT_ID
    || process.env.AWS_ACCOUNT_ID || "").trim();
  if (fromEnv) { _selfAccountCache = fromEnv; return fromEnv; }
  try {
    const { STSClient, GetCallerIdentityCommand } =
      await import("@aws-sdk/client-sts");
    const r = await new STSClient({}).send(new GetCallerIdentityCommand({}));
    _selfAccountCache = String(r.Account || "");
  } catch {
    // 拿不到就留空串 —— 退化成「所有 id 都当跨账号」，与修复前一致（不更坏）
    _selfAccountCache = "";
  }
  return _selfAccountCache;
}
const CONFIG_TABLE = process.env.CONFIG_TABLE || "notiops-config";
// Asset API 里 skill 类别的 assetType。开放标准里就叫 "skill"；用 env 兜底以防服务改名。
const SKILL_ASSET_TYPE = process.env.DA_SKILL_ASSET_TYPE || "skill";
const MAX_ZIP_BYTES = 6 * 1024 * 1024;   // DevOps Agent 硬限制

// —— agent_types：Skill 类 Asset 的**必填**元数据 ——
// CreateAsset/UpdateAsset 的 metadata map 里，skill 必须带 agent_types（大写枚举字符串数组），
// 否则服务端报 "agent_types is required for Skill knowledge items"。
// 合法值：GENERIC, CHAT, INCIDENT_TRIAGE, INCIDENT_RCA, INCIDENT_MITIGATION, PREVENTION,
//   CHANGE_REVIEW, CHANGE_RELEASE, QUALITY_ASSURANCE_TESTING, RELEASE_SHEPHERD,
//   RELEASE_READINESS_REVIEW, RELEASE_TESTING。
// GENERIC = 对所有 agent 类型可用，且**不能与其它值同时出现**（必须单独发送）。默认用 GENERIC
// （最稳、清掉必填错误、对任意调查场景都可激活）。可被 skill meta.devops_agent.agent_types 覆盖。
const VALID_AGENT_TYPES = new Set([
  "GENERIC", "CHAT", "INCIDENT_TRIAGE", "INCIDENT_RCA", "INCIDENT_MITIGATION", "PREVENTION",
  "CHANGE_REVIEW", "CHANGE_RELEASE", "QUALITY_ASSURANCE_TESTING", "RELEASE_SHEPHERD",
  "RELEASE_READINESS_REVIEW", "RELEASE_TESTING",
]);

/** 归一化 agent_types → 合法的非空大写枚举数组。GENERIC 与其它值互斥（含 GENERIC 就只发 GENERIC）。
 * 传入为空/全非法 → 回退 ["GENERIC"]（默认，且清掉服务端必填错误）。 */
function normalizeAgentTypes(raw) {
  const arr = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  const up = arr.map((v) => String(v || "").trim().toUpperCase()).filter((v) => VALID_AGENT_TYPES.has(v));
  const uniq = [...new Set(up)];
  if (uniq.length === 0 || uniq.includes("GENERIC")) return ["GENERIC"];
  return uniq;
}

// ── 极简 zip 打包（deflate，带 CRC32）——零第三方依赖，够装 SKILL.md + 少量文档 ──
// node:zlib 的 crc32 在 Node 20.15+/22 可用；不可用时回退到本地实现，保证任何 runtime 都能跑。
let _crc32 = typeof zlib.crc32 === "function" ? zlib.crc32 : null;
if (!_crc32) {
  const TBL = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  _crc32 = (buf, seed = 0) => {
    let c = (seed ^ 0xffffffff) >>> 0;
    for (let i = 0; i < buf.length; i++) c = (TBL[(c ^ buf[i]) & 0xff] ^ (c >>> 8)) >>> 0;
    return (c ^ 0xffffffff) >>> 0;
  };
}

/** entries: [{ name, data:Buffer }] → 一个合法的 deflate zip Buffer。 */
function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const dosTime = 0, dosDate = 0x21; // 固定时间戳（1980-01-01）——保证同内容产出确定性 zip
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf-8");
    const crc = _crc32(e.data) >>> 0;
    const comp = deflateRawSync(e.data);
    const useStore = comp.length >= e.data.length;   // 压不动就 store，取小的
    const method = useStore ? 0 : 8;
    const body = useStore ? e.data : comp;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);            // version needed
    lfh.writeUInt16LE(0, 6);             // flags
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(body.length, 18);  // compressed
    lfh.writeUInt32LE(e.data.length, 22);// uncompressed
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);            // extra len
    chunks.push(lfh, nameBuf, body);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);            // version made by
    cdh.writeUInt16LE(20, 6);            // version needed
    cdh.writeUInt16LE(0, 8);             // flags
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(body.length, 20);
    cdh.writeUInt32LE(e.data.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);            // extra
    cdh.writeUInt16LE(0, 32);            // comment
    cdh.writeUInt16LE(0, 34);            // disk
    cdh.writeUInt16LE(0, 36);            // internal attrs
    cdh.writeUInt32LE(0, 38);            // external attrs
    cdh.writeUInt32LE(offset, 42);       // local header offset
    central.push(Buffer.concat([cdh, nameBuf]));
    offset += lfh.length + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);        // central dir offset
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, cd, eocd]);
}

/** clientToken：同一 skill + 同一 body 长度产出稳定 token，短时间内重复请求幂等。
 * 不依赖 Date.now（会破坏幂等），用 skillId + zip 大小 + version 拼一个稳定串。 */
function clientTokenFor(skillId, ver, size) {
  return `notiops-${skillId}-${ver || "0"}-${size}`.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64);
}

/** 解析上传目标 → { agentSpaceId, credentials|undefined }。
 * accountId 为空 / 等于本部署账号 → 本地 Agent Space（默认凭证）。
 * 否则读 da#<acct>，AssumeRole 进 trigger_role_arn（ExternalId=accountId）。 */
// uploads 记账的稳定键：self 目标恒为 "self"（与前端 keyOf 一致，且不受 SELF_ACCOUNT 是否
// 注入影响）；跨 payer 目标用其真实账号 id。历史数据可能把 self 键成真实账号 id，见 upload 逻辑里的清洗。
function uploadKeyFor(target) {
  return target.scope === "self" ? "self" : (target.accountId || "self");
}

/** 这个 skill 在某个目标 Agent Space 里的上传记录（没有 → null）。规范键优先；否则按 Agent Space id
 *  兜底命中历史键（早期 self 目标曾以真实账号 id 记账，见 upload 里的清洗）。
 *  深度调查（直连）和定时任务据此判断「能不能引用已安装的那份」。 */
export function uploadRecordFor(skill, target) {
  const uploads = skill?.devops_agent?.uploads || {};
  const rec = uploads[uploadKeyFor(target)];
  if (rec) return rec;
  return Object.values(uploads).find((r) => r?.agent_space_id && r.agent_space_id === target?.agentSpaceId) || null;
}

// ─────────── 本部署账号的 Agent Space：env 优先，缺了就自动发现 ───────────
// 为什么需要自动发现：DEVOPS_AGENT_SPACE_ID 只在「主栈 + WebChatStack 一起部署」时被
// 跨栈引用注入。单独部署 WebChatStack（--exclusively）、一键部署的早期版本、或用脚本
// 手改过 env 的现网，都可能拿到空串 —— 而账号里那个 `notiops-devops-<account>`
// Agent Space 明明是存在的。此前空串直接 throw no_local_agent_space，等于把「深度调查
// （直连）」整条路封死，客户侧只看到一句 bad_request。
// agent runtime 侧（core/devops_agent.py 的 _discover_space）本来就是这么做的；这里补上
// 同一套逻辑（同样的偏好名 + 缓存），让两条链路对「有没有 Agent Space」的判断一致。
let _localSpace = null;   // null=未探测过；""=确认这个账号没有；其它=space id

/** 探测本地 Agent Space → { spaceId, inconclusive }。env 指定优先；否则 ListAgentSpaces
 * 自动发现，偏好 `notiops-devops-<account>`，否则取第一个。
 *
 * `inconclusive: true` = 这次**没问出来**（限流 / BFF 角色缺 aidevops:ListAgentSpaces /
 * 服务抖动），不等于"这个账号没有 Agent Space"。两者必须分开，因为能力探测据此决定要不要
 * 把「深度调查」开关置灰 —— 老路径（agent runtime）用的是**另一个角色**去发现 space，
 * 它可能好着呢，此时把按钮变灰就是凭空砍掉一个可用功能。
 *
 * ⚠️ 只缓存**确定**的结论（含"列表为空 = 真没有"），inconclusive 不缓存：否则一次抖动会让
 * 这个 Lambda 容器在整个生命周期里都认为没有 Agent Space。 */
export async function localAgentSpaceProbe() {
  if (SELF_AGENT_SPACE) return { spaceId: SELF_AGENT_SPACE, inconclusive: false };
  if (_localSpace !== null) return { spaceId: _localSpace, inconclusive: false };
  try {
    const { DevOpsAgentClient, ListAgentSpacesCommand } = await import("@aws-sdk/client-devops-agent");
    const client = new DevOpsAgentClient({ region: REGION });
    const resp = await client.send(new ListAgentSpacesCommand({}));
    const spaces = resp.agentSpaces || [];
    /* ⚠️ 走 `selfAccount()` 而不是原来的 `SELF_ACCOUNT` 常量（2026-09-03 合并
       main 时改）—— 那个常量在**多账号模式下恒为空**（`LOCKED_ACCOUNT_ID`
       的语义是「只允许这个账号」，解锁 = 留空），于是 `preferred` 恒为空、
       首选名匹配这一步等于没做，只能拿 `spaces[0]`。
       本函数已经是 async，加一次 await 没有额外成本（结果有缓存）。 */
    const acct = await selfAccount();
    const preferred = acct ? `notiops-devops-${acct}` : "";
    const chosen = (preferred && spaces.find((s) => s.name === preferred)) || spaces[0];
    _localSpace = chosen?.agentSpaceId || "";   // 列表拿到了就是确定结论（空列表=真没有）
    return { spaceId: _localSpace, inconclusive: false };
  } catch (e) {
    // 只记类型/错误码，不记原始 message（docs/LOGGING_STANDARD.md）。
    console.warn(`[devops-agent] ListAgentSpaces failed: ${e?.name || "Error"}`);
    return { spaceId: "", inconclusive: true };
  }
}

/** 本地 Agent Space id（拿不到返回 ""）。只关心结果、不关心"为什么拿不到"的调用方用这个。 */
export async function localAgentSpaceId() {
  return (await localAgentSpaceProbe()).spaceId;
}

// export：「深度调查（直连）」(devops_investigate.mjs) 复用同一套目标解析，避免两份跨账号
// AssumeRole 逻辑漂移。签名/行为保持不变（只加 export），老调用方不受影响。
//
// opts.probeOnly：只回答"这个账号有没有可用的 Agent Space"，**跳过 AssumeRole**。
// 给能力探测（deepInvestigationAvailability）用 —— 前端每次切账号都会问一次，
// 为了把按钮变灰去 assume 一个 15 分钟的跨账号会话完全没必要。
export async function resolveTarget(accountId, opts = {}) {
  const id = String(accountId || "").trim();
  const self = await selfAccount();
  if (!id || (self && id === self)) {
    const { spaceId, inconclusive } = await localAgentSpaceProbe();
    if (!spaceId) {
      // 分开两种失败：确定没有 → bad_request(400)；这次问不出来 → 当服务端错误(500)，
      // 且能力探测不会据此把开关置灰（见 deepInvestigationAvailability）。
      throw inconclusive
        ? new Error("agent_space_probe_failed")
        : userError("no_local_agent_space");
    }
    return { agentSpaceId: spaceId, credentials: undefined, accountId: self, scope: "self" };
  }
  const { DynamoDBClient } = await import("@aws-sdk/client-dynamodb");
  const { DynamoDBDocumentClient, GetCommand } = await import("@aws-sdk/lib-dynamodb");
  const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  const rec = await ddb.send(new GetCommand({ TableName: CONFIG_TABLE, Key: { PK: `da#${id}`, SK: "meta" } }));
  const cfg = rec.Item;
  if (!cfg || !cfg.trigger_role_arn || !cfg.agent_space_id) {
    throw userError("account_not_onboarded_to_devops_agent");
  }
  // 🔴 停用的成员账号不许再进（2026-11-05 审查 C-3）。管理员在「账户」页停用后（写
  //    `da#.enabled=false`），看板与案例已经拒绝，DevOps 对话 / 直连调查 / skill 发布却照样
  //    AssumeRole 进去 —— 停用没停干净。对照 `shared/devops_agent.py`、`xacct.mjs::credsFor`、
  //    `support.mjs::_registryRoleArn` 都要求启用。
  //    ⚠️ 只认**显式** `enabled === false` 与非 active 的 `onboarding_status`：老的 da# 行可能
  //       没有 `enabled` 字段（手动回填那一代），按缺省当启用，免得一次升级把存量账号全挡掉。
  //    `opts.allowDisabled`：管理员自己的测试 / 清理流程显式放行。
  if (!opts.allowDisabled && (cfg.enabled === false
      || (cfg.onboarding_status && cfg.onboarding_status !== "active"))) {
    throw userError("account_disabled");
  }
  if (opts.probeOnly) {
    return { agentSpaceId: cfg.agent_space_id, credentials: undefined, accountId: id,
             scope: "cross-payer", region: cfg.region || REGION, probeOnly: true };
  }
  // 🔴 confused-deputy 防御（见 role_guard.mjs）：ARN 指向别的账号就拒绝 ——
  //    否则判读 skill 会被上传进攻击者的 space。
  const { assertRoleBelongsTo } = await import("./role_guard.mjs");
  assertRoleBelongsTo(cfg.trigger_role_arn, id);
  const { STSClient, AssumeRoleCommand } = await import("@aws-sdk/client-sts");
  const sts = new STSClient({});
  const r = await sts.send(new AssumeRoleCommand({
    RoleArn: cfg.trigger_role_arn, RoleSessionName: "notiops-skill-upload",
    ExternalId: id, DurationSeconds: 900,
  }));
  return {
    agentSpaceId: cfg.agent_space_id,
    credentials: {
      accessKeyId: r.Credentials.AccessKeyId,
      secretAccessKey: r.Credentials.SecretAccessKey,
      sessionToken: r.Credentials.SessionToken,
    },
    accountId: id, scope: "cross-payer",
    region: cfg.region || REGION,
  };
}

/** 在目标 Agent Space 里按 skillId（= SKILL.md 的 name）找已有 skill asset 的 assetId。
 * metadata.name 或 metadata.skill_id 命中即认为是同一个（用于 update 而非重复 create）。 */
async function findExistingAssetId(client, agentSpaceId, skillId, ListAssetsCommand) {
  let nextToken;
  do {
    const resp = await client.send(new ListAssetsCommand({
      agentSpaceId, assetType: SKILL_ASSET_TYPE, nextToken, maxResults: 50,
    }));
    // ListAssetsResponse 的列表字段是 items（不是 assets）——见 SDK schema。
    for (const a of resp.items || []) {
      const m = a.metadata || {};
      if (m.skill_id === skillId || m.name === skillId) return a.assetId;
    }
    nextToken = resp.nextToken;
  } while (nextToken);
  return null;
}

/**
 * 把一个 skill 发布到 DevOps Agent 的 Agent Space。
 * @param skillId 世界 A 的 skill_id（同时作为 SKILL.md 的 name）。
 * @param opts.accountId 目标账号（空=本部署账号的 Agent Space；否则跨 payer 成员账号）。
 * @param opts.agentTypes 可选 agent_types 覆盖（大写枚举数组）；缺省用 skill meta 里的，再缺省用 ["GENERIC"]。
 * @returns { ok, assetId, action:'created'|'updated', agentSpaceId, accountId, scope, agentTypes }
 */
export async function uploadSkillToDevopsAgent(skillId, { accountId = "", agentTypes } = {}) {
  const skill = await getSkillWithFiles(skillId);
  if (!skill) throw userError("skill_not_found");

  // 1) 组装 zip：根 SKILL.md（规范 frontmatter）+ references/assets 附属文档。
  //    描述里追加触发标记（NOTIOPS_SKILL:<id>）：深度调查引用已安装的 skill、定时任务运行时，任务描述里
  //    带同一个标记，DevOps Agent 才能稳定地选中这一份（它按描述语义匹配，没有「指定 skill」的参数）。
  //    只改发出去的这一份，S3 里客户写的描述原样不动。
  const daDescription = withSkillMarker(skill.description || "", skillId);
  const md = buildSkillMd({ ...skill, description: daDescription });
  const entries = [{ name: "SKILL.md", data: Buffer.from(md, "utf-8") }];
  for (const f of skill.fileBuffers || []) {
    const safe = f.path.replace(/^\/+/, "").replace(/\.\.(\/|\\)/g, "");
    if (safe) entries.push({ name: safe, data: f.buf });
  }
  if (entries.length > 100) throw userError("too_many_files (max 100)");
  const zip = buildZip(entries);
  if (zip.length > MAX_ZIP_BYTES) {
    throw userError(`skill zip too large (>${MAX_ZIP_BYTES >> 20}MB)`);
  }

  // 2) 解析目标 Agent Space + 凭证。
  const target = await resolveTarget(accountId);
  const { DevOpsAgentClient, CreateAssetCommand, UpdateAssetCommand, ListAssetsCommand } =
    await import("@aws-sdk/client-devops-agent");
  const client = new DevOpsAgentClient({
    region: target.region || REGION,
    credentials: target.credentials,
  });

  // agent_types 优先级：显式入参 > skill meta.devops_agent.agent_types > ["GENERIC"]。
  // 这是 skill 类 Asset 的**必填**字段（否则服务端报 "agent_types is required for Skill knowledge items"）。
  // metadata 是 DocumentSchema（自由 JSON）→ 直接传真数组，不要 stringify。
  const finalAgentTypes = normalizeAgentTypes(agentTypes ?? skill.devops_agent?.agent_types);
  const metadata = {
    name: skillId, skill_id: skillId, description: daDescription,
    source: "notiops", agent_types: finalAgentTypes,
  };
  const content = { zip: { zipFile: zip } };
  const clientToken = clientTokenFor(skillId, skill.latest_version, zip.length);

  // 3) 已存在 → Update；否则 Create。ListAssets 无权限/不支持时降级为直接 Create。
  let existingId = null;
  try {
    existingId = await findExistingAssetId(client, target.agentSpaceId, skillId, ListAssetsCommand);
  } catch { /* 列举失败不致命，直接尝试 create */ }

  let assetId, action;
  if (existingId) {
    const resp = await client.send(new UpdateAssetCommand({
      agentSpaceId: target.agentSpaceId, assetId: existingId, content, metadata, clientToken,
    }));
    assetId = resp.asset?.assetId || existingId;
    action = "updated";
  } else {
    const resp = await client.send(new CreateAssetCommand({
      agentSpaceId: target.agentSpaceId, assetType: SKILL_ASSET_TYPE, content, metadata, clientToken,
    }));
    assetId = resp.asset?.assetId;
    action = "created";
  }

  // 4) 记账到 skill meta.devops_agent（前端展示「已上传」+ 目标账号/时间）。
  // 目标键统一：self → "self"，跨 payer → account_id（见 uploadKeyFor）。历史上 self 目标
  // 曾用真实账号 id 作键（早期注入过 LOCKED_ACCOUNT_ID），会与前端固定的 "self" 键错位，
  // 导致对话框只显示「发布」。这里清掉指向同一 Agent Space 的旧键，避免同一目标出现两条记录。
  const uploads = { ...(skill.devops_agent?.uploads || {}) };
  const key = uploadKeyFor(target);
  for (const [k, rec] of Object.entries(uploads)) {
    if (k !== key && rec?.agent_space_id === target.agentSpaceId) delete uploads[k];
  }
  uploads[key] = {
    asset_id: assetId, agent_space_id: target.agentSpaceId,
    scope: target.scope, account_id: target.accountId || await selfAccount(),
    uploaded_version: skill.latest_version || "", uploaded_at: new Date().toISOString(),
    agent_types: finalAgentTypes,
    // 这次发出去的那份描述里带着触发标记（老版本发布的没有 —— 界面据此提示「重新发布一次」）。
    marker: true,
  };
  await setSkillDevopsStatus(skillId, { uploads, last_action: action, agent_types: finalAgentTypes });

  return { ok: true, assetId, action, agentSpaceId: target.agentSpaceId, accountId: target.accountId, scope: target.scope, agentTypes: finalAgentTypes };
}

/**
 * 回查这个 skill 在每个已发布目标里**是否真的还在**（GetAsset），而不是只信 S3 里的记账。
 *
 * 为什么需要：记账只在我们自己发布 / 撤下时更新。有人在 DevOps Agent 控制台里删掉了这个 skill，
 * Skills 页照样显示「已发布」—— 深度调查会去引用一份不存在的 skill，定时任务会一直跑空。
 * 查到已经没有的（ResourceNotFoundException）就把那条记账清掉，让界面和事实一致；
 * 其它错误（限流、跨账号 AssumeRole 失败）**不清**，只报 check_failed —— 查不到 ≠ 不存在。
 *
 * 另外回 `notiops_tools`：这个 Skill 用到的 NotiOps 自带 agent 工具（DevOps Agent 里没有，见 skill_tools.mjs）——
 * 发布对话框据此警告「发布后在深度调查 / DevOps 对话 / 定时任务里这些步骤做不了」。没发布过也照样回。
 *
 * @returns {{ latest_version, notiops_tools: string[], statuses: Record<key, {published, uploaded_version?, asset_version?,
 *            updated_at?, marker?, stale?, reason?}> }}
 */
export async function checkSkillDevopsStatus(skillId, { visible = "*" } = {}) {
  const skill = await getSkill(skillId);
  if (!skill) throw userError("skill_not_found");
  const uploads = { ...(skill.devops_agent?.uploads || {}) };
  const latest = skill.latest_version || "";
  const statuses = {};
  const missing = [];
  const { DevOpsAgentClient, GetAssetCommand } = await import("@aws-sdk/client-devops-agent");
  for (const [key, rec] of Object.entries(uploads)) {
    // 受限用户看不到不可见账号的发布状态（审查 A-6）；`self` 是部署账号，恒可见。
    const recAcct = key === "self" ? "" : String(rec?.account_id || key);
    if (recAcct && visible !== "*" && !(visible && visible.has && visible.has(recAcct))) continue;
    if (!rec?.asset_id) { statuses[key] = { published: false, reason: "not_uploaded" }; continue; }
    try {
      const target = await resolveTarget(key === "self" ? "" : (rec.account_id || key));
      const client = new DevOpsAgentClient({ region: target.region || REGION, credentials: target.credentials });
      const r = await client.send(new GetAssetCommand({
        agentSpaceId: rec.agent_space_id || target.agentSpaceId, assetId: rec.asset_id,
      }));
      statuses[key] = {
        published: true,
        uploaded_version: rec.uploaded_version || "",
        asset_version: r?.asset?.version,
        updated_at: r?.asset?.updatedAt ? new Date(r.asset.updatedAt).toISOString() : undefined,
        marker: !!rec.marker,
        stale: Boolean(latest && rec.uploaded_version && rec.uploaded_version !== latest),
      };
    } catch (e) {
      if (e?.name === "ResourceNotFoundException") {
        statuses[key] = { published: false, reason: "asset_missing" };
        missing.push(key);
      } else {
        console.warn(`[devops-agent] check skill status failed: ${e?.name || "Error"}`);
        statuses[key] = { published: null, reason: "check_failed", error: e?.name || "Error" };
      }
    }
  }
  if (missing.length) {
    for (const k of missing) delete uploads[k];
    await setSkillDevopsStatus(skillId, { uploads, last_action: "reconciled" });
  }
  const { skillNotiopsTools } = await import("./skill_tools.mjs");
  const notiops_tools = await skillNotiopsTools(skill).catch(() => []);
  return { latest_version: latest, notiops_tools, statuses };
}

/** 从 DevOps Agent 撤下一个已上传的 skill（DeleteAsset），并清账。目标同 upload。 */
export async function removeSkillFromDevopsAgent(skillId, { accountId = "" } = {}) {
  const skill = await getSkillWithFiles(skillId);
  if (!skill) throw userError("skill_not_found");
  const target = await resolveTarget(accountId);
  const uploads = { ...(skill.devops_agent?.uploads || {}) };
  // 归一化定位：优先规范键；否则回落到指向同一 Agent Space 的任意历史键（早期 self 曾以真实账号 id 记账）。
  const key = uploadKeyFor(target);
  let recKey = uploads[key] ? key
    : Object.keys(uploads).find((k) => uploads[k]?.agent_space_id === target.agentSpaceId);
  const rec = recKey ? uploads[recKey] : null;
  if (!rec || !rec.asset_id) return { ok: true, note: "not_uploaded" };

  const { DevOpsAgentClient, DeleteAssetCommand } = await import("@aws-sdk/client-devops-agent");
  const client = new DevOpsAgentClient({ region: target.region || REGION, credentials: target.credentials });
  try {
    await client.send(new DeleteAssetCommand({ agentSpaceId: target.agentSpaceId, assetId: rec.asset_id }));
  } catch (e) {
    if (!/NotFound|ResourceNotFound/i.test(String(e?.name || e))) throw e; // 已不存在视为成功
  }
  delete uploads[recKey];
  await setSkillDevopsStatus(skillId, { uploads, last_action: "removed" });
  return { ok: true, removed: rec.asset_id, accountId: target.accountId, scope: target.scope };
}

/** 列出可作为上传目标的账号：本部署账号（若有本地 Agent Space）+ 所有已接入 DevOps Agent
 * 的成员账号（da# 记录 status=active）。供前端「上传到哪个 Agent Space」下拉。 */
export async function listDevopsAgentTargets({ visible = "*" } = {}) {
  const targets = [];
  // env 缺失时也别把本账号漏掉 —— 账号里有 Agent Space 就该能选（见 localAgentSpaceId）。
  const selfSpace = await localAgentSpaceId();
  if (selfSpace) {
    targets.push({ account_id: (await selfAccount()) || "self", agent_space_id: selfSpace, scope: "self", label: "本账号 (This account)" });
  }
  try {
    const { DynamoDBClient } = await import("@aws-sdk/client-dynamodb");
    const { DynamoDBDocumentClient, QueryCommand } = await import("@aws-sdk/lib-dynamodb");
    const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
    const r = await ddb.send(new QueryCommand({
      TableName: CONFIG_TABLE, IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :p",
      ExpressionAttributeValues: { ":p": "da#accounts" },
    }));
    for (const it of r.Items || []) {
      if (it.onboarding_status !== "active" || !it.agent_space_id) continue;
      // 停用的不列（审查 C-3）；受限用户只列可见账号（审查 A-6：以前把所有 da# 账号号和
      // space id 都给了有 nav:skills 的人）。`visible` 由路由层传「部署账号 ∪ 可见成员」。
      if (it.enabled === false) continue;
      if (visible !== "*" && !(visible && visible.has && visible.has(String(it.account_id)))) continue;
      // 已作为 self 列出的不重复。按 account_id 或 agent_space_id **任一**命中即跳过。
      //
      // ⚠️ 两条都要留。`selfAccount()` 有 STS 兜底（2026-08-25 修）所以一般
      //    拿得到账号 id，但它仍可能为空（STS 也失败）—— 那时只有
      //    agent_space_id 这条能防住「本部署账号既以 self 又以 cross-payer
      //    出现」（同一个 Agent Space 出现两次，客户不知道该选哪个）。
      const _self = await selfAccount();
      if (_self && it.account_id === _self) continue;
      if (selfSpace && it.agent_space_id === selfSpace) continue;
      targets.push({
        account_id: it.account_id, agent_space_id: it.agent_space_id,
        scope: "cross-payer", label: it.account_alias || it.account_id,
      });
    }
  } catch { /* 无 org 模式 / 无 GSI → 只返回 self 目标 */ }
  return targets;
}
