/**
 * FinOps 看板选中成员账号时的成本口径（2026-11-05 多账号审查 C-1）—— 行为测试，SDK 原型打桩，不碰 AWS。
 *
 * 原 bug：
 *   · 跨 Payer 手动接入的成员（在另一个组织里）：payer 的 CE + LINKED_ACCOUNT=<成员> → $0；
 *     预算 / 节省 / 异常 / 覆盖率显示部署侧组织的数，挂在成员名下；
 *   · StackSets 委派管理员部署：去 assume 一个没有模板建的 `DevOpsAgentRole-*`，失败被吞掉，
 *     静默退回工具账号自己的 CE；
 *   · MoM 涨跌（GetCostAndUsageComparisons）不按账号过滤。
 */
process.env.AWS_REGION = process.env.AWS_REGION || "us-east-1";
process.env.DEPLOY_ACCOUNT_ID = "111122223333";
process.env.LOCKED_ACCOUNT_ID = "";

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}`); }
}

const DEPLOY = "111122223333", IN_ORG = "222222222222", OUT = "444455556666", PAYER = "999999999999";

const { OrganizationsClient } = await import("@aws-sdk/client-organizations");
const { DynamoDBDocumentClient } = await import("@aws-sdk/lib-dynamodb");
const { STSClient } = await import("@aws-sdk/client-sts");
const { CostExplorerClient } = await import("@aws-sdk/client-cost-explorer");

STSClient.prototype.send = async function (cmd) {
  const n = cmd.constructor.name;
  if (n === "GetCallerIdentityCommand") return { Account: DEPLOY };
  if (n === "AssumeRoleCommand") {
    return { Credentials: { AccessKeyId: `AK-${cmd.input.RoleArn.split(":")[4]}`, SecretAccessKey: "SK", SessionToken: "ST",
      Expiration: new Date(Date.now() + 3600e3) } };
  }
  throw new Error(`unexpected STS ${n}`);
};
let registry = {};
DynamoDBDocumentClient.prototype.send = async function (cmd) {
  if (cmd.constructor.name === "GetCommand") return { Item: registry[cmd.input.Key.PK] };
  throw new Error(`unexpected DDB ${cmd.constructor.name}`);
};
let master = DEPLOY;
let orgPages = [{ Accounts: [{ Id: DEPLOY }, { Id: IN_ORG }] }];
let orgErr = null;
let listCalls = 0;
OrganizationsClient.prototype.send = async function (cmd) {
  const n = cmd.constructor.name;
  if (n === "DescribeOrganizationCommand") return { Organization: { MasterAccountId: master } };
  if (n === "ListAccountsCommand") {
    listCalls++;
    if (orgErr) throw orgErr;
    const i = cmd.input.NextToken ? Number(cmd.input.NextToken) : 0;
    return { ...orgPages[i], NextToken: i + 1 < orgPages.length ? String(i + 1) : undefined };
  }
  throw new Error(`unexpected ORG ${n}`);
};

const acc = await import("../devops_agent_accounts.mjs");
const { costScopeFor } = await import("../cost_scope.mjs");

// ── accountInDeploymentOrg ──
orgPages = [{ Accounts: [{ Id: DEPLOY }] }, { Accounts: [{ Id: IN_ORG }] }];
acc._resetOrgIdsCache();
ok("组织内账号（第二页）→ true（翻页）", (await acc.accountInDeploymentOrg(IN_ORG)) === true);
ok("组织外账号 → false", (await acc.accountInDeploymentOrg(OUT)) === false);
ok("10 分钟内不重复 ListAccounts", listCalls === 2);
acc._resetOrgIdsCache();
orgErr = Object.assign(new Error("x"), { name: "AccessDeniedException" });
ok("部署账号不是管理账号（没权限）→ null（调用方保持原来的行为）", (await acc.accountInDeploymentOrg(OUT)) === null);
acc._resetOrgIdsCache();
orgErr = Object.assign(new Error("x"), { name: "AWSOrganizationsNotInUseException" });
ok("部署账号不在任何组织里 → false", (await acc.accountInDeploymentOrg(OUT)) === false);
orgErr = null;
orgPages = [{ Accounts: [{ Id: DEPLOY }, { Id: IN_ORG }] }];
acc._resetOrgIdsCache();

// ── costScopeFor ──
const fakeCreds = { accessKeyId: "AK-member" };
const deps = (inOrg, creds = async () => fakeCreds) => ({ inOrg: async () => inOrg, credsFor: creds, selfAccountId: async () => DEPLOY });
let s = await costScopeFor("", deps(false));
ok("没选账号 → payer 视角", s.source === "payer" && !s.credentials);
s = await costScopeFor(DEPLOY, deps(false));
ok("选的是部署账号自己 → payer 视角", s.source === "payer" && !s.credentials);
s = await costScopeFor(IN_ORG, deps(true));
ok("组织内成员 → payer 视角 + 账号过滤（原来的路）", s.source === "payer" && !s.credentials);
s = await costScopeFor(OUT, deps(null));
ok("判断不了 → 原来的路", s.source === "payer" && !s.memberUnreachable);
s = await costScopeFor(OUT, deps(false));
ok("★★★ 组织外成员 → 用它自己的凭证", s.source === "member" && s.credentials === fakeCreds);
s = await costScopeFor(OUT, deps(false, async () => { throw Object.assign(new Error("disabled"), { code: "cross_account_unavailable" }); }));
ok("★ 组织外成员拿不到凭证 → 照实标 memberUnreachable（不端出一个 0 当真）", s.source === "payer" && s.memberUnreachable === true);
registry = { [`account#${OUT}`]: { enabled: true, role_arn: `arn:aws:iam::${OUT}:role/notiops-cross-account-role-${DEPLOY}` } };
s = await costScopeFor(OUT);
ok("真实依赖：组织外 + 注册表有角色 → 成员凭证", s.source === "member" && !!s.credentials);

// ── findPayerAccount：注册表里 payer 的角色优先 ──
master = PAYER;
registry = { [`account#${PAYER}`]: { enabled: true, role_arn: `arn:aws:iam::${PAYER}:role/notiops-cross-account-role-${DEPLOY}` } };
let p = await acc.findPayerAccount();
ok("★★ 委派管理员部署：payer 用注册表里模板真建了的角色",
  p && p.roleArn === `arn:aws:iam::${PAYER}:role/notiops-cross-account-role-${DEPLOY}` && p.source === "registry");
registry = { [`account#${PAYER}`]: { enabled: false, role_arn: "arn:aws:iam::999999999999:role/x" } };
p = await acc.findPayerAccount();
ok("payer 那一行停用了 → 退回约定名（与改动前相同）",
  p && p.roleArn === `arn:aws:iam::${PAYER}:role/DevOpsAgentRole-AgentSpace-notiOps-${DEPLOY}` && p.source === "organizations");
registry = {};
master = DEPLOY;
ok("部署账号就是管理账号 → null（本账号 CE）", (await acc.findPayerAccount()) === null);

// ── cost_explorer：成员凭证 + LINKED_ACCOUNT（含 MoM）──
const sent = [];
CostExplorerClient.prototype.send = async function (cmd) {
  const c = typeof this.config.credentials === "function" ? await this.config.credentials() : this.config.credentials;
  sent.push({ name: cmd.constructor.name, input: cmd.input, ak: c?.accessKeyId || "" });
  return { CostAndUsageComparisons: [], ResultsByTime: [], Tags: [] };
};
const ce = await import("../cost_explorer.mjs");
ce.setAccountScope(OUT, { credentials: { accessKeyId: "AK-member", secretAccessKey: "SK" } });
await ce.getTopMovers().catch(() => {});
const mv = sent.find((x) => x.name === "GetCostAndUsageComparisonsCommand");
ok("★★ 成员凭证的 CE client 被用上", mv && mv.ak === "AK-member");
ok("★ MoM 涨跌也按 LINKED_ACCOUNT 过滤", mv && mv.input.Filter?.Dimensions?.Key === "LINKED_ACCOUNT"
  && mv.input.Filter.Dimensions.Values[0] === OUT);
ok("数据来源账号报成员自己", ce.currentPayerAccountId() === OUT);
ce.setAccountScope("", {});
ok("清掉范围后不再沿用成员 client", ce.currentPayerAccountId() !== OUT);

// ── finops 看板：orgOnlySections 跟着口径走 ──
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const HERE = dirname(fileURLToPath(import.meta.url));
const FIN = readFileSync(join(HERE, "..", "finops.mjs"), "utf8");
ok("看板 / 标签键 / 标签值 / 按标签查成本四个入口都走 _applyScope",
  (FIN.match(/await _applyScope\(accountId\)/g) || []).length === 4 && !/^\s*setAccountScope\(accountId \|\| ""\);/m.test(FIN));
ok("成员口径时只有 DevOps Agent 费用是部署侧口径",
  /scope\.source === "member"\s*\?\s*\["devOpsAgentCost"\]/.test(FIN));
ok("预算 / COH 用成员凭证", /getBudgetAlerts\(own\)/.test(FIN) && /getPotentialSavings\(own\.credentials \?/.test(FIN));

console.log(`\nPASSED: ${pass} ok, ${fail} failed`);
process.exit(fail ? 1 : 0);
