/**
 * 下发给 agent 的账号闸门（2026-11-05 多账号交叉审查 A-3，P0）—— 行为测试。
 *
 * 可见性记录 `accounts: []` 的语义是「仅部署账号」。原来 `[...vis].join(",")` 得到空串，
 * `agentcore.mjs` 的 `allowedAccounts || "*"` 把它翻成 `"*"` —— 最受限的用户在 agent 侧
 * 不受任何限制。另一面，受限到 `[成员]` 的用户下发的集合里没有部署账号。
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

const DEPLOY = "111122223333", MEMBER = "444455556666", OTHER = "222222222222";
const vis = await import("../account_visibility.mjs");
const ac = await import("../agentcore.mjs");

ok("★★★ 仅部署账号（空集合）→ 只有部署账号，绝不是 \"*\" 或空串",
  vis.agentAllowedAccounts(new Set(), DEPLOY) === DEPLOY);
ok("受限到 [444] → 部署账号 ∪ 444",
  vis.agentAllowedAccounts(new Set([MEMBER]), DEPLOY) === [DEPLOY, MEMBER].sort().join(","));
ok("admin / 未配置（\"*\"）原样",
  vis.agentAllowedAccounts("*", DEPLOY) === "*");
ok("拿不到部署账号号、也没有可见成员 → \"none\" 哨兵（与 IM 同口径）",
  vis.agentAllowedAccounts(new Set(), "") === "none");
ok("withDeploymentAccount 不改 \"*\"、给集合并上部署账号",
  vis.withDeploymentAccount("*", DEPLOY) === "*"
  && vis.withDeploymentAccount(new Set([MEMBER]), DEPLOY).has(DEPLOY));
ok("withDeploymentAccount 不传部署账号 = 原集合（不放宽）",
  [...vis.withDeploymentAccount(new Set([MEMBER]), "")].join() === MEMBER);

const wire = (o) => ac.buildRuntimePayload({ prompt: "x", ...o });
ok("★★ payload：传了空串 → \"none\"，不再翻成 \"*\"",
  wire({ allowedAccounts: "" }).allowed_accounts === "none");
ok("payload：没传（预热帧 / 老调用方）→ \"*\"",
  wire({}).allowed_accounts === "*");
ok("payload：正常集合原样",
  wire({ allowedAccounts: `${DEPLOY},${MEMBER}` }).allowed_accounts === `${DEPLOY},${MEMBER}`);
ok("payload：OTHER 不会被偷偷加进来",
  !wire({ allowedAccounts: DEPLOY }).allowed_accounts.includes(OTHER));

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "index.mjs"), "utf8");
ok("index.mjs 用 agentAllowedAccounts(v, GATE_DEPLOY_ACCOUNT) 算闸门",
  /agentAllowedAccounts\(v, GATE_DEPLOY_ACCOUNT\)/.test(src));
ok("index.mjs 不再自己 join 可见集合",
  !/v === "\*" \? "\*" : \[\.\.\.v\]\.join\(","\)/.test(src));

console.log(`\nPASSED: ${pass} ok, ${fail} failed`);
process.exit(fail ? 1 : 0);
