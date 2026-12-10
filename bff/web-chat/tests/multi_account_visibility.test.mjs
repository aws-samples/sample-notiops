/**
 * 多账号交叉审查第 2 / 4 批（2026-11-05）—— 行为测试，真调函数，猴补 SDK 的 send。
 *
 *   A-4  可见集合交给数据层前并上部署账号（`withDeploymentAccount`）
 *   A-5  受限用户不给 Health org 视图
 *   N-1  Health org 视图标出事件属于哪个账号，描述走 *ForOrganization
 *   A-1  Health 事件详情按事件所属账号取（成员凭证 / org 接口）
 *   C-3  停用的成员账号 resolveTarget 拒绝；skill 发布目标按可见性 / 启用过滤
 */
process.env.DEPLOY_ACCOUNT_ID = "111122223333";
process.env.AWS_REGION = process.env.AWS_REGION || "us-east-1";
process.env.ORGANIZATION_ID = "o-test";
process.env.DEVOPS_AGENT_SPACE_ID = "self-space";

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}`); }
}

const SYS = "111122223333", MEM = "444455556666", OTHER = "777777777777";
const ROLE = `arn:aws:iam::${MEM}:role/notiops-cross-account-role-${SYS}`;
const TRIG = `arn:aws:iam::${OTHER}:role/notiops-agent-trigger-${OTHER}-m${SYS}`;

const stsLib = await import("@aws-sdk/client-sts");
const ddbLib = await import("@aws-sdk/lib-dynamodb");
const healthLib = await import("@aws-sdk/client-health");
const orig = {
  sts: stsLib.STSClient.prototype.send,
  ddb: ddbLib.DynamoDBDocumentClient.prototype.send,
  health: healthLib.HealthClient.prototype.send,
};

let rows = {};
stsLib.STSClient.prototype.send = async function (cmd) {
  const n = cmd.constructor?.name || "";
  if (n === "GetCallerIdentityCommand") return { Account: SYS };
  return { Credentials: { AccessKeyId: `AK-${cmd.input.RoleArn.split(":")[4]}`, SecretAccessKey: "S", SessionToken: "T" } };
};
ddbLib.DynamoDBDocumentClient.prototype.send = async function (cmd) {
  const n = cmd.constructor?.name || "";
  if (n === "GetCommand") {
    const it = rows[String(cmd.input.Key?.PK || "")];
    return it ? { Item: it } : {};
  }
  if (n === "QueryCommand") {
    const pk = cmd.input.ExpressionAttributeValues?.[":p"];
    return { Items: Object.values(rows).filter((r) => r.GSI1PK === pk) };
  }
  return {};
};
const healthCalls = [];
healthLib.HealthClient.prototype.send = async function (cmd) {
  const n = cmd.constructor?.name || "";
  // ⚠️ 部署账号那个 client 没有显式凭证，`config.credentials()` 会去走默认凭证链 —— 本机有 AWS 凭证时
  //    能取到，CI（无凭证）里会抛 CredentialsProviderError。取不到就当部署账号，别让桩本身依赖环境。
  let creds = null;
  try {
    creds = typeof this.config.credentials === "function" ? await this.config.credentials() : this.config.credentials;
  } catch { creds = null; }
  const who = creds?.accessKeyId === `AK-${MEM}` ? "member" : "deploy";
  healthCalls.push({ n, who, input: cmd.input });
  if (n === "DescribeEventsForOrganizationCommand") {
    return { events: [{ arn: "arn:ev:1", service: "EC2", eventTypeCategory: "issue", eventScopeCode: "ACCOUNT_SPECIFIC",
                        statusCode: "open", lastUpdatedTime: new Date() }] };
  }
  if (n === "DescribeAffectedAccountsForOrganizationCommand") return { affectedAccounts: [MEM] };
  if (n === "DescribeEventDetailsForOrganizationCommand") {
    return { successfulSet: [{ awsAccountId: MEM, event: { arn: "arn:ev:1", service: "EC2" },
                               eventDescription: { latestDescription: "org-desc" } }] };
  }
  if (n === "DescribeEventsCommand") {
    return { events: [{ arn: `arn:ev:${who}`, service: "RDS", eventTypeCategory: "issue", eventScopeCode: "ACCOUNT_SPECIFIC",
                        statusCode: "open", lastUpdatedTime: new Date() }] };
  }
  if (n === "DescribeEventDetailsCommand") {
    return { successfulSet: [{ event: { arn: cmd.input.eventArns[0] }, eventDescription: { latestDescription: `${who}-desc` } }] };
  }
  return { entities: [] };
};

const vis = await import("../account_visibility.mjs");
const insp = await import("../inspection.mjs");
const health = await import("../health.mjs");
const skills = await import("../devops_agent_skills.mjs");

try {
  /* ── A-4 ── */
  {
    const v = vis.withDeploymentAccount(new Set([MEM]), SYS);
    const scope = [{ SK: `${SYS}#rds#db-1`, account_id: SYS }, { SK: `${MEM}#rds#db-2`, account_id: MEM },
                   { SK: `${OTHER}#rds#db-3`, account_id: OTHER }];
    const kept = insp.filterScopeRows(scope, { visible: v }).map((r) => r.account_id);
    ok("★★ A-4：受限到 [成员] 的用户，排除清单里部署账号的行还在", kept.includes(SYS) && kept.includes(MEM));
    ok("A-4：不可见成员的行照样滤掉", !kept.includes(OTHER));
    const raw = insp.filterScopeRows(scope, { visible: new Set([MEM]) }).map((r) => r.account_id);
    ok("反例：不并部署账号时它被滤掉（原 bug）", !raw.includes(SYS));
  }
  {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "alarms.mjs"), "utf8");
    ok("A-4：告警汇总的可见性过滤认 isDeployment（部署账号行已补成真实 id）",
      /r\.isDeployment \|\| !r\.accountId/.test(src));
  }

  /* ── A-5 / N-1：Health 看板 ── */
  {
    healthCalls.length = 0;
    const d = await health.getHealthDashboard("", { orgViewAllowed: true });
    const ev = d.accountIssues.items[0];
    ok("★★ N-1：org 视图的事件标出受影响账号", d.scope === "organization" && ev?.account === MEM
      && JSON.stringify(ev.accounts) === JSON.stringify([MEM]));
    ok("N-1：org 视图的描述走 DescribeEventDetailsForOrganization + awsAccountId",
      ev?.description === "org-desc"
      && healthCalls.some((c) => c.n === "DescribeEventDetailsForOrganizationCommand"
        && c.input.organizationEventDetailFilters?.[0]?.awsAccountId === MEM));
  }
  {
    healthCalls.length = 0;
    const d = await health.getHealthDashboard("", { orgViewAllowed: false });
    ok("★★ A-5：受限用户不走 org 视图，看到的是部署账号自己的事件",
      d.scope === "deployment-account"
      && !healthCalls.some((c) => c.n === "DescribeEventsForOrganizationCommand"));
  }

  /* ── A-1：事件详情按账号 ── */
  {
    rows = { [`account#${MEM}`]: { enabled: true, role_arn: ROLE } };
    healthCalls.length = 0;
    const d = await health.getHealthEventDetail("arn:ev:x", MEM, { deploymentAccountId: SYS });
    ok("★★★ A-1：成员账号的事件详情用成员凭证取",
      d.available && d.description === "member-desc"
      && healthCalls.every((c) => c.who === "member"));
  }
  {
    rows = {};
    healthCalls.length = 0;
    const d = await health.getHealthEventDetail("arn:ev:1", MEM, { deploymentAccountId: SYS });
    ok("A-1：成员没接入（拿不到凭证）但在组织里 → *ForOrganization + awsAccountId",
      d.available && d.description === "org-desc"
      && healthCalls.some((c) => c.n === "DescribeEventDetailsForOrganizationCommand"));
    const ent = healthCalls.find((c) => c.n === "DescribeAffectedEntitiesForOrganizationCommand");
    ok("A-1：受影响实体用非弃用的 organizationEntityAccountFilters（不是 @deprecated 的 organizationEntityFilters）",
      ent && ent.input.organizationEntityAccountFilters?.[0]?.awsAccountId === MEM
      && ent.input.organizationEntityFilters === undefined);
  }
  {
    healthCalls.length = 0;
    const d = await health.getHealthEventDetail("arn:ev:x", SYS, { deploymentAccountId: SYS });
    ok("A-1：部署账号 / 不带账号 → 部署账号凭证（与改动前相同）",
      d.description === "deploy-desc" && healthCalls.every((c) => c.who === "deploy"));
  }

  /* ── C-3 / A-6：resolveTarget 与发布目标 ── */
  {
    rows = { [`da#${OTHER}`]: { trigger_role_arn: TRIG, agent_space_id: "sp-o", onboarding_status: "active",
                                enabled: false, account_id: OTHER, GSI1PK: "da#accounts" } };
    let code = "";
    // userError 的约定：机器可读原因放 message（code 恒为 bad_request），与
    // deepInvestigationAvailability 读 e.message 判 definitive 一致。
    try { await skills.resolveTarget(OTHER); } catch (e) { code = e?.message; }
    ok("★★ C-3：停用的成员账号 resolveTarget 拒绝（account_disabled）", code === "account_disabled");
    const t = await skills.resolveTarget(OTHER, { allowDisabled: true });
    ok("C-3：管理员流程显式 allowDisabled 才放行", t.accountId === OTHER);
    rows[`da#${OTHER}`].enabled = undefined;
    const legacy = await skills.resolveTarget(OTHER);
    ok("C-3：老的 da# 行没有 enabled 字段 → 按启用处理（不误伤存量）", legacy.accountId === OTHER);
  }
  {
    rows = {
      [`da#${MEM}`]: { agent_space_id: "sp-m", onboarding_status: "active", enabled: true, account_id: MEM, GSI1PK: "da#accounts" },
      [`da#${OTHER}`]: { agent_space_id: "sp-o", onboarding_status: "active", enabled: true, account_id: OTHER, GSI1PK: "da#accounts" },
    };
    const all = (await skills.listDevopsAgentTargets()).map((t) => t.account_id);
    const lim = (await skills.listDevopsAgentTargets({ visible: new Set([SYS, MEM]) })).map((t) => t.account_id);
    ok("A-6：不传 visible（admin）列出全部成员", all.includes(MEM) && all.includes(OTHER));
    ok("★ A-6：受限用户只列可见账号", lim.includes(MEM) && !lim.includes(OTHER));
    rows[`da#${MEM}`].enabled = false;
    const dis = (await skills.listDevopsAgentTargets()).map((t) => t.account_id);
    ok("C-3：停用的成员不进发布下拉", !dis.includes(MEM));
  }
  {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "index.mjs"), "utf8");
    ok("A-6：门禁候选包含 ?account_id=（skill 撤下）", /q && q\.account_id,/.test(src));
    ok("A-5：CUR 四个端点对受限用户返回 visibility_restricted",
      /path\.includes\("\/cur-dash\/"\)[\s\S]{0,80}visibleWithDeploy\(\)\) !== "\*"/.test(src));
    ok("A-5：收件箱按可见集合过滤", /listNotifications\(\);\s*if \(vis !== "\*"/.test(src));
  }
} finally {
  stsLib.STSClient.prototype.send = orig.sts;
  ddbLib.DynamoDBDocumentClient.prototype.send = orig.ddb;
  healthLib.HealthClient.prototype.send = orig.health;
}

console.log(`\nPASSED: ${pass} ok, ${fail} failed`);
process.exit(fail ? 1 : 0);
