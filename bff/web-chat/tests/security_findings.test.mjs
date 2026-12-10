/**
 * 安全日报 · Web 侧（security_findings.mjs）—— 行为测试，猴补 SDK 的 send。
 *
 *   ① 可见性：受限用户看不到没接入的账号、看不到不可见成员；部署账号恒可见；空账号行一律不给
 *   ② 计数 / 「另有 High N 条」/ 覆盖信息都在过滤之后算（不把全组织的数字给受限用户）
 *   ③ 设置：写侧拒绝非法值，读侧兜底默认（两个服务默认都是 CRITICAL）
 *   ④ 刷新 / 识别：异步 invoke（InvocationType=Event），带上操作人
 *   ⑤ 方式 A（SECURITY_TABLE 空）：全部 404 security_findings_unavailable
 *   ⑥ 键名与门槛选项和 Python 侧一致
 */
process.env.SECURITY_TABLE = "notiops-security";
process.env.SECURITY_DIGEST_FUNCTION = "notiops-security-digest";
process.env.CONFIG_TABLE = "notiops-config";
process.env.AWS_REGION = process.env.AWS_REGION || "us-east-1";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}`); }
}

const DEPLOY = "222222222222", DA = "111111111111", MEM = "333333333333", HIDDEN = "555555555555",
  STRANGER = "444455556666";

const ddbLib = await import("@aws-sdk/lib-dynamodb");
const lambdaLib = await import("@aws-sdk/client-lambda");
let rows = {};          // `${PK}|${SK}` -> item
let puts = [];
let updates = [];
let failAuditTx = false;
const invokes = [];
ddbLib.DynamoDBDocumentClient.prototype.send = async function (cmd) {
  const n = cmd.constructor?.name || "";
  const i = cmd.input;
  if (n === "GetCommand") {
    const it = rows[`${i.Key.PK}|${i.Key.SK}`];
    return it ? { Item: structuredClone(it) } : {};
  }
  if (n === "PutCommand") {
    if (i.ConditionExpression === "attribute_not_exists(PK)" && rows[`${i.Item.PK}|${i.Item.SK}`]) {
      throw Object.assign(new Error("exists"), { name: "ConditionalCheckFailedException" });
    }
    puts.push(i.Item);
    rows[`${i.Item.PK}|${i.Item.SK}`] = i.Item;
    return {};
  }
  if (n === "QueryCommand") {
    if (i.IndexName === "GSI1") {
      return { Items: Object.values(rows).filter((r) => r.GSI1PK === i.ExpressionAttributeValues[":pk"]) };
    }
    let items = Object.values(rows).filter((r) => r.PK === i.ExpressionAttributeValues[":pk"]);
    if (i.ScanIndexForward === false) items = items.sort((a, b) => b.SK.localeCompare(a.SK));
    if (i.Limit) items = items.slice(0, i.Limit);
    return { Items: structuredClone(items) };
  }
  if (n === "TransactWriteCommand") {
    // 先全部检查条件，再一起写：任何一条不过 → 整个事务取消，什么都不写
    const ops = i.TransactItems;
    const cancel = (code) => { throw Object.assign(new Error("tx"), { name: "TransactionCanceledException",
      CancellationReasons: ops.map(() => ({ Code: code })) }); };
    for (const op of ops) {
      if (op.Put) {
        if (failAuditTx && op.Put.Item.PK === "secaudit#log") cancel("ValidationError");
        if (op.Put.ConditionExpression === "attribute_not_exists(PK)" && rows[`${op.Put.Item.PK}|${op.Put.Item.SK}`]) {
          cancel("ConditionalCheckFailed");
        }
      } else if (op.Update) {
        const cur = rows[`${op.Update.Key.PK}|${op.Update.Key.SK}`];
        if (!cur || cur.revoked === true) cancel("ConditionalCheckFailed");
      }
    }
    for (const op of ops) {
      if (op.Put) { puts.push(op.Put.Item); rows[`${op.Put.Item.PK}|${op.Put.Item.SK}`] = op.Put.Item; }
      if (op.Update) {
        const k = `${op.Update.Key.PK}|${op.Update.Key.SK}`;
        updates.push(op.Update);
        rows[k] = { ...rows[k], revoked: true, revoked_by: op.Update.ExpressionAttributeValues[":by"],
          revoked_at: op.Update.ExpressionAttributeValues[":at"] };
      }
    }
    return {};
  }
  if (n === "UpdateCommand") {
    // 只模拟撤销那一条条件写：存在且没撤销过
    const k = `${i.Key.PK}|${i.Key.SK}`;
    const cur = rows[k];
    if (!cur || cur.revoked === true) {
      throw Object.assign(new Error("cond"), { name: "ConditionalCheckFailedException" });
    }
    updates.push(i);
    rows[k] = { ...cur, revoked: true, revoked_by: i.ExpressionAttributeValues[":by"],
      revoked_at: i.ExpressionAttributeValues[":at"] };
    return {};
  }
  throw new Error("unexpected " + n);
};
lambdaLib.LambdaClient.prototype.send = async function (cmd) {
  invokes.push({ name: cmd.input.FunctionName, type: cmd.input.InvocationType,
    payload: JSON.parse(Buffer.from(cmd.input.Payload).toString()) });
  return { StatusCode: 202 };
};

const m = await import("../security_findings.mjs");

function seed() {
  rows = {};
  puts = [];
  const reg = (id, name, extra = {}) => {
    rows[`account#${id}|meta`] = { PK: `account#${id}`, SK: "meta", GSI1PK: "accounts", GSI1SK: id,
      account_id: id, account_name: name, enabled: true,
      role_arn: `arn:aws:iam::${id}:role/notiops-cross-account-role-${DEPLOY}`, ...extra };
  };
  reg(DA, "security"); reg(MEM, "prod"); reg(HIDDEN, "finance");
  rows["secset|meta"] = { PK: "secset", SK: "meta", guardduty_admin: DA, inspector_admin: DA };
  rows["secrun|latest"] = { PK: "secrun", SK: "latest", run_id: "r1", run_sk: "run#t#r1",
    last_attempt: { run_id: "r2", status: "error", error_code: "Boom" } };
  rows["secrun|run#t#r1"] = { PK: "secrun", SK: "run#t#r1", run_id: "r1", status: "ok",
    started_at: "2026-12-01T00:00:00Z", regions: [{ service: "inspector", region: "us-east-1", status: "ok" }],
    coverage: { org_id: "o-example", org_accounts: 5, outside_org: [MEM, "777777777777"],
      unonboarded_with_findings: [STRANGER], excluded_unonboarded_findings: 0 },
    account_names: { [STRANGER]: "sandbox", [HIDDEN]: "finance", [MEM]: "prod" },
    below_threshold: { service: "guardduty", level: "HIGH", by_account: { [MEM]: 2, [HIDDEN]: 5, [STRANGER]: 1 } } };
  const g = (acct, key, level, cls, n = 1) => {
    rows[`secgrp#r1|${acct}#${key}`] = { PK: "secgrp#r1", SK: `${acct}#${key}`, key: `${acct}#${key}`,
      group_key: key, account_id: acct, service: key.startsWith("gd") ? "guardduty" : "inspector", level, cls,
      title: key, finding_count: n, resource_count: n, regions: ["us-east-1"], resources: [] };
  };
  g(MEM, "insp#vuln#CVE-1", "CRITICAL", "backlog", 3);
  g(MEM, "gd#seq#a", "CRITICAL", "new");
  g(HIDDEN, "insp#vuln#CVE-2", "CRITICAL", "new");
  g(STRANGER, "insp#vuln#GHSA-x", "CRITICAL", "changed");
  g(DEPLOY, "gd#one#b", "CRITICAL", "backlog");
  rows["secgrp#r1|#broken"] = { PK: "secgrp#r1", SK: "#broken", key: "#broken", account_id: "", level: "CRITICAL" };
}

// ① ② 全量可见
seed();
let r = await m.apiListSecurityFindings("*", { deployAccount: DEPLOY });
ok("全量可见：200", r.status === 200);
ok("全量可见：5 行（空账号行被丢）", r.body.rows.length === 5);
ok("全量可见：没接入的账号可见且标 onboarded=false",
  r.body.rows.some((x) => x.accountId === STRANGER && x.onboarded === false && x.accountName === "sandbox"));
ok("全量可见：另有 High = 8", r.body.belowThreshold.count === 8);
ok("全量可见：覆盖信息原样", r.body.coverage.orgAccounts === 5 && r.body.coverage.unonboardedWithFindings[0] === STRANGER);
ok("排序：new 在 backlog 前", r.body.rows[0].cls === "new");
ok("lastAttempt 透出失败原因（指针仍是上一份成功的）",
  r.body.lastAttempt.status === "error" && r.body.run.runId === "r1");

// ① ② 受限用户：只能看 MEM
r = await m.apiListSecurityFindings(new Set([MEM, STRANGER]), { deployAccount: DEPLOY });
const accts = new Set(r.body.rows.map((x) => x.accountId));
ok("受限：看得到 MEM 和部署账号", accts.has(MEM) && accts.has(DEPLOY));
ok("受限：看不到不可见成员", !accts.has(HIDDEN));
ok("受限：没接入的账号即使写进集合也看不到", !accts.has(STRANGER));
ok("受限：计数按过滤后", r.body.counts.groups === 3 && r.body.counts.findings === 5);
ok("受限：另有 High 只加可见账号", r.body.belowThreshold.count === 2);
ok("受限：不给组织账号数 / 没接入账号清单",
  r.body.coverage.orgAccounts === null && r.body.coverage.unonboardedWithFindings.length === 0);
ok("受限：组织外账号只留可见的", JSON.stringify(r.body.coverage.outsideOrg) === JSON.stringify([MEM]));
ok("受限：名称表不泄露不可见账号", !(HIDDEN in r.body.accountNames) && !(STRANGER in r.body.accountNames));

// R1-1：run 的服务 / 区域元数据里放隐藏账号、委派管理员、组织规模，受限响应里一个都不能有
seed();
rows["secrun|run#t#r1"].services = [{ service: "guardduty", admin_account: DA, account_state: "ok",
  threshold: "CRITICAL", member_counts: { "us-east-1": 42 } }];
rows["secrun|run#t#r1"].regions = [{ service: "guardduty", region: "us-east-1", status: "ok", findings: 99,
  below_threshold: { [HIDDEN]: 5, [STRANGER]: 1 } }];
r = await m.apiListSecurityFindings(new Set([MEM]), { deployAccount: DEPLOY });
const leak = JSON.stringify(r.body);
ok("受限：响应里没有隐藏账号 / 没接入账号 / 委派管理员账号",
  !leak.includes(HIDDEN) && !leak.includes(STRANGER) && !leak.includes(DA));
ok("受限：服务只给状态和门槛，区域只给状态",
  r.body.run.services[0].account_state === "ok" && r.body.run.services[0].member_counts === undefined
  && r.body.run.regions[0].status === "ok" && r.body.run.regions[0].below_threshold === undefined
  && r.body.run.regions[0].findings === undefined);
r = await m.apiListSecurityFindings("*", { deployAccount: DEPLOY });
ok("全量可见：服务 / 区域元数据原样", r.body.run.services[0].admin_account === DA
  && r.body.run.regions[0].below_threshold[HIDDEN] === 5);

// 停用的成员：视为没接入
seed();
rows[`account#${MEM}|meta`].enabled = false;
r = await m.apiListSecurityFindings(new Set([MEM]), { deployAccount: DEPLOY });
ok("停用的成员按没接入处理（受限用户看不到）", !r.body.rows.some((x) => x.accountId === MEM));

// 没有采集过
seed();
delete rows["secrun|latest"];
r = await m.apiListSecurityFindings("*", { deployAccount: DEPLOY });
ok("还没采集过：run=null、rows=[]、configured=true", r.body.run === null && r.body.rows.length === 0 && r.body.configured);

// ③ 设置
seed();
r = await m.apiGetSecuritySettings();
ok("设置：默认门槛 CRITICAL / CRITICAL", r.body.settings.guardduty_threshold === "CRITICAL"
  && r.body.settings.inspector_threshold === "CRITICAL");
ok("设置：默认纳入没接入的账号、不显示 IP/ARN", r.body.settings.include_unonboarded === true
  && r.body.settings.show_ips_arns === false);
r = await m.apiPutSecuritySettings({ guardduty_threshold: "INFORMATIONAL" }, { username: "alice" });
ok("设置：GuardDuty 没有 INFORMATIONAL 档 → 400", r.status === 400);
r = await m.apiPutSecuritySettings({ inspector_admin: "123" }, { username: "alice" });
ok("设置：账号号不是 12 位 → 400", r.status === 400);
r = await m.apiPutSecuritySettings({ include_unonboarded: "yes" }, { username: "alice" });
ok("设置：布尔字段要真布尔 → 400", r.status === 400);
r = await m.apiPutSecuritySettings({ guardduty_threshold: "high", regions: ["us-east-1"] }, { username: "alice" });
ok("设置：合法写入，保留未提交的字段", r.status === 200 && r.body.settings.guardduty_threshold === "HIGH"
  && r.body.settings.inspector_admin === DA && r.body.settings.updated_by === "alice");
ok("设置：落库形状", puts.at(-1).PK === "secset" && puts.at(-1).regions[0] === "us-east-1");

// ④ 异步 invoke
r = await m.apiRefreshSecurityFindings({ username: "bob" });
ok("刷新：202 + Event + collect/manual/操作人", r.status === 202 && invokes.at(-1).type === "Event"
  && invokes.at(-1).payload.action === "collect" && invokes.at(-1).payload.trigger === "manual"
  && invokes.at(-1).payload.requested_by === "bob" && invokes.at(-1).name === "notiops-security-digest");
r = await m.apiDetectSecurityAdmins({ username: "bob" });
ok("识别：202 + action=detect", r.status === 202 && invokes.at(-1).payload.action === "detect");

// ⑤ 方式 A
process.env.SECURITY_TABLE = "";
r = await m.apiListSecurityFindings("*", { deployAccount: DEPLOY });
const r2 = await m.apiGetSecuritySettings();
ok("方式 A：列表和设置都 404", r.status === 404 && r2.status === 404
  && r.body.error === "security_findings_unavailable");
process.env.SECURITY_TABLE = "notiops-security";

// rowVisible 边界
ok("rowVisible：空账号恒 false", m.rowVisible("", "*", new Set(), DEPLOY) === false);
ok("rowVisible：非 12 位恒 false", m.rowVisible("12", "*", new Set(["12"]), DEPLOY) === false);

// ⑥ 与 Python 侧一致
const here = dirname(fileURLToPath(import.meta.url));
const pyKeys = readFileSync(join(here, "../../../security_digest/adapters/keys.py"), "utf8");
for (const [k, v] of Object.entries(m.KEYS)) {
  ok(`键名与 Python 一致：${k}=${v}`, pyKeys.includes(`${k} = "${v}"`));
}
const pyModel = readFileSync(join(here, "../../../security_digest/domain/model.py"), "utf8");
ok("门槛选项与 Python 一致（GuardDuty）", pyModel.includes(
  `Service.GUARDDUTY: (${m.THRESHOLD_CHOICES.guardduty.map((x) => `"${x}"`).join(", ")})`));
ok("门槛选项与 Python 一致（Inspector）", pyModel.includes(
  `Service.INSPECTOR: (${m.THRESHOLD_CHOICES.inspector.map((x) => `"${x}"`).join(", ")})`));

// 路由接线：index.mjs 里五个端点都在，且 capabilities 里 findings 节点带 requiresEnv
const idx = readFileSync(join(here, "../index.mjs"), "utf8");
for (const p of ["/admin/security-services/detect", "/admin/security-services", "/security/findings",
  "/security/findings/refresh"]) {
  ok(`index.mjs 接了 ${p}`, idx.includes(`path.endsWith("${p}")`));
}
const caps = JSON.parse(readFileSync(join(here, "../capabilities.json"), "utf8"));
const node = caps.nodes.find((n) => n.key === "nav:security:findings");
ok("capabilities：findings 节点带 requiresEnv=SECURITY_TABLE", node && node.requiresEnv === "SECURITY_TABLE");

// ⑦ 日报定时发送的设置项
seed();
r = await m.apiGetSecuritySettings();
ok("日报：默认关闭、09:30、北京时间、每天", r.body.settings.digest_enabled === false
  && r.body.settings.digest_time === "09:30" && r.body.settings.digest_tz === "Asia/Shanghai"
  && r.body.settings.digest_weekdays.length === 7);
r = await m.apiPutSecuritySettings({ digest_enabled: true, digest_targets: [] }, { username: "a" });
ok("日报：没有投递目标不能启用", r.status === 400);
r = await m.apiPutSecuritySettings({ digest_targets: [{ platform: "feishu", chat_id: "not-a-chat" }] }, { username: "a" });
ok("日报：飞书 chat_id 形状不对 → 400", r.status === 400);
r = await m.apiPutSecuritySettings({ digest_time: "25:00" }, { username: "a" });
ok("日报：时间不对 → 400", r.status === 400);
r = await m.apiPutSecuritySettings({ digest_weekdays: [7] }, { username: "a" });
ok("日报：星期越界 → 400", r.status === 400);
r = await m.apiPutSecuritySettings({
  digest_enabled: true, digest_time: "08:15", digest_weekdays: [0, 1, 2, 3, 4],
  digest_targets: [{ platform: "feishu", chat_id: "oc_0123456789abcdef", locale: "zh", accounts: [MEM, MEM] }],
}, { username: "a" });
ok("日报：合法设置保存，accounts 去重", r.status === 200 && r.body.settings.digest_enabled
  && r.body.settings.digest_targets[0].accounts.length === 1 && r.body.settings.digest_time === "08:15");
const before = invokes.length;
r = await m.apiTestSecurityDigest({}, { username: "bob" });
ok("测试日报：用已保存的目标异步发，test=true", r.status === 202 && invokes.length === before + 1
  && invokes.at(-1).payload.action === "send" && invokes.at(-1).payload.test === true
  && invokes.at(-1).payload.targets[0].chat_id === "oc_0123456789abcdef");
r = await m.apiTestSecurityDigest({ target: { platform: "slack", chat_id: "bad" } }, { username: "bob" });
ok("测试日报：指定的目标不合法 → 400", r.status === 400);
const idx2 = readFileSync(join(here, "../index.mjs"), "utf8");
ok("index.mjs 接了 test-digest", idx2.includes('path.endsWith("/admin/security-services/test-digest")'));

// ⑧ 钉钉目标：openConversationId 可选（填了 IM 命令才认得这个群），且只能有一个钉钉目标
ok("钉钉：不填 chat_id 照样合法", typeof m.normalizeTarget({ platform: "dingtalk" }) === "object");
ok("钉钉：openConversationId 合法", m.normalizeTarget({ platform: "dingtalk", chat_id: "cidAbC123+/=_-xyz" }).chat_id
  === "cidAbC123+/=_-xyz");
ok("钉钉：乱填 → 拒", typeof m.normalizeTarget({ platform: "dingtalk", chat_id: "oc_0123456789abcdef" }) === "string");
r = await m.apiPutSecuritySettings({ digest_targets: [{ platform: "dingtalk", chat_id: "cidAAAAAAAA" },
  { platform: "dingtalk", chat_id: "" }] }, { username: "a" });
ok("钉钉：两个钉钉目标 → 400", r.status === 400 && JSON.stringify(r.body).includes("only one dingtalk target"));
r = await m.apiPutSecuritySettings({ digest_targets: [{ platform: "dingtalk", chat_id: "cidAAAAAAAA" },
  { platform: "feishu", chat_id: "oc_0123456789abcdef" }] }, { username: "a" });
ok("钉钉：一个钉钉 + 一个飞书 → 保存，chat_id 保留", r.status === 200
  && r.body.settings.digest_targets[0].chat_id === "cidAAAAAAAA");
const pyJobs = readFileSync(join(here, "../../../security_digest/jobs.py"), "utf8");
ok("钉钉 openConversationId 正则与 Python 一致", pyJobs.includes('re.compile(r"^cid[0-9A-Za-z+/=_-]{6,128}$")'));

// ⑨ 忽略清单（M3b）
const fx = JSON.parse(readFileSync(join(here, "fixtures/security_ignore_cases.json"), "utf8"));
let parityBad = [];
for (const c of fx.cases) {
  const got = m.ruleCovers(c.rule, c.group, fx.now);
  if (JSON.stringify(got) !== JSON.stringify(c.expect)) parityBad.push(`${c.name}: ${JSON.stringify(got)}`);
}
ok(`忽略：ruleCovers 与 Python covers 跑同一份用例（${fx.cases.length} 条）`, fx.cases.length >= 15 && !parityBad.length);
if (parityBad.length) console.log("    " + parityBad.join("\n    "));

const FUTURE = "2099-01-01T00:00:00Z";
const rule = (id, extra) => {
  rows[`secign#rules|${id}`] = { PK: "secign#rules", SK: id, rule_id: id, reason: "补丁已排期",
    created_at: "2026-12-01T00:00:00Z", expires_at: FUTURE, revoked: false,
    created_by: { platform: "feishu", user_id: "ou_1", name: "张三" }, confirmed_by: {}, ...extra };
};
seed();
// 种子里的组没带漏洞编号：按组键补上（与采集写的 secgrp# 行同形）
for (const it of Object.values(rows)) {
  if (it.PK === "secgrp#r1" && String(it.group_key || "").startsWith("insp#vuln#")) {
    it.vulnerability_id = it.group_key.slice("insp#vuln#".length);
  }
}
rule("a00000000001", { kind: "vuln", vulnerability_id: "CVE-1", accounts: "*", level_at: "CRITICAL" });
rule("a00000000002", { kind: "finding", group_keys: [`${DEPLOY}#gd#one#b`], accounts: [DEPLOY], level_at: "HIGH" });
rule("a00000000003", { kind: "finding", group_keys: [`${MEM}#gd#seq#a`], accounts: [MEM], revoked: true });
rule("a00000000004", { kind: "finding", group_keys: [`${HIDDEN}#insp#vuln#CVE-2`], accounts: [HIDDEN],
  expires_at: "2020-01-01T00:00:00Z" });
r = await m.apiListSecurityFindings("*", { deployAccount: DEPLOY });
const ign = r.body.rows.filter((x) => x.ignored);
ok("忽略：被规则盖住的行带 ignored（规则 ID / 原因 / 到期 / 谁）", ign.length === 1
  && ign[0].key === `${MEM}#insp#vuln#CVE-1` && ign[0].ignored.ruleId === "a00000000001"
  && ign[0].ignored.reason === "补丁已排期" && ign[0].ignored.createdBy.name === "张三"
  && ign[0].ignored.createdBy.userId === undefined);
ok("忽略：严重级别上升（High 时忽略、现在 Critical）不算已忽略", !r.body.rows.find((x) => x.key === `${DEPLOY}#gd#one#b`).ignored);
ok("忽略：撤销的、到期的不算", !r.body.rows.find((x) => x.key === `${MEM}#gd#seq#a`).ignored
  && !r.body.rows.find((x) => x.key === `${HIDDEN}#insp#vuln#CVE-2`).ignored);
ok("忽略：计数只算没忽略的，另给 ignored", r.body.counts.groups === 4 && r.body.counts.ignored === 1
  && r.body.counts.byService.inspector === 2 && r.body.counts.byClass.backlog === 1);
ok("忽略：已忽略的排在最后", r.body.rows[r.body.rows.length - 1].ignored !== null && r.body.ignoreError === false);
r = await m.apiListSecurityFindings(new Set([MEM]), { deployAccount: DEPLOY });
ok("忽略：受限用户也看得到自己那几行的忽略状态", r.body.rows.find((x) => x.key === `${MEM}#insp#vuln#CVE-1`)?.ignored?.ruleId
  === "a00000000001");

// 管理页：列表 + 审计按可见性过滤
rows["secaudit#log|2026-12-01T00:00:01.000Z#aaaa0001"] = { PK: "secaudit#log", SK: "2026-12-01T00:00:01.000Z#aaaa0001",
  action: "ignore_vuln_confirm", platform: "feishu", rule_ids: ["a00000000001"], vulns: ["CVE-1"], user_name: "李四" };
rows["secaudit#log|2026-12-01T00:00:02.000Z#aaaa0002"] = { PK: "secaudit#log", SK: "2026-12-01T00:00:02.000Z#aaaa0002",
  action: "explain", platform: "feishu", refs: ["#1201-1"] };
rows["secaudit#log|2026-12-01T00:00:03.000Z#aaaa0003"] = { PK: "secaudit#log", SK: "2026-12-01T00:00:03.000Z#aaaa0003",
  action: "ignore_finding", platform: "feishu", rule_ids: ["a00000000002"] };
r = await m.apiListSecurityIgnores("*", { deployAccount: DEPLOY });
ok("管理页：全量可见看到全部 4 条规则、3 行审计（新的在前）", r.status === 200 && r.body.rules.length === 4
  && r.body.audit.length === 3 && r.body.audit[0].action === "ignore_finding");
ok("管理页：状态 active / expired / revoked，生效中的在前", r.body.rules[0].status === "active"
  && r.body.rules.some((x) => x.status === "expired") && r.body.rules[r.body.rules.length - 1].status === "revoked");
ok("管理页：vuln 规则的范围原样是 \"*\"", r.body.rules.find((x) => x.ruleId === "a00000000001").accounts === "*");
const hitA = r.body.rules.find((x) => x.ruleId === "a00000000001");
ok("管理页：规则带「现在盖住的」组（名称、条数）", hitA.hitCount === 1 && hitA.hitFindings === 3
  && hitA.hits[0].key === `${MEM}#insp#vuln#CVE-1` && hitA.hits[0].accountName === "prod" && hitA.broken === "");
const hitB = r.body.rules.find((x) => x.ruleId === "a00000000002");
ok("管理页：严重级别上升的单条规则标 broken=severity_up、不算盖住", hitB.hitCount === 0 && hitB.broken === "severity_up");
ok("管理页：已撤销 / 已到期的规则不盖住任何组", r.body.rules.filter((x) => x.status !== "active").every((x) => x.hitCount === 0));
r = await m.apiListSecurityIgnores(new Set([MEM]), { deployAccount: DEPLOY });
const seen = new Set(r.body.rules.map((x) => x.ruleId));
ok("管理页：受限的人看不到 \"*\" 范围的规则和不可见账号的规则", !seen.has("a00000000001") && !seen.has("a00000000004")
  && seen.has("a00000000002") && seen.has("a00000000003"));
ok("管理页：受限的人只看到涉及可见规则的审计行", r.body.audit.length === 1 && r.body.audit[0].ruleIds[0] === "a00000000002");
ok("管理页：受限的人看到的「盖住的」也只算自己看得见的账号",
  r.body.rules.every((x) => x.hits.every((h) => h.accountId === MEM || h.accountId === DEPLOY)));

// 新建：校验
const admin = { sub: "u-admin", username: "admin" };
r = await m.apiCreateSecurityIgnore({ kind: "finding", key: `${MEM}#gd#seq#a`, reason: "  " }, admin, "*", { deployAccount: DEPLOY });
ok("新建：没有原因 → 400", r.status === 400 && r.body.details.some((d) => d.startsWith("reason")));
r = await m.apiCreateSecurityIgnore({ kind: "finding", key: `${MEM}#gd#seq#a`, reason: "x", days: 181 }, admin, "*", { deployAccount: DEPLOY });
ok("新建：181 天 → 400", r.status === 400 && r.body.details.some((d) => d.startsWith("days")));
r = await m.apiCreateSecurityIgnore({ kind: "finding", key: `${MEM}#gd#seq#a`, reason: "x", days: true }, admin, "*", { deployAccount: DEPLOY });
ok("新建：天数不是数字 → 400", r.status === 400 && r.body.details.some((d) => d.startsWith("days")));
r = await m.apiCreateSecurityIgnore({ kind: "vuln", vulnerabilityId: "ALAS-2026-1", reason: "x" }, admin, "*", { deployAccount: DEPLOY });
ok("新建：不是 CVE / GHSA → 400", r.status === 400);
r = await m.apiCreateSecurityIgnore({ kind: "finding", key: `${MEM}#gd#seq#a`, reason: "x".repeat(201) }, admin, "*", { deployAccount: DEPLOY });
ok("新建：原因超过 200 字 → 400", r.status === 400);
r = await m.apiCreateSecurityIgnore({ kind: "finding", key: `${HIDDEN}#insp#vuln#CVE-2`, reason: "x" }, admin,
  new Set([MEM]), { deployAccount: DEPLOY });
ok("新建：看不见的账号 → 403", r.status === 403 && r.body.error === "not_visible");
r = await m.apiCreateSecurityIgnore({ kind: "finding", key: `${MEM}#gd#nope`, reason: "x" }, admin, "*", { deployAccount: DEPLOY });
ok("新建：快照里没有这一组 → 404", r.status === 404);

// 新建：单条
puts = [];
r = await m.apiCreateSecurityIgnore({ kind: "finding", key: `${MEM}#gd#seq#a`,
  reason: '误报 <at user_id="all"></at> <!channel> @所有人 http://x.example', days: 30 }, admin, "*", { deployAccount: DEPLOY });
const ruleRow = puts.find((x) => x.PK === "secign#rules");
const auditRow = puts.find((x) => x.PK === "secaudit#log");
ok("新建单条：200，规则与 Python rule_to_item 同形", r.status === 200 && /^[0-9a-f]{12}$/.test(ruleRow.rule_id)
  && ruleRow.SK === ruleRow.rule_id && ruleRow.kind === "finding" && ruleRow.group_keys[0] === `${MEM}#gd#seq#a`
  && ruleRow.level_at === "CRITICAL" && Array.isArray(ruleRow.resources_at) && ruleRow.created_by.platform === "web"
  && ruleRow.created_by.user_id === "u-admin" && ruleRow.revoked === false && typeof ruleRow.ttl === "number");
ok("新建单条：原因去掉 @ 标签、链接，< > @ 换全角", !/<at|<!|@|http/i.test(ruleRow.reason) && ruleRow.reason.startsWith("误报"));
ok("新建单条：到期 = 现在 + 30 天（秒级 ISO）", /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(ruleRow.expires_at)
  && Math.abs(Date.parse(ruleRow.expires_at) - Date.now() - 30 * 86400000) < 60000);
ok("新建单条：写一行审计（web、规则 ID、账号）", auditRow && auditRow.action === "ignore_finding" && auditRow.platform === "web"
  && auditRow.rule_ids[0] === ruleRow.rule_id && auditRow.accounts[0] === MEM && /^\d{4}-.*Z#[0-9a-f]{8}$/.test(auditRow.SK));

// 新建：按漏洞编号（受限的人：范围 = 能看到的已接入账号 + 部署账号）
rows[`secgrp#r1|${MEM}#insp#vuln#CVE-1`].vulnerability_id = "CVE-2026-0001";
rows[`secgrp#r1|${HIDDEN}#insp#vuln#CVE-2`].vulnerability_id = "CVE-2026-0001";   // 看不见的账号，不计数
puts = [];
r = await m.apiCreateSecurityIgnore({ kind: "vuln", vulnerabilityId: "cve-2026-0001", reason: "补丁排期" }, admin,
  new Set([MEM, STRANGER]), { deployAccount: DEPLOY });
const vrule = puts.find((x) => x.PK === "secign#rules");
ok("新建按编号：范围 = 可见的已接入账号 + 部署账号（没接入的不算）", r.status === 200 && vrule.kind === "vuln"
  && vrule.vulnerability_id === "CVE-2026-0001" && JSON.stringify(vrule.accounts) === JSON.stringify([DEPLOY, MEM].sort())
  && vrule.level_at === "CRITICAL" && r.body.findings === 3);

// 撤销
r = await m.apiRevokeSecurityIgnore("a00000000001", admin, new Set([MEM]), { deployAccount: DEPLOY });
ok("撤销：受限的人撤不了 \"*\" 范围的规则（和不存在一样 404）", r.status === 404 && rows["secign#rules|a00000000001"].revoked === false);
r = await m.apiRevokeSecurityIgnore("not-an-id", admin, "*", { deployAccount: DEPLOY });
ok("撤销：ID 形状不对 → 400", r.status === 400);
puts = [];
r = await m.apiRevokeSecurityIgnore("a00000000001", admin, "*", { deployAccount: DEPLOY });
ok("撤销：200，写 revoked_by / revoked_at，记一行审计", r.status === 200 && r.body.rule.status === "revoked"
  && rows["secign#rules|a00000000001"].revoked_by.name === "admin"
  && puts.some((x) => x.PK === "secaudit#log" && x.action === "revoke" && x.rule_ids[0] === "a00000000001"));
r = await m.apiRevokeSecurityIgnore("a00000000001", admin, "*", { deployAccount: DEPLOY });
ok("撤销：第二次 → 409", r.status === 409);

// R1-2：规则和审计同一个事务 —— 审计写不进去，规则既不新建也不撤销
failAuditTx = true;
const rulesBefore = Object.keys(rows).filter((k) => k.startsWith("secign#rules|")).length;
let txErr = null;
try {
  await m.apiCreateSecurityIgnore({ kind: "finding", key: `${MEM}#gd#seq#a`, reason: "审计失败" }, admin, "*",
    { deployAccount: DEPLOY });
} catch (e) { txErr = e; }
ok("事务：审计写失败 → 规则没写进去", txErr && Object.keys(rows).filter((k) => k.startsWith("secign#rules|")).length === rulesBefore);
rule("b00000000001", { kind: "finding", group_keys: [`${MEM}#gd#seq#a`], accounts: [MEM] });
txErr = null;
try { await m.apiRevokeSecurityIgnore("b00000000001", admin, "*", { deployAccount: DEPLOY }); } catch (e) { txErr = e; }
ok("事务：审计写失败 → 规则没被撤销", txErr && rows["secign#rules|b00000000001"].revoked === false);
failAuditTx = false;

// R1-5：新规则带资源数 / finding key 基线；GHSA 保持小写正文
puts = [];
rows[`secgrp#r1|${MEM}#insp#vuln#CVE-1`].finding_keys = ["k1", "k2", "k3"];
r = await m.apiCreateSecurityIgnore({ kind: "finding", key: `${MEM}#insp#vuln#CVE-1`, reason: "基线" }, admin, "*",
  { deployAccount: DEPLOY });
const brule = puts.find((x) => x.PK === "secign#rules");
ok("新建：记下每组资源数和 finding key（basis=keys）", r.status === 200 && brule.basis === "keys"
  && brule.counts_at[`${MEM}#insp#vuln#CVE-1`] === 3 && brule.finding_keys_at.length === 3);
ok("normVuln：CVE 大写、GHSA 小写正文", m.normVuln("cve-2026-1") === "CVE-2026-1"
  && m.normVuln("GHSA-6Q48-6C7W-9GW2") === "GHSA-6q48-6c7w-9gw2");
r = await m.apiListSecurityFindings("*", { deployAccount: DEPLOY });
ok("撤销之后：那条规则不再盖住任何行", !r.body.rows.some((x) => x.ignored?.ruleId === "a00000000001"));

// 路由接线
const idx3 = readFileSync(join(here, "../index.mjs"), "utf8");
ok("index.mjs 接了忽略清单三条路由", idx3.includes('path.endsWith("/admin/security-services/ignores")')
  && idx3.includes("apiCreateSecurityIgnore(authBody, actorOf(), await visibleAccountSet(sub, groups, eff)")
  && idx3.includes("/admin\\/security-services\\/ignores\\/([0-9a-f]{12})\\/revoke$/"));
ok("忽略：漏洞编号正则与 Python _VULN 一致", readFileSync(join(here, "../../../security_digest/domain/commands.py"), "utf8")
  .includes('_VULN = re.compile(r"\\b(CVE-\\d{4}-\\d{4,7}|GHSA(?:-[0-9a-z]{4}){3})\\b", re.I)')
  && m.VULN_RE.source === "^(CVE-\\d{4}-\\d{4,7}|GHSA(?:-[0-9a-z]{4}){3})$");
{
  // 一键部署（方式 A）没有安全表：能力目录把 nav:security:findings 标成 unavailable，管理页据此隐藏「安全服务」
  const { apiAllCapabilities } = await import("../admin.mjs");
  const node = () => apiAllCapabilities().find((n) => n.key === "nav:security:findings");
  const saved = process.env.SECURITY_TABLE;
  delete process.env.SECURITY_TABLE;
  const off = node();
  process.env.SECURITY_TABLE = saved;
  const on = node();
  ok("能力目录：没有 SECURITY_TABLE → nav:security:findings unavailable；有 → 不标",
    off?.unavailable === true && on && on.unavailable === undefined
    && apiAllCapabilities().filter((n) => n.unavailable).every((n) => n.key !== "nav:security:findings"));
}
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
