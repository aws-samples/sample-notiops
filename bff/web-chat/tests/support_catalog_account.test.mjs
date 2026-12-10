/**
 * 建案卡的服务目录按**目标账号**取凭证 + 账号可见性门禁认得部署账号（2026-11-05）—— 行为测试。
 *
 * 两个现网问题（698 复现，客户同时报）：
 *
 *   ① `/support/services` 固定用部署账号的 `_localClient`。Support API 的支持计划闸门按
 *      **调用方**账号判：部署账号没有计划、目标账号是 Enterprise 时，目录必然
 *      SubscriptionRequiredException，前端把整张建案卡换成「该账号暂不可用」。
 *   ② `index.mjs` 的集中可见性门禁调 `isAccountVisible` 时没传部署账号。被限制只看部分
 *      成员账号的用户，请求里一显式带部署账号号（建案卡账号下拉的默认值）就 403
 *      account_forbidden —— 「从系统所在账号无法创建 case」。
 *
 * 真调函数（猴补 STS / DDB / Support 的 send），不做源码文本断言 —— ② 的接线另有一条
 * 源码断言，因为门禁在 Lambda handler 里，单测起不了整个 handler。
 */
process.env.DEPLOY_ACCOUNT_ID = "111122223333";
process.env.AWS_REGION = process.env.AWS_REGION || "us-east-1";

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}`); }
}

const SYS = "111122223333";
const MEM = "444455556666";
const ROLE = `arn:aws:iam::${MEM}:role/notiops-cross-account-role-${SYS}`;

const stsLib = await import("@aws-sdk/client-sts");
const ddbLib = await import("@aws-sdk/lib-dynamodb");
const supportLib = await import("@aws-sdk/client-support");
const origSts = stsLib.STSClient.prototype.send;
const origDdb = ddbLib.DynamoDBDocumentClient.prototype.send;
const origSupport = supportLib.SupportClient.prototype.send;

stsLib.STSClient.prototype.send = async function (cmd) {
  const n = cmd.constructor?.name || "";
  if (n === "GetCallerIdentityCommand") return { Account: SYS };
  if (cmd.input.RoleArn === ROLE) {
    return { Credentials: { AccessKeyId: "MEMBER_AK", SecretAccessKey: "SK", SessionToken: "ST" } };
  }
  throw Object.assign(new Error("denied"), { name: "AccessDenied" });
};
let registry = { [`account#${MEM}`]: { enabled: true, role_arn: ROLE } };
ddbLib.DynamoDBDocumentClient.prototype.send = async function (cmd) {
  const n = cmd.constructor?.name || "";
  if (n === "GetCommand") {
    const item = registry[String(cmd.input.Key?.PK || "")];
    return item ? { Item: item } : {};
  }
  return {};
};
/** 部署账号（本地凭证）没有支持计划；成员账号（AssumeRole 出来的临时凭证）有。 */
const calls = [];
supportLib.SupportClient.prototype.send = async function () {
  // ⚠️ 部署账号的 client 没有显式凭证，`config.credentials()` 会走默认凭证链：本机有凭证能取到，
  //    CI（无凭证）里抛 CredentialsProviderError。取不到就当部署账号，别让桩本身依赖环境。
  let creds = null;
  try {
    creds = typeof this.config.credentials === "function"
      ? await this.config.credentials() : this.config.credentials;
  } catch { creds = null; }
  const who = creds && creds.accessKeyId === "MEMBER_AK" ? "member" : "deploy";
  calls.push(who);
  if (who === "deploy") {
    throw Object.assign(new Error("Premium Support Subscription is required"),
      { name: "SubscriptionRequiredException" });
  }
  return { services: [{ code: "svc", name: "Svc", categories: [{ code: "general-guidance", name: "G" }] }] };
};

const support = await import("../support.mjs");
const vis = await import("../account_visibility.mjs");

try {
  /* ── ① 服务目录按账号取凭证 ── */
  {
    const r = await support.describeServices("en", MEM);
    ok("★★★ 目标是成员账号 → 用成员账号凭证拉目录（部署账号没有计划也不影响）",
      r.ok === true && r.services?.[0]?.code === "svc" && calls.at(-1) === "member");
  }
  {
    const r = await support.describeServices("en", "");
    ok("不带账号 = 部署账号（本地凭证），计划不足照实报 support_plan_required",
      r.ok === false && r.code === "support_plan_required" && calls.at(-1) === "deploy");
  }
  {
    const r = await support.describeServices("en", SYS);
    ok("显式传部署账号号 = 部署账号（不去 AssumeRole 自己）",
      r.code === "support_plan_required" && calls.at(-1) === "deploy");
  }
  {
    const n = calls.length;
    const r = await support.describeServices("en", MEM);
    ok("缓存按「账号 + 语言」分：成员账号的成功结果命中缓存，不会被部署账号的失败污染",
      r.ok === true && r.cached === true && calls.length === n);
  }
  {
    registry = {};
    const n = calls.length;
    const r = await support.describeServices("zh", "999999999999");
    ok("拿不到跨账号凭证 → cross_account_unavailable，**绝不**回落到部署账号",
      r.ok === false && r.code === "cross_account_unavailable" && calls.length === n);
  }

  /* ── ② 可见性：部署账号恒可见 ── */
  {
    // 用户被限制只看 MEM（模拟一条 acctvis 记录）。
    ddbLib.DynamoDBDocumentClient.prototype.send = async function (cmd) {
      const n = cmd.constructor?.name || "";
      if (n === "GetCommand" && String(cmd.input.Key?.PK || "").startsWith("acctvis#user#")) {
        return { Item: { accounts: [MEM] } };
      }
      return {};
    };
    const eff = { grants: ["action:cases:*"], denies: [] };
    ok("★★ 受限用户 + 传了部署账号号 → 部署账号可见",
      await vis.isAccountVisible(SYS, "sub-1", [], eff, SYS) === true);
    ok("受限用户看不到别的成员账号（限制照旧生效）",
      await vis.isAccountVisible("999999999999", "sub-1", [], eff, SYS) === false);
    ok("反例：不传部署账号号时部署账号被挡 —— 这正是门禁原来的 bug",
      await vis.isAccountVisible(SYS, "sub-1", [], eff) === false);
  }
  {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(join(here, "..", "index.mjs"), "utf8");
    const calls2 = src.match(/isAccountVisible\([^)]*\)/g) || [];
    ok("index.mjs 门禁里每一处 isAccountVisible 都传了部署账号（GATE_DEPLOY_ACCOUNT）",
      calls2.length >= 2 && calls2.every((c) => c.includes("GATE_DEPLOY_ACCOUNT")));
    ok("GATE_DEPLOY_ACCOUNT 取自 DEPLOY_ACCOUNT_ID（CDK 恒注入）",
      /const GATE_DEPLOY_ACCOUNT = String\(process\.env\.DEPLOY_ACCOUNT_ID/.test(src));
    ok("/support/services 把 ?account= 交给 describeServices",
      /describeServices\(lang, acct\)/.test(src));
  }
} finally {
  stsLib.STSClient.prototype.send = origSts;
  ddbLib.DynamoDBDocumentClient.prototype.send = origDdb;
  supportLib.SupportClient.prototype.send = origSupport;
}

console.log(`\nPASSED: ${pass} ok, ${fail} failed`);
process.exit(fail ? 1 : 0);
