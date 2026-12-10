/**
 * 选中成员账号时，成本看板的数据该从哪里读（2026-11-05 多账号审查 C-1）。
 *
 * 原来一律：payer（或部署账号自己）的 Cost Explorer + `LINKED_ACCOUNT=<成员>` 过滤；预算、COH 节省
 * 建议、CE 异常、RI/SP 覆盖率不能过滤，直接显示 payer 组织的数。
 *
 *   · 跨 Payer 手动接入的成员（现网 677，在另一个组织里）不在这个 payer 的账单里 → 过滤出来是 0，
 *     看板说「本月 $0」；预算 / 节省 / 异常 / 覆盖率显示的是部署侧组织的数，挂在 677 名下。
 *   · 组织内成员：那四块是全组织的数，前端没标口径。
 *
 * 现在：成员**不在**部署账号所在的组织里 → 用成员自己的凭证（`credsFor`，注册表里接入时登记的
 * 角色，带 ce:Get* / budgets:ViewBudget）读它自己的 CE / 预算 / COH，仍加 `LINKED_ACCOUNT` 过滤
 * （成员若是它自己那个组织的管理账号，不过滤就是那个组织的合计）。在组织里 / 判断不了 → 原来的路。
 */
import { accountInDeploymentOrg } from "./devops_agent_accounts.mjs";
import { credsFor, selfAccountId } from "./xacct.mjs";

/**
 * @returns {Promise<{ accountId: string, source: "payer"|"member", credentials: object|null,
 *                     memberUnreachable?: boolean }>}
 *   `source: "member"` = 用成员自己的凭证读；`memberUnreachable` = 该走成员凭证但拿不到（停用 /
 *   角色不可用），此时仍是原来的 payer 视角 —— 调用方据此如实标注，而不是端出一个 0。
 */
export async function costScopeFor(accountId, deps = {}) {
  const id = String(accountId || "").trim();
  const inOrg = deps.inOrg || accountInDeploymentOrg;
  const creds = deps.credsFor || credsFor;
  const self = deps.selfAccountId || selfAccountId;
  if (!id) return { accountId: "", source: "payer", credentials: null };
  try {
    if (id === (await self())) return { accountId: id, source: "payer", credentials: null };
  } catch { /* 拿不到自己是谁：按成员处理不会更糟 */ }
  let where = null;
  try { where = await inOrg(id); } catch { where = null; }
  if (where !== false) return { accountId: id, source: "payer", credentials: null };
  try {
    const c = await creds(id);
    if (c) return { accountId: id, source: "member", credentials: c };
  } catch { /* 停用 / 未接入 / assume 失败 → 下面如实标注 */ }
  return { accountId: id, source: "payer", credentials: null, memberUnreachable: true };
}
