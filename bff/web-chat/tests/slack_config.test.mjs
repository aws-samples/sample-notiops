/**
 * Slack「测试凭证」：用表单里现在填的值测（2026-11，不用先保存）。
 *
 * 🔴 原来只读 Secrets Manager —— 填完 bot token 直接点「测试」回「not configured yet」，
 *    必须先保存才能测，顺序反了（客户要的是测通了再保存）。
 *
 * Secrets Manager / fetch 经 `__setClients()` 注入假实现，全程不触网。
 * 运行：node bff/web-chat/tests/slack_config.test.mjs
 */
import assert from "node:assert/strict";
import * as mod from "../slack_config.mjs";

const TOKEN_ID = "notiops/slack-bot-token";
const SIGNING_ID = "notiops/slack-signing-secret";
const state = { secrets: {}, writes: 0 };
const fakeSm = {
  async send(cmd) {
    const t = cmd.constructor.name.replace(/Command$/, "");
    if (t === "GetSecretValue") {
      const v = state.secrets[cmd.input.SecretId];
      if (v === undefined) throw Object.assign(new Error("nf"), { name: "ResourceNotFoundException" });
      return { SecretString: v };
    }
    if (t === "UpdateSecret" || t === "CreateSecret") { state.writes += 1; return {}; }
    throw new Error(`unexpected sm cmd ${t}`);
  },
};
const fx = { calls: [], ok: true };
const fakeFetch = async (url, init) => {
  fx.calls.push({ url: String(url), auth: init?.headers?.Authorization || "" });
  return {
    headers: { get: () => "app_mentions:read,chat:write,im:history,im:read,im:write,mpim:history,channels:history,groups:history,users:read" },
    json: async () => (fx.ok ? { ok: true, team: "acme", user: "notiops" } : { ok: false, error: "invalid_auth" }),
  };
};
mod.__setClients({ sm: fakeSm, fetch: fakeFetch });

const SAVED_TOKEN = "xoxb-xxxxxxxxxxxx";
const SIGN = "0123456789abcdef0123456789abcdef";
let pass = 0, fail = 0;
async function t(name, fn) {
  state.secrets = {}; state.writes = 0; fx.calls = []; fx.ok = true;
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}\n         ${e.message.split("\n")[0]}`); }
}
const test = (config) => mod.apiTestSlackSend({ platform: "slack", ...(config ? { config } : {}) });

await t("★★★ 还没保存过也能测表单里填的 bot token", async () => {
  const r = await test({ bot_token: "xoxb-xxxxxxxxxxxxxxxxxx", signing_secret: "" });
  assert.equal(r.success, true, r.message);
  assert.equal(fx.calls[0].auth, "Bearer xoxb-xxxxxxxxxxxxxxxxxx");
  assert.equal(state.writes, 0, "测试不许写 secret");
});
await t("没动过的框（回传脱敏串）落回已保存的值 —— 与保存同一套合并规则", async () => {
  state.secrets = { [TOKEN_ID]: SAVED_TOKEN, [SIGNING_ID]: SIGN };
  const r = await test({ bot_token: "****abcd", signing_secret: "****cdef" });
  assert.equal(fx.calls[0].auth, `Bearer ${SAVED_TOKEN}`);
  assert.match(r.message, /signing secret is filled in/);
});
await t("CDK 随机占位串不能被脱敏串合并回来（形状不对的旧值不算数）", async () => {
  state.secrets = { [TOKEN_ID]: "random-placeholder-xyz" };
  const r = await test({ bot_token: "****-xyz", signing_secret: "" });
  assert.equal(r.code, "missing_credentials");
  assert.equal(fx.calls.length, 0);
});
await t("老前端不带 config → 按已保存的测", async () => {
  state.secrets = { [TOKEN_ID]: SAVED_TOKEN };
  await test();
  assert.equal(fx.calls[0].auth, `Bearer ${SAVED_TOKEN}`);
});
await t("没填 → 说「先填，不用先保存」，不调 Slack", async () => {
  const r = await test({ bot_token: "", signing_secret: "" });
  assert.equal(r.code, "missing_credentials");
  assert.ok(!/not configured yet/i.test(r.message));
  assert.equal(fx.calls.length, 0);
});
await t("形状不对 → bad_format，报错不回显填的值", async () => {
  const r = await test({ bot_token: "xoxp-xxxxxxxxxxxxxx", signing_secret: "" });
  assert.equal(r.code, "bad_format");
  assert.ok(!r.message.includes("xoxp-xxxxxxxxxxxxxx"));
  assert.equal(fx.calls.length, 0);
});

console.log(`\n${fail ? "FAILED" : "PASSED"}: ${pass} ok, ${fail} failed`);
process.exit(fail ? 1 : 0);
