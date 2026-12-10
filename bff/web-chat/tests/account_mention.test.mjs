/**
 * Web 逐轮点名账号（2026-11-05 多账号审查 B-2）—— 行为测试。
 *
 * 原 bug：会话账号是部署账号，问「444455556666 有哪些 RDS」—— agent 的资源工具按会话账号
 * 取数，拿回部署账号的资源，被当成点名那个账号的答案。IM 早有逐轮改写，Web 没有。
 *
 * 规则必须与 `core/im_accounts.py::mentioned_account` 一致：下面「同规则」那组用例与
 * `tests/test_im_multi_account_turns.py::test_mentioned_account` / `tests/test_im_multi_account_review.py`
 * 逐条对应（同样的账号、同样的句子、同样的结论）。
 */
process.env.AWS_REGION = process.env.AWS_REGION || "us-east-1";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}`); }
}

const DEPLOY = "123456789012", PROD = "444455556666", STAGE = "222222222222";
const members = [{ accountId: PROD, accountName: "prod" }, { accountId: STAGE, accountName: "测试环境" }];
const { mentionedAccount, resolveTurnAccount } = await import("../account_mention.mjs");
const m = (t) => mentionedAccount(t, { deployId: DEPLOY, accounts: members });

// ── 同规则（与 IM 逐条对应）──
for (const [text, want] of [
  ["看下 444455556666 有哪些 EC2", PROD],
  ["444账号的 RDS CPU 多少", PROD],
  ["account 222 的告警", STAGE],
  ["prod 的 EC2", PROD],
  ["测试环境有几台机器", STAGE],
  ["过去 444 秒延迟很高", ""],
  ["prod 和 测试环境 哪个贵", ""],
  ["production 环境的告警", ""],
  ["看下部署账号的 EC2", DEPLOY],
  ["deployment account EC2 list", DEPLOY],
  ["对比部署账号和 444 账号的 EC2", ""],
  ["管理账号的账单", ""],
  ["默认账号密码策略怎么设", ""],
]) ok(`同规则：「${text}」→ ${want || "（不认）"}`, m(text) === want);

ok("只有部署账号（没有成员）→ 永不改写", mentionedAccount(`看下 ${PROD}`, { deployId: DEPLOY, accounts: [] }) === "");
ok("注册表里没登记的 12 位号码不算", m("看下 111122223333 的 EC2") === "");
ok("前缀不唯一不猜",
  mentionedAccount("444 账号的 EC2", { deployId: DEPLOY, accounts: [...members, { accountId: "444444444444", accountName: "x" }] }) === "");

// ── resolveTurnAccount：可见性 + 归一 ──
const list = async () => members;
const all = async () => "*";
let r = await resolveTurnAccount({ text: `${PROD} 有哪些 RDS`, sessionAccount: "", deployId: DEPLOY, listMembers: list, visible: all });
ok("★★★ 会话在部署账号、点名 444 → 这一轮改问 444", r && r.accountId === PROD);

r = await resolveTurnAccount({ text: `${PROD} 有哪些 RDS`, sessionAccount: "", deployId: DEPLOY, listMembers: list,
  visible: async () => new Set([STAGE]) });
ok("★★★ 点名了看不见的账号 → 不改写（中央门禁没校验过它）", r === null);

// 受限到 [PROD] 的用户（会话账号必然是他看得见的，中央门禁校验过）。
r = await resolveTurnAccount({ text: "看下部署账号的 EC2", sessionAccount: PROD, deployId: DEPLOY, listMembers: list,
  visible: async () => new Set([PROD]) });
ok("会话在成员账号、点名部署账号 → 改回部署账号（空串）；部署账号恒可见", r && r.accountId === "");
r = await resolveTurnAccount({ text: `${DEPLOY} 的 EC2`, sessionAccount: PROD, deployId: DEPLOY, listMembers: list,
  visible: async () => new Set([PROD]) });
ok("同上，用完整号码点名部署账号", r && r.accountId === "");

r = await resolveTurnAccount({ text: `${PROD} 有哪些 RDS`, sessionAccount: PROD, deployId: DEPLOY, listMembers: list, visible: all });
ok("点名的就是会话账号 → 不改写", r === null);

r = await resolveTurnAccount({ text: `${DEPLOY} 的 EC2`, sessionAccount: "", deployId: DEPLOY, listMembers: list, visible: all });
ok("会话已是部署账号、点名部署账号 → 不改写（空串与部署账号号归一）", r === null);

r = await resolveTurnAccount({ text: `${PROD} 有哪些 RDS`, sessionAccount: "", deployId: DEPLOY, listMembers: list, visible: all, locked: true });
ok("单账号部署（LOCKED_ACCOUNT_ID）→ 永不改写", r === null);

let visCalls = 0;
r = await resolveTurnAccount({ text: "最近有什么告警", sessionAccount: STAGE, deployId: DEPLOY,
  listMembers: async () => [], visible: async () => { visCalls++; return "*"; } });
ok("注册表里没有成员 → 不改写，也不去读可见性", r === null && visCalls === 0);

r = await resolveTurnAccount({ text: "prod 和 测试环境 哪个贵", sessionAccount: "", deployId: DEPLOY, listMembers: list,
  visible: async () => new Set([PROD]) });
ok("★ 点名两个账号、其中一个看不见 → 照样不猜（候选集与 IM 相同，可见性事后判）", r === null);

// ── 接线：index.mjs ──
const HERE = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(HERE, "..", "index.mjs"), "utf8");
const seg = src.slice(src.indexOf("async function streamChat("));
const iResolve = seg.indexOf("await resolveTurnAccount(");
ok("streamChat 在分派各条路径之前做点名改写",
  iResolve > 0 && iResolve < seg.indexOf("if (staropsDirect) {\n      turnPath = \"starops\""));
ok("STAROps 那一轮不做", /if \(!staropsDirect\) \{\s*try \{\s*const turn = await resolveTurnAccount/.test(seg));
ok("可见性用这个用户的 visibleAccountSet（中央门禁没校验点名账号）",
  /visible: async \(\) => visibleAccountSet\(sub, groups \|\| \[\], await effective\(sub, groups \|\| \[\]\)\)/.test(seg));
ok("改写后发 turn_account 帧给前端", /stream\.write\(sse\("turn_account", \{ account_id: accountId \}\)\)/.test(seg));
ok("会话头仍记会话账号（点名只管这一轮）",
  /touchConversation\(sub, conversationId, staropsDirect \? "" : sessionAccountId,/.test(seg));
ok("助手消息记这一轮实际问的账号（历史徽标）",
  /accountId: staropsDirect \? undefined : \(accountId \|\| undefined\)/.test(seg));

console.log(`\nPASSED: ${pass} ok, ${fail} failed`);
process.exit(fail ? 1 : 0);
