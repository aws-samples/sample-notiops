/**
 * Web 对话的「逐轮点名账号」（2026-11-05 多账号审查 B-2）。
 *
 * 原 bug：会话账号是部署账号，用户问「444455556666 有哪些 RDS」—— agent 的资源 / AWS 只读
 * 工具一律按会话账号取数，拿回部署账号的资源，结果里又没有账号字段，模型按问句把它当成
 * 677 的答案。IM 早就在 `platforms/common/router.py::apply_mentioned_account` 里做了逐轮
 * 改写，Web 这边一直没有。
 *
 * 这里是 `core/im_accounts.py::mentioned_account` 的**同规则** JS 实现（改一边要改另一边）：
 *   1. 完整 12 位号码；
 *   2. 紧挨「账号 / account」的 3~11 位数字当 id 前缀（光秃秃的「677」不算）；
 *   3. 账号名整词匹配（ASCII 名前后不能是字母数字，中文名子串；太泛的名字不参与）；
 *   另加「部署账号 / deployment account」这个角色词（审查 B-12，与 IM 同一张词表）。
 * 高一档命中就不看低一档；最后**不唯一就不认** —— 猜错的代价是答案落在另一个账号。
 *
 * 候选集 = 部署账号 + 注册表里**已启用**的成员账号（与 IM 相同）；认出来之后再判**这个用户
 * 看不看得见**它，看不见就不改写。可见性必须在这里判：中央门禁只校验了请求体里的
 * `account_id`，点名出来的账号没过那道门。
 */

/** 账号名太泛时不参与点名（与 `core/nl_router.py::ACCOUNT_NAME_STOPWORDS` 同表）。 */
const NAME_STOPWORDS = new Set(["aws", "amazon", "account", "default", "main", "test",
  "账号", "账户", "帐号", "帳號"]);
const KW = "(?:账号|帳號|账户|帳戶|帐号|account|acct)";
const FULL_ID_RE = /(?<!\d)(\d{12})(?!\d)/g;
const PREFIX_RES = [
  new RegExp(`(?<!\\d)(\\d{3,11})(?!\\d)\\s*(?:号\\s*)?(?:这个\\s*|那个\\s*)?${KW}`, "gi"),
  new RegExp(`${KW}\\s*[:：#]?\\s*(?<!\\d)(\\d{3,11})(?!\\d)`, "gi"),
];
/** 与 `core/nl_router.py::DEPLOY_ACCOUNT_MENTION_RE` 同一条（故意不收「管理账号 / 主账号」）。 */
const DEPLOY_RE = new RegExp(`部署(?:的)?\\s*${KW}|\\bdeploy(?:ment)?\\s+(?:aws\\s+)?account\\b`, "i");

const isAscii = (s) => /^[\x00-\x7f]*$/.test(s);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function usableName(name, acct) {
  const n = String(name || "").trim().toLowerCase();
  return n.length >= 2 && n !== acct && !NAME_STOPWORDS.has(n);
}

/**
 * 这句话点名了哪个候选账号。返回账号号（可能就是部署账号）；没有 / 不唯一 → `""`。纯函数。
 * @param {string} text
 * @param {{ deployId: string, accounts: {accountId: string, accountName?: string}[] }} opts
 *        `accounts` = 已启用且可见的**成员**账号（部署账号会被剔掉，单独由 deployId 给）。
 */
export function mentionedAccount(text, { deployId = "", accounts = [] } = {}) {
  const s = String(text || "").trim();
  const deploy = String(deployId || "").trim();
  const cands = deploy ? [[deploy, ""]] : [];
  for (const a of accounts || []) {
    const id = String(a?.accountId || "").trim();
    if (id && id !== deploy && !cands.some(([c]) => c === id)) cands.push([id, String(a?.accountName || "").trim()]);
  }
  if (!s || cands.length < 2) return "";
  const ids = cands.map(([c]) => c);

  const found = new Set();
  for (const m of s.matchAll(FULL_ID_RE)) if (ids.includes(m[1])) found.add(m[1]);
  if (!found.size) {
    for (const rx of PREFIX_RES) {
      for (const m of s.matchAll(rx)) {
        const hit = ids.filter((c) => c.startsWith(m[1]));
        if (hit.length === 1) found.add(hit[0]);
      }
    }
  }
  if (!found.size) {
    const low = s.toLowerCase();
    for (const [c, n] of cands) {
      if (!usableName(n, c)) continue;
      const nl = n.toLowerCase();
      if (isAscii(nl)) {
        if (new RegExp(`(?<![a-z0-9_\\-])${escapeRe(nl)}(?![a-z0-9_\\-])`).test(low)) found.add(c);
      } else if (low.includes(nl)) {
        found.add(c);
      }
    }
  }
  if (deploy && DEPLOY_RE.test(s)) found.add(deploy);
  return found.size === 1 ? [...found][0] : "";
}

/**
 * 这一轮要不要改问点名的账号。→ `{ accountId }`（空串 = 部署账号）或 `null`（照旧用会话账号）。
 *
 * @param {object} p
 * @param {string} p.text            用户原话
 * @param {string} p.sessionAccount  请求体里的 account_id（会话账号，已过中央门禁）
 * @param {string} p.deployId        部署账号号
 * @param {() => Promise<{accountId: string, accountName?: string}[]>} p.listMembers
 *        注册表里**已启用**的成员账号（不带缓存：Web 上停用必须立刻生效）
 * @param {() => Promise<"*"|Set<string>>} p.visible  这个用户的成员账号可见集合
 * @param {boolean} [p.locked]       单账号部署（LOCKED_ACCOUNT_ID）→ 永不改写
 */
export async function resolveTurnAccount({ text, sessionAccount = "", deployId = "", listMembers, visible, locked = false }) {
  if (locked || !String(text || "").trim()) return null;
  const members = await listMembers();
  if (!members || !members.length) return null;          // 只有部署账号：点不点名都一样
  // 先在**全部**已启用账号里认（与 IM 同一个候选集，「点名两个就不猜」才是同一个口径），
  // 再看认出来的那个这个用户看不看得见 —— 先按可见性筛候选集的话，「prod 和 staging」里
  // 只看得见 prod 的人会被认成点名 prod，那是在猜。
  const hit = mentionedAccount(text, { deployId, accounts: members });
  if (!hit) return null;
  const norm = (a) => { const s = String(a || "").trim(); return s && s === deployId ? "" : s; };
  const next = norm(hit);
  if (next === norm(sessionAccount)) return null;
  if (next) {                                             // 部署账号恒可见
    const vis = await visible();
    if (vis !== "*" && !vis.has(next)) return null;
  }
  return { accountId: next };
}
