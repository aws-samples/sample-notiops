/**
 * 成员账号管理（2026-11-05 多账号审查 C-9 / C-5）—— 行为测试，SDK 原型打桩，不碰 AWS。
 *
 * C-5：Admin「② 判读前置」原来查部署账号巡检 space 上的 association，而判读只派进成员**自己的**
 *      巡检 space（da#.inspect_agent_space_id）。StackSet 接入的成员永远「未关联 · 会降级」。
 *
 * C-9：org 模式下线手动接入的账号。
 *
 * 原 bug：org 模式下一律先 DeleteStackInstances，只认 `StackInstanceNotFoundException` 才走「只清登记」，
 * 而那个名字只有非 org 分支自己造。手动接入（尤其组织外）的账号要么下线失败、什么都没清，
 * 要么进 OFFBOARDING，成员里的栈（计费的 agent space）留着却不说。
 */
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-1";
process.env.MEMBER_ONBOARDING_STACKSET_NAME = "notiops-member-onboarding";   // org 模式
process.env.DEPLOY_ACCOUNT_ID = "123456789012";

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}`); }
}

const { CloudFormationClient } = await import("@aws-sdk/client-cloudformation");
const { DynamoDBDocumentClient } = await import("@aws-sdk/lib-dynamodb");
const { OrganizationsClient } = await import("@aws-sdk/client-organizations");

let row = null;
const deleted = [], updates = [], cfCalls = [];
DynamoDBDocumentClient.prototype.send = async function (cmd) {
  const n = cmd.constructor.name;
  if (n === "GetCommand") return { Item: row || undefined };
  if (n === "DeleteCommand") { deleted.push(cmd.input.Key.PK); return {}; }
  if (n === "UpdateCommand") { updates.push(cmd.input); return {}; }
  return {};
};
CloudFormationClient.prototype.send = async function (cmd) {
  const n = cmd.constructor.name;
  cfCalls.push(n);
  if (n === "ListStackInstancesCommand") return { Summaries: [{ Region: "ap-northeast-1" }] };
  if (n === "DeleteStackInstancesCommand") return { OperationId: "op-123" };
  throw new Error(`unexpected CFN ${n}`);
};
OrganizationsClient.prototype.send = async function (cmd) {
  if (cmd.constructor.name === "ListRootsCommand") return { Roots: [{ Id: "r-abcd" }] };
  return {};
};

const { offboardAccount } = await import("../member_accounts.mjs");
const reset = () => { deleted.length = 0; updates.length = 0; cfCalls.length = 0; };

// ── 手动接入（没有一键接入的 operation id）→ 不碰 StackSet，只清登记，并说清栈还在 ──
reset();
row = { account_id: "444455556666", enabled: true, onboard_source: "manual" };
let r = await offboardAccount("444455556666");
ok("★★★ 手动接入：一次 DeleteStackInstances 都不调", !cfCalls.includes("DeleteStackInstancesCommand"));
ok("★★★ 手动接入：直接 REMOVED + stackRetained + 要客户自己删的栈名",
  r.status === "REMOVED" && r.stackRetained === true && r.stackName === "notiops-devops-agent-444455556666");
ok("清掉 da# 与 account# 两行", deleted.includes("da#444455556666") && deleted.includes("account#444455556666"));

// ── 一键接入过、后来又手动回填（onboard_source 被改成 manual，但 op id 还在）→ 仍按 StackSet 回收 ──
reset();
row = { account_id: "222222222222", enabled: true, onboard_source: "manual", org_onboard_operation_id: "op-old" };
r = await offboardAccount("222222222222");
ok("★★ 一键接入 + 手动回填过：照样 DeleteStackInstances", cfCalls.includes("DeleteStackInstancesCommand"));
ok("进 OFFBOARDING（等 operation），不立刻删 account# 行",
  r.status === "OFFBOARDING" && !deleted.includes("account#222222222222"));

// ── 一键接入（StackSet）→ 原来的路 ──
reset();
row = { account_id: "111122223333", enabled: true, onboard_source: "stackset", org_onboard_operation_id: "op-1" };
r = await offboardAccount("111122223333");
ok("一键接入：DeleteStackInstances（onboarding + DA 两个 StackSet）",
  cfCalls.filter((n) => n === "DeleteStackInstancesCommand").length === 2 && r.status === "OFFBOARDING");

// ── 读不到登记行（老数据）→ 保守地按原来的路走 ──
reset();
row = null;
r = await offboardAccount("333333333333");
ok("没有登记行：按原来的路尝试 StackSet（不擅自判成手动）", cfCalls.includes("DeleteStackInstancesCommand"));

// ── C-5：② 判读前置看成员自己的巡检 space，不看部署账号的 ──
const { DevOpsAgentClient } = await import("@aws-sdk/client-devops-agent");
const { STSClient } = await import("@aws-sdk/client-sts");
STSClient.prototype.send = async () => ({ Account: "123456789012" });
let daCalls = 0;
DevOpsAgentClient.prototype.send = async () => { daCalls++; return { associations: [] }; };
let rows = {};
DynamoDBDocumentClient.prototype.send = async function (cmd) {
  if (cmd.constructor.name === "GetCommand") return { Item: rows[cmd.input.Key.PK] };
  return {};
};
const { inspectionCrossAccountStatus } = await import("../member_accounts.mjs");

rows = { "da#444455556666": { onboarding_status: "active", agent_space_id: "s-rca", inspect_agent_space_id: "db735484" },
         "account#444455556666": { role_arn: "arn:aws:iam::444455556666:role/notiops-cross-account-role-123456789012" } };
daCalls = 0;
let st = await inspectionCrossAccountStatus("444455556666");
ok("★★ 成员有自己的巡检 space → ② 到位（own-space），不再报「未关联 · 会降级」",
  st.monitorAssociation.linked === true && st.monitorAssociation.status === "own-space"
  && st.monitorAssociation.ownSpaceId === "db735484");
ok("不去查部署账号巡检 space 上的 association", daCalls === 0);

rows = { "da#222222222222": { onboarding_status: "active", agent_space_id: "s-rca" } };
st = await inspectionCrossAccountStatus("222222222222");
ok("★ da# 在但没有巡检 space → no-own-space（判读对它跑不了，要更新成员栈）",
  st.monitorAssociation.linked === false && st.monitorAssociation.status === "no-own-space");

console.log(`\nPASSED: ${pass} ok, ${fail} failed`);
process.exit(fail ? 1 : 0);
