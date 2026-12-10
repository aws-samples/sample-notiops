/**
 * 「DevOps 对话」点名别的账号的那一轮不冲掉会话的上下文（2026-11-05 多账号审查 B-2 带出的 B-8 同型）。
 *
 * DevOps Agent 的多轮上下文挂在 executionId 上，每个会话只存一行（按「会话 + 账号」复用）。逐轮点名
 * 改问别的账号的那一轮原来照常写回 → 会话账号那段对话的 executionId 被覆盖 → 下一句回到会话账号时账号
 * 对不上，只能新开，之前的上下文丢了；那一轮要是失败了，还会把会话那一行删掉。
 *
 * 行为测试：SDK 原型打桩跑真代码（runDevopsChat → clientFor → resolveTarget），不碰 AWS。
 */
process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-1";
process.env.DEPLOY_ACCOUNT_ID = "111122223333";
process.env.LOCKED_ACCOUNT_ID = "";

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}`); }
}

const MEMBER = "444455556666";
const { DynamoDBDocumentClient } = await import("@aws-sdk/lib-dynamodb");
const { STSClient } = await import("@aws-sdk/client-sts");
const { DevOpsAgentClient } = await import("@aws-sdk/client-devops-agent");

let ddbOps = [];
DynamoDBDocumentClient.prototype.send = async function (cmd) {
  const n = cmd.constructor.name;
  const pk = String(cmd.input?.Key?.PK || cmd.input?.Item?.PK || "");
  ddbOps.push({ n, pk, item: cmd.input?.Item });
  if (n === "GetCommand" && pk === `da#${MEMBER}`) {
    return { Item: { trigger_role_arn: `arn:aws:iam::${MEMBER}:role/notiops-agent-trigger-x`,
                     agent_space_id: "sp-444", onboarding_status: "active", enabled: true,
                     region: "ap-northeast-1" } };
  }
  if (n === "GetCommand" && pk.startsWith("conv#")) {
    // 会话账号（部署账号）那段对话存着的 executionId
    return { Item: { executionId: "exe-session", agentSpaceId: "sp-deploy", account_id: "" } };
  }
  return {};
};
STSClient.prototype.send = async function (cmd) {
  if (cmd.constructor.name === "GetCallerIdentityCommand") return { Account: "111122223333" };
  return { Credentials: { AccessKeyId: "AK", SecretAccessKey: "SK", SessionToken: "ST",
                          Expiration: new Date(Date.now() + 3600e3) } };
};
async function* stream(list) { for (const ev of list) yield ev; }
let sendEvents = [];
let daCalls = [];
DevOpsAgentClient.prototype.send = async function (cmd) {
  const n = cmd.constructor.name;
  daCalls.push(n);
  if (n === "CreateChatCommand") return { executionId: "exe-new" };
  if (n === "SendMessageCommand") return { events: stream(sendEvents) };
  if (n === "ListPendingMessagesCommand") return { messages: [] };
  return {};
};

const { runDevopsChat } = await import("../devops_chat.mjs");
const ok_events = [
  { contentBlockStart: { index: 0, type: "text" } },
  { contentBlockDelta: { index: 0, delta: { textDelta: { text: "444 有 2 台 RDS。" } } } },
  { contentBlockStop: { index: 0, type: "text" } },
  { responseCompleted: { usage: {} } },
];
const dachat = (n) => ddbOps.filter((o) => o.n === n && o.pk === "conv#c1");
const run = (transientSession) => runDevopsChat({
  text: "444455556666 有哪些 RDS", locale: "zh", accountId: MEMBER, conversationId: "c1",
  transientSession, emit: () => {},
});

// ── 点名的临时一轮：不读、不写、不删会话那一行 ──
ddbOps = []; daCalls = []; sendEvents = ok_events;
let reply = await run(true);
ok("临时一轮照常回答（新开一个 execution）", reply.includes("444 有 2 台 RDS") && daCalls.includes("CreateChatCommand"));
ok("★★★ 不读会话存着的 executionId", dachat("GetCommand").length === 0);
ok("★★★ 不写回（会话账号那段对话的 executionId 保住了）", dachat("PutCommand").length === 0);
ok("不删", dachat("DeleteCommand").length === 0);

// ── 临时一轮失败：也不许删会话那一行，文案不说「已丢弃」──
ddbOps = []; daCalls = []; sendEvents = [{ responseFailed: { errorCode: "InternalError" } }];
reply = await run(true);
ok("★★ 临时一轮失败不删会话那一行", dachat("DeleteCommand").length === 0);
ok("文案说清没动原来的上下文（不谎称已丢弃）",
  reply.includes("没动这个会话原来的对话上下文") && !reply.includes("已丢弃这个会话的对话上下文"));

// ── 对照：普通一轮照旧读写 ──
ddbOps = []; daCalls = []; sendEvents = ok_events;
await run(false);
ok("对照：普通一轮读会话行", dachat("GetCommand").length === 1);
ok("对照：账号变了 → 新开并写回（带上新账号）",
  dachat("PutCommand").length === 1 && dachat("PutCommand")[0].item.account_id === MEMBER);
ddbOps = []; sendEvents = [{ responseFailed: { errorCode: "InternalError" } }];
reply = await run(false);
ok("对照：普通一轮失败删掉坏掉的会话行（原有的自愈）",
  dachat("DeleteCommand").length === 1 && reply.includes("已丢弃这个会话的对话上下文"));

// ── 接线：index.mjs 把「这一轮是点名改写的」传进去 ──
import { readFileSync } from "node:fs";
const INDEX = readFileSync(new URL("../index.mjs", import.meta.url), "utf8");
ok("index.mjs：点名改写时置 turnFromMention", /accountId = turn\.accountId;\s*turnFromMention = true;/.test(INDEX));
ok("index.mjs：runDevopsChat 收到 transientSession: turnFromMention",
  /runDevopsChat\(\{[\s\S]{0,400}transientSession: turnFromMention/.test(INDEX));

console.log(`\nPASSED: ${pass} ok, ${fail} failed`);
process.exit(fail ? 1 : 0);
