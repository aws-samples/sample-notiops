/**
 * NotiOps Web Chat BFF — Lambda Function URL (response streaming)。
 *
 * 路由（Function URL，path 形如 /api/chat/...）：
 *   POST /api/chat/stream            SSE 流式（核心）
 *   GET  /api/chat/conversations     列出我的会话
 *   GET  /api/chat/conversations/{id} 取会话消息
 *
 * 鉴权：所有路由校验 Cognito idToken（部署自带的那个 user pool，CDK 经 COGNITO_USER_POOL_ID 注入）。
 *
 * Phase 0：/stream 先把用户输入"回显"成 token 流（thinking → tokens →
 * sources → done），验证端到端 SSE 管线。Phase 1 起把这里换成调用
 * AgentCore Runtime（Phase 1）。
 *
 * 运行时：Node.js 20。零第三方依赖（crypto/https 内置 + 预装 AWS SDK v3）。
 */
import { verifyToken, bearerFrom } from "./jwt.mjs";
import { ensureConversation, touchConversation, appendMessage, listConversations, listMessages, listMessagesForContext, renameConversation, setConversationPinned, deleteConversation, conversationOwnedBy, conversationPartitionUsed, convAccessAllowed, listNotifications, unreadNotifications, markNotificationsRead, claimTurn, releaseTurn, getInflightTurn, getTurnRow, requestTurnStop } from "./store.mjs";
import { safeErr, errBody } from "./safe_err.mjs";
import { agentRuntimeConfigured, invokeAgent, warmupAgent, stopAgentSession } from "./agentcore.mjs";
import { normalizeTopic } from "./topic.mjs";
import { createWaitHint } from "./wait_hint.mjs";
import { modelFailureText, interruptedNote, isBusyError, busyText, stoppedNote } from "./turn_errors.mjs";
import { executeAction, casesSummary, casesDashboard, describeServices, getCasesTrends, casesOrgSummary } from "./support.mjs";
import { listAccounts, deploymentInfo, listEnabledMemberAccounts } from "./accounts.mjs";
import { resolveTurnAccount } from "./account_mention.mjs";
import { listSkills, getSkill, saveSkill, deleteSkill, skillExists, listVersions, rollbackSkill, importSkillZip, seedPresetSkills } from "./skills.mjs";
import { uploadSkillToDevopsAgent, removeSkillFromDevopsAgent, listDevopsAgentTargets, checkSkillDevopsStatus } from "./devops_agent_skills.mjs";
import { getHealthDashboard, getHealthOpenIssueCount, getHealthEventDetail } from "./health.mjs";
import { getFinopsDashboard, getDeepDive, getTagKeys, getTagValues, getTagCost } from "./finops.mjs";
import { curCube, curCredit, curExtendedSupport, curSavingsPlans } from "./cur_dashboard.mjs";
import { getSecurityDashboard, taCheckResources } from "./security.mjs";
import { getGuarddutyDashboard, getBackupDashboard, getSecurityOrgSummary } from "./secops.mjs";
import {
  apiGetSecuritySettings, apiPutSecuritySettings, apiDetectSecurityAdmins, apiTestSecurityDigest,
  apiListSecurityFindings, apiRefreshSecurityFindings,
  apiListSecurityIgnores, apiCreateSecurityIgnore, apiRevokeSecurityIgnore,
} from "./security_findings.mjs";
import { getAlarmDashboard, getAlarmOrgSummary } from "./alarms.mjs";
import { getEosDashboard, getEosOrgSummary } from "./eos.mjs";
import { getOverview as getInspectionOverview, getFindings as getInspectionFindings, getFinding as getInspectionFinding, getSeries as getInspectionSeries, getScope as getInspectionScope, getConfig as getInspectionConfig, putExclusion as putInspectionExclusion, renewExclusion as renewInspectionExclusion, deleteExclusion as deleteInspectionExclusion, putSchedule as putInspectionSchedule, putRules as putInspectionRules, triggerRun as triggerInspectionRun, judgeFinding as judgeInspectionFinding, getResources as getInspectionResources, kindOfFinding, inspectionConfigured } from "./inspection.mjs";
import { authorize, effective, filterDashboard, satisfies, visibleTree } from "./authz.mjs";

/**
 * finding 的 kind → 对应子页的能力键。详情端点按 kind 复核授权时用（G1）。
 *
 * ⚠️ 键必须与 `inspection.mjs::KIND_RULES` 和 capabilities.json 里三个子页的
 * `queryMatch: {kind}` 三方一致。`tests/inspection.test.mjs` 有断言钉住 ——
 * 分叉的表现是某一类 finding 的详情对**所有人** 403。
 */
const INSPECTION_KIND_NAV = Object.freeze({
  high_load: "nav:inspection:high-load",
  idle: "nav:inspection:idle",
  structural: "nav:inspection:structural",
});
import { adminMfaGate, apiMyMfa, apiResetUserMfa } from "./mfa.mjs";
import { apiResetUserPassword, apiSetUserEmail } from "./passwords.mjs";
import { apiListRoles, apiSaveRole, apiDeleteRole, apiListUsers, apiPutUser, apiGetModules, apiPutModules, apiAllCapabilities, apiCreateUser, apiDeleteUser, apiListGroups, apiPutGroupMap, apiCreateGroup, apiDeleteGroup, apiListGroupMembers, apiAddUserToGroup, apiRemoveUserFromGroup, apiGetEol, apiPutEol } from "./admin.mjs";
import { isAccountVisible, filterVisibleAccounts, visibleAccountSet, listVisibility, getVisibility, putVisibility, deleteVisibility, agentAllowedAccounts, withDeploymentAccount } from "./account_visibility.mjs";
import { listMemberAccounts, onboardAccount, onboardStatus, setAccountEnabled, offboardAccount, associateDevopsAgent, devopsAgentAssocStatus, generateLaunchStackUrl, manualPayloadSave, testDaConnection, inspectionCrossAccountStatus, verifyAndRegisterCollectionRole, generateCollectionStackUrl, oneClickOnboardAvailable, associateInspectionSource } from "./member_accounts.mjs";
import { apiGetNotificationConfig, apiPutNotificationConfig, apiTestNotificationSend } from "./feishu_config.mjs";
import { apiGetDingtalkConfig, apiPutDingtalkConfig, apiTestDingtalkSend } from "./dingtalk_config.mjs";
import { apiGetSlackConfig, apiPutSlackConfig, apiTestSlackSend } from "./slack_config.mjs";
import { apiGetAliyunConfig, apiPutAliyunConfig } from "./aliyun_config.mjs";
import { apiGetLlmConfig, apiPutLlmConfig, apiGetCandidates, apiPutBedrockKey, apiPutGateway, apiGetGatewayModels, apiTestLlmModel, apiListLlmAudit, apiRollbackLlmConfig, apiGetModels, apiGetBackendTasks, apiPutBackendTasks, apiGetLlmStatus, resolveForStream } from "./llm_config.mjs";

// 账号可见性门禁要知道「部署账号是谁」—— 部署账号**恒可见**（account_visibility.mjs 的
// 契约），限制只作用于成员账号。2026-11-05 现网 + 客户报：门禁调 `isAccountVisible` 时
// 一直没传这个参数，于是被限制只看部分成员账号的用户，只要请求里**显式带上**部署账号号
// （开案例卡的账号下拉默认选中的就是它），就被 403 account_forbidden 挡掉 ——
// 「从系统所在账号无法创建 case」。CDK 恒注入 DEPLOY_ACCOUNT_ID（web-chat-core.ts）；
// 单账号部署再兜一层 LOCKED_ACCOUNT_ID。都没有时传空串 = 与改动前同一行为（不放宽）。
const GATE_DEPLOY_ACCOUNT = String(process.env.DEPLOY_ACCOUNT_ID
  || process.env.LOCKED_ACCOUNT_ID || "").trim();

const enc = new TextEncoder();
const sse = (event, data) => enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// agent 这一轮失败时给用户的话（分档、会话忙、中途断了）在 turn_errors.mjs（待办 #30）。

function pathOf(event) {
  return event.rawPath || event.requestContext?.http?.path || "/";
}
function methodOf(event) {
  return event.requestContext?.http?.method || event.httpMethod || "GET";
}
async function authClaims(event) {
  const token = bearerFrom(event.headers || {});
  return verifyToken(token); // 抛错即未授权
}

/* ───────────────── 流式入口（Function URL streaming）───────────────── */
export const handler = awslambda.streamifyResponse(async (event, responseStream) => {
  const path = pathOf(event);
  const method = methodOf(event);

  /** SSE 序幕（`HttpResponseStream.from` + 第一帧）已经写出去了。
   *  一旦为 true，`json()` 必须彻底闭嘴 —— 见下面那段注释。 */
  let sseStarted = false;

  // 非流式路由（会话列表/历史）也走这个 handler，用 JSON 一次性写回
  const json = (status, obj) => {
    // ⚠️ 这道门禁不是防御性编程的装饰，是**必需**的：/stream 出错后，控制流会回到外层
    // catch 里的 `json(500, …)`，而那时 SSE 序幕早已发出（content-type 是 text/event-stream、
    // 已经写过 token 帧）。再调一次 `HttpResponseStream.from` 会把一段裸 JSON 追加到 SSE
    // 正文里：前端按 `data:` 行解析（api/chat.ts），这段既不是 data 行、又改不了已发出的
    // 响应头，于是**用户看到的仍然是"回答被静默截断"**，同时把上游异常原文送到了客户端。
    // 所以这里宁可什么都不写 —— 真正的错误提示由 /stream 自己以 token 帧发出。
    if (sseStarted || responseStream.writableEnded || responseStream.destroyed) return;
    const meta = { statusCode: status, headers: { "content-type": "application/json" } };
    const s = awslambda.HttpResponseStream.from(responseStream, meta);
    s.write(JSON.stringify(obj));
    s.end();
  };

  // EventBridge 定时预热（北京 6:00）：现查 CUR 填满 4 个 sheet 当天缓存，用户白天秒开。
  // 事件不带 HTTP 上下文，须在鉴权前分流；只认固定 source，外部 HTTP 请求带不进来。
  if (event.source === "notiops.curdash.warmup") {
    const d = (n) => new Date(Date.now() + (8 * 3600 - n * 86400) * 1000).toISOString().slice(0, 10); // 北京时间基准
    const r = await Promise.allSettled([
      curCube("30", d(33), d(3)),
      curCredit(d(33), d(3)),
      curExtendedSupport(d(33), d(3)),
      curSavingsPlans(d(33), d(3)),
    ]);
    const status = r.map((x, i) => `${["cube", "credit", "es", "sp"][i]}:${x.status}`).join(" ");
    console.log("curdash warmup:", status);
    for (const [i, x] of r.entries()) {
      if (x.status === "rejected") console.error(`warmup ${["cube", "credit", "es", "sp"][i]} reason:`, x.reason?.message || x.reason);
    }
    return json(200, { warmed: status });
  }

  // EventBridge 每 5 分钟一次：派发到期的定时任务、回收跑完的（routines_run.mjs）。
  // 与上面的 CUR 预热同一个模式：事件不带 HTTP 上下文，鉴权前按固定 source 分流；
  // Function URL 的事件里没有顶层 source 字段，外部 HTTP 请求伪造不了这一支。
  if (event.source === "notiops.routines.tick") {
    try {
      const { engine } = await import("./routines_run.mjs");
      const stats = await engine().tick();
      console.log("[routines] tick", JSON.stringify(stats));
      return json(200, stats);
    } catch (e) {
      console.error(`[routines] tick failed — ${e?.name || "Error"}`);
      return json(500, { error: "tick_failed" });
    }
  }

  let claims;
  try {
    claims = await authClaims(event);
  } catch (e) {
    // IdP 拉不到 JWKS ≠ 这个 token 不合法。回 401 会让前端把用户**登出**（清 token、跳登录页），
    // 而重新登录同样要过这个拉不通的 IdP —— 一次 cognito-idp 抖动会变成"全员被踢出且登不回来"。
    // 503 是"稍后再试"，前端保留会话状态；jwt.mjs 那边是 fail closed（不放行）。
    if (e?.code === "jwks_unavailable") {
      console.error("auth: idp jwks unavailable");
      return json(503, { error: "idp_unavailable" });
    }
    return json(401, { error: "unauthorized" });
  }
  const sub = claims.sub;
  const groups = claims["cognito:groups"] || [];

  /**
   * 对象级越权门禁的**写侧**：这一轮允不允许往这个 conversationId 上写。
   *
   * 与 GET/DELETE/PATCH 那道 `conversationOwnedBy` 不同：/stream 和 /warmup 收到的
   * conversation_id 有一半时间**还不存在**（新会话的第一轮，会话头由 ensureConversation
   * 在这一轮里才创建），所以不能简单要求"必须已归属"。判据见 store.mjs::convAccessAllowed。
   *
   * 不拦的后果：拿到别人的 conversationId 就能把自己的问答**追加进对方的历史**
   * （appendMessage 按 `conv#{id}` 分区写、连 sub 都不收），对方一刷新就看到不是自己发的
   * 消息；更糟的是 runtimeSessionId / DevOps executionId 会被复用 —— 对方下一轮的上下文里
   * 带着入侵者的问题。
   *
   * ⚠️ 拒的时候**只回 409 + code，不做任何补偿动作** —— 尤其不许顺手调 deleteConversation
   * "清理"，那等于把一个越权写升级成越权删。
   */
  const convWriteAllowed = async (cid) => {
    if (!cid) return true; // 没带 id 的各自处理（/warmup 直接 400；/stream 自己生成新 id）
    if (await conversationOwnedBy(sub, cid)) return true;
    return convAccessAllowed({ mine: false, partitionUsed: await conversationPartitionUsed(cid) });
  };

  /** 审计用操作者上下文（spec R6.4：谁 / 何时 / 从哪改的）。 */
  const actorOf = () => ({
    sub,
    username: claims["cognito:username"] || claims.email || claims.username || "",
    groups,
    ip: event.requestContext?.http?.sourceIp || "",
    ua: event.requestContext?.http?.userAgent || "",
  });

  try {
    // ── 统一授权门禁（安全边界；见 authz.mjs / spec 需求 2）──
    // 登录白名单（会话/账号/me-capabilities）由 authorize 内部放行；其余按 registry 门禁。
    const q = event.queryStringParameters || {};
    let authBody = {};
    try {
      authBody = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString("utf8") : (event.body || "{}"));
    } catch { /* 非 JSON body（如无 body 的 GET）→ 空对象 */ }
    const eff = await effective(sub, groups);
    // 交给数据层做 `visible.has(id)` 过滤的可见集合 —— **并上部署账号**（2026-11-05 审查 A-4）。
    // `visibleAccountSet` 只描述成员账号的可见性（部署账号恒可见），直接交下去的话，受限用户
    // 的统一视图里部署账号自己的 finding / 成本异常 / 告警全被滤掉、单选部署账号「手动跑一轮」
    // 报「没有账号 <部署账号> 的可见权限」。与已修的门禁（`GATE_DEPLOY_ACCOUNT`）同一个口径。
    const visibleWithDeploy = async () =>
      withDeploymentAccount(await visibleAccountSet(sub, groups, eff), GATE_DEPLOY_ACCOUNT);
    const gate = await authorize({ method, path, query: q, body: authBody }, eff);
    if (!gate.allow) return json(gate.status || 403, { error: "forbidden", required: gate.required });
    // 「管理」页（nav:admin = 全部 /admin/*）要求调用者已绑定验证器 —— 用户池不是「关闭」档时。见 mfa.mjs 文件头。
    if (gate.adminOnly) {
      const mfaGate = await adminMfaGate(claims["cognito:username"] || claims.username || "");
      if (!mfaGate.allow) return json(mfaGate.status, { error: mfaGate.error });
    }

    // ── 成员账号数据可见性（账号级 RBAC；Admin「账户」页配置）──
    // 任何带账号参数的请求（FinOps ?account= / 会话 body.account_id）在此统一校验；
    // 空值 = 部署账号，不受限。见 account_visibility.mjs。
    {
      // 🔴 三个键名都要看。2026-08-23 的交叉 review 找到一个绕过：
      //
      //    ```
      //    门禁（这里）  q.account || authBody.account_id
      //    /inspection/run  authBody.account || q.account
      //                              ↑ 键名 account，门禁看不到
      //    ```
      //
      //    只被允许看账号 A 的人 POST /inspection/run {"account":"<账号B>"}
      //    → 门禁放行 → 对账号 B 真跑一轮 GetMetricData 并可能派发 DA 判读。
      //    而 capabilities.json 的 _note 正说着这是「唯一能被前端请求直接
      //    花钱的巡检端点」。
      //
      // ⚠️ 补键名而不是改那个端点 —— 键名分叉这类缺陷会再犯，而门禁这一处
      //    是集中的。将来任何端点用 body.account 都自动被覆盖。
      // 🔴 `body.key` 也带账号语义。巡检排除条目的 key 形如
      //    `<account>#<service>#<resource>#…`，而 `/inspection/scope/{kind}/renew`
      //    只传 `key`（没有 `account` 字段）。原来那三个键名都不匹配 → 门禁放行：
      //
      //    只被允许看账号 A 的人能从 `/inspection/scope`（PK 是
      //    `inspscope#<kind>`，不带账号维度）读到账号 B 的条目，
      //    再 renew 把 B 的排除有效期延长 30 天，返回 ok:true。
      //
      // ⚠️ 只在**首段是 12 位数字**时才取 —— 别的端点的 `key` 未必是这个形状
      //    （比如 llm-config 的 key 是任务名），误取会把无关请求挡掉。
      const keyAccount = (() => {
        const k = String((authBody && authBody.key) || "").trim();
        const first = k.split("#")[0] || "";
        return /^[0-9]{12}$/.test(first) ? first : "";
      })();
      // 🔴 **逐个校验，不是 `||` 取第一个真值。**
      //
      //    上一版是：
      //    ```js
      //    const requestedAccount = (q.account) || (body.account_id)
      //                          || (body.account) || keyAccount || "";
      //    ```
      //    四个键名合成**一个标量** —— 谁在链上靠前，谁就把后面的全遮住，
      //    而后面那个才是端点真正用的。2026-09-02 review 抓到的越权：
      //
      //    ```
      //    POST /inspection/scope/high?account=<可见A>
      //      body { account_id: "<不可见B>", level: "account",
      //             confirm_account_wide: true }
      //      → 门禁只看到 q.account = A（放行）
      //      → putExclusion 用 body.account_id = B
      //      ⇒ 把 B 整个账号写出巡检范围
      //
      //    /renew 与 /delete 同形（body.account_id 排在 keyAccount 之前），
      //    delete 还会回传 B 的 resource_id / level / reason ⇒ 越权读
      //    ```
      //
      //    改成「凡带账号语义的入参，**每一个**都要过」：多校验一个候选的
      //    代价只是一次 `isAccountVisible`，而漏掉一个的代价是静默越权。
      //
      // ⚠️ 数据层（`inspection.mjs::denyIfInvisible`）也拒一次。两道门防的是
      //    不同的遗漏：这一道集中、覆盖将来任何新端点；那一道贴着真正的写入
      //    动作、不受这里的键名清单是否完整影响。
      // 🔴 `body.action.account_id` —— `/actions/execute` 把目标账号**嵌一层**
      //    （`{action: {type, params, account_id}}`），于是下面那三个平铺键名
      //    一个都不命中 —— 这个端点原来完全不过这道门。同一类缺陷
      //    （键名分叉）本文件上面已经记录过两次，补法照旧：**补键名，
      //    而不是在那个端点里单独写一道门** —— 键名还会再分叉，而门禁
      //    这一处是集中的。
      //    `/actions/execute` 是 support case 的**写**入口（开案例 / 回复 / 关闭）。
      //    以前它只是"难以触达"（前端只回传 agent 自己提议的那个账号）；
      //    2026-09-07 给开案例卡加上客户可选的账号下拉之后，这个键就变成
      //    **客户直接控制**的了 —— 所以那个下拉的硬前置是先补上这道门。
      //    ⚠️ 数据层仍是权威边界：`support.mjs::supportClientFor` 拿不到跨账号
      //       凭证时返回 null、不回落到本地 client。两道门防不同的遗漏。
      //
      // ⚠️ 数组本体要**保持紧凑**：`tests/inspection.test.mjs` 里那条
      //    「门禁逐个校验账号候选」只看 `accountCandidates` 开头后 900 字符，
      //    把大段注释写进数组里会把 `isAccountVisible` 顶出那个窗口。
      const accountCandidates = [
        q && q.account,
        q && q.account_id,  // DELETE /skills/{id}/devops-agent?account_id=（审查 A-6）
        authBody && authBody.account_id,
        authBody && authBody.account,
        authBody && authBody.action && authBody.action.account_id,  // /actions/execute
        keyAccount,
      ];
      for (const cand of accountCandidates) {
        const id = String(cand || "").trim();
        if (!id) continue;
        if (!(await isAccountVisible(id, sub, groups, eff, GATE_DEPLOY_ACCOUNT))) {
          return json(403, { error: "account_forbidden", account: id });
        }
      }
      // 🔴 `body.accounts` 是**数组**（巡检的显式多选，2026-09-01）。
      //    上面那四个键名都是标量 —— 数组是第五种形状，不管的话它自然放行。
      //
      // ⚠️ 这一层是**纵深防御**：`triggerRun` 自己也会拿 `visible` 逐个校验
      //    （数据层「不给就拒」）。两层都要，因为将来任何端点用 `body.accounts`
      //    都自动被这里覆盖，而数据层那层只管它自己。
      if (Array.isArray(authBody && authBody.accounts)) {
        for (const a of authBody.accounts) {
          const id = String(a || "").trim();
          if (!id) continue;
          if (!(await isAccountVisible(id, sub, groups, eff, GATE_DEPLOY_ACCOUNT))) {
            return json(403, { error: "account_forbidden", account: id });
          }
        }
      }
    }

    // ── 当前用户可见能力子树（前端渲染依据；spec 需求 3）──
    if (method === "GET" && path.endsWith("/me/capabilities")) {
      return json(200, { capabilities: await visibleTree(eff) });
    }
    // ── 两步验证：档位 + 自己是否已绑定（菜单入口用；绑定本身在浏览器里直连 Cognito）──
    if (method === "GET" && path.endsWith("/me/mfa")) {
      const r = await apiMyMfa(claims["cognito:username"] || claims.username || "");
      return json(r.status, r.body);
    }

    // ── Admin API（角色/用户/模块；均已由门禁要求 nav:admin）──
    const adminRoleMatch = /\/admin\/roles\/([^/]+)$/.exec(path);
    const adminUserMatch = /\/admin\/users\/([^/]+)$/.exec(path);
    const adminUserMfaMatch = /\/admin\/users\/([^/]+)\/mfa$/.exec(path);
    const adminUserPasswordMatch = /\/admin\/users\/([^/]+)\/password$/.exec(path);
    const adminUserEmailMatch = /\/admin\/users\/([^/]+)\/email$/.exec(path);
    const adminGroupMatch = /\/admin\/groups\/([^/]+)$/.exec(path);
    if (method === "GET" && path.endsWith("/admin/capabilities")) {
      return json(200, { nodes: apiAllCapabilities() });
    }
    if (method === "GET" && path.endsWith("/admin/roles")) {
      return json(200, { roles: await apiListRoles() });
    }
    if (method === "POST" && path.endsWith("/admin/roles")) {
      const r = await apiSaveRole(authBody.name, authBody.permissions);
      return json(r.status, r.body);
    }
    if (method === "DELETE" && adminRoleMatch) {
      const r = await apiDeleteRole(decodeURIComponent(adminRoleMatch[1]));
      return json(r.status, r.body);
    }
    if (method === "GET" && path.endsWith("/admin/users")) {
      return json(200, { users: await apiListUsers() });
    }
    if (method === "POST" && path.endsWith("/admin/users")) {
      const r = await apiCreateUser({ username: authBody.username, email: authBody.email });
      return json(r.status, r.body);
    }
    // 替丢了手机的人重置两步验证（关掉 TOTP + 作废会话）。必须排在下面那条 DELETE 之前 —— 那条的
    // 正则带 `$`、匹配不到 `/mfa` 结尾，但别让以后的人把顺序当成无所谓。
    if (method === "DELETE" && adminUserMfaMatch) {
      const r = await apiResetUserMfa(decodeURIComponent(adminUserMfaMatch[1]), actorOf());
      return json(r.status, r.body);
    }
    // 替忘了密码的人设一次性临时密码（下次登录必须改）+ 作废他的会话；给用户设邮箱（直接标已验证）。见 passwords.mjs。
    if (method === "POST" && adminUserPasswordMatch) {
      const r = await apiResetUserPassword(decodeURIComponent(adminUserPasswordMatch[1]), actorOf());
      return json(r.status, r.body);
    }
    if (method === "PUT" && adminUserEmailMatch) {
      const r = await apiSetUserEmail(decodeURIComponent(adminUserEmailMatch[1]), authBody.email, actorOf());
      return json(r.status, r.body);
    }
    if (method === "DELETE" && adminUserMatch) {
      const uname = decodeURIComponent(adminUserMatch[1]);
      const delSub = (event.queryStringParameters && event.queryStringParameters.sub) || "";
      const currentUsername = claims["cognito:username"] || claims.username || "";
      const r = await apiDeleteUser(uname, delSub, currentUsername);
      return json(r.status, r.body);
    }
    if (method === "PUT" && adminUserMatch) {
      const r = await apiPutUser(decodeURIComponent(adminUserMatch[1]), { roles: authBody.roles, denies: authBody.denies }, sub);
      return json(r.status, r.body);
    }
    if (method === "GET" && path.endsWith("/admin/groups")) {
      return json(200, { groups: await apiListGroups() });
    }
    if (method === "POST" && path.endsWith("/admin/groups")) {
      const r = await apiCreateGroup(authBody.name, authBody.description);
      return json(r.status, r.body);
    }
    // 成员管理: /admin/groups/{name}/members[/{username}]
    const groupMembersMatch = /\/admin\/groups\/([^/]+)\/members$/.exec(path);
    const groupMemberOneMatch = /\/admin\/groups\/([^/]+)\/members\/([^/]+)$/.exec(path);
    if (method === "GET" && groupMembersMatch) {
      const r = await apiListGroupMembers(decodeURIComponent(groupMembersMatch[1]));
      return json(r.status, r.body);
    }
    if (method === "POST" && groupMembersMatch) {
      const r = await apiAddUserToGroup(authBody.username, decodeURIComponent(groupMembersMatch[1]));
      return json(r.status, r.body);
    }
    if (method === "DELETE" && groupMemberOneMatch) {
      const r = await apiRemoveUserFromGroup(decodeURIComponent(groupMemberOneMatch[2]), decodeURIComponent(groupMemberOneMatch[1]));
      return json(r.status, r.body);
    }
    if (method === "DELETE" && adminGroupMatch) {
      const r = await apiDeleteGroup(decodeURIComponent(adminGroupMatch[1]));
      return json(r.status, r.body);
    }
    if (method === "PUT" && adminGroupMatch) {
      const r = await apiPutGroupMap(decodeURIComponent(adminGroupMatch[1]), authBody.roles);
      return json(r.status, r.body);
    }
    if (method === "GET" && path.endsWith("/admin/modules")) {
      return json(200, await apiGetModules());
    }
    if (method === "PUT" && path.endsWith("/admin/modules")) {
      const r = await apiPutModules(authBody.disabled);
      return json(r.status, r.body);
    }
    if (method === "GET" && path.endsWith("/admin/eol")) {
      return json(200, await apiGetEol());
    }
    // ── Admin: 安全服务（安全日报的委派管理员 / 门槛 / 账号范围 / 隐私；security_findings.mjs）──
    // ⚠️ detect 要排在 GET/PUT 之前：三条都以 /admin/security-services 开头，但 endsWith 互不遮蔽。
    // 忽略清单（M3b）：可见集合与 /security/findings 同一个原值 —— 规则和审计按「涉及的账号都看得见」过滤，
    // "*" 范围的规则只给 "*" 的人；新建按漏洞编号时，作用范围就是这个集合。
    const secIgnoreRevoke = /\/admin\/security-services\/ignores\/([0-9a-f]{12})\/revoke$/.exec(path);
    if (method === "POST" && secIgnoreRevoke) {
      const r = await apiRevokeSecurityIgnore(secIgnoreRevoke[1], actorOf(), await visibleAccountSet(sub, groups, eff),
        { deployAccount: GATE_DEPLOY_ACCOUNT });
      return json(r.status, r.body);
    }
    if (method === "GET" && path.endsWith("/admin/security-services/ignores")) {
      const r = await apiListSecurityIgnores(await visibleAccountSet(sub, groups, eff),
        { deployAccount: GATE_DEPLOY_ACCOUNT });
      return json(r.status, r.body);
    }
    if (method === "POST" && path.endsWith("/admin/security-services/ignores")) {
      const r = await apiCreateSecurityIgnore(authBody, actorOf(), await visibleAccountSet(sub, groups, eff),
        { deployAccount: GATE_DEPLOY_ACCOUNT });
      return json(r.status, r.body);
    }
    if (method === "POST" && path.endsWith("/admin/security-services/test-digest")) {
      const r = await apiTestSecurityDigest(authBody, actorOf());
      return json(r.status, r.body);
    }
    if (method === "POST" && path.endsWith("/admin/security-services/detect")) {
      const r = await apiDetectSecurityAdmins(actorOf());
      return json(r.status, r.body);
    }
    if (method === "GET" && path.endsWith("/admin/security-services")) {
      const r = await apiGetSecuritySettings();
      return json(r.status, r.body);
    }
    if (method === "PUT" && path.endsWith("/admin/security-services")) {
      const r = await apiPutSecuritySettings(authBody, actorOf());
      return json(r.status, r.body);
    }
    if (method === "PUT" && path.endsWith("/admin/eol")) {
      const r = await apiPutEol(authBody.overrides);
      return json(r.status, r.body);
    }

    // ── Admin: 预置 Skills 落库（把 bundle 里的 NotiOps 官方 skill 幂等写入 S3;门禁 nav:admin）──
    // force=true 时对内容有变化的预置 skill bump 版本;不覆盖客户自建的同名 skill。
    if (method === "POST" && path.endsWith("/admin/skills/seed-presets")) {
      try { return json(200, await seedPresetSkills({ force: !!authBody.force })); }
      catch (e) { return json(500, errBody(e)); }
    }

    // ── Admin: IM 机器人配置（每个平台一个 Secrets Manager secret;门禁同 /admin/.+ = nav:admin）──
    // 一条路由三个平台：**GET 一次拿回全部**，PUT / test 按 `body.platform` 分发。
    // 为什么不给钉钉另开一组 `/admin/dingtalk-config` 路由：前端那一页是「集成 IM」，
    // 一次要把所有平台的状态都画出来（哪个配好了、哪个还空着）。分成两条路由等于前端
    // 每加一个平台就多一次请求、多一处 loading/错误分支,而这一页最贵的 bug 是
    // **界面骗人**（半边加载失败却显示"未配置"）。
    // 平台专属的字段集与校验各自留在 feishu_config.mjs / dingtalk_config.mjs /
    // slack_config.mjs 里。
    // ⚠️ 分发用 **switch 兜到飞书**（历史默认：老前端 PUT / test 不带 `platform`）。
    // 加平台就在这里加一支，并且必须同步 infra/lib/constructs/web-chat-core.ts 里
    // `imBotSecretNames` 那份 secret 清单 —— 漏了不是 403，是 GET 整页 500。
    if (method === "POST" && path.endsWith("/admin/notification-config/test")) {
      const r = authBody?.platform === "dingtalk" ? await apiTestDingtalkSend(authBody)
        : authBody?.platform === "slack" ? await apiTestSlackSend(authBody)
        : await apiTestNotificationSend(authBody);
      return r.error ? json(r.status || 400, { message: r.error }) : json(200, r);
    }
    if (method === "GET" && path.endsWith("/admin/notification-config")) {
      // 三个平台各读自己的 secret，互不阻塞。
      // ⚠️ 用 all（不是 allSettled）是有意的：一个平台读失败就整页 500，而不是画出一个
      // "钉钉未配置"的假象 —— 后者会让客户去重填一份已经填好的凭证。
      const [feishu, dingtalk, slack] = await Promise.all([
        apiGetNotificationConfig(),
        apiGetDingtalkConfig(),
        apiGetSlackConfig(),
      ]);
      return json(200, { ...feishu, ...dingtalk, ...slack });
    }
    if (method === "PUT" && path.endsWith("/admin/notification-config")) {
      const r = authBody?.platform === "dingtalk" ? await apiPutDingtalkConfig(authBody)
        : authBody?.platform === "slack" ? await apiPutSlackConfig(authBody)
        : await apiPutNotificationConfig(authBody);
      return r.error ? json(r.status || 400, { message: r.error }) : json(200, r);
    }

    // ── Admin: 阿里云凭据（多云上车；门禁同 /admin/.+ = nav:admin）──
    // **自己一条路由，不并进上面那条 IM 三平台路由。** 上面那条的设计前提是「一次请求
    // 画出全部 IM 平台」，用的是 `Promise.all`（一个平台读失败就整页 500，防止画出
    // "未配置"的假象）。阿里云凭据不是 IM 平台、也不在那一页上，混进去只会让 IM 那一页
    // 多背一个失败源：客户根本没配阿里云，却因为这个 secret 读不到而看不见飞书的配置。
    // secret 名与字段集在 aliyun_config.mjs 里；对应的读写授权在
    // infra/lib/constructs/web-chat-core.ts 的 `aliyunSecretNames`（漏了是 GET 500）。
    if (method === "GET" && path.endsWith("/admin/aliyun-config")) {
      return json(200, await apiGetAliyunConfig());
    }
    if (method === "PUT" && path.endsWith("/admin/aliyun-config")) {
      const r = await apiPutAliyunConfig(authBody);
      return r.error ? json(r.status || 400, { message: r.error }) : json(200, r);
    }

    // ── Admin: LLM 模型目录与凭证（DDB llmcfg + Secrets；门禁同 /admin/.+ = nav:admin）──
    // 注意顺序：更具体的子路径必须排在 /admin/llm-config 之前，否则 endsWith 匹配不到。
    if (method === "GET" && path.endsWith("/admin/llm-config/candidates")) {
      return json(200, await apiGetCandidates());
    }
    if (method === "PUT" && path.endsWith("/admin/llm-config/bedrock-key")) {
      const r = await apiPutBedrockKey(authBody, actorOf());
      return r.error ? json(r.status || 400, { message: r.error }) : json(200, r);
    }
    if (method === "PUT" && path.endsWith("/admin/llm-config/gateway")) {
      const r = await apiPutGateway(authBody, actorOf());
      return r.error ? json(r.status || 400, { message: r.error, result: r.result }) : json(200, r);
    }
    if (method === "GET" && path.endsWith("/admin/llm-config/gateway/models")) {
      const r = await apiGetGatewayModels();
      return r.error ? json(r.status || 400, { message: r.error }) : json(200, r);
    }
    if (method === "POST" && path.endsWith("/admin/llm-config/test")) {
      const r = await apiTestLlmModel(authBody);
      return r.error ? json(r.status || 400, { message: r.error }) : json(200, r);
    }
    if (method === "POST" && path.endsWith("/admin/llm-config/rollback")) {
      const r = await apiRollbackLlmConfig(authBody, actorOf());
      // 探测拒绝时带上结构化的 `probe`（来源 / 条目 / 枚举结果），前端据此给本地化文案。
      return r.error
        ? json(r.status || 400, { message: r.error, ...(r.probe ? { probe: r.probe } : {}) })
        : json(200, r);
    }
    if (method === "GET" && path.endsWith("/admin/llm-config/audit")) {
      return json(200, await apiListLlmAudit());
    }
    if (method === "GET" && path.endsWith("/admin/llm-config/status")) {
      return json(200, await apiGetLlmStatus());
    }
    if (method === "GET" && path.endsWith("/admin/llm-config/backend-tasks")) {
      return json(200, await apiGetBackendTasks());
    }
    if (method === "PUT" && path.endsWith("/admin/llm-config/backend-tasks")) {
      const r = await apiPutBackendTasks(authBody, actorOf());
      return r.error ? json(r.status || 400, { message: r.error }) : json(200, r);
    }
    if (method === "GET" && path.endsWith("/admin/llm-config")) {
      return json(200, await apiGetLlmConfig());
    }
    if (method === "PUT" && path.endsWith("/admin/llm-config")) {
      const r = await apiPutLlmConfig(authBody, actorOf());
      if (r.error) {
        // 同时回 `error` 与 `message`：前端历史上只读其中一个，只回一个就会把拒绝原因
        // 静默丢成 `http_400`（实际发生过：管理员看不出是哪条不变量没满足）。
        // 并且**记一行日志** —— 4xx 此前完全不记，CloudWatch 里查不到任何线索，
        // 而配置校验失败恰恰是最需要事后追溯的一类请求。不记请求体（含目录全文）。
        console.warn(`[BFF] 400 PUT /admin/llm-config rejected: ${r.error}`);
        // 保存时现场探测没过 → 带上结构化的 `probe`：前端按它把来源行、模型行、保存条一起标出，
        // 并给出本地化原因（`message` 是英文、给日志与老前端看的）。
        return json(r.status || 400, { error: r.error, message: r.error, ...(r.probe ? { probe: r.probe } : {}) });
      }
      return json(200, r);
    }

    // ── 用户侧：可选模型（仅启用集；登录即可，见 authz LOGIN_ONLY）──
    if (method === "GET" && path.endsWith("/models")) {
      const surface = (event.queryStringParameters && event.queryStringParameters.surface) || "webchat";
      return json(200, await apiGetModels(surface));
    }

    // ── Admin: 成员账号一键接入（Organizations + StackSets；门禁同 /admin/.+ = nav:admin）──
    const memberStatusMatch = /\/admin\/member-accounts\/status\/([^/]+)$/.exec(path);
    try {
      if (method === "GET" && path.endsWith("/admin/member-accounts")) {
        // 🔴 三个字段各回答一件事，**不要合并**：
        //   items          列表本身
        //   orgListable    能不能从 Organizations 列账号（partner-resold 客户
        //                  部署在 linked account 上时是 false —— 那时只列
        //                  DDB 里已登记的）
        //   oneClick       StackSet 一键接入可不可用（要 org 模式 + 管理账号）
        //
        // 原来这三件事挤在「listMemberAccounts 抛不抛 org_mode_disabled」
        // 一个信号里，于是「列不出账号」被当成「整页不可用」，
        // 跨 payer 流程（两者都不需要）也被一起挡掉。
        const r = await listMemberAccounts();
        return json(200, {
          items: r.items,
          orgListable: r.orgListable !== false,
          oneClickOnboard: oneClickOnboardAvailable(),
          // 部署账号的巡检范围（2026-09-07 起可配）—— UI 在列表顶部钉一行。
          deployAccount: r.deployAccount || null,
        });
      }
      if (method === "POST" && path.endsWith("/admin/member-accounts")) {
        const r = await onboardAccount(authBody.accountId, authBody.regions);
        return json(202, r);
      }
      if (method === "GET" && memberStatusMatch) {
        const r = await onboardStatus(decodeURIComponent(memberStatusMatch[1]), q.account_id || "");
        return json(200, r);
      }
      const daAssocMatch = /\/admin\/member-accounts\/([0-9]{12})\/devops-agent$/.exec(path);
      if (method === "POST" && daAssocMatch) {
        return json(202, await associateDevopsAgent(daAssocMatch[1]));
      }
      const daStatusMatch = /\/admin\/member-accounts\/da-status\/([^/]+)$/.exec(path);
      if (method === "GET" && daStatusMatch) {
        return json(200, await devopsAgentAssocStatus(decodeURIComponent(daStatusMatch[1]), q.account_id || ""));
      }
      // 只改 `regions`（老采集链路的采集范围），**不触发 StackSet 下发**。
      //
      // ⚠️ 与 `POST /admin/member-accounts` 分开成两条路由是刻意的：那一条是
      //    「接入」，会 CreateStackInstances 改成员账号里的资源（几分钟）。
      //    客户在列表里改一下 region 不该付那个代价。
      const memberRegionsMatch =
        /\/admin\/member-accounts\/([0-9]{12})\/regions$/.exec(path);
      if (method === "PUT" && memberRegionsMatch) {
        const { setAccountRegions } = await import("./member_accounts.mjs");
        // 🔴 请求体在这个块里叫 `authBody`（第 103 行解析），不叫 `body`。
        //
        //    原来写的是 `(body || {}).regions` —— `body` 在这个作用域**不存在**，
        //    于是 `ReferenceError: body is not defined` → 500。
        //
        // ⚠️ `(body || {})` 这个写法**看起来**已经防过 undefined 了 —— 但 `||`
        //    防不了**未声明的标识符**，那是 ReferenceError 不是 undefined。
        //    这就是它能一直躺在代码里的原因：读起来像是已经防过了。
        //
        //    2026-08-31 实机暴露：管理页点「改 Region」→「确认接入」→ 500，
        //    前端当成网络错误重试了十几次，每次都 500。而 `npm test` 全绿 ——
        //    这条路由此前**零覆盖**。
        return json(200, await setAccountRegions(
          memberRegionsMatch[1], (authBody || {}).regions));
      }
      // 只改**显示名（alias）**。同 regions：不碰 StackSet、不动任何成员账号资源。
      //
      // 🔴 写的是**两行**（`account#` 的 account_name + `da#` 的 account_alias）——
      //    前者管页面与看板，后者管 IM 推送的标签。只写一行的表现是
      //    「页面上改好了而推送里还是旧名字」，而推送是客户看得最多的那一面。
      //
      // ⚠️ 请求体在这个块里叫 `authBody`，不叫 `body`（`regions` 那条路由
      //    上面刚踩过：`body` 未声明 → ReferenceError → 500，而不是 undefined）。
      const memberAliasMatch =
        /\/admin\/member-accounts\/([0-9]{12})\/alias$/.exec(path);
      if (method === "PUT" && memberAliasMatch) {
        const { setAccountAlias } = await import("./member_accounts.mjs");
        return json(200, await setAccountAlias(
          memberAliasMatch[1], (authBody || {}).alias));
      }
      const memberActMatch = /\/admin\/member-accounts\/([0-9]{12})(?:\/(enable|disable))?$/.exec(path);
      if (method === "POST" && memberActMatch && memberActMatch[2]) {
        return json(200, await setAccountEnabled(memberActMatch[1], memberActMatch[2] === "enable"));
      }
      if (method === "DELETE" && memberActMatch && !memberActMatch[2]) {
        return json(202, await offboardAccount(memberActMatch[1]));
      }
      // ── 跨账号**巡检**的前置状态与登记（2026-08-25）──
      //
      // 与上面的 onboard / DA 关联是**独立的两件事**：那些让账号「接进来」，
      // 这些让**巡检**能真的采到它。巡检要两样：
      //   ① 采集角色（必需，缺了整轮失败）
      //   ② 作为 monitor account 关联进部署账号的巡检 space（可选，影响判读深度）
      const inspStatusMatch =
        /\/admin\/member-accounts\/([0-9]{12})\/inspection$/.exec(path);
      if (method === "GET" && inspStatusMatch) {
        return json(200, await inspectionCrossAccountStatus(inspStatusMatch[1]));
      }
      // 采集角色模板的 Launch Stack URL（跨 Org 场景的第一步）。
      // ⚠️ 与 `/launch-stack` 是**两个不同的模板** —— 那个建 agent space +
      //    trigger role（根因调查用），这个建采集角色（巡检用）。
      const inspStackMatch =
        /\/admin\/member-accounts\/([0-9]{12})\/inspection\/launch-stack$/
          .exec(path);
      if (method === "POST" && inspStackMatch) {
        return json(200, await generateCollectionStackUrl(inspStackMatch[1]));
      }
      // ⚠️ POST 而不是 GET：它会**真的 AssumeRole 一次**并在通过时写库。
      const inspVerifyMatch =
        /\/admin\/member-accounts\/([0-9]{12})\/inspection\/verify-role$/
          .exec(path);
      if (method === "POST" && inspVerifyMatch) {
        return json(200,
          await verifyAndRegisterCollectionRole(inspVerifyMatch[1]));
      }
      // ②：把这个账号关联进**系统账号**的巡检 space（辅助云来源）。
      //
      // 🔴 这一步原来只能让客户进 DevOps Agent 控制台走「添加辅助云来源」向导
      //    （7 步，其中 6 步是手抄信任策略建角色）。角色现在由合并后的
      //    `member-devops-agent.yaml` 建好，剩下的关联调用是**系统账号**侧的
      //    API —— BFF 就跑在系统账号里，所以能代做。客户不必进控制台。
      //
      // ⚠️ POST：会真写 association，并跟一次 ValidateAwsAssociations。
      const inspAssocMatch =
        /\/admin\/member-accounts\/([0-9]{12})\/inspection\/associate$/
          .exec(path);
      if (method === "POST" && inspAssocMatch) {
        return json(200, await associateInspectionSource(inspAssocMatch[1]));
      }
      // ── 跨 Payer 接入（组织外账号:模板分发 + 手工回填 + 测试连接）──
      const xpayerMatch = /\/admin\/member-accounts\/([0-9]{12})\/launch-stack$/.exec(path);
      if (method === "POST" && xpayerMatch) {
        return json(200, await generateLaunchStackUrl(xpayerMatch[1]));
      }
      const xpayerSaveMatch = /\/admin\/member-accounts\/([0-9]{12})\/payload$/.exec(path);
      if (method === "PUT" && xpayerSaveMatch) {
        return json(200, await manualPayloadSave(xpayerSaveMatch[1], authBody));
      }
      const xpayerTestMatch = /\/admin\/member-accounts\/([0-9]{12})\/test-connection$/.exec(path);
      if (method === "POST" && xpayerTestMatch) {
        // ⚠️ 把请求体当 probe 传下去 —— 客户可以在**还没保存**时就测他填的值。
        //    「测试」的语义是「测我填的这些对不对」，先测后存也更安全。
        return json(200, await testDaConnection(
          xpayerTestMatch[1],
          authBody && (authBody.agent_space_id || authBody.trigger_role_arn)
            ? {
              agent_space_id: String(authBody.agent_space_id || "").trim(),
              trigger_role_arn: String(authBody.trigger_role_arn || "").trim(),
            }
            : null));
      }
    } catch (err) {
      if (err && (err.code === "org_mode_disabled" || err.code === "bad_request" || err.code === "config_error")) {
        return json(400, { error: err.message });
      }
      throw err;
    }

    // ── Admin: 成员账号可见性（user/group → 可见账号列表）──
    const acctVisMatch = /\/admin\/account-access\/(user|group)\/([^/]+)$/.exec(path);
    if (method === "GET" && path.endsWith("/admin/account-access")) {
      return json(200, { items: await listVisibility() });
    }
    if (acctVisMatch) {
      const kind = acctVisMatch[1];
      const id = decodeURIComponent(acctVisMatch[2]);
      if (method === "GET") {
        return json(200, (await getVisibility(kind, id)) || { kind, id, accounts: null });
      }
      if (method === "PUT") {
        return json(200, await putVisibility(kind, id, authBody.accounts));
      }
      if (method === "DELETE") {
        await deleteVisibility(kind, id);
        return json(200, { ok: true });
      }
    }

    // ── 会话列表 ──
    if (method === "GET" && path.endsWith("/conversations")) {
      // 可见性回收生效于历史会话：会话记录了接触过的成员账号，
      // 不在当前可见集内的会话从列表隐藏（数据仍在 DDB，恢复可见性即回来）
      const convs = await listConversations(sub);
      const vis = await visibleWithDeploy();
      const filtered = vis === "*" ? convs : convs.filter((c) => !c.accountId || vis.has(String(c.accountId)));
      return json(200, { conversations: filtered });
    }
    // ── 进行中的那一轮 / 停止它 ── /conversations/{id}/turn、/conversations/{id}/stop（待办 #30 第 ②③ 档）
    // 前端刷新后靠 turn 知道「上一轮还在生成」并轮询到它结束；「停止」与会话忙提示里的「停止上一轮」
    // 走 stop：在 turn 行上记一笔 stopRequested，再 StopRuntimeSession 真停掉 runtime 里那一轮。
    // 对象级门禁与下面的会话接口同一道（不是自己的会话一律 404）。
    const turnMatch = /\/conversations\/([^/]+)\/(turn|stop)$/.exec(path);
    if (turnMatch && ((method === "GET" && turnMatch[2] === "turn") || (method === "POST" && turnMatch[2] === "stop"))) {
      if (!(await conversationOwnedBy(sub, turnMatch[1]))) return json(404, { error: "not_found" });
      if (turnMatch[2] === "turn") {
        const t = await getInflightTurn(turnMatch[1]).catch((e) => { console.warn(`[BFF] getInflightTurn failed — ${safeErr(e)}`); return null; });
        return json(200, { inflight: t ? { startedAt: t.startedAt, stopRequested: t.stopRequested } : null });
      }
      const marked = await requestTurnStop(turnMatch[1]).catch((e) => { console.warn(`[BFF] requestTurnStop failed — ${safeErr(e)}`); return false; });
      // 没有 turn 行也照样停 runtime 会话：前端只在 NotiOps agent 那条路的轮次上调 stop，而 turn 行
      // 可能因为 DDB 抖动 fail-open 没写上 —— 那一轮仍在 runtime 里跑。
      const rt = await stopAgentSession(turnMatch[1]);
      console.log(`[BFF] /stop conversation turn — marked=${marked} runtime=${rt.ok ? (rt.code || "ok") : rt.code}`);
      return json(200, { stopped: marked, runtime: rt.ok ? (rt.code || "ok") : rt.code });
    }
    // ── 会话历史 ── /conversations/{id}
    const convMatch = /\/conversations\/([^/]+)$/.exec(path);
    // ⚠️ 对象级越权门禁（必须在下面 GET/DELETE/PATCH 之前）：上面那道 authorize() 只判
    // 「这个角色能不能碰会话这类资源」，不判「这条会话是不是他的」。会话 id 是前端生成的
    // `conv-{毫秒}-{序号}`（低熵、可枚举），消息又存在与 sub 无关的 `conv#{id}` 分区里 ——
    // 没有这道门禁，任何一个登录用户换个 id 就能读走别人的整段历史、甚至删空对方的消息分区。
    // 统一回 404（而不是 403）：403 会变成一个"这个 id 存在吗"的存在性 oracle。
    if (convMatch && (method === "GET" || method === "DELETE" || method === "PATCH")) {
      if (!(await conversationOwnedBy(sub, convMatch[1]))) return json(404, { error: "not_found" });
    }
    if (method === "GET" && convMatch) {
      const h = await listMessages(convMatch[1]);
      // truncated：还有更早的消息没读回来（listMessages 只取最近 N 条）。前端据此显示提示，
      // 不能沉默 —— 沉默就等于骗用户"这就是全部历史"。
      // limit 也一起回：界面上那句"只显示最近 N 条"里的 N 只能来自服务端（前端写死
      // 400，就会在有人调过 WEB_CHAT_HISTORY_LIMIT 之后报一个假数字）。
      return json(200, { messages: h.messages, truncated: h.truncated, limit: h.limit });
    }
    // ── 删除会话（用户显式删除 → 立即移除，含全部消息）──
    if (method === "DELETE" && convMatch) {
      await deleteConversation(sub, convMatch[1]);
      return json(200, { ok: true });
    }
    // ── 更新会话 ── PATCH /conversations/{id}  body:{title?, pinned?}
    // title → 重命名；pinned(bool) → 置顶/取消置顶。两者可分别或同时传。
    if (method === "PATCH" && convMatch) {
      let b = {};
      try { b = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : (event.body || "{}")); } catch { /* ignore */ }
      if (typeof b.title === "string") await renameConversation(sub, convMatch[1], b.title.toString());
      if (typeof b.pinned === "boolean") await setConversationPinned(sub, convMatch[1], b.pinned);
      return json(200, { ok: true });
    }
    // ── 已注册账号列表（多账号选择器，只读 config 表；按用户可见性过滤）──
    if (method === "GET" && path.endsWith("/accounts")) {
      const all = await listAccounts();
      const dep = await deploymentInfo();
      return json(200, { accounts: await filterVisibleAccounts(all, sub, groups, eff), deployment: dep });
    }
    // ── 深度调查可用性（前端据此决定两个「深度调查」开关能不能点）──
    // 没有 DevOps Agent Agent Space 的部署/账号，点开关只能白等一轮再吃一句
    // no_local_agent_space / account_not_onboarded_to_devops_agent。这里提前把答案给前端。
    // ?account= 走上面统一的账号可见性校验（不可见 → 403），无需本地再判。
    if (method === "GET" && path.endsWith("/features/deep-investigation")) {
      const { deepInvestigationAvailability } = await import("./devops_investigate.mjs");
      return json(200, await deepInvestigationAvailability(q.account || ""));
    }
    // ── 「STAROps 对话」可用性（前端据此决定「对话对象」里 STAROps 能不能选）──
    // 单独一条、**不与上面那条合并**：那条查的是 AWS DevOps Agent 接入，这条查的是客户填了
    // 没填阿里云 AK + STAROps 数字员工名。合成一条会让任一方没配就把两个入口都藏掉。
    // 回的是 {available, reason?}（reason 指名缺哪一项，前端据此给出"去哪儿填"）。
    if (method === "GET" && path.endsWith("/features/starops")) {
      const { starOpsAvailability } = await import("./starops_chat.mjs");
      return json(200, await starOpsAvailability());
    }
    // ── Skills（Customize 页；存 S3 skills/ 前缀，与 IM 端共享）──
    const parseBody = () => { try { return JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : (event.body || "{}")); } catch { return {}; } };
    const skillExistsMatch = /\/skills\/([^/]+)\/exists$/.exec(path);
    const skillVersionsMatch = /\/skills\/([^/]+)\/versions$/.exec(path);
    const skillRollbackMatch = /\/skills\/([^/]+)\/rollback$/.exec(path);
    const skillDevopsMatch = /\/skills\/([^/]+)\/devops-agent$/.exec(path);
    const skillDevopsStatusMatch = /\/skills\/([^/]+)\/devops-agent\/status$/.exec(path);
    const skillMatch = /\/skills\/([^/]+)$/.exec(path);
    if (method === "POST" && path.endsWith("/skills/import")) {
      const b = parseBody();
      try { return json(200, await importSkillZip(b.zip_base64 || "", { skillId: b.skill_id || "", author: sub || "web" })); }
      catch (e) { return json(400, errBody(e)); }
    }
    // ── 世界 B 打通：把某个 skill 发布到 DevOps Agent 的 Agent Space ──
    // GET    /skills/devops-agent/targets  可上传的目标(本账号 + 已接入 da# 成员账号)
    // POST   /skills/{id}/devops-agent     发布(body.account_id 空=本账号;否则跨 payer)
    // DELETE /skills/{id}/devops-agent     从 DevOps Agent 撤下(query.account_id 指定目标)
    if (method === "GET" && path.endsWith("/skills/devops-agent/targets")) {
      return json(200, { targets: await listDevopsAgentTargets({ visible: await visibleWithDeploy() }) });
    }
    // GET /skills/{id}/devops-agent/status  回查每个已发布目标里这份 skill 是否真的还在（GetAsset），
    //    顺带清掉已经不存在的记账（见 checkSkillDevopsStatus）。发布对话框打开时调。
    if (method === "GET" && skillDevopsStatusMatch) {
      try { return json(200, await checkSkillDevopsStatus(decodeURIComponent(skillDevopsStatusMatch[1]), { visible: await visibleWithDeploy() })); }
      catch (e) { return json(e?.code === "bad_request" ? 400 : 500, errBody(e)); }
    }
    if (method === "POST" && skillDevopsMatch) {
      const b = parseBody();
      // agent_types 可选：前端不传就用 skill meta 里的、再兜底 ["GENERIC"]（见 devops_agent_skills.mjs）。
      try { return json(200, await uploadSkillToDevopsAgent(decodeURIComponent(skillDevopsMatch[1]), { accountId: b.account_id || "", agentTypes: b.agent_types })); }
      catch (e) { return json(e?.code === "bad_request" ? 400 : 500, errBody(e)); }
    }
    if (method === "DELETE" && skillDevopsMatch) {
      try { return json(200, await removeSkillFromDevopsAgent(decodeURIComponent(skillDevopsMatch[1]), { accountId: (event.queryStringParameters && event.queryStringParameters.account_id) || "" })); }
      catch (e) { return json(e?.code === "bad_request" ? 400 : 500, errBody(e)); }
    }
    if (method === "GET" && skillExistsMatch) {
      return json(200, { exists: await skillExists(decodeURIComponent(skillExistsMatch[1])) });
    }
    if (method === "GET" && skillVersionsMatch) {
      return json(200, { versions: await listVersions(decodeURIComponent(skillVersionsMatch[1])) });
    }
    if (method === "POST" && skillRollbackMatch) {
      const b = parseBody();
      try { return json(200, await rollbackSkill(decodeURIComponent(skillRollbackMatch[1]), b.version)); }
      catch (e) { return json(400, errBody(e)); }
    }
    if (method === "GET" && path.endsWith("/skills")) {
      return json(200, { skills: await listSkills() });
    }
    if (method === "GET" && skillMatch) {
      const ver = (event.queryStringParameters && event.queryStringParameters.version) || "";
      // locale（可选）：预置 skill 有对应语言的本地化正文时返回译文正文，否则回退规范正文。
      const loc = (event.queryStringParameters && event.queryStringParameters.locale) || "";
      const s = await getSkill(decodeURIComponent(skillMatch[1]), ver || undefined, loc || undefined);
      return s ? json(200, s) : json(404, { error: "not_found" });
    }
    if (method === "POST" && path.endsWith("/skills")) {
      const b = parseBody();
      try {
        const saved = await saveSkill({ skill_id: b.skill_id, name: b.name, description: b.description, body: b.body, mode: b.mode || "", author: sub || "web" });
        return json(200, saved);
      } catch (e) {
        return json(400, errBody(e));
      }
    }
    if (method === "DELETE" && skillMatch) {
      await deleteSkill(decodeURIComponent(skillMatch[1]));
      return json(200, { ok: true });
    }
    // ── 定时任务（更多 → 定时任务；权限 nav:routines / action:routines:manage）──
    // 路径刻意不放在 /skills/ 下面：路由与权限都按路径**后缀**匹配，/skills/schedules 会被当成
    // 「读取一个叫 schedules 的 skill」（authz.mjs 里 /models 那次撞名同理）。
    {
      const rtRun = /\/routines\/([^/]+)\/run$/.exec(path);
      const rtRuns = /\/routines\/([^/]+)\/runs$/.exec(path);
      const rtToggle = /\/routines\/([^/]+)\/toggle$/.exec(path);
      const rtOne = /\/routines\/([^/]+)$/.exec(path);
      const rtList = path.endsWith("/routines");
      if (rtList || rtRun || rtRuns || rtToggle || rtOne) {
        const api = await import("./routines_api.mjs");
        const actor = actorOf();
        const id = (m) => decodeURIComponent(m[1]);
        let res = null;
        try {
          if (rtList && method === "GET") res = await api.apiListRoutines();
          else if (rtList && method === "POST") res = await api.apiCreateRoutine(parseBody(), actor);
          else if (rtRuns && method === "GET") res = await api.apiListRoutineRuns(id(rtRuns));
          else if (rtRun && method === "POST") res = await api.apiRunRoutineNow(id(rtRun), actor);
          else if (rtToggle && method === "POST") res = await api.apiToggleRoutine(id(rtToggle), parseBody(), actor);
          else if (rtOne && method === "PUT") res = await api.apiUpdateRoutine(id(rtOne), parseBody(), actor);
          else if (rtOne && method === "DELETE") res = await api.apiDeleteRoutine(id(rtOne), actor);
        } catch (e) {
          console.error(`[routines] api failed — ${e?.name || "Error"}`);
          return json(500, errBody(e));
        }
        if (res) return json(res.status, res.body);
      }
    }
    // ── 通知收件箱（主动观察 push 的 web 端）──
    // GET  /notifications          列出通知（倒序）+ 已读游标
    // GET  /notifications/unread   仅未读数（前端 60s 轮询红点用，轻量）
    // POST /notifications/read     标记已读（body:{upto_ts?} 缺省=最新）
    if (method === "GET" && path.endsWith("/notifications/unread")) {
      return json(200, await unreadNotifications());
    }
    if (method === "POST" && path.endsWith("/notifications/read")) {
      const b = parseBody();
      return json(200, await markNotificationsRead(b.upto_ts));
    }
    if (method === "GET" && path.endsWith("/notifications")) {
      // 收件箱是账号级共享一份（store.mjs 一期设计），行上带 `account`。受限用户只看
      // 部署账号 + 可见成员的条目（2026-11-05 审查 A-5：以前原样返回全部，包括不可见账号的
      // 定时任务完成通知和它的报告链接）。不带账号的行（老数据 / 系统级）照旧给。
      const vis = await visibleWithDeploy();
      const res = await listNotifications();
      if (vis !== "*" && res && Array.isArray(res.items)) {
        const items = res.items.filter((n) => !n.account || vis.has(String(n.account)));
        if (items.length !== res.items.length) {
          return json(200, { ...res, items, total: items.length, truncated: false,
                             bySource: null, filtered: true });
        }
      }
      return json(200, res);
    }
    // ── AWS Health Dashboard 实时视图(通知主题重点区块)──
    // GET /health/dashboard        服务运行状况 + 账户运行状况 + 计划变更(近7天,超出给控制台链接)
    // GET /health/dashboard/count  仅未处理 issue 数(红点/轮询用，轻量)
    if (method === "GET" && path.endsWith("/health/dashboard/count")) {
      return json(200, await getHealthOpenIssueCount());
    }
    if (method === "GET" && path.endsWith("/health/dashboard")) {
      // 受限用户不给 org 视图（审查 A-5，见 health.mjs::getHealthDashboard 的 orgViewAllowed）。
      const vis = await visibleWithDeploy();
      return json(200, await getHealthDashboard(q.account || "", { orgViewAllowed: vis === "*" }));
    }
    // 单个 Health 事件完整详情(渐进式加载:点"显示完整通知"/深入调查时按 arn 拉全)
    if (method === "GET" && path.endsWith("/health/event")) {
      const arn = (event.queryStringParameters && event.queryStringParameters.arn) || "";
      // `?account=` = 事件所属账号（审查 A-1）；可见性已由上面集中门禁的 `q.account` 校验。
      return json(200, await getHealthEventDetail(decodeURIComponent(arn), q.account || "",
        { deploymentAccountId: GATE_DEPLOY_ACCOUNT }));
    }
    // ── FinOps 仪表盘（FinOps 主题的仪表盘区块，只读，独立于聊天/LLM）──
    // GET /finops/dashboard   一次拿齐 Budget 预警 + CUR/Athena 状态 + DevOps Agent 成本
    // ── 客户 CUR 仪表盘（4 个 sheet 数据端点，当天缓存）──
    // 🔴 CUR 是 payer 级行级明细，按账号拆的成本一行不少（2026-11-05 审查 A-5）。账号可见性
    //    受限的用户请求 `?account=<不可见成员>` 会被 403，这四个端点却原样给全组织的明细。
    //    这里不做行级过滤（数据由客户自建的 MCP 返回，列名不归我们管，过滤错了就是静默漏数），
    //    受限用户直接不给，前端显示 `visibility_restricted` 的说明。
    if (method === "GET" && path.includes("/cur-dash/")
        && (await visibleWithDeploy()) !== "*") {
      return json(200, { available: false, reason: "visibility_restricted" });
    }
    if (method === "GET" && path.endsWith("/cur-dash/cube")) {
      return json(200, await curCube(q.days || "30", q.from || "", q.to || ""));
    }
    if (method === "GET" && path.endsWith("/cur-dash/credit")) {
      return json(200, await curCredit(q.from || "", q.to || ""));
    }
    if (method === "GET" && path.endsWith("/cur-dash/extended-support")) {
      return json(200, await curExtendedSupport(q.from || "", q.to || ""));
    }
    if (method === "GET" && path.endsWith("/cur-dash/sp")) {
      return json(200, await curSavingsPlans(q.from || "", q.to || ""));
    }
    if (method === "GET" && path.endsWith("/finops/dashboard")) {
      // ⚠️ `visible` 给 dailyAnomaly 段用：它的行带 account_id，org 视图
      //    （不选账号）把全部账号的异常摊开 —— 数据层「不给就拒」，
      //    这里是唯一有 sub/groups/eff 的地方（与 /inspection/findings 同型）。
      const finopsVis = await visibleWithDeploy();
      return json(200, filterDashboard("nav:finops",
        await getFinopsDashboard(q.account || "", { visible: finopsVis }), eff));
    }
    if (method === "GET" && path.endsWith("/security/dashboard")) {
      const acct = (event.queryStringParameters && event.queryStringParameters.account) || "";
      return json(200, filterDashboard("nav:security", await getSecurityDashboard(acct), eff));
    }
    // TA 检查下钻：被标记资源（Security tab 调查按钮前置数据；账号可见性已由中央门禁校验）
    const taCheckMatch = /\/security\/ta-check\/([^/]+)\/resources$/.exec(path);
    if (method === "GET" && taCheckMatch) {
      try {
        return json(200, await taCheckResources(decodeURIComponent(taCheckMatch[1]), q.account || ""));
      } catch (err) {
        if (err && (err.code === "cross_account_unavailable" || err.code === "bad_request")) {
          return json(400, { error: err.message });
        }
        throw err;
      }
    }
    if (method === "GET" && path.endsWith("/security/org-summary")) {
      const vis = await visibleWithDeploy();
      return json(200, await getSecurityOrgSummary(vis));
    }
    if (method === "GET" && path.endsWith("/security/guardduty")) {
      return json(200, await getGuarddutyDashboard(q.account || ""));
    }
    // ── 安全日报 · 全组织高危 findings（security_findings.mjs；门禁 nav:security:findings）──
    // 🔴 可见集合用 visibleAccountSet 的**原值**（不并部署账号）：rowVisible 自己把部署账号当恒可见，
    //    而「没接入的账号只给 "*"」这条要靠原值判断 —— withDeploymentAccount 会把 "*" 以外的
    //    集合都变成 Set，语义不变，但这里不需要它。
    if (method === "GET" && path.endsWith("/security/findings")) {
      const r = await apiListSecurityFindings(await visibleAccountSet(sub, groups, eff),
        { deployAccount: GATE_DEPLOY_ACCOUNT });
      return json(r.status, r.body);
    }
    if (method === "POST" && path.endsWith("/security/findings/refresh")) {
      const r = await apiRefreshSecurityFindings(actorOf());
      return json(r.status, r.body);
    }
    if (method === "GET" && path.endsWith("/investigate/backup")) {
      return json(200, await getBackupDashboard(q.account || ""));
    }
    if (method === "GET" && path.endsWith("/investigate/alarms/org-summary")) {
      const vis = await visibleWithDeploy();
      return json(200, await getAlarmOrgSummary(vis));
    }
    if (method === "GET" && path.endsWith("/investigate/alarms")) {
      const acct = (event.queryStringParameters && event.queryStringParameters.account) || "";
      return json(200, filterDashboard("nav:investigate", await getAlarmDashboard(acct), eff));
    }
    // GET /lifecycle/eos  多 region 扫描资源 → EOS 到期(7/30/90天)+受支持比例(整端点按 nav:notifications:eos 门禁)
    if (method === "GET" && path.endsWith("/lifecycle/eos")) {
      const refresh = String((event.queryStringParameters || {}).refresh || "") === "1";
      return json(200, await getEosDashboard(q.account || "", { refresh }));
    }
    if (method === "GET" && path.endsWith("/lifecycle/eos/org-summary")) {
      const vis = await visibleWithDeploy();
      return json(200, await getEosOrgSummary(vis));
    }
    // ── 资源巡检看板（只读；门禁 nav:inspection，见 capabilities.json）──
    //
    // 🔴 这条部署路径上有没有巡检后端 —— **一道门，管住下面全部 10 个端点**。
    //    方式 A（一键部署）的最小底座不含 `notiops-inspection` 表与那一族 Lambda，
    //    于是 `INSPECTION_TABLE` 是空串（见 web-chat-core.ts 那一段）。
    //    2026-09-07 现网实测：以前这里没有门，10 个端点各自去 Query 一张不存在的表，
    //    前端拿到「加载失败 (ddb_error)」—— 一句既不说明原因也不给出路的话，
    //    而客户会以为是自己配错了。
    //
    //    正常情况下客户**看不到**这个 tab（`nav:inspection` 的
    //    `requiresEnv: "INSPECTION_TABLE"` 已经把它从 /capabilities 树里摘掉）。
    //    这道门是给绕过前端的调用兜底：直接打 API、或者浏览器里缓存着旧的前端包。
    //    所以判据是**诚实的错误码**而不是 404 —— 端点存在，只是这套部署没装这个后端。
    if (path.includes("/inspection/") && !inspectionConfigured()) {
      return json(200, {
        ok: false, code: "inspection_not_deployed",
        message: "Resource inspection is not part of this deployment.",
      });
    }
    //
    // ⚠️ `endsWith` 是后缀匹配且**顺序敏感**：`/inspection/findings` 必须排在
    //    `/inspection/finding` **之前**，否则 "…/findings".endsWith("/inspection/finding")
    //    为 false 没问题，但反过来写成先判 findings 再判 finding 才是安全的 ——
    //    这里把复数放前面，避免任何一侧改成正则时出现遮蔽。
    //
    // ⚠️ 全部只读。写入路径（改阈值 / 加排除）会改变下一轮巡检的行为，
    //    SHALL 走独立的 `action:inspection:*` 能力 —— 搭在 `nav:inspection` 上
    //    意味着任何能看看板的人都能把生产库从巡检范围里摘掉，
    //    而那个操作没有任何运行时信号。
    if (method === "GET" && path.endsWith("/inspection/overview")) {
      // `?all=1` = 统一视图（跨账号的运行状态 + KPI）。与 findings 同一套门：
      // 可见账号集合在这里算并传下去（上面那道门禁认不出不带账号的请求）。
      const ovAll = String(q.all || "") === "1" && !q.account;
      const ovVis = ovAll ? await visibleWithDeploy() : null;
      return json(200, filterDashboard("nav:inspection",
        await getInspectionOverview(q.account || "",
          { allAccounts: ovAll, visible: ovVis }), eff));
    }
    // ⚠️ `kind` 同时是**权限维度**：三个列表子页在 capabilities.json 里各自用
    //    `queryMatch: {kind: ...}` 精确分权（高负载归 support、闲置归 finops）。
    //    所以这个参数**不能**在这里给默认值 —— 给了默认值等于让不带 kind 的请求
    //    落到 tab 级门禁上，从而绕过按页分权。
    if (method === "GET" && path.endsWith("/inspection/findings")) {
      // 🔴 `?all=1` = **统一视图**（跨账号）。
      //
      //    看板要回答「今天我要处置什么」，那是跨账号的问题。原来 `account`
      //    必填，于是页面顶部那个账号选择器从「筛选」退化成「决定加载哪个
      //    分区」—— 客户一次只能看一个账号，而那与统一视图的目的相反。
      //
      // ⚠️ 可见账号集合**在这里算并传下去**。上面那道门禁只认
      //    `q.account` / `body.account_id` / `body.key`，而统一视图压根不传
      //    账号 → 那道门自然放行。数据层因此做成「不给 visible 就拒绝跨账号
      //    查询」，而这里是唯一有 `sub` / `groups` / `eff` 的地方。
      //    （同一形态今天刚在 renewExclusion 上踩过：key 里带账号而门禁不认。）
      const allAccounts = String(q.all || "") === "1" && !q.account;
      const visible = allAccounts
        ? await visibleWithDeploy()
        : null;
      return json(200, await getInspectionFindings(q.account || "", {
        kind: q.kind || "", severityMin: q.severity_min || "",
        allAccounts, visible,
      }));
    }
    // 🔴 详情按 finding 自己的 kind **再复核一次**（G1）。
    //
    // 这条路由挂在 **tab 级**（capabilities.json 里 `nav:inspection` 的 routes，
    // 注释说它是「任何子页都要用的公共读取」）。那个前提在**列表**上成立
    // —— 列表另有 `queryMatch: {kind}` 分权；在**详情**上不成立：
    //
    //     只有 nav:inspection:idle 的人拿一个高负载 finding 的 id
    //     → /inspection/finding?id=… → 读到它的 da_body 判读全文
    //
    // ⚠️ 不能靠「UI 上没有入口」兜着。详情抽屉接上之后就打得着了。
    // 🔴 也**不要**改成放宽 authorize 的 tab 回落 —— 那会让所有挂在 tab 级的
    //    路由一起松掉，是真实的权限扩大。这里只收紧这一个端点。
    if (method === "GET" && path.endsWith("/inspection/finding")) {
      const d = await getInspectionFinding(q.account || "", q.id || "");
      if (d && d.ok !== false) {
        const k = kindOfFinding(d);
        // 认不出 rule 段（判定侧加了新规则而 KIND_RULES 没跟上）→ **拒绝**。
        // 放行等于对新规则完全无授权，而它没有任何运行时信号。
        if (!k || !satisfies(eff, INSPECTION_KIND_NAV[k])) {
          return json(403, { ok: false, code: "forbidden_kind",
            message: `无权查看该类 finding（kind=${k || "unknown"}）` });
        }
      }
      return json(200, d);
    }
    if (method === "GET" && path.endsWith("/inspection/series")) {
      return json(200, await getInspectionSeries(q.account || "", {
        region: q.region || "", service: q.service || "", instance: q.instance || "",
        metric: q.metric || "", stat: q.stat || "",
      }));
    }
    // 🔴 可见账号集合**在这里算并传下去**。排除清单的 PK 是
    //    `inspscope#<kind>`（不带账号维度），一次 Query 拿到的是**全组织**的
    //    条目 —— 数据层做成「不给 visible 就拒」，而这里是唯一有
    //    `sub` / `groups` / `eff` 的地方。
    //
    // ⚠️ 与 `renewExclusion` 那条是同一形态：门禁只认 `q.account` /
    //    `body.account_id` / `body.key`，而这个端点**一个账号参数都不传**，
    //    于是那道门自然放行。读侧一直漏着。
    if (method === "GET" && path.endsWith("/inspection/scope")) {
      const vis = await visibleWithDeploy();
      return json(200, await getInspectionScope({
        account: q.account || "", visible: vis,
      }));
    }
    // 资源清单：给排除清单**勾选**用（替代手填 resource_id）。
    // 只读 Describe/List，门禁 nav:inspection:resources。
    if (method === "GET" && path.endsWith("/inspection/resources")) {
      return json(200, filterDashboard("nav:inspection",
        await getInspectionResources(q.account || "", { region: q.region || "" }), eff));
    }
    if (method === "GET" && path.endsWith("/inspection/config")) {
      return json(200, await getInspectionConfig(q.account || ""));
    }

    // ── 巡检写入──
    //
    // 🔴 走独立的 `action:inspection:*` 能力，**不是** `nav:inspection`。
    //    搭在 nav 上意味着任何能看看板的人都能把生产库从巡检范围里摘掉，
    //    而那个操作没有任何运行时信号 —— 下一轮就是少了那台，
    //    报告上不会写「有一台被排除了」。
    //
    // ⚠️ `actor` 传 `sub` 而不是用户名：审计要能对上 Cognito 身份，
    //    而用户名可改。R6.4 要的是「谁 / 何时 / 从哪改的」。
    const inspScopeMatch = /\/inspection\/scope\/(high|idle)$/.exec(path);
    const inspRenewMatch = /\/inspection\/scope\/(high|idle)\/renew$/.exec(path);
    const inspDelMatch = /\/inspection\/scope\/(high|idle)\/delete$/.exec(path);
    const inspSchedMatch = /\/inspection\/schedule\/(high|idle)$/.exec(path);
    const inspRulesMatch = /\/inspection\/rules\/(high|idle)$/.exec(path);
    // ⚠️ renew 的正则必须**先判**：`/scope/high/renew` 也匹配不上
    //    `/scope/(high|idle)$`（有 $ 锚点），但把长的放前面是习惯 ——
    //    任何一侧改成非锚定正则时才不会被遮蔽。
    if (method === "POST" && inspRenewMatch) {
      // 🔴 `visible` 必须传下去。上面门禁那段用 `||` 把四个键名合成**一个
      //    标量**，谁靠前谁遮住后面 —— 而这个端点真正改的是 `key` 首段那个
      //    账号。数据层再拒一次（`denyIfInvisible`），两道门防不同的遗漏。
      return json(200, await renewInspectionExclusion(
        inspRenewMatch[1], authBody.key,
        {
          days: authBody.days, actor: sub,
          visible: await visibleWithDeploy(),
        }));
    }
    // 「挪出白名单」（2026-09-01）。此前清单上唯一的动作是「续期 30 天」——
    // 误操作之后只能等 30 天过期，而那 30 天里没有任何运行时信号。
    //
    // ⚠️ 账号可见性靠上面门禁那段的 `body.key` 首段 —— 与 renew 同一条路。
    //    走 POST 而不是 DELETE：DELETE 带 body 在几层代理上行为不一致，
    //    而 key 里有 `#`，放 path 上要转义。与 `/renew` 保持同一形状。
    if (method === "POST" && inspDelMatch) {
      // 🔴 这一条漏门的代价不只是越权写：响应回传被删行的 account_id /
      //    resource_id / level / reason，也就是越权**读**。
      return json(200, await deleteInspectionExclusion(
        inspDelMatch[1], authBody.key,
        { actor: sub, visible: await visibleWithDeploy() }));
    }
    if (method === "POST" && inspScopeMatch) {
      // 🔴 这条是最贵的：body 里的 `account_id` + `level:"account"` 能把
      //    **任意账号**整体写出巡检范围，而整账号排除没有任何运行时信号。
      return json(200, await putInspectionExclusion(
        inspScopeMatch[1], authBody,
        { actor: sub, visible: await visibleWithDeploy() }));
    }
    if (method === "PUT" && inspSchedMatch) {
      return json(200, await putInspectionSchedule(
        inspSchedMatch[1], authBody, { actor: sub }));
    }
    // 改判定阈值（`action:inspection:threshold`，与改定时**分开**授权）。
    //
    // 🔴 改时刻只影响「什么时候跑」，改阈值直接改变「什么算风险」——
    //    调高一档就能让一批生产告警消失，而下一轮报告上不会写「阈值被改过」。
    //    且按 R6.9 配置变更会强制 resolve 全部旧 finding 并重新计数，
    //    也就是一次操作能改写整个看板。合并授权等于把这个能力白送给
    //    「能改定时」的人。
    if (method === "PUT" && inspRulesMatch) {
      return json(200, await putInspectionRules(
        inspRulesMatch[1], authBody, { actor: sub }));
    }
    // 手动触发一轮巡检（`action:inspection:run`，与改范围/改定时**分开**授权）。
    //
    // ⚠️ 这是唯一能被前端请求直接花钱的巡检端点（refetch 会真调
    //    CloudWatch GetMetricData，official 还会派发 DA 判读），
    //    所以它自己一个能力节点 —— 见 capabilities.json 的 _note。
    // 🔴 可见账号集合**在这里算并传下去**。两条路都需要它：
    //
    //    ```
    //    body.accounts: [...]   显式多选（2026-09-01）—— 数组不在门禁认的
    //                           四个键名里，门禁自然放行
    //    account: "*"           走 allTriggerTargets()，它读**全组织**的成员
    //                           账号表；而 `"*"` 不是 12 位数字，门禁也认不出
    //                           → 只被允许看账号 A 的人能对所有账号各跑一轮
    //                             refetch，而他直传账号 B 是会被 403 的
    //    ```
    //
    //    也就是说「批量」曾经比「单个」权限更大。数据层做成「不给 visible
    //    就拒」，而这里是唯一有 `sub` / `groups` / `eff` 的地方。
    if (method === "POST" && path.endsWith("/inspection/run")) {
      const vis = await visibleWithDeploy();
      return json(200, await triggerInspectionRun(
        authBody.account || q.account || "", authBody,
        { actor: sub, visible: vis }));
    }
    // 按需判读：给**一条** finding 派一次 DA 调查，用写好的判读 skill。
    //
    // ⚠️ 门禁沿用 `action:inspection:run`（capabilities.json 里那条 pattern 是
    //    `/inspection/run$`，所以这条要**另外**登记一个 pattern —— 见那边）。
    //    语义上它与「手动跑一轮」是同一类权限：都直接花 DA 额度。
    //
    // ⚠️ 请求体在这个块里叫 `authBody`，不叫 `body`（`regions` 那条踩过：
    //    `body` 未声明 → ReferenceError → 500，而 `(body || {})` 防不住
    //    未声明的标识符）。
    if (method === "POST" && path.endsWith("/inspection/judge")) {
      return json(200, await judgeInspectionFinding(
        (authBody || {}).account || q.account || "", authBody, { actor: sub }));
    }

    // GET /finops/deep-dive?scenario=cloudwatch|datatransfer
    //   跑 Athena 保存查询(grounded CUR rows) → Bedrock 出 insight/chart → 附 CSV 下载 URL
    if (method === "GET" && path.endsWith("/finops/deep-dive")) {
      const scenario = (event.queryStringParameters && event.queryStringParameters.scenario) || "";
      return json(200, await getDeepDive(scenario));
    }
    // ── 成本分配标签浏览器（Cost Allocation Tag Explorer）──
    // GET /finops/tag-keys?account=      已激活的成本分配标签键列表
    if (method === "GET" && path.endsWith("/finops/tag-keys")) {
      return json(200, await getTagKeys(q.account || ""));
    }
    // GET /finops/tag-values?account=&key=   某标签键的可选值（二级下拉）
    if (method === "GET" && path.endsWith("/finops/tag-values")) {
      const key = (event.queryStringParameters && event.queryStringParameters.key) || "";
      return json(200, await getTagValues(q.account || "", decodeURIComponent(key)));
    }
    // GET /finops/tag-cost?account=&key=&value=   按标签查成本(按服务分组)+AI 洞察
    //   value 省略 = 该标签所有值合计；value="" 需显式传（表示 untagged）。
    if (method === "GET" && path.endsWith("/finops/tag-cost")) {
      const qp = event.queryStringParameters || {};
      const key = decodeURIComponent(qp.key || "");
      // 区分「未传 value」(合计) vs 「传了空 value」(untagged)：用 hasOwnProperty 判断
      const hasValue = Object.prototype.hasOwnProperty.call(qp, "value");
      const value = hasValue ? decodeURIComponent(qp.value || "") : null;
      return json(200, await getTagCost(q.account || "", key, value));
    }
    // ── Cases 摘要（L2 动态推荐 prompt 用，只读）──
    if (method === "GET" && path.endsWith("/cases/summary")) {
      // summary 也按当前选择的账号（query ?account=）；缺省=部署账号
      const acct = (event.queryStringParameters && event.queryStringParameters.account) || "";
      return json(200, await casesSummary(acct));
    }
    if (method === "GET" && path.endsWith("/cases/org-summary")) {
      // 组织级汇总（Top-N 问题账号）；聚合读按用户可见账号集过滤
      const vis = await visibleWithDeploy();
      return json(200, await casesOrgSummary(vis));
    }
    // ── Cases 仪表盘（只读:概览/等你回复/incident/SLA 启发式）──
    if (method === "GET" && path.endsWith("/cases/dashboard")) {
      const acct = (event.queryStringParameters && event.queryStringParameters.account) || "";
      return json(200, filterDashboard("nav:cases", await casesDashboard(acct), eff));
    }
    if (method === "GET" && path.endsWith("/cases/trends")) {
      const acct = (event.queryStringParameters && event.queryStringParameters.account) || "";
      return json(200, await getCasesTrends(acct));
    }
    // ── 创建案例卡片的服务/类别目录（describe-services，只读，进程内缓存）──
    if (method === "GET" && path.endsWith("/support/services")) {
      const lang = (event.queryStringParameters && event.queryStringParameters.language) || "en";
      // `?account=` = 建案卡当前选中的账号：Support API 的计划闸门按调用方账号判，目录必须
      // 用那个账号去拉（见 support.mjs::describeServices）。可见性已由上面集中门禁的
      // `q.account` 那一项校验过；数据层 `supportClientFor` 再拦一次未注册 / 停用的账号。
      const acct = (event.queryStringParameters && event.queryStringParameters.account) || "";
      return json(200, await describeServices(lang, acct));
    }
    // ── 执行已确认的写操作（创建/回复/关闭 case）──
    // 前端在用户点击确认卡后调用；执行不经过 LLM，严格按确认的参数。
    if (method === "POST" && path.endsWith("/actions/execute")) {
      let b = {};
      try { b = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : (event.body || "{}")); } catch { /* ignore */ }
      const result = await executeAction(b.action);
      return json(result.ok ? 200 : 400, result);
    }
    // ── 会话预热（0 token）──
    // 前端一进对话就发一发即忘的预热，把 agent runtime 的冷启动（拉镜像 + 起 microVM +
    // import + 挂工具快照 + 起 MCP 子进程，实测 ~10s）挪到"用户还在打字"的时候做完。
    //
    // 三条纪律（安全 + 数据完整性，改前必读）：
    //   ① **不写任何会话数据**：不 ensureConversation、不 appendMessage、不
    //      touchConversation。预热是"准备容器"，不是一轮对话；写了会造出空会话、
    //      把侧栏时间戳搅乱，用户还没说话就先有了记录。
    //   ② **不返回任何模型产出**：runtime 侧的 warmup 分支不调模型（0 token），
    //      这里也只回 {ok}，不建 SSE。
    //   ③ 走 nav:chat 门禁（capabilities.json 里与 /stream 同节点，alwaysOn = 任何
    //      登录用户）—— 只有能聊天的人才能预热，且 account_id 仍经上面的账号可见性校验。
    // 必须 await：Lambda 一返回就冻结容器，发了不等 = 请求被掐断 = 没预热。
    if (method === "POST" && path.endsWith("/warmup")) {
      const b = authBody || {};
      const cid = String(b.conversation_id || "").trim();
      // 没给 conversationId 就没法对齐 runtimeSessionId（预热到别的 microVM = 白花 10s），
      // 与其静默热错一个容器，不如明确告诉调用方。
      if (!cid) return json(400, { error: "conversation_id required" });
      // 别人的会话 id 不许预热：runtimeSessionId 由 conversationId 派生，热到对方那个
      // microVM 上 = 白花 10s，且把一个陌生 sub 引到对方的会话上下文里。
      if (!(await convWriteAllowed(cid))) return json(409, { error: "conversation_conflict" });
      let model = String(b.model || "").trim();
      let generation = 0;
      try {
        const picked = await resolveForStream(model, "webchat");
        if (picked.alias) model = picked.alias;
        generation = Number(picked.generation) || 0;
      } catch (e) {
        // 目录读不出来不阻断预热：宁可用客户端值热一遍，也比不热好。
        console.error(`[BFF] /warmup model resolve failed — ${e?.name || ""}: ${e?.message || e}`);
      }
      const ok = await warmupAgent({
        conversationId: cid, model, generation,
        // 归一退役主题（security→investigate）。**必须与 /stream 那一处同时改** ——
        // agent 的 LRU 缓存键含 topic，只归一一边等于预热白热一次（见 topic.mjs）。
        topic: normalizeTopic(b.topic),
        accountId: String(b.account_id || ""),
        devopsAgent: b.devops_agent === true,
      });
      return json(200, { ok });
    }
    // ── 流式对话 ──
    if (method === "POST" && path.endsWith("/stream")) {
      if (!(await convWriteAllowed(String(authBody?.conversation_id || "").trim()))) {
        return json(409, { error: "conversation_conflict" });
      }
      // `return await`（而不是裸 return）是**纵深防御**：streamChat 自己已经用
      // try/catch/finally 兜住并保证发 done 帧了；不 await 的话它一旦 reject 就变成
      // unhandled rejection，只能靠 Lambda 的 Errors 指标间接发现。await 之后异常会落到
      // 下面那个 catch —— 而那里的 json() 在 SSE 序幕之后是**空操作**（见 sseStarted），
      // 所以不会像以前那样把原文追加进 SSE 正文。三者缺一不可。
      return await streamChat(event, responseStream, {
        sub, groups,
        onSseStart: () => { sseStarted = true; },
      });
    }
    return json(404, { error: "not found", path });
  } catch (e) {
    // 记录到 CloudWatch Logs（含 method/path/stack）便于定位根因。响应体只回**机器可读码**：
    // AWS SDK 的 message 是成句英文散文，常带 12 位账号 id / 完整 ARN / 表名，前端会原样
    // 画到页面上（见 safe_err.mjs 的长注释）。
    console.error(`[BFF] 500 on ${method} ${path} — ${e?.name || ""}: ${e?.message || e}`, e?.stack || "");
    return json(500, errBody(e));
  }
});

/* ───────────────── 流式对话核心 ───────────────── */
async function streamChat(event, responseStream, { sub, groups, onSseStart }) {
  let body = {};
  try {
    body = JSON.parse(event.body || "{}");
    if (event.isBase64Encoded) body = JSON.parse(Buffer.from(event.body, "base64").toString("utf8"));
  } catch {
    /* ignore */
  }
  const text = (body.text || "").toString();
  const conversationId = (body.conversation_id || `conv-${Date.now()}`).toString();
  const requestedModel = (body.model || "").toString(); // 客户端意向，**未经准入**，勿直接下发
  const locale = body.locale === "en" ? "en" : "zh";
  const webSearch = body.web_search === true; // 用户本轮是否开启联网搜索
  const finopsAgent = body.finops_agent === true; // 本轮是否启用 FinOps Agent 深度模式（仅 FinOps 主题）
  // 「深度调查（直连）」：绕开 agent runtime，BFF 直接调 DevOps Agent API → 全程 0 token。
  // 与 devopsAgent（老路径）**互斥**（前端也做了互斥），老客户端不传此字段 → 永远走老路。
  //
  // ⚠️ 唯一例外：「转人工支持」按钮。它是 prompt 型 followup，点击 = 在**同一会话**里再发一轮，
  // 而直连开关仍然开着 → 会再落回直连；而直连没有模型，`escalate_to_support` 是 agent 侧工具，
  // 于是那一轮只会把同一份报告再贴一遍就结束（现象：闪一下文字、然后没反应）。
  // 按设计文档 §5 方案 (a)：这个按钮**本轮回退老（计费）路径**，并且必须把 devops_agent 打开，
  // 否则 agent 那边 `_devops_agent_enabled` 门控会拒掉 `escalate_to_support`（main.py:1111）。
  // 判据放在 devops_investigate.mjs 里与生成该 prompt 的代码同文件（改文案不会漂移）。
  // import 失败不该让整个请求 500（此时 SSE 头还没建立，客户端只会看到裸错误）——退化成
  // "不回退"，直连分支自己还有兜底文案。
  let escalateFallback = false;
  if (body.deep_investigate_direct === true) {
    try {
      escalateFallback = (await import("./devops_investigate.mjs")).isEscalateRequest(text);
    } catch (e) {
      console.error(`[BFF] /stream escalate-detect import failed — ${e?.name || ""}: ${e?.message || e}`);
    }
  }
  // 「DevOps 对话」：BFF 直连 DevOps Agent 控制面 CreateChat/SendMessage —— 由**客户自己的
  // DevOps Agent** 回答（计他自己的 DevOps Agent 额度），NotiOps 侧 0 token、不经 Bedrock。
  // 与上面两个开关三方互斥（前端单选；这里再兜一层，防手搓请求同时开两个走两条路）。
  // 老客户端不传此字段 → 永远走老路，行为逐字节不变。
  // `objDevops` = 这段会话的**对话对象**是客户自己的 DevOps Agent（通用会话在落地页选的，
  // 或故障调查里的平铺开关）。它与「深度调查（直连）」**不是简单互斥**：通用会话里客户可以
  // 在 DevOps Agent 对话中把「深度调查」勾上 —— 那是**这一轮**的修饰（对象没变，只是这一轮
  // 从"直接问答"换成"发起一次调查"），所以 deep 被勾上时它优先，否则勾了也照样走
  // CreateChat/SendMessage（现象：点了深度调查、答回来的还是普通对话，且不报错）。
  // 「STAROps 对话」：BFF 直连**阿里云 STAROps 数字员工**（CreateChat，SSE）—— 由客户自己的
  // 数字员工回答（计他自己的阿里云 AI 额度），NotiOps 侧同样 0 token、不经 Bedrock。
  // `objStarops` 与 `objDevops` 一样是**对话对象**（在落地页选的），不是本轮修饰。
  const objStarops = body.starops_chat === true;
  const objDevops = body.devops_chat_direct === true;
  const deepDirectAsked = body.deep_investigate_direct === true;
  const devopsAgent = body.devops_agent === true || escalateFallback; // DevOps Agent 深度调查（仅故障调查主题）
  // ⚠️ STAROps **赢下这个一选一**，而且它的分支排在最前面。理由不是"谁先写的"：
  // 一个明确指向阿里云的问题被 AWS DevOps Agent 悄悄接走，等于把客户的问题**发到了另一朵云**
  // （问题原文离开阿里云侧、答案还是错对象给的），而界面上完全看不出来。手搓请求把两个对象
  // 同时打开时，宁可让 STAROps 这条生效，也不要跨云串台。
  const directInvestigate = deepDirectAsked && !escalateFallback && !objStarops;
  const chatDirect = objDevops && !deepDirectAsked && !objStarops;
  // STAROps **不需要**单独的「深度调查」开关：让数字员工自己发起巡检/调查，就是一句自然语言
  // 的事（这正是 STAROps 控制台的行为，也是客户要的"达到控制台的对话能力"）。多加一个开关
  // 只会造出一个我们无法保证的语义。
  const staropsDirect = objStarops;
  // 会话主题（用于分类 + 按主题挂工具/注入 focus）。归一退役别名（security→investigate）：
  // 旧标签页会一直发 "security"，并能靠 ensureConversation 在库里**新建**一条永远改不了的
  // security 会话头。归一必须落在这里 —— 它同时喂给 ensureConversation 和 invokeAgent。
  const topic = normalizeTopic(body.topic);
  // 多账号：本轮目标 AWS 账号（缺省=部署账号）。`let`：这句话里点名了另一个可见账号时，下面
  // 会把**这一轮**改成它（审查 B-2）；会话头上记的仍是 `sessionAccountId`。
  const sessionAccountId = (body.account_id || "").toString();
  let accountId = sessionAccountId;
  // 这一轮的账号是不是逐轮点名改写出来的（DevOps 对话据此不碰会话存着的上下文）。
  let turnFromMention = false;
  // 显式 /skill：本轮强制使用的 skill。**三条路径都要用它** —— agent runtime 走 payload 注入，
  // 两条直连（DevOps 对话 / 深度调查（直连））把正文内联进发给 DevOps Agent 的那段话
  // （见 devops_skill.mjs）。少接一条 = 客户点了 skill 但那一路悄悄没生效。
  const skillId = (body.skill_id || "").toString();
  const skillVersion = (body.skill_version || "").toString(); // 可选：指定 skill 版本（缺省=latest）

  const stream = awslambda.HttpResponseStream.from(responseStream, {
    statusCode: 200,
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      "x-accel-buffering": "no",
    },
  });
  // 序幕已发出：响应头（200 / text/event-stream）从此不可更改。通知 handler 把 json() 闭嘴 ——
  // 之后任何 `json(500, …)` 只会把一段裸 JSON 追加进 SSE 正文（前端按 `data:` 行解析，直接
  // 丢弃），既救不了这一轮，又把上游异常原文送到了客户端。
  onSseStart?.();

  // ── 保活（keepalive）：整条 SSE 流**全程**每 10s 写一个注释行 ────────────────────
  // 事故：深度调查（`investigate_live`）只在**有新 timeline 行**时才 yield，一次调查里
  // 常有 3-5 分钟一个字节都不发；而下面那个"冷启动心跳"见到首个产出就永久停了
  // （`beat()` 在 `sawAgentOutput` 后直接 return）。结果是浏览器 → Function URL 的连接
  // 长时间零字节 —— 中间任何一跳（企业代理 / NAT / 客户端网络栈）的空闲回收都会把它掐断，
  // 而 Lambda **不会**因客户端断连而停止（AWS 文档明确："streamed responses are not
  // interrupted or stopped when the invoking client connection is broken"），所以后端照样
  // 跑完并写完最终答案，前端却永远停在那句"分析过程正在右侧…面板实时更新"直到超时。
  // 这里与业务事件完全解耦：只要流没结束就一直发，保证**任何**分支（agent / 直连调查 / echo）
  // 都不会出现分钟级静默。用 SSE 注释行（`: ka`）而不是自定义事件 —— 前端解析器按
  // "event:/data:" 取字段，注释块没有 data 行会被直接忽略，故前端零改动、也不入库。
  // 自终止：除了正常收尾时 stopKeepalive()，还要防「本函数中途抛错 → 定时器留在容器里，
  // 下次调用复用同一容器时对着已关闭的流狂写」。故三重停：流已 end / 写失败 / 超过 Lambda
  // 超时（15min = 90 tick）都自己 clear。
  let kaLeft = 90, kaTick = null;
  const stopKeepalive = () => { if (kaTick) { clearInterval(kaTick); kaTick = null; } };
  kaTick = setInterval(() => {
    if (--kaLeft <= 0 || responseStream.writableEnded || responseStream.destroyed) return stopKeepalive();
    try { stream.write(enc.encode(": ka\n\n")); } catch { stopKeepalive(); }
  }, 10000);

  // 本轮结果（**必须声明在 try 之外**）：下面的 catch 要读 reply 判断"是否已经给过答案"，
  // finally 要读 ts 发 done 帧。声明在 try 里的话，它们在 catch/finally 里根本不存在。
  let reply = "";
  const collectedSources = [];
  let usage; // 本轮 token 用量（agent 收尾发来）
  // 答案来源标记（agent 发来的 {"via":"builtin"}）：这一轮不是模型答的（内置确定性
  // 回答，0 token）。落库时用它把署名行钉成 NotiOps，刷新后历史仍不会被错误署名。
  let agentVia;
  // 这一轮是哪个引擎答的（agent / deep-direct / devops-chat / starops / echo），以及直连深度调查落在哪一场
  // 调查上（`{ taskId, executionId }`）。都随助手消息落库：下次轮到 agent 回答时，`direct_context.mjs`
  // 靠它们挑出 agent 没见过的直连轮次带过去（待办 #33）。在各分支的**第一行**赋值，别靠事后推断。
  let turnPath = "";
  let directRef = null;
  // 同一会话同一时间只能跑一轮（待办 #30 第 ③ 档）：走 NotiOps agent 之前先占 `turn` 那一行。
  // 占不到 = 上一轮还在跑 → 下面直接走「会话忙」，不去撞 runtime 里 strands 的锁；DDB 出错 fail-open
  // （并发跑两轮是可恢复的降级，因为 DDB 抖一下就不回答用户不是）。占到的那一行在 finally 里放掉。
  let heldTurnId = "";
  let busySince = 0;
  const claimAgentTurn = async () => {
    const turnId = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    try {
      const c = await claimTurn(conversationId, turnId);
      if (!c.claimed) { busySince = Number(c.inflight?.startedAt) || 0; return false; }
    } catch (e) {
      console.warn(`[BFF] /stream claimTurn failed (fail-open) — ${safeErr(e)}`);
      return true;
    }
    heldTurnId = turnId;
    return true;
  };
  // 本轮回答的阿里云数字员工 ID（只有 STAROps 那条路径会填）。落库后页脚跨刷新仍能显示
  // 「这条是哪个数字员工答的」—— 不落的话，历史回复的页脚会在管理员换过员工之后说错。
  let staropsEmployee = "";
  let ts = Date.now(); // 兜底值：真正的时间戳在落库前重新取（见下面 `ts = Date.now()`）

  /* ⚠️ 从这里到 finally 的整段**必须**在 try 里，且这三件事（try / 收尾进 finally /
   * handler 侧 await）是一套，拆开任何一件都会退回原来的故障。
   *
   * 原来的形状：SSE 序幕（上面那几行）已经把响应头写成 200 text/event-stream，此后任意一处
   * await 抛错 —— ensureConversation / appendMessage 的 DDB 限流、动态 import 失败、
   * 往已关闭的流 write —— 控制流就直接跳出本函数，**永远执行不到** `sse("done")` 和
   * `stream.end()`。前端解析器等的就是 done 帧（api/chat.ts），于是用户看到"答案写到一半
   * 停住、气泡一直转"，一直转到 15 分钟 Lambda 超时或代理断连，全程没有任何提示。
   *
   * 而**只在 handler 里补一个 await 会更糟**：异常被外层 catch 接住 → `json(500, …)` →
   * 在已写过内容的流上再 `HttpResponseStream.from` 一次，把上游异常原文（可能带 12 位账号
   * id / 完整 ARN）追加进 SSE 正文；前端因为那不是 `data:` 行而丢弃 —— 用户**仍然**只看到
   * 静默截断，还白送一次信息泄漏。所以顺序是：先在这里兜住并保证收尾，再在 handler 里
   * await 作纵深防御，并让 json() 在序幕之后彻底闭嘴（见 handler 里 sseStarted）。
   *
   * catch 里的 console.error 是**强制的**，不是可选的日志习惯：在这个补丁之前，"没有 await"
   * 恰恰是这些失败唯一能进 Lambda `Errors` 指标的原因。只 catch 不打日志 = 把一个响亮的
   * 失败改成一个查不到的失败。
   */
  try {
    // ── 服务端模型准入 + generation 注入（spec R3.5 / R4）──
    // 客户端传来的 model 只当**意向**：可能是 admin 刚下架的别名、也可能是前端缓存里的旧值，
    // 甚至可能是手搓请求点名未授权模型。一律以 DDB 目录的启用集为准，不在集内则换默认模型
    // 并回一条 model_substituted 让前端把选择器纠正过来（静默替换会让用户以为自己还在用旧模型）。
    // generation 也在此处由**服务端**读出后注入 payload —— 绝不接受客户端传值（可被污染致
    // runtime 侧 TTL 兜底失效 + 放大 DDB 读）。
    // 失败安全：目录读不出来（DDB 抖动 / 尚未 seed）不阻断对话 —— 退回客户端值 + generation 0，
    // 由 runtime 侧内置兜底 + TTL 自行收敛。宁可用旧模型，不可让聊天不可用。
    //
    // 这里的字面量是**最后一层兜底的别名**（客户端没传 model 且目录也读不出来时才会用到），
    // 必须与 `config/llm-model-catalog.json` 的 `default_model` 一致；2026-09-01 随默认模型
    // 一起从 claude-sonnet-5 换成 xai-grok-4-6，2026-10-10 换成 moonshot-kimi-k3。注意它是 **alias**（不是 model_id）——
    // 下游 runtime 按别名去目录里解析 model_id + kind，写成 `global.xai.grok-4.6` 会解析不到。
    let model = requestedModel || "moonshot-kimi-k3";
    let generation = 0;
    try {
      const picked = await resolveForStream(requestedModel, "webchat");
      if (picked.alias) model = picked.alias;
      generation = Number(picked.generation) || 0;
      if (picked.substituted) {
        stream.write(sse("model_substituted", {
          requested: requestedModel,
          effective: model,
          reason: "not_in_enabled_set",
        }));
      }
    } catch (e) {
      console.error(`[BFF] /stream model resolve failed, falling back to client value — ${e?.name || ""}: ${e?.message || e}`);
    }

    // 落库：会话（带主题）+ 用户消息。
    // ⚠️ 两条都是**非致命**的：用户已经等在那儿了，DDB 抖一下的正确降级是"答案照给、历史里
    // 这条丢了"，而不是让整轮静默截断。只记异常类型，不记 message（docs/LOGGING_STANDARD.md）。
    await ensureConversation(sub, conversationId, text.slice(0, 24), topic)
      .catch((e) => console.error(`[BFF] /stream ensureConversation failed — ${safeErr(e)}`));
    await appendMessage(conversationId, { role: "user", text, ts: Date.now() })
      .catch((e) => console.error(`[BFF] /stream appendMessage(user) failed — ${safeErr(e)}`));

    // ── 逐轮点名账号（2026-11-05 多账号审查 B-2）──
    // 「444455556666 有哪些 RDS」：原来 agent 的资源工具一律按会话账号（常是部署账号）取数，
    // 结果被当成 677 的答案。与 IM `router.apply_mentioned_account` 同一口径：点名了**一个**
    // 已启用、且这个用户看得见的账号 → 这一轮改问它，不改会话设置；前端据 `turn_account`
    // 帧把这条回复的账号徽标改过来。STAROps 那一轮不碰任何 AWS 账号，不做。
    // 失败一律按会话账号走（点名识别是加分项，不能因为它把这一轮弄挂）。
    if (!staropsDirect) {
      try {
        const turn = await resolveTurnAccount({
          text, sessionAccount: sessionAccountId, deployId: GATE_DEPLOY_ACCOUNT,
          locked: !!String(process.env.LOCKED_ACCOUNT_ID || "").trim(),
          listMembers: listEnabledMemberAccounts,
          visible: async () => visibleAccountSet(sub, groups || [], await effective(sub, groups || [])),
        });
        if (turn) {
          accountId = turn.accountId;
          turnFromMention = true;
          stream.write(sse("turn_account", { account_id: accountId }));
        }
      } catch (e) {
        console.warn(`[BFF] /stream mention resolve skipped — ${safeErr(e)}`);
      }
    }

    if (staropsDirect) {
      turnPath = "starops";
      // ── STAROps 对话：0 token 路径（由**客户自己的阿里云 STAROps 数字员工**回答）──
      // 不经 agent runtime / Bedrock，BFF 直接调阿里云 `CreateChat`（SSE）并把事件流逐 delta
      // 转成同形 SSE（token/progress/investigation_step/usage）→ 前端渲染与右侧「思考过程」
      // 面板零改动复用。发起巡检/调查靠自然语言，不另设开关（见上面 staropsDirect 那段）。
      // ⚠️ 排在最前：绝不让一个指向阿里云的问题被 AWS DevOps Agent 接走（跨云串台）。
      let staropsOk = false;
      try {
        const { runStarOpsChat } = await import("./starops_chat.mjs");
        reply = await runStarOpsChat({
          text, locale, conversationId,
          emit: (evt, data) => {
            if (evt === "usage") usage = data?.usage;
            // 数字员工 ID：页脚要显示"这条是哪个员工答的"。从事件里**顺路捡**（而不是让
            // runStarOpsChat 改返回值形状）—— 它同一条事件也发给前端，落库与实时显示因此
            // 必然同值。刷新后靠落库这一份回显（配置改过员工时，历史仍显示当时那一个）。
            if (evt === "via" && data?.employee) staropsEmployee = String(data.employee);
            stream.write(sse(evt, data || {}));
          },
        });
        staropsOk = true;
      } catch (e) {
        // 🔒 只记异常类型名与 message —— starops_chat.mjs 保证抛出的 message 里只有阿里云的
        //    **错误码**（不含它回显的客户输入），凭据与 workspace 从不进异常。
        console.error(`[BFF] /stream starops chat failed — ${e?.name || ""}: ${e?.message || e}`, e?.stack || "");
        if (!reply) {
          // 退路只能是「新对话」：STAROps 只在通用会话里、只能从新对话主页的「对话对象」选
          // （ChatObjectPicker），发出第一句后本会话的对象就固定了，会话里没有能切回 NotiOps 的
          // 控件。与 starops_chat.mjs::notConfiguredText 关着那一支同一条退路。
          reply = locale === "en"
            ? "⚠️ “STAROps Chat” failed to run. Please retry, or start a “New chat” to switch back to the standard chat."
            : "⚠️ 「STAROps 对话」执行失败。请重试，或开一个「新对话」换回普通对话。";
          stream.write(sse("token", { delta: reply }));
        }
      }
      // ── 巡检/调查报告 → **在线 HTML**（与「深度调查（直连）」同一效果）──
      // 现网实测的毛病：数字员工自己给的那条「查看完整巡检报告（免密访问，7 天有效）」点开
      // **不是网页，是下载一个 .md** —— 那条链接是阿里云侧生成的，Content-Type 不在我们手上。
      // 所以这里把同一份报告在 NotiOps 自己的报告 CDN 上再渲染一份网页（`starops_report.mjs`
      // 里有四道抓外链的闸门与全部理由）。阿里云原链接**原样保留**，只是多给一条能直接看的。
      // 失败（未配 CDN / 抓不到 / PutObject 挂）一律返回 ""：报告是加分项，绝不许它毁掉答案。
      if (staropsOk && reply) {
        try {
          const { starOpsReportSuffix } = await import("./starops_report.mjs");
          const suffix = await starOpsReportSuffix({
            reply, question: text, locale, employee: staropsEmployee,
            emit: (evt, data) => stream.write(sse(evt, data || {})),
          });
          if (suffix) {
            // 既要**流出去**（这一轮就能点）又要**并进 reply**（落库，刷新后还在）——
            // 少任何一边都会出现"现在有、刷新就没了"或者反过来的怪现象。
            stream.write(sse("token", { delta: suffix }));
            reply += suffix;
          }
        } catch (e) {
          console.warn(`[BFF] /stream starops report skipped — ${e?.name || "Error"}`);
        }
      }
    } else if (chatDirect) {
      turnPath = "devops-chat";
      // ── DevOps 对话：0 token 路径（由**客户自己的 DevOps Agent** 回答）──
      // 不经 agent runtime / Bedrock，BFF 直接调 DevOps Agent 控制面 CreateChat + SendMessage，
      // 把事件流逐 delta 转成 SSE（token/progress/investigation_step），体验对齐"直接开 DevOps
      // Agent 网页聊"。SSE 事件与老路径同形 → 前端渲染/右侧面板零改动复用。
      // ⚠️ 开关关闭时（老客户端不传此字段）本分支永不进入，老路径一行未改。
      // 失败文案的退路按入口分：工具条上的「DevOps 对话」平铺开关只有故障调查主题有（前端 types.ts 的
      // DEVOPS_CHAT_TOPICS），那里关掉开关就回到普通对话；通用会话里它是「对话对象」，发出
      // 第一句后就固定了、会话里没有开关可关 —— 退路只能是开一个「新对话」（同 STAROps 那条）。
      // 算一次、两处用：下面 catch 里的兜底，和 runDevopsChat 里 CreateChat 失败那一句
      // （createChatFailText；它说完就返回非空 reply、不抛，走不到这里的兜底 —— 2026-10-11 补传）。
      const toggleHere = topic === "investigate";
      try {
        const { runDevopsChat } = await import("./devops_chat.mjs");
        reply = await runDevopsChat({
          text, locale, accountId, conversationId, skillId, skillVersion, toggleHere,
          // 点名的那一轮用一次性的 execution，不冲掉会话账号那段对话的上下文（审查 B-2 带出的 B-8 同型）。
          transientSession: turnFromMention,
          emit: (evt, data) => {
            if (evt === "usage") usage = data?.usage;
            stream.write(sse(evt, data || {}));
          },
        });
      } catch (e) {
        console.error(`[BFF] /stream devops chat failed — ${e?.name || ""}: ${e?.message || e}`, e?.stack || "");
        if (!reply) {
          reply = locale === "en"
            ? `⚠️ “DevOps Chat” failed to run. Please retry, or ${toggleHere ? "turn it off to use the standard chat" : "start a “New chat” to switch back to the standard chat"}.`
            : `⚠️ 「DevOps 对话」执行失败。请重试，或${toggleHere ? "关闭该开关改用普通对话" : "开一个「新对话」换回普通对话"}。`;
          stream.write(sse("token", { delta: reply }));
        }
      }
    } else if (directInvestigate) {
      turnPath = "deep-direct";
      // ── 深度调查（直连）：0 token 路径 ──
      // 不经 agent runtime / Bedrock，BFF 直接调 DevOps Agent API（发起 + 轮询 journal + 读摘要
      // + 落 HTML 报告）。SSE 事件与老路径同形，故前端渲染/右侧「思考过程」面板零改动复用。
      // ⚠️ 老路径（agentRuntimeConfigured 分支）一行未改——新增分支置于其前，互不影响。
      try {
        const { runDirectInvestigation } = await import("./devops_investigate.mjs");
        reply = await runDirectInvestigation({
          text, locale, accountId, skillId, skillVersion,
          onRef: (r) => { directRef = r; },
          emit: (evt, data) => {
            // sources 与老路径一致地累积，供落库复用（历史回显时报告链接不丢）。
            if (evt === "sources") {
              for (const s of data?.sources || []) collectedSources.push(s);
              stream.write(sse("sources", { sources: collectedSources }));
              return;
            }
            if (evt === "usage") usage = data?.usage;
            stream.write(sse(evt, data || {}));
          },
        });
      } catch (e) {
        console.error(`[BFF] /stream direct investigation failed — ${e?.name || ""}: ${e?.message || e}`, e?.stack || "");
        if (!reply) {
          // ⚠️ 2026-09-13：这句以前写的是「关闭「深度调查（直连）」改用普通「深度调查」」——
          //    「普通深度调查」那枚开关已经从界面上撤掉了（只留直连这一条，名字就叫「深度调查」），
          //    所以那是一条客户做不到的指引。退路改成说实话：关掉它，用本主题的只读工具即时排查。
          // ⚠️ objDevops（通用会话、对话对象是客户自己的 DevOps Agent，「深度调查」是这一轮的修饰）
          //    时关掉开关回到的是「DevOps 对话」（上面的 chatDirect），**不是** NotiOps —— 那里
          //    不能说「让 NotiOps 用只读工具排查」。故障调查主题里两者在前端是单选，走不到这一支。
          reply = locale === "en"
            ? (objDevops
              ? "⚠️ Deep Dive failed to run. Please retry, or turn off “Deep Dive” to ask your own DevOps Agent directly."
              : "⚠️ Deep Dive failed to run. Please retry, or turn off “Deep Dive” and let NotiOps triage with its read-only tools.")
            : (objDevops
              ? "⚠️ 深度调查执行失败。请重试，或关闭「深度调查」开关，直接问你自己的 DevOps Agent。"
              : "⚠️ 深度调查执行失败。请重试，或关闭「深度调查」开关，让 NotiOps 用只读工具做即时排查。");
          stream.write(sse("token", { delta: reply }));
        }
      }
    } else if (agentRuntimeConfigured() && !(await claimAgentTurn())) {
      // 会话忙（服务端记录，待办 #30 第 ③ 档）：这一句**不进** runtime。前端据 busy 事件进入
      // 「上一轮还在进行」状态，轮询 /turn 到它结束。路径记 busy（direct_context 不当它是 agent 答过的一轮）。
      turnPath = "busy";
      console.warn(`[BFF] /stream conversation busy — turn marker held since=${busySince || "?"}`);
      stream.write(sse("busy", { reason: "turn_in_progress", since: busySince || undefined }));
      reply = busyText(locale);
      stream.write(sse("token", { delta: reply }));
    } else if (agentRuntimeConfigured()) {
      turnPath = "agent";
      // ── Phase 1：调 AgentCore Runtime（Strands agent），透传流式 ──
      // 冷启动兜底：AgentCore runtime 空闲回收后下次请求会冷启动，若容器初始化 >30s
      // 会被 kill 并抛 "Runtime initialization time exceeded"（RuntimeClientError）——
      // 此错误发生在**流开始前**（client.send 阶段），此时一个 token 都没吐，因此可安全重试
      // （第二次实例已在预热/已热）。streamedAny 守住"已吐内容就绝不重试"，避免重复输出。
      let streamedAny = false;

      // ── 等待期过程提示：首个真实产出之前，周期性发一条瞬态 progress，让干等有反馈。
      // 文案与阶段判定收在 wait_hint.mjs（含"为什么两阶段"的完整说明）：
      //   · 阶段 starting —— client.send 还没回响应头 → 才允许说"正在启动服务（冷启动）"；
      //   · 阶段 working  —— 响应头已到 / agent 发来 ready 帧 → 只说"正在分析、仍在处理"。
      // 2026-09-03 修的就是这里：老实现只有一条时间轴、把"约 10 秒的冷启动"写死在第 2 条，
      // 于是任何首个产出 >15s 的普通轮次（Grok 先想再连调几个工具很常见）都被谎报成冷启动。
      // 纯瞬态：走 progress 通道 → 前端收到正文即清空，不入库、不置 streamedAny，冷启动重试仍安全。
      let sawAgentOutput = false;   // agent 已有任何真实产出 → 等待结束，停提示
      // ── "容器到底有没有跑起来" —— 这两个标记跨整个重试周期累计（**必须**声明在循环外）。
      // 用途不是提示文案（那是 waitHint 的活，而且它 stop() 之后 phase 就变 done，问不出来了），
      // 而是下面 `if (!reply)` 那个岔路口的**硬判据**：
      //   · everOpened —— InvokeAgentRuntime 的响应头回来过（平台侧把请求交给容器了）；
      //   · everReady  —— agent entrypoint 的第一帧到过 = **容器里的 Python 真的跑起来过**。
      // 2026-09-16 的事故就是缺这个判据：agent 容器每次启动都在 import 阶段崩
      // （strands-agents 1.56.0 删了 bedrock-agentcore 要 import 的符号），平台把它当
      // "初始化超时"报出来，报文与真正的空闲冷启动**一模一样**，于是我们连着三次失败
      // 之后还在劝用户"请再发送一次消息" —— 而我们自己刚刚已经替他发了三次。
      let everOpened = false, everReady = false;
      const waitHint = createWaitHint({
        locale,
        emit: (text, kind) => {
          if (sawAgentOutput) return;
          // ⚠️ 这个 emit 由 wait_hint 内部的 setInterval 调用 —— 定时器回调跑在**另一个 tick**
          // 上，本函数的 try 覆盖不到它，抛出去就是 unhandled rejection、直接崩掉整个调用。
          // 12 行上面的 keepalive 定时器早就是 try 包着的（见 stopKeepalive），这里补齐一致性。
          // 写失败 = 流已断，同时把提示定时器停掉，别对着死流每 10s 空转到 Lambda 超时。
          try { stream.write(sse("progress", { text, kind })); } catch { waitHint.stop(); }
        },
      });
      const startHeartbeat = () => waitHint.start();
      const stopHeartbeat = () => waitHint.stop();
      const gotOutput = () => { sawAgentOutput = true; stopHeartbeat(); };

      // 已经推给浏览器的正文（跨重试累计；只有冷启动才会重试，而冷启动一个字都没吐）和本轮 runtime
      // 报来的错误帧。两者同时存在 = 「答到一半断了」，下面要在正文后面明说，而不是静默吞掉（待办 #30）。
      let streamedText = "";
      let midStreamErr = null;
      const callbacks = {
        onToken: (delta) => { streamedAny = true; streamedText += delta; gotOutput(); stream.write(sse("token", { delta })); },
        onSources: (sources) => {
          for (const s of sources) collectedSources.push(s);
          stream.write(sse("sources", { sources: collectedSources }));
        },
        // 待确认的写操作（创建/回复/关闭 case）→ 前端渲染确认卡
        onActions: (actions) => { streamedAny = true; gotOutput(); stream.write(sse("actions", { actions })); },
        // 快捷后续按钮（如调查完成后的 生成缓解方案/转人工）→ 前端渲染成可点按钮
        onFollowups: (followups) => stream.write(sse("followups", { followups })),
        // 调查分析过程行 → 前端收进右侧「思考过程」面板（不刷主聊天）
        onInvestigationStep: (step) => { streamedAny = true; gotOutput(); stream.write(sse("investigation_step", { step })); },
        // 思考/处理过程的一步（工具调用及入参摘要、工具返回摘要）→ 前端右侧「思考过程」面板。
        // **不置 streamedAny**：它不是答案正文，只是过程记录，冷启动重试仍安全（与 progress 同理）。
        onThinkingStep: (step) => { gotOutput(); stream.write(sse("thinking_step", { step })); },
        // 处理中进度行（工具调用等）→ 前端主聊天临时状态行。**不置 streamedAny**：这是瞬态提示、
        // 非答案内容，冷启动重试(在任何正文 token 之前)仍安全，不会造成重复输出。agent 一冒出进度
        // 就说明已热 → 停冷启动心跳，交还给 agent 自己的进度行。
        onProgress: (p) => { gotOutput(); stream.write(sse("progress", p || {})); },
        // 思考过程增量 → 前端右侧「思考过程」面板的思考段（thinking.ts::appendReasoning）。同样不置 streamedAny。
        onReasoning: (r) => { gotOutput(); stream.write(sse("reasoning", r || {})); },
        // 输出崩坏守卫（agent degeneration.py，待办 #2）：每次模型调用开头一个书签；某次调用被判成乱码时，
        // invokeAgent 已把落库用的全文退回书签处（d.text），这里让 streamedText 跟上，并让浏览器也退回去
        // （前端按同一个书签恢复正文与「思考过程」）。都不是答案内容：不置 streamedAny、不算产出。
        onCallStart: (call) => { stream.write(sse("call_start", { call })); },
        onDiscard: (d) => {
          if (typeof d?.text === "string") streamedText = d.text;
          console.warn(`[BFF] /stream agent discarded a collapsed model call — call=${d?.call} retry=${d?.retry === true} model=${model || "-"}`);
          stream.write(sse("discard", { call: d?.call, retry: d?.retry === true }));
        },
        // 本轮 token 用量 → 前端在消息末尾显示「· N tokens」
        onUsage: (u) => { usage = u; stream.write(sse("usage", { usage: u })); },
        // 答案来源标记（"builtin" = agent 的内置确定性回答，未调模型）→ 前端把署名行
        // 从「AWS Bedrock (某模型)」换成 NotiOps。**不置 streamedAny**：它不是答案内容，
        // 冷启动重试仍安全。
        onVia: (v) => { agentVia = v; stream.write(sse("via", { via: v })); },
        // runtime 流内异常帧（模型 5xx/限流等）。只记**类型**，不记原始报文
        // （docs/LOGGING_STANDARD.md）。文案由下面的 fallback 统一给，这里只保证可观测。
        onRuntimeError: (err) => {
          midStreamErr = { runtimeErrorType: err?.type || "" };
          console.error(`[BFF] /stream agent runtime error frame — type=${err?.type || "?"} model=${model || "-"} afterText=${streamedText.length > 0}`);
        },
        // ↓ 这两个只切等待期提示的阶段 + 记一个跨重试的标记，不产生任何前端事件、不置 streamedAny。
        // onOpen  = InvokeAgentRuntime 的响应头到了（平台侧不再是"拉容器"阶段）。
        // onReady = agent entrypoint 的第一帧（容器里的代码真跑起来了，比 onOpen 更硬）。
        onOpen: () => { everOpened = true; waitHint.opened(); },
        onReady: () => { everReady = true; waitHint.ready(); },
      };
      // 冷启动类错误(容器初始化超时/未就绪)才重试；真实业务错误不重试。
      const isColdStart = (e) => {
        const m = String(e?.name || "") + " " + String(e?.message || e || "");
        return /Runtime initialization time exceeded|RuntimeClientError|not ready|initialization|ServiceUnavailable|throttl/i.test(m);
      };
      // 本会话里 agent 没见过的直连轮次（深度调查 / DevOps 对话由客户自己的 DevOps Agent 直接答，
      // 没经过 agent，它的记忆里没有）—— 2026-10-21 现网实测「调查完说开个案例」拿到空白建案卡
      // 就是因为这个（待办 #33）。在重试循环**外**算一次；读不到只是少带上文，不影响这一轮。
      let directTurns;
      try {
        const { pickUnseenDirectTurns } = await import("./direct_context.mjs");
        directTurns = pickUnseenDirectTurns(await listMessagesForContext(conversationId, 20));
      } catch (e) {
        console.warn(`[BFF] /stream direct-turn context skipped — ${safeErr(e)}`);
      }
      const MAX_ATTEMPTS = 3;
      let lastErr;
      let attemptsMade = 0;   // 实际打出去的次数（下面区分"没醒" vs "起不来"要用，循环变量出不了作用域）
      startHeartbeat(); // 冷启动阻塞期间的过程提示（5s 后起，每 10s 一条；见 first token 即停）
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        attemptsMade = attempt;
        midStreamErr = null; // 只认这一次尝试的错误帧（上一次冷启动失败的那帧不该挂到这次的正文后面）
        try {
          reply = await invokeAgent(
            // allowedAccounts：可见性 RBAC 下发给 agent，防 prompt 点名账号绕过门禁
            { conversationId, prompt: text, model, generation, locale, webSearch, finopsAgent, devopsAgent, topic, accountId,
              allowedAccounts: await (async () => {
                // eff 在本函数作用域内自行计算（此前误引用 handler 作用域变量 → ReferenceError
                // 被重试循环吞掉 → 前端 "(no response)"。事故根因，勿再跨作用域引用。）
                const effLocal = await effective(sub, groups || []);
                const v = await visibleAccountSet(sub, groups || [], effLocal);
                return agentAllowedAccounts(v, GATE_DEPLOY_ACCOUNT);
              })(),
              skillId, skillVersion, directTurns },
            callbacks,
          );
          lastErr = undefined;
          break; // 成功（可能空文本，也当作完成，不重试）
        } catch (e) {
          lastErr = e;
          // 观测缺口教训：此前吞错不打日志 → "(no response)" 无迹可查。必须落 CloudWatch。
          console.error(`[BFF] /stream invokeAgent attempt ${attempt} failed — ${e?.name || ""}: ${e?.message || e}`, e?.stack || "");
          // 已经吐过内容 → 绝不重试（避免重复）；会话忙 → 不重试（上一轮可能还要跑几分钟，
          // 2 秒、4 秒后重发只会再撞两次锁）；非冷启动错误 → 不重试；到达上限 → 停。
          if (streamedAny || isBusyError(e) || !isColdStart(e) || attempt >= MAX_ATTEMPTS) break;
          // 冷启动重试：过渡提示走**瞬态 progress**（不污染答案正文，收到正文即清空），
          // 而非当作 token 写进 reply。退避后重试（心跳仍在跑，不重复起）。
          stream.write(sse("progress", {
            text: locale === "en" ? "Still starting up — retrying…" : "仍在启动中，正在重试…",
            kind: "coldstart",
          }));
          await sleep(attempt * 2000); // 2s、4s 退避，给冷启动实例完成初始化的时间
        }
      }
      stopHeartbeat(); // 循环结束（成功/失败/放弃）——务必停掉心跳，避免定时器泄漏到响应之后
      // 用户点了「停止」（POST /stop 在 turn 行上记了 stopRequested、并停掉了 runtime 会话，待办 #30）：
      // 落库的回答 = 已推给浏览器的正文 +「已停止」，与前端本地显示的一致 —— 不是「中途断了」，
      // 也不是一句失败文案。行已经被下一轮接手（turnId 不是我的）同样说明我是被停掉的（见 getTurnRow）。
      // 读不到就按没停处理。
      const turnRow = heldTurnId ? await getTurnRow(conversationId).catch(() => null) : null;
      if (turnRow && (turnRow.turnId !== heldTurnId || turnRow.stopRequested)) {
        const body = streamedText || reply || "";
        const note = stoppedNote(locale, Boolean(body));
        reply = body + note;
        try { stream.write(sse("token", { delta: note })); } catch { /* 浏览器那端多半已经断开 */ }
        lastErr = undefined;
        midStreamErr = null;
      }
      // 答到一半断了 → 正文后面补一段「断了 + 下一步」，并且落库的回答与用户看到的一致（待办 #30）：
      //   · runtime 发来错误帧、但前面已经有正文：invokeAgent 照常返回（不抛 —— 抛了调用方会重试、
      //     重复输出），错误只经 onRuntimeError 交回来。以前到这里就没了下文：2026-10-17 验证账号，
      //     模型说完「我先查一下 AWS 官方文档…」、调完工具后 300 秒零字节，会话里只剩那 76 个字；
      //   · invokeAgent 在吐过正文之后才抛（BFF 与 runtime 之间的流读到一半断了）：reply 还是空的，
      //     而浏览器早已收到那些 token —— 以前落库的只有下面那句失败文案，刷新后正文凭空消失。
      if (reply && midStreamErr) {
        const note = interruptedNote(locale, midStreamErr);
        reply += note;
        stream.write(sse("token", { delta: note }));
      } else if (!reply && lastErr && streamedText) {
        const note = interruptedNote(locale, lastErr);
        reply = streamedText + note;
        stream.write(sse("token", { delta: note }));
      }
      // 注意：**不**再往前端发 sse("error", {message: 原始报文})。
      // 一是违反日志/展示纪律（docs/LOGGING_STANDARD.md）——Bedrock 的原始报文里带
      // region / model id / 内部提示（Strands 还会追加 `└ Model id: …` 两行），不该进用户界面；
      // 二是会闪一下：前端 onError 把气泡先置成「⚠️ 原始报文」，紧接着下面的 token 又把它
      // 覆盖成友好文案，用户会看到一帧乱码似的英文错误。错误一律只走下面的 modelFailureText。
      // 排障靠 CloudWatch：上面 catch 里的 console.error 已记了 name/message/stack。
      if (!reply) {
        // 仍无产出——冷启动没醒给明确的下一步建议（区分 vs 真空响应），避免空白气泡。
        // 冷启动失败文案带"再发一次"引导：第二次请求通常已落到预热/已热实例。
        //
        // ⚠️ 但"冷启动没醒"和"容器根本起不来"在平台报文里长得**一模一样**（都是
        // `Runtime initialization time exceeded` / RuntimeClientError），isColdStart() 分不开。
        // 2026-09-16 的事故（agent 容器每次启动都在 import 阶段崩）就撞在这上面：客户看到的
        // 永远是"请再发送一次消息"，而那条建议**可证伪** —— 我们刚替他连试了 MAX_ATTEMPTS 次，
        // 每次都死在同一处。于是它把一次硬故障伪装成了一次运气不好，客户按提示重发到放弃。
        //
        // 判据用后台真实信号，不猜文案：`everReady` = agent entrypoint 的第一帧到过
        // = 容器里的代码真跑起来过。全部尝试都失败且**一次都没 ready** → 这是部署问题，
        // 得把话说成部署问题，并指向真正能看到根因的地方。
        // 为什么还要 `!everOpened`：`ready` 帧是我们自己 agent 发的，老版本 agent 不发它
        // （见 wait_hint.mjs：「旧版 runtime 不发 ready，仍有 opened 兜底」）—— 只看
        // everReady 会把一个健康的老 agent 误判成"起不来"。而 onOpen 是 client.send()
        // resolve 才触发的（agentcore.mjs:124），import 阶段崩溃时平台直接抛错、响应头根本
        // 不会回来，所以加上这一条在真故障上不丢判据，只挡掉误判。
        const neverStarted = !!lastErr && isColdStart(lastErr)
          && attemptsMade >= MAX_ATTEMPTS && !everReady && !everOpened;
        // 会话忙（待办 #30）：同一会话的上一轮还在 runtime 里跑，这一句撞上了 strands 的 Agent 锁 ——
        // 它**没进** agent。2026-10-15 验证账号：第一轮等模型 300 秒，期间用户刷新页面、两次重发同一句，
        // 两次都被说成「本轮处理失败，请再发送一次」，于是又发了一次。
        //   · 路径记成 busy：direct_context 据此不把它当成「agent 答过的一轮」；
        //   · 发一个结构化的 busy 事件，前端可以据此把这条显示成提示、而不是一次失败的回答。
        if (lastErr && isBusyError(lastErr)) {
          turnPath = "busy";
          console.warn(`[BFF] /stream conversation busy — previous turn still running (attempts=${attemptsMade})`);
          stream.write(sse("busy", { reason: "turn_in_progress" }));
        }
        if (neverStarted) {
          // 可观测性：这条与普通冷启动必须能在 CloudWatch 里分开数（它意味着"该发版了"，
          // 不是"该等一等"）。只记类型/次数，不记原始报文（docs/LOGGING_STANDARD.md）。
          console.error(`[BFF] /stream agent runtime never became ready — attempts=${attemptsMade} `
            + `errType=${lastErr?.name || "?"} opened=${everOpened} ready=${everReady}`);
        }
        reply = neverStarted
          ? (locale === "en"
              ? "⚠️ **The agent service cannot start.** All " + MAX_ATTEMPTS + " attempts stopped during container initialization — the code inside the container never ran once. This is **not** an idle cold start, so sending the message again will not help; it needs whoever deployed this system.\n\n**Next steps (for the operator):**\n1. Open the AgentCore Runtime container logs in CloudWatch Logs — log group prefix `/aws/bedrock-agentcore/runtimes/`. If the container dies while importing, the `ImportError` / `ModuleNotFoundError` is right there.\n2. Do not read the runtime's `status: READY` as a health signal — it only means the configuration and ARN are registered. All-green CloudFormation stacks mean the same thing.\n3. The usual root cause is a Python dependency of the agent broken by a new upstream release. Redeploying the agent (`scripts/deploy_agent.sh`) re-resolves the dependencies — read the logs first to confirm which version broke."
              : "⚠️ **Agent 服务起不来。** 连续 " + MAX_ATTEMPTS + " 次请求都停在容器初始化阶段，容器里的代码一次都没跑起来。这**不是**空闲后的冷启动 —— 再发一次也不会好，需要部署这套系统的人处理。\n\n**下一步（给部署/运维的人）：**\n1. 去 CloudWatch Logs 看 AgentCore Runtime 的容器日志（日志组前缀 `/aws/bedrock-agentcore/runtimes/`）。容器在 import 阶段崩溃时，`ImportError` / `ModuleNotFoundError` 就在那里。\n2. 别把 runtime 的 `status: READY` 当健康证明 —— 它只表示配置和 ARN 已注册；CloudFormation 四个栈全绿同理不代表容器活着。\n3. 常见根因是 agent 的 Python 依赖被上游的新版本打挂。重新部署 agent（`scripts/deploy_agent.sh`）会重新解析依赖 —— 先看日志确认是哪个版本坏的，再部。")
          : lastErr && isColdStart(lastErr)
            ? (locale === "en"
                ? "⏳ The service is still starting up and didn't respond in time (cold start after idle).\n\n**Next step:** send your message again — the second request usually lands on an already-warmed instance and responds immediately."
                : "⏳ 服务仍在启动中，本次未能及时响应（空闲后的冷启动）。\n\n**下一步：** 请再发送一次消息 —— 第二次请求通常会落到已预热的实例，会立即响应。")
            : lastErr
              // retried：BFF 真的替用户重发过（只有冷启动类错误会重发）才说「已自动重试」
              ? modelFailureText(locale, lastErr, { retried: attemptsMade > 1 })
              : (locale === "en" ? "(no response)" : "（无响应）");
        stream.write(sse("token", { delta: reply }));
      }
    } else {
      turnPath = "echo";
      // ── 回退：AGENT_RUNTIME_ARN 未配置时仍走 echo（Phase 0 部署兼容）──
      await sleep(300);
      reply =
        locale === "en"
          ? `Got it — you said: “${text}”. (Echo — AGENT_RUNTIME_ARN not set; deploy the agent runtime to enable the real agent.)`
          : `收到 —— 你说的是：“${text}”。（回显 —— 未配置 AGENT_RUNTIME_ARN；部署 agent runtime 后启用真 agent。）`;
      for (const ch of reply.match(/\s+|\S+/g) || [reply]) {
        stream.write(sse("token", { delta: ch }));
        await sleep(24);
      }
    }

    ts = Date.now();
    await appendMessage(conversationId, {
      role: "assistant", text: reply, ts, model,
      path: turnPath || undefined,
      investigation: directRef && (directRef.taskId || directRef.executionId)
        ? { task_id: directRef.taskId || undefined, execution_id: directRef.executionId || undefined }
        : undefined,
      sources: collectedSources.length ? collectedSources : undefined,
      usage: usage || undefined, // 持久化本轮用量，刷新后仍显示
      // 本轮针对账号(历史回复账号徽标用)。STAROps 那一轮**不落**：这一轮一个 AWS API 都没调，
      // 问题是发给客户自己的阿里云数字员工的 —— 记一个 AWS 账号在这条回复上就是跨云假信息
      // （页脚已按 via="starops" 不显示它；这里把源头也断掉，别留"界面看不见但库里有"的脏值，
      // 那种值迟早被别的视图读出来当真）。右上角那个 AWS 账号下拉同理已对 STAROps 隐藏。
      accountId: staropsDirect ? undefined : (accountId || undefined),
      // 答案来源：对话对象是客户自己的 DevOps Agent 时（普通直答**或**这一轮的直连深度调查），
      // 署名行不能写成 "AWS Bedrock (某模型)"。例外是「转人工支持」那一轮真的回落到我们的 agent
      // （escalateFallback → devopsAgent），那轮就该署我们的模型名。
      // 不落这个字段的后果：刷新页面后历史回复被错误署名成本地模型，且通用会话「对话对象」的
      // 重新上锁失去唯一依据。
      // agentVia（agent 自己报的 "builtin"）优先级最低但独立：它只在 DevOps 对话/直连调查
      // 都没走的那一轮出现（内置确定性回答，0 token，未调模型）。少了它，刷新后「你能做
      // 什么」这条历史会被署名成本地模型，把答案来源说错。
      // STAROps 那条同理，但要**另一个值**：署名行得写"阿里云 STAROps 数字员工"，而且刷新后
      // 「对话对象」要重新锁回 STAROps —— 借用 "devops-agent" 会把会话锁到错误的云上。
      via: staropsDirect ? "starops"
        : (objDevops && !escalateFallback ? "devops-agent" : (agentVia || undefined)),
      // 只在 STAROps 那一轮落：这是页脚里代替（错的）AWS 账号 ID 的那一位。
      staropsEmployee: staropsDirect && staropsEmployee ? staropsEmployee : undefined,
    }).catch((e) => console.error(`[BFF] /stream appendMessage(assistant) failed — ${safeErr(e)}`));
    // 第 4 个参数=本轮的「对话对象」，落在会话**头**上供侧栏 tag 用（消息级 `via` 只有点开
    // 会话才读得到，侧栏那次 Query 看不见）。判定与上面 `via` 同源同序，别各写一份。
    // 第 3 个参数对 STAROps 那一轮传空：同上，这一轮没碰任何 AWS 账号，会话头上不该被它
    // 改写成"这段会话属于某个成员账号"（那会连带影响成员账号可见性回收时的历史过滤）。
    // 传空只是**不改写**，老值原样留着 —— 一段会话中途切到阿里云不该丢掉之前的账号事实。
    // 会话头记**会话**账号，不记这一轮点名的账号（B-2：点名只管这一轮）。
    await touchConversation(sub, conversationId, staropsDirect ? "" : sessionAccountId,
      staropsDirect ? "starops" : (objDevops && !escalateFallback ? "devops" : "notiops"));
  } catch (e) {
    // 强制日志（见上面那段说明）：这是这类失败唯一的可观测入口。
    console.error(`[BFF] /stream turn failed after SSE started — ${e?.name || ""}: ${e?.message || e}`, e?.stack || "");
    // 还没给过任何答案 → 补一句友好文案（走 token 帧）。**不发** sse("error", 原始报文)：
    // 与下面 :1490 那段同一条纪律 —— 原始报文里带 region / model id / 内部提示。
    if (!reply) {
      reply = modelFailureText(locale, e);
      try { stream.write(sse("token", { delta: reply })); } catch { /* 流已断，无处可写 */ }
    }
  } finally {
    // 成功、失败、中途抛错 —— 这三步都必须执行。少了 done 帧前端就一直转圈。
    stopKeepalive(); // 务必在 end() 前停，否则定时器会写进已关闭的流
    try {
      stream.write(sse("done", { message_id: `m-${ts}` }));
      stream.end();
    } catch (e) {
      console.error(`[BFF] /stream finalize failed — ${safeErr(e)}`);
    }
    // 这一轮结束（答完 / 失败 / 被停）→ 放掉 turn 那一行（待办 #30 第 ③ 档）。在落库之后：前端轮询
    // 看到「上一轮结束了」时，它的回答已经拉得到。只删自己那一行（条件写），放不掉就等它过期。
    if (heldTurnId) {
      await releaseTurn(conversationId, heldTurnId).catch((e) => console.warn(`[BFF] /stream releaseTurn failed — ${safeErr(e)}`));
    }
  }
}
