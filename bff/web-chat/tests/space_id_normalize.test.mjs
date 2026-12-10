/**
 * 手动接入：Agent Space 输入归一（member_accounts.mjs::normalizeSpaceId，2026-12-01）。
 *
 * 实测事故：CFN Outputs 里 AgentSpaceArn 排在 AgentSpaceId 上面，客户把 ARN 贴进「Agent Space ID」、
 * 把排障 space 的 UUID 贴进「巡检 Agent Space ID」。「两个 space 不能相同」那道检查逐字比较，
 * ARN 和 UUID 比不出相同 —— 存进去就是排障调查全被当成巡检。归一之后这道检查才生效。
 */
process.env.AWS_REGION = process.env.AWS_REGION || "us-east-1";
let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}`); }
}
const { normalizeSpaceId, manualPayloadSave } = await import("../member_accounts.mjs");
const ACCT = "444455556666";
const UUID = "a1b2c3d4-5678-4abc-9def-0123456789ab";

ok("UUID 原样", normalizeSpaceId(UUID, ACCT, "agent_space_id") === UUID);
ok("ARN 截成 UUID", normalizeSpaceId(`arn:aws:aidevops:ap-northeast-1:${ACCT}:agentspace/${UUID}`, ACCT, "agent_space_id") === UUID);
ok("空 → 空", normalizeSpaceId("  ", ACCT, "agent_space_id") === "");
let threw = "";
try { normalizeSpaceId(`arn:aws:aidevops:ap-northeast-1:111122223333:agentspace/${UUID}`, ACCT, "agent_space_id"); }
catch (e) { threw = e.message; }
ok("别的账号的 ARN 拒绝", threw.includes("belongs to account 111122223333"));
threw = "";
try { normalizeSpaceId("notiops-devops-space", ACCT, "inspect_agent_space_id"); } catch (e) { threw = e.message; }
ok("space 名字拒绝，并点名该填哪个 Output", threw.includes("InspectionAgentSpaceId"));

// 端到端：截图里那组值（ARN + 排障 UUID）现在在写库之前就被拒
threw = "";
try {
  await manualPayloadSave(ACCT, {
    agent_space_id: `arn:aws:aidevops:ap-northeast-1:${ACCT}:agentspace/${UUID}`,
    inspect_agent_space_id: UUID,
    trigger_role_arn: `arn:aws:iam::${ACCT}:role/notiops-agent-trigger-${ACCT}-m111122223333`,
  });
} catch (e) { threw = e.message; }
ok("ARN + 同一个 UUID → 拒绝（两个 space 相同）", threw.startsWith("inspect_agent_space_id must differ"));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
