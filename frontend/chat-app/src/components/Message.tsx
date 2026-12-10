import { useState, useEffect, useId } from "react";
import ReactMarkdown from "react-markdown";
import ChartBlock, { tryParseChartSpec } from "./ChartBlock";
import remarkGfm from "remark-gfm";
import { useT, useLocale } from "../i18n";
import { type ChatMessage, type ProposedAction } from "../types";
import { getSupportServices, type SupportService, type AccountInfo } from "../api/chat";
// 模型署名：m.model 在流式时是显示名（如 "DeepSeek V3.2"），从历史加载时是
// id（如 "deepseek-v3-2"）。两种都归一成显示名 —— 归一逻辑已挪到 models.ts，
// 因为候选集现在由管理员在服务端决定，不再是编译期常量。
import { modelDisplayName } from "../models";
import { SHOW_TOKEN_USAGE } from "../featureFlags";
import { formatMessageTime } from "../messageTime";
import { waitingText } from "../thinking";

// 署名文案："AWS Bedrock (DeepSeek V3.2) · 1,234 tokens"
// 所有模型均经 Amazon Bedrock 提供（GPT-5.6 经 Bedrock Mantle），故 provider 统一。
// tokens 是本轮真实账单（agentic loop 每个 cycle 都重发上下文、都计费）。
// 曾经还附一段「N 步」（cycles）+ tooltip 解释什么是「步」，现已去掉：署名与操作按钮
// 合并成一行后位置紧张，而「步数」不影响用户任何决策（真正要看的是来源与 token）。
// via="devops-agent"（「DevOps 对话」）：这条回答不是本地模型生成的，而是**客户自己的
// DevOps Agent** 答的（NotiOps 侧 0 token）。此时署名必须写 "AWS DevOps Agent" —— 沿用
// "AWS Bedrock (某模型)" 会把答案的来源说错，客户会以为这是我们的模型在答、并按我们的
// 模型能力去理解结果。也不带 token：DevOps Agent 侧用量计在客户自己的额度里，不在这里显示。
// via="starops"：这条回答来自**客户自己在阿里云上的 STAROps 数字员工**（NotiOps 侧 0 token，
// 计客户自己的阿里云 AI 额度）。署名必须点出**阿里云** —— 只写 "STAROps" 或沿用上面任何一条，
// 客户就无法从署名分辨这段结论出自哪一朵云；而这一行恰恰是他判断"该去哪儿核实"的唯一依据。
// 同样不带 token（用量不在我们这边）。
// via="builtin"：agent 的**内置确定性回答**（如「你能做什么」），一个字都没过模型、0 token。
// 同一个道理 —— 署成 "AWS Bedrock (某模型)" 就是把来源说错（还会让客户以为这段能力清单是
// 模型"觉得"自己能做什么）。故署 "NotiOps"（产品自己答的），也不带 token。
function modelSignature(model: string | undefined, usage: ChatMessage["usage"], via?: string): string {
  if (via === "devops-agent") return "AWS DevOps Agent";
  // 「Alibaba Cloud」是这朵云的官方英文名，也是本产品里其余每一处的写法（i18n 那边
  // 由一条 vitest 守卫钉着）。这里曾经写的是 "Aliyun STAROps" —— 同一朵云在一个产品里
  // 有两个名字，客户读不出「这两处说的是同一件事」。而署名**不过 i18n**（zh/en 同一串），
  // 所以那条只扫 STRINGS 的守卫扫不到它，得靠 Message.footer.test.tsx 逐字钉。
  if (via === "starops") return "Alibaba Cloud STAROps";
  if (via === "builtin") return "NotiOps";
  const name = modelDisplayName(model);
  if (!name) return "";
  // via="gateway"：管理员把「OpenAI 兼容网关」排在模型来源第一位，这一轮由网关答（数据去了网关
  // 运营方及其上游，不经 Bedrock）。署成「AWS Bedrock (…)」就是把来源与计费主体说错。
  let base = via === "gateway" ? `Model gateway (${name})` : `AWS Bedrock (${name})`;
  // token 用量当前**只藏显示**（`SHOW_TOKEN_USAGE = false`），`usage` 本身照旧收、照旧落库。
  // 开关的完整理由与消费点清单写在 featureFlags.ts 那个常量上。
  const tot = usage?.totalTokens;
  if (SHOW_TOKEN_USAGE && typeof tot === "number" && tot > 0) base += ` · ${tot.toLocaleString()} tokens`;
  return base;
}

const CopyIcon = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8">
    <rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" />
  </svg>
);
const SourcesIcon = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8">
    <path d="M4 5a2 2 0 0 1 2-2h6v16H6a2 2 0 0 0-2 2zM20 5a2 2 0 0 0-2-2h-6v16h6a2 2 0 0 1 2 2z" />
  </svg>
);
const CheckCircle = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="9" /><path d="M8.5 12.5l2.5 2.5 4.5-5" />
  </svg>
);
const InfoCircle = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 7.5h.01" />
  </svg>
);

function PulseWave() {
  return (
    <span className="pulsewave"><i /><i /><i /><i /><i /></span>
  );
}

// AWS Support 控制台案例页 URL
const caseUrl = (id: string) => `https://support.console.aws.amazon.com/support/home#/case/?displayId=${encodeURIComponent(id)}`;

/** 前端兜底：把正文里**裸的短数字 displayId**（12+ 位）自动渲染成控制台链接（模型已被
 *  要求这么做，这里防它偶尔漏掉）。
 *  注意：**只 linkify 短数字 displayId**——长的内部 caseId（case-账号-mczh-年-哈希）
 *  在控制台打不开，绝不能拿它拼 ?displayId=，所以不处理那种形式。
 *  已在 markdown 链接/代码里的不重复处理（()/]/反引号 紧邻的跳过）。 */
function linkifyCaseIds(text: string): string {
  if (!text) return text;
  // 仅纯数字 displayId（12 位以上），避免误伤普通数字；不碰长 case-... 内部 ID
  return text.replace(/(?<![\w/([-])(\d{12,})(?![\w)\]])/g, (m) => `[${m}](${caseUrl(m)})`);
}

/** 去掉模型泄漏的内部推理/工具调用标记（弱模型不听 prompt，必须在输出层确定性剥离）。
 *  覆盖：
 *   - <thinking>/<reasoning>/<scratchpad> 标签（Nova 等）
 *   - DeepSeek 特殊分隔符标记，如 `<｜DSML｜function_calls...`、`<|...|>`（全角/半角竖线均有）
 *  闭合块整段删；流式中未闭合的起始标记之后内容先隐藏，待闭合/正文到达再显示。 */
function stripThinking(text: string): string {
  if (!text) return text;
  let out = text;
  // 1) <thinking>…</thinking>/<reasoning>/<scratchpad> 闭合块整段删
  out = out.replace(/<(thinking|reasoning|scratchpad)>[\s\S]*?<\/\1>/gi, "");
  // 2) DeepSeek DSML 标记：实测泄漏形如整行 `<｜DSML｜function_calls让我再搜索…：`
  //    （标记 + 同行工具调用旁白）。**整行删除**含 DSML 标记的行（标记+旁白一起去），
  //    不动其它行（避免误删真正的回答）。半/全角竖线都覆盖。
  const dsml = /<\s*[｜|].*?(?:DSML|function_calls|tool_call|tool▁call)/i;
  out = out.split("\n").filter((ln) => !dsml.test(ln)).join("\n");
  // 3) 流式未闭合的 <thinking 起始 → 丢弃其后（还在思考）
  out = out.replace(/<(thinking|reasoning|scratchpad)>[\s\S]*$/i, "");
  // 4) 流式：行尾刚冒出的未成形特殊 token 起始，先藏起来
  out = out.replace(/<\s*[｜|][^\n]*$/i, "");
  return out.replace(/^\s+/, "");
}

// 写操作成功后的明确反馈（按操作类型，而非泛泛的"已执行"）
function successMsg(type: string, en: boolean): string {
  switch (type) {
    case "create_case": return en ? "Support case created" : "已成功创建 Support 案例";
    case "add_communication": return en ? "Reply added to the case" : "已成功回复该案例";
    case "resolve_case": return en ? "Case resolved (closed)" : "已成功关闭该案例";
    default: return en ? "Done" : "已执行";
  }
}

/**
 * 写操作失败时卡片上那句话（2026-11-05 客户报「填完了点创建，说是没权限」）。
 *
 * 🔴 以前三张卡都是 `"未执行：" + (r.message || "已取消")`。而 BFF 的两道门禁（角色权限
 *    `{error:"forbidden", required}`、账号可见性 `{error:"account_forbidden", account}`）
 *    回的是 403 且**没有 `message`** —— 于是一个被权限挡掉的建案显示成「未执行：已取消」，
 *    客户既不知道是哪一项权限、也不知道该找谁。这里按码说清楚，并给出下一步。
 *    「已取消」只留给真正点了取消的那一种（没有 result）。
 */
function failureText(r: ProposedAction["result"], en: boolean): string {
  const head = en ? "Not executed: " : "未执行：";
  if (!r) return head + (en ? "cancelled" : "已取消");
  if (r.error === "forbidden") {
    return head + (en
      ? `your role does not have the "${r.required || "required"}" permission. Ask an administrator to grant it under More → Admin → Roles (for example the support role).`
      : `你的角色没有「${r.required || "所需"}」这项权限。请管理员在「更多 → 管理 → 角色」里授予（例如 support 角色）。`);
  }
  if (r.error === "account_forbidden") {
    return head + (en
      ? `your user is not allowed to see account ${r.account || ""}. Ask an administrator to add it under More → Admin → Accounts → visibility.`
      : `你的用户不能访问账号 ${r.account || ""}。请管理员在「更多 → 管理 → 账户」的可见性里加上它。`);
  }
  if (r.code === "WriteNotGranted" || r.code === "AccessDeniedException") {
    return head + (en
      ? "the NotiOps role in that account has no AWS Support write permission (support:CreateCase). Update the member account stack with EnableSupportCaseWrite=true."
      : "目标账号里的 NotiOps 角色没有 AWS Support 写权限（support:CreateCase）。请把该成员账号的栈更新为 EnableSupportCaseWrite=true。");
  }
  if (r.code === "cross_account_unavailable") {
    return head + (en
      ? "could not get credentials for that account (not onboarded, disabled, or its cross-account role is missing)."
      : "拿不到该账号的访问凭证（未接入 / 已停用，或跨账号角色不在）。");
  }
  return head + (r.message || r.code || r.error || (en ? "failed" : "执行失败"));
}

const ACTION_TITLE: Record<string, { zh: string; en: string }> = {
  create_case: { zh: "创建 Support Case", en: "Create Support Case" },
  add_communication: { zh: "回复 Support Case", en: "Reply to Support Case" },
  resolve_case: { zh: "关闭 Support Case", en: "Resolve Support Case" },
};

// 严重级别选项（AWS Support；label 随 locale）。
const SEVERITY_OPTS: { code: string; zh: string; en: string }[] = [
  { code: "low", zh: "一般咨询 (low)", en: "General guidance (low)" },
  { code: "normal", zh: "影响较小 (normal)", en: "System impaired (normal)" },
  { code: "high", zh: "生产受影响 (high)", en: "Production impaired (high)" },
  { code: "urgent", zh: "生产严重 (urgent)", en: "Production down (urgent)" },
  { code: "critical", zh: "业务中断 (critical)", en: "Business-critical down (critical)" },
];
const LANG_OPTS: { code: string; label: string }[] = [
  { code: "zh", label: "中文" }, { code: "en", label: "English" },
  { code: "ja", label: "日本語" }, { code: "ko", label: "한국어" },
];
// AWS 案例三类(issueType)。提高服务限制走 service-limit-increase;账单/账户走 customer-service。
const ISSUE_TYPE_OPTS: { code: string; zh: string; en: string }[] = [
  { code: "technical", zh: "技术问题", en: "Technical" },
  { code: "customer-service", zh: "账单和账户", en: "Account & billing" },
  { code: "service-limit-increase", zh: "提高服务限制", en: "Service limit increase" },
];

/** 开案例 / 写操作卡的账号选项：部署账号第一，其余按号码排。拿不到部署账号号 = 空。
 *  三张卡（可编辑建案 / 只读建案 / 回复关闭）共用这一份，免得各写一份、标签漂移。 */
function caseAccountOptions(accounts: AccountInfo[] | undefined, deployAcct: string, en: boolean) {
  return deployAcct
    ? [{ id: deployAcct, label: `${deployAcct}${en ? " (deployment account)" : "(部署账号)"}` },
       ...(accounts || [])
         .filter((a) => a.accountId && a.accountId !== deployAcct)
         .sort((a, b) => a.accountId.localeCompare(b.accountId))
         .map((a) => ({ id: a.accountId,
                        label: a.accountName ? `${a.accountId} · ${a.accountName}` : a.accountId }))]
    : [];
}

/** 卡上那一行「账号：…」。`stamped` 空 = 部署账号。下拉没渲染 / 单账号部署时由调用方决定显不显示。 */
function accountRowLabel(stamped: string, opts: { id: string; label: string }[], deployAcct: string) {
  const id = stamped || deployAcct;
  return (opts.find((o) => o.id === id) || { label: id }).label;
}

/**
 * 只读「创建支持案例 · 确认」卡（markdown 模版流程用）：agent 已解析模版 + 用真实目录校正好
 * 服务/类别,这里只展示让客户核对后确认建案(不可编辑;要改就返回改 markdown)。与可编辑
 * CaseFormCard 区分:这条不弹表单、不查目录,信息都由 agent 备好。
 */
function CaseReviewCard({ action, onConfirm, onCancel, locale, accounts, deployAccount }: {
  /** `accountId` = 卡上账号下拉选中的账号（`undefined` = 下拉没渲染，宿主沿用 `action.account_id`）。 */
  action: ProposedAction; onConfirm: (accountId?: string) => void; onCancel: () => void; locale: string;
  accounts?: AccountInfo[]; deployAccount?: string;
}) {
  const en = locale === "en";
  /* 2026-11-05 审查 B-1：这张卡原来**不显示**目标账号、也没有下拉 —— 用户说「在 677 开个
     case」，agent 盖的是会话账号的章，确认后案例开在部署账号，卡上一个字都看不出来。
     现在与 CaseFormCard 同一个下拉，默认 = agent 盖的章（agent 已按用户点名解析）。 */
  const deployAcct = String(deployAccount || "").trim();
  const acctOptions = caseAccountOptions(accounts, deployAcct, en);
  const showAcct = acctOptions.length >= 2;
  const [acct, setAcct] = useState(() => {
    const stamped = String(action.account_id || "").trim();
    return stamped && acctOptions.some((o) => o.id === stamped) ? stamped : deployAcct;
  });
  // 点过一次就锁死。建案是**不可逆**的：双击 = 真的开两个案例，而且第二次的结果会
  // 覆盖第一次，界面上只留一个 Case ID —— 用户不知道自己开了两个，AWS 侧却有两条。
  // done 由宿主在 await 之后才置上，所以那段时间必须由本地这一位挡住。
  const [sending, setSending] = useState(false);
  const p = action.params || {};
  const r = action.result;
  const itLabel = (ISSUE_TYPE_OPTS.find((o) => o.code === p.issue_type) || ISSUE_TYPE_OPTS[0])[en ? "en" : "zh"];
  const sevLabel = (SEVERITY_OPTS.find((o) => o.code === p.severity_code) || SEVERITY_OPTS[1])[en ? "en" : "zh"];
  const langLabel = (LANG_OPTS.find((o) => o.code === p.language) || {}).label || String(p.language || "");
  const svcMatched = p.service_matched !== false && p.service_code;
  if (action.done) {
    return (
      <div className="actcard done">
        <div className={"actcard-result" + (r?.ok ? " ok" : " fail")}>
          {r?.ok ? (
            <>
              <div className="actcard-result-title"><CheckCircle /> {en ? "Support case created" : "已成功创建 Support 案例"}
                {r.verified ? <span className="actcard-verified">{en ? "verified" : "已验证"}</span>
                  : <span className="actcard-verified pending">{en ? "status pending" : "状态待确认"}</span>}
              </div>
              {/* BFF 回放的既有结果（刷新页面 / 另开标签页后再点确认）。不说这一句，
                  用户会以为自己刚刚又开了一个案例。见 support.mjs 的幂等段。 */}
              {r.duplicate && <div className="actcard-status">{en
                ? "This is the existing result of the same request — nothing was created twice."
                : "这是同一请求的既有结果 —— 没有重复创建。"}</div>}
              {(r.displayId || r.caseId) && (
                <div className="actcard-caseid"><span>Case ID:</span>
                  <a href={caseUrl(r.displayId || r.caseId!)} target="_blank" rel="noopener noreferrer">{r.displayId || r.caseId}</a>
                  <span className="actcard-caseid-hint">{en ? "— open in AWS Console" : "— 在 AWS 控制台打开"}</span>
                </div>
              )}
            </>
          ) : (failureText(r, en))}
        </div>
      </div>
    );
  }
  return (
    <div className="casecard">
      <div className="casecard-h">
        <span className="casecard-badge">{en ? "Create support case" : "创建支持案例"}</span>
        <span className="casecard-hint">{en ? "Review & confirm — created directly" : "核对后直接创建"}</span>
      </div>
      <div className="casecard-preview">
        {showAcct && (
          <label className="cf-field">
            <span>{en ? "Open in which account" : "开到哪个账号"} *</span>
            <select value={acct} onChange={(e) => setAcct(e.target.value)} disabled={sending}>
              {acctOptions.map((o) => (
                <option key={o.id} value={o.id}>{o.label}</option>
              ))}
            </select>
          </label>
        )}
        <div className="cf-prev-row"><b>{en ? "Subject" : "主题"}:</b> {String(p.subject || "")}</div>
        <div className="cf-prev-row"><b>{en ? "Case type" : "案例类型"}:</b> {itLabel}</div>
        <div className="cf-prev-row"><b>{en ? "Service" : "服务"}:</b> {String(p.service_name || p.service_code || "")}
          {!svcMatched && <span className="cf-warn"> {en ? "(couldn't match a service — go back and specify)" : "（未能匹配到服务，请返回补充服务名）"}</span>}
        </div>
        <div className="cf-prev-row"><b>{en ? "Severity" : "严重级别"}:</b> {sevLabel}</div>
        <div className="cf-prev-row"><b>{en ? "Language" : "语言"}:</b> {langLabel}</div>
        <div className="cf-prev-body"><b>{en ? "Case body" : "案例正文"}:</b><pre>{String(p.communication_body || "")}</pre></div>
        <div className="casecard-foot">
          {/* 执行中连"取消"一起禁掉 —— 否则取消会把"已取消"盖到一个正在成功的写操作上。 */}
          <button className="actbtn cancel" disabled={sending} onClick={onCancel}>{en ? "Cancel" : "取消"}</button>
          <button className="actbtn confirm" disabled={!svcMatched || sending}
            onClick={() => { setSending(true); onConfirm(showAcct ? acct : undefined); }}>
            {sending ? (en ? "Creating…" : "创建中…") : (en ? "Create case" : "确认创建")}</button>
        </div>
      </div>
    </div>
  );
}

/**
 * 可编辑「创建支持案例」卡（严肃动作,让客户核对/填写关键信息后再建案）。
 * 流程:填写(主题/服务下拉/类别联动/严重级别/语言/附加上下文) → 预览(只读) → 确认建案 / 返回修改。
 * 服务/类别下拉数据来自 BFF /support/services(describe-services,权威,不编造);
 * 提交时把编辑后的参数交给 onSubmit → 走确定性 /actions/execute 建 create_case。
 */
/** 当前用户没有 `action:cases:create` 时替代建案表单的提醒（2026-11-05）。
 *  以前表单照常弹出，客户把主题、服务、正文都填完、点了确认，才被 BFF 403 掉 ——
 *  而那一下卡片上只显示「未执行：已取消」。 */
function CaseNoPermissionCard({ locale, onCancel }: { locale: string; onCancel: () => void }) {
  const en = locale === "en";
  return (
    <div className="casecard">
      <div className="casecard-h">
        <span className="casecard-badge">{en ? "Create support case" : "创建支持案例"}</span>
        <span className="casecard-hint">{en ? "Not permitted for your role" : "你的角色没有这项权限"}</span>
      </div>
      <div className="casecard-preview">
        <div className="cf-prev-row"><InfoCircle />{" "}
          {en
            ? "Your role does not include “Create Case” (action:cases:create), so a case can't be opened from here. Ask an administrator to grant it under More → Admin → Roles — the support role includes it."
            : "你的角色不包含「创建案例」（action:cases:create）权限，所以不能从这里开案例。请管理员在「更多 → 管理 → 角色」里授予 —— support 角色自带这一项。"}
        </div>
        <div className="casecard-foot">
          <button className="actbtn cancel" onClick={onCancel}>{en ? "Close" : "关闭"}</button>
        </div>
      </div>
    </div>
  );
}

function CaseFormCard({ action, onSubmit, onCancel, locale, accounts, deployAccount }: {
  action: ProposedAction; onSubmit: (edited: Record<string, unknown>, accountId?: string) => void;
  onCancel: () => void; locale: string;
  /** 已上车并启用的成员账号（`getAccountsFull`；不含部署账号）。空=不渲染账号下拉。 */
  accounts?: AccountInfo[];
  /** 部署账号号码。空 = 拿不到 → 不渲染下拉（说不清"默认开在哪"时给下拉只会让人猜）。 */
  deployAccount?: string;
}) {
  const en = locale === "en";
  const p = action.params || {};
  /* 「开到哪个账号」（2026-09-07）—— 与 IM 侧的账号下拉同一个决策：
     目标账号原来是**隐式**的（agent 提议时按会话当前账号盖一个 `action.account_id`，
     卡上一个字都看不出来）。IM 侧 2026-09-07 现网实测到的故障就是这个形态：
     卡上写着账号 A、案例开在账号 B，而这种错只能靠事后去控制台看工单落在哪才发现。
     ⚠️ 默认值必须是 `action.account_id`（空 = 部署账号），这样"什么都不动直接提交"
        的行为与加下拉之前逐字相同。
     ⚠️ 数据在 `ChatApp` 里早就加载好了（`getAccountsFull`），这里不额外发请求。
     ⚠️ 后端 `POST /actions/execute` 的 `body.action.account_id` 已进 BFF 那道集中
        可见性门禁（`index.mjs` 的 `accountCandidates`）—— 这个下拉让客户直接控制
        那个键，所以门禁是它的前置条件，不是可选加固。 */
  const deployAcct = String(deployAccount || "").trim();
  const acctOptions = caseAccountOptions(accounts, deployAcct, en);
  // 只有一项的下拉是纯噪音 —— 单账号部署下整块不渲染，行为与改动前一致。
  const showAcct = acctOptions.length >= 2;
  const [acct, setAcct] = useState(() => {
    const stamped = String(action.account_id || "").trim();
    return stamped && acctOptions.some((o) => o.id === stamped) ? stamped : deployAcct;
  });
  // 预览页「确认创建」点过一次就锁（见 CaseReviewCard 上的说明：建案不可逆，
  // 宿主要 await 完才把 done 置上）。
  const [sending, setSending] = useState(false);
  const [subject, setSubject] = useState(String(p.subject || ""));
  const [serviceCode, setServiceCode] = useState(String(p.service_code || ""));
  const [categoryCode, setCategoryCode] = useState(String(p.category_code || ""));
  const [severity, setSeverity] = useState(String(p.severity_code || "normal"));
  // 语言默认**跟随用户提问语言**(不是 UI locale)：agent 通常已按问题语言给 p.language；
  // 若缺省则看问题文本(主题+背景+正文)——含中文字符→中文，否则英文。
  const [language, setLanguage] = useState(() => {
    if (p.language) return String(p.language);
    const qs = `${p.subject || ""} ${p.background || ""} ${p.communication_body || ""}`;
    return /[一-鿿]/.test(qs) ? "zh" : "en";
  });
  const [issueType, setIssueType] = useState(String(p.issue_type || "technical"));
  const [extra, setExtra] = useState("");
  const [services, setServices] = useState<SupportService[]>([]);
  const [svcLoading, setSvcLoading] = useState(true);
  // 目录拉不到的**原因**。"support_plan_required" = 这个账号开不了 case，直接换成提醒面板
  // （别让客户填完一整张表才在执行时吃报错）；其他原因只是这次没读到，表照常给。
  const [svcUnavailable, setSvcUnavailable] = useState("");
  const [preview, setPreview] = useState(false);
  // 服务下拉可搜索：AWS 有几百个服务，原生 select 难找。改用 input+datalist 输入即筛。
  // svcQuery = 输入框可见文本(服务名)；真正的值仍是 serviceCode，onChange 时按名字反查 code。
  const svcListId = useId();
  const [svcQuery, setSvcQuery] = useState("");

  // 拉服务目录(下拉数据源)。按 language 拉(label 本地化);失败→空(回退手填/仅现有值)。
  // 🔴 按**选中的账号**拉（2026-11-05）：支持计划闸门按调用方账号判。以前不带账号 = 用部署
  //    账号拉，部署账号没有计划时整张卡被换成「该账号暂不可用」，哪怕选的账号是 Enterprise。
  //    账号下拉一换就重拉一次；部署账号传空串（BFF 用本地凭证）。
  const catalogAcct = acct && acct !== deployAcct ? acct : "";
  useEffect(() => {
    let stop = false;
    setSvcLoading(true);
    getSupportServices(language, catalogAcct).then((res) => {
      if (stop) return;
      setServices(res.services);
      setSvcUnavailable(res.unavailable || "");
      setSvcLoading(false);
    }).catch(() => { if (!stop) setSvcLoading(false); });
    return () => { stop = true; };
  }, [language, catalogAcct]);

  // 模型给的 service_code 可能是编造的(如 amazon-ec2,真实是 amazon-elastic-compute-cloud-linux)。
  // 目录加载后若当前 code 不在目录里 → 按 token 重叠做**最佳匹配**映射到真实 code;匹配不到则清空,
  // 逼客户从下拉里选真实服务。
  useEffect(() => {
    if (!services.length || !serviceCode) return;
    if (services.some((s) => s.code === serviceCode)) return; // 已是真实 code
    const toks = serviceCode.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2);
    let best = "", bestScore = 0;
    for (const s of services) {
      const hay = (s.code + " " + s.name).toLowerCase();
      const score = toks.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0);
      if (score > bestScore) { bestScore = score; best = s.code; }
    }
    // 至少命中 2 个 token 才敢自动映射(如 elastic/compute/cloud/ec2);否则清空让客户选。
    setServiceCode(bestScore >= 2 ? best : "");
    setCategoryCode("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [services]);

  const cats = services.find((s) => s.code === serviceCode)?.categories || [];
  // 类别必填(AWS CreateCase 要求 service+category+issueType 合法组合)：目录加载后，
  // 若当前 category 不在该 service 名下(或为空) → 自动选第一个,避免"空类别→非法组合"报错。
  useEffect(() => {
    if (cats.length && !cats.some((c) => c.code === categoryCode)) {
      setCategoryCode(cats[0].code);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceCode, services]);
  const svcName = services.find((s) => s.code === serviceCode)?.name || serviceCode;
  // serviceCode 变化(初始/编造码映射/选择)时，把输入框可见文本同步成服务名。
  useEffect(() => { setSvcQuery(svcName); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [serviceCode, services.length]);
  // 输入框改动：按可见文本精确匹配服务名→反查 code(匹配到才算选中；没匹配上 code 清空、逼真选)。
  const onSvcInput = (v: string) => {
    setSvcQuery(v);
    const hit = services.find((s) => s.name === v);
    setServiceCode(hit ? hit.code : "");
    setCategoryCode("");
  };
  const catName = cats.find((c) => c.code === categoryCode)?.name || categoryCode;
  const sevLabel = (SEVERITY_OPTS.find((o) => o.code === severity) || SEVERITY_OPTS[1])[en ? "en" : "zh"];
  const baseBody = String(p.communication_body || "").trim();
  // 案例正文：有调查摘要(baseBody)→ 附加上下文拼在其前;无 baseBody(Cases 主题直接建案)→
  // 附加上下文本身就是正文。两者都空 → 用主题兜底(CreateCase 要求 body 非空,绝不发空)。
  const finalBody = baseBody
    ? (extra.trim()
        ? `=== ${en ? "Additional context from requester" : "客户补充说明"} ===\n${extra.trim()}\n\n${baseBody}`
        : baseBody)
    : (extra.trim() || subject.trim() || (en ? "(no details provided)" : "(未提供详情)"));

  // 必须选到**目录里真实存在**的 service（模型可能编造如 amazon-ec2）+ 一个 category，
  // 否则 CreateCase 报 "No service exists for combination"。目录还没加载完时不阻断（宽松）。
  const serviceValid = !services.length || services.some((s) => s.code === serviceCode);
  const categoryValid = !cats.length || cats.some((c) => c.code === categoryCode);
  // 无调查摘要(Cases 直接建案)时，问题描述(extra)必填 —— 否则正文只有主题、信息不足。
  const bodyOk = baseBody.length > 0 || extra.trim().length > 0;
  const canSubmit = subject.trim().length > 0 && serviceCode.trim().length > 0
    && serviceValid && categoryValid && bodyOk && !action.done;

  // 已建案:显示结果(复用 ActionCard 的结果区样式)。
  const r = action.result;
  if (action.done) {
    return (
      <div className="actcard done">
        <div className={"actcard-result" + (r?.ok ? " ok" : " fail")}>
          {r?.ok ? (
            <>
              <div className="actcard-result-title"><CheckCircle /> {en ? "Support case created" : "已成功创建 Support 案例"}
                {r.verified ? <span className="actcard-verified">{en ? "verified" : "已验证"}</span>
                  : <span className="actcard-verified pending">{en ? "status pending" : "状态待确认"}</span>}
              </div>
              {/* BFF 回放的既有结果（刷新页面 / 另开标签页后再点确认）。不说这一句，
                  用户会以为自己刚刚又开了一个案例。见 support.mjs 的幂等段。 */}
              {r.duplicate && <div className="actcard-status">{en
                ? "This is the existing result of the same request — nothing was created twice."
                : "这是同一请求的既有结果 —— 没有重复创建。"}</div>}
              {(r.displayId || r.caseId) && (
                <div className="actcard-caseid"><span>Case ID:</span>
                  <a href={caseUrl(r.displayId || r.caseId!)} target="_blank" rel="noopener noreferrer">{r.displayId || r.caseId}</a>
                  <span className="actcard-caseid-hint">{en ? "— open in AWS Console" : "— 在 AWS 控制台打开"}</span>
                </div>
              )}
            </>
          ) : (failureText(r, en))}
        </div>
      </div>
    );
  }

  // 这个账号的支持计划不含 Support API（Basic/Developer）→ **换成提醒**，而不是给一张
  // 填完必然失败的表。Agent 侧通常已在弹卡前就拦下（core.support_cases.case_capability），
  // 这里是兜底：跨账号切换、缓存过期、老版本 agent 都可能走到这。
  if (svcUnavailable === "support_plan_required") {
    return (
      <div className="casecard">
        <div className="casecard-h">
          <span className="casecard-badge">{en ? "Create support case" : "创建支持案例"}</span>
          <span className="casecard-hint">{en ? "Not available in this account" : "该账号暂不可用"}</span>
        </div>
        <div className="casecard-preview">
          {/* 多账号部署里留着账号下拉：选错了账号要能当场换一个（换了会按新账号重拉目录，
              通了就回到正常的表单），而不是只能关掉卡片。 */}
          {showAcct && (
            <label className="cf-field">
              <span>{en ? "Open in which account" : "开到哪个账号"} *</span>
              <select value={acct} onChange={(e) => setAcct(e.target.value)}>
                {acctOptions.map((o) => (
                  <option key={o.id} value={o.id}>{o.label}</option>
                ))}
              </select>
            </label>
          )}
          <div className="cf-prev-row"><InfoCircle />{" "}
            {en
              ? `This account${showAcct ? ` (${acct})` : ""}'s support plan doesn't include AWS Support API access, so a case can't be opened from here — it needs Business, Enterprise On-Ramp, or Enterprise.`
              : `这个账号${showAcct ? `（${acct}）` : ""}的支持计划不包含 AWS Support API 访问，因此无法从这里建案 —— 需要 Business、Enterprise On-Ramp 或 Enterprise 之一。`}
          </div>
          <div className="cf-prev-row">
            {en
              ? "You can still file it by hand in Support Center in the AWS console (on Basic, only account and billing questions), or upgrade the support plan and come back."
              : "你仍然可以在 AWS 控制台的 Support Center 手工提交（Basic 计划只能提账单与账户类问题），或升级支持计划后再回来建案。"}
          </div>
          <div className="casecard-foot">
            <a className="actbtn confirm" href="https://console.aws.amazon.com/support/home#/case/create"
              target="_blank" rel="noopener noreferrer">{en ? "Open Support Center" : "打开 Support Center"}</a>
            <button className="actbtn cancel" onClick={onCancel}>{en ? "Close" : "关闭"}</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="casecard">
      <div className="casecard-h">
        <span className="casecard-badge">{en ? "Create support case" : "创建支持案例"}</span>
        <span className="casecard-hint">{en ? "Review & confirm before submitting" : "提交前请核对信息"}</span>
      </div>

      {!preview ? (
        <div className="casecard-form">
          {/* 目录为空(非计划原因)时"服务"永远选不中 → 提交按钮永远灰着。把原因说出来，
              别让客户对着一个不能点的按钮猜。 */}
          {!svcLoading && !services.length && (
            <div className="cf-prev-row cf-warn">
              {en
                ? "Couldn't load the AWS service catalog, so Service can't be picked and the case can't be submitted from here. Try again in a moment, or file it in Support Center in the AWS console."
                : "没能加载 AWS 服务目录，因此「服务」选不了、也无法从这里提交案例。请稍后重试，或在 AWS 控制台的 Support Center 手工提交。"}
            </div>
          )}
          {/* 账号放**第一项**：这张表里只有它决定"这次写操作落在谁的账号上"。 */}
          {showAcct && (
            <label className="cf-field">
              <span>{en ? "Open in which account" : "开到哪个账号"} *</span>
              <select value={acct} onChange={(e) => setAcct(e.target.value)}>
                {acctOptions.map((o) => (
                  <option key={o.id} value={o.id}>{o.label}</option>
                ))}
              </select>
            </label>
          )}
          <label className="cf-field">
            <span>{en ? "Subject" : "主题"} *</span>
            <input value={subject} onChange={(e) => setSubject(e.target.value)}
              placeholder={en ? "One line describing the problem" : "一句话概括问题"} />
          </label>
          <div className="cf-row">
            <label className="cf-field">
              <span>{en ? "Service" : "服务"} *</span>
              {/* 可搜索：输入即筛(datalist 原生 type-to-filter)。选中真实服务名→反查 code。 */}
              <input
                list={svcListId}
                value={svcQuery}
                onChange={(e) => onSvcInput(e.target.value)}
                placeholder={svcLoading ? (en ? "loading…" : "加载中…") : (en ? "Type to search a service" : "输入以搜索服务")}
                autoComplete="off"
                className={serviceCode || !svcQuery ? "" : "cf-input-warn"}
              />
              <datalist id={svcListId}>
                {/* 只列目录里真实存在的服务(模型编造的 code 已在上面 effect 里映射/清空) */}
                {services.map((s) => <option key={s.code} value={s.name} />)}
              </datalist>
            </label>
            <label className="cf-field">
              <span>{en ? "Category" : "类别"} *</span>
              <select value={categoryCode} onChange={(e) => setCategoryCode(e.target.value)} disabled={!cats.length}>
                <option value="">{cats.length ? (en ? "Select a category" : "选择类别") : (en ? "Pick a service first" : "请先选服务")}</option>
                {cats.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
              </select>
            </label>
          </div>
          <div className="cf-row">
            <label className="cf-field">
              <span>{en ? "Case type" : "案例类型"}</span>
              <select value={issueType} onChange={(e) => setIssueType(e.target.value)}>
                {ISSUE_TYPE_OPTS.map((o) => <option key={o.code} value={o.code}>{en ? o.en : o.zh}</option>)}
              </select>
            </label>
            <label className="cf-field">
              <span>{en ? "Severity" : "严重级别"}</span>
              <select value={severity} onChange={(e) => setSeverity(e.target.value)}>
                {SEVERITY_OPTS.map((o) => <option key={o.code} value={o.code}>{en ? o.en : o.zh}</option>)}
              </select>
            </label>
            <label className="cf-field">
              <span>{en ? "Language" : "语言"}</span>
              <select value={language} onChange={(e) => setLanguage(e.target.value)}>
                {LANG_OPTS.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
              </select>
            </label>
          </div>
          <label className="cf-field">
            {/* 有调查摘要时这是"附加"; 无摘要(Cases 直接建案)时这就是问题描述本体 */}
            <span>{baseBody ? (en ? "Additional context (optional)" : "附加上下文（可选）") : (en ? "Problem description *" : "问题描述 *")}</span>
            <textarea value={extra} onChange={(e) => setExtra(e.target.value.slice(0, 2000))} rows={baseBody ? 3 : 5}
              placeholder={baseBody ? (en ? "Anything else AWS Support should know." : "还有什么想补充给 AWS Support 的。")
                : (en ? "Symptoms + expected vs actual + resource IDs / time window." : "现象 + 预期 vs 实际 + 相关资源 ID / 时间窗。")} />
            <span className="cf-count">{extra.length}/2000</span>
          </label>
          <div className="casecard-foot">
            <button className="actbtn cancel" onClick={onCancel}>{en ? "Cancel" : "取消"}</button>
            <button className="actbtn confirm" disabled={!canSubmit}
              onClick={() => setPreview(true)}>{en ? "Preview" : "预览"}</button>
          </div>
        </div>
      ) : (
        <div className="casecard-preview">
          {/* 确认页必须复述账号 —— 这是提交前最后一眼，而账号是唯一不可撤销的那一项
              （案例开错账号只能关掉重开）。 */}
          {showAcct && (
            <div className="cf-prev-row"><b>{en ? "Account" : "账号"}:</b>{" "}
              {(acctOptions.find((o) => o.id === acct) || { label: acct }).label}</div>
          )}
          <div className="cf-prev-row"><b>{en ? "Subject" : "主题"}:</b> {subject}</div>
          <div className="cf-prev-row"><b>{en ? "Case type" : "案例类型"}:</b> {(ISSUE_TYPE_OPTS.find((o) => o.code === issueType) || ISSUE_TYPE_OPTS[0])[en ? "en" : "zh"]}</div>
          <div className="cf-prev-row"><b>{en ? "Service" : "服务"}:</b> {svcName}{catName ? ` / ${catName}` : ""}</div>
          <div className="cf-prev-row"><b>{en ? "Severity" : "严重级别"}:</b> {sevLabel}</div>
          <div className="cf-prev-row"><b>{en ? "Language" : "语言"}:</b> {(LANG_OPTS.find((o) => o.code === language) || {}).label || language}</div>
          <div className="cf-prev-body"><b>{en ? "Case body" : "案例正文"}:</b><pre>{finalBody}</pre></div>
          <div className="casecard-foot">
            {/* 执行中不许回编辑页 —— 回去就把这一位重置了，等于把锁解开。 */}
            <button className="actbtn cancel" disabled={sending} onClick={() => setPreview(false)}>{en ? "Back to edit" : "返回修改"}</button>
            <button className="actbtn confirm" disabled={sending}
              onClick={() => { setSending(true); onSubmit({
                subject: subject.trim(), communication_body: finalBody,
                service_code: serviceCode, category_code: categoryCode,
                severity_code: severity, language, issue_type: issueType,
              // 下拉没渲染时回传 `undefined` → 宿主沿用 `action.account_id`（向后兼容）。
              }, showAcct ? acct : undefined); }}>
              {sending ? (en ? "Creating…" : "创建中…") : (en ? "Create case" : "确认创建")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** 写操作确认卡：展示将执行的操作 + 参数，需用户点确认才真执行（不可逆动作前必停）。 */
function ActionCard({ action, onConfirm, onCancel, locale, accounts, deployAccount }: {
  action: ProposedAction; onConfirm: () => void; onCancel: () => void; locale: string;
  accounts?: AccountInfo[]; deployAccount?: string;
}) {
  const en = locale === "en";
  // 见 CaseReviewCard 上的说明：done 要等宿主 await 完才置上，这一位负责挡住这段窗口。
  const [sending, setSending] = useState(false);
  const title = (ACTION_TITLE[action.type] || { zh: action.type, en: action.type })[en ? "en" : "zh"];
  const p = action.params || {};
  const r = action.result;
  return (
    <div className={"actcard" + (action.done ? " done" : "")}>
      <div className="actcard-h">
        <span className="actcard-badge">{en ? "Confirm action" : "需确认操作"}</span>
        <span className="actcard-title">{title}</span>
      </div>
      <div className="actcard-body">
        {action.summary && <div className="actcard-sum">{action.summary}</div>}
        {/* 关键参数预览 */}
        <div className="actcard-params">
          {p.subject != null && <div><b>{en ? "Subject" : "标题"}:</b> {String(p.subject)}</div>}
          {/* 回复 / 关闭只在案例所在的账号里有效（案例号是账号内的），所以这里**只显示、
              不给改**：多账号部署里不写出来，用户看不出这次写操作落在哪个账号（审查 B-1）。 */}
          {(() => {
            const dep = String(deployAccount || "").trim();
            const opts = caseAccountOptions(accounts, dep, en);
            return opts.length >= 2
              ? <div><b>{en ? "Account" : "账号"}:</b> {accountRowLabel(String(action.account_id || "").trim(), opts, dep)}</div>
              : null;
          })()}
          {p.case_id != null && <div><b>Case ID:</b> {String(p.case_id)}</div>}
          {p.severity_code != null && <div><b>{en ? "Severity" : "严重级别"}:</b> {String(p.severity_code)}</div>}
          {p.service_code != null && <div><b>{en ? "Service" : "服务"}:</b> {String(p.service_code)}</div>}
          {p.communication_body != null && (
            <div className="actcard-msg"><b>{en ? "Message" : "内容"}:</b><br />{String(p.communication_body)}</div>
          )}
        </div>
      </div>
      {!action.done ? (
        <div className="actcard-foot">
          <button className="actbtn cancel" disabled={sending} onClick={onCancel}>{en ? "Cancel" : "取消"}</button>
          <button className="actbtn confirm" disabled={sending}
            onClick={() => { setSending(true); onConfirm(); }}>
            {sending ? (en ? "Executing…" : "执行中…") : (en ? "Confirm & Execute" : "确认执行")}</button>
        </div>
      ) : (
        <div className={"actcard-result" + (r?.ok ? " ok" : " fail")}>
          {r?.ok ? (
            <>
              <div className="actcard-result-title">
                <CheckCircle /> {successMsg(action.type, en)}
                {r.verified
                  ? <span className="actcard-verified">{en ? "verified" : "已验证"}</span>
                  : <span className="actcard-verified pending">{en ? "status pending" : "状态待确认"}</span>}
              </div>
              {r.duplicate && <div className="actcard-status">{en
                ? "This is the existing result of the same request — nothing was executed twice."
                : "这是同一请求的既有结果 —— 没有重复执行。"}</div>}
              {r.status && (
                <div className="actcard-status">{en ? "Current status: " : "当前状态："}<b>{r.status}</b></div>
              )}
              {(r.displayId || r.caseId) && (
                <div className="actcard-caseid">
                  <span>Case ID:</span>
                  <a href={caseUrl(r.displayId || r.caseId!)}
                     target="_blank" rel="noopener noreferrer">{r.displayId || r.caseId}</a>
                  <span className="actcard-caseid-hint">{en ? "— click to open in AWS Console" : "— 点击在 AWS 控制台打开"}</span>
                </div>
              )}
            </>
          ) : (
            failureText(r, en)
          )}
        </div>
      )}
    </div>
  );
}

export default function Message({ m, onOpenSources, onOpenThinking, onConfirmAction, onCancelAction, onFollowup, accountLabel, accountIsMember, accounts, deployAccount, canCreateCase }: {
  /** `false` = 当前用户没有 `action:cases:create`（宿主按 /me/capabilities 算）。
   *  `undefined` = 不知道（能力集还没加载 / 老调用方）→ 照常给表单，后端把关。 */
  canCreateCase?: boolean;
  m: ChatMessage;
  onOpenSources: (m: ChatMessage) => void;
  onOpenThinking?: (m: ChatMessage) => void;
  // 第三个入参 = 开案例卡里那个账号下拉选中的账号（`undefined` = 下拉没渲染，
  // 宿主沿用 `action.account_id`）。
  onConfirmAction?: (idx: number, editedParams?: Record<string, unknown>, accountId?: string) => void;
  onCancelAction?: (idx: number) => void;
  onFollowup?: (prompt: string) => void;
  accountLabel?: string;   // 本回复针对的账号显示名（"名 · id"）；由父组件解析后传入。空=不显示(单账号部署)
  accountIsMember?: boolean; // true=成员账号(橙)；false=部署/management 账号(蓝)。用于徽标配色区分。
  accounts?: AccountInfo[];    // 开案例卡的账号下拉数据源（宿主早就加载好了，不在这里发请求）
  deployAccount?: string;      // 部署账号号码；空 = 不渲染那个下拉
}) {
  const t = useT();
  const { locale } = useLocale();
  const [copied, setCopied] = useState(false);

  const copy = () => {
    if (navigator.clipboard) navigator.clipboard.writeText(m.text).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  if (m.role === "user") {
    return (
      <div className="row user">
        <div className="msg">
          <div className="ts">{formatMessageTime(m.ts, locale)}</div>
          <p className="bubble">{m.text}</p>
          {/* 用户消息也提供复制按钮（与 assistant 一致） */}
          <div className="msgbar user">
            <button className={"mb-btn" + (copied ? " copied" : "")} title={copied ? t("msg.copied") : t("msg.copy")} onClick={copy}>
              <CopyIcon />
            </button>
          </div>
        </div>
      </div>
    );
  }

  // assistant
  // 「查看思考过程」入口 —— **两条 agent 路径共用这一个入口**（2026-09-04 需求：DevOps Agent 与
  // 普通对话的过程展示，样式和行为尽量一致）。差别只在点开哪份数据：
  // DevOps Agent 的 investigationSteps 与通用的 thinkingSteps 都进**同一个** ThinkingPanel
  // （见 ChatApp），所以面板里的图标、「进行中」脉冲、自动滚底、自动弹出也天然一致。
  // 计数取两者的最大值：DevOps 那条路径两者边流边写（带 text 的调查步骤也写进了思考时间线），
  // 不带 text 的只进 investigationSteps。步骤不落库（store.mjs 不存、ChatApp 的历史映射也不带），
  // 所以刷新后拉回来的历史回复两者都为空、没有这个入口。
  // 四条规矩，都是踩过的，别改回去：
  //   1) **自己独占一行**（外面套 .think-entry-row）—— .thinking 与 .think-entry 都是 inline-flex，
  //      不套块级容器就会和「… 正在思考 · 3s」挤到同一行。
  //   2) 位置在正文**上方**（处理中与出答案后都可见，长任务进行时就能点进去看过程），但要跟
  //      正文/思考态**留够间距**（见 .think-entry-row 的 margin），贴太近很难看。
  //   3) 一条回复**只出一个**入口 —— 两个同名按钮客户分不清该点哪个（曾经是「查看调查过程」+
  //      「查看思考过程」两个，一个在正文下一个在正文上，样式还不一样）。
  //      **模型思考（reasoning）同样只进侧边栏**：气泡里原来还有一个折叠灰字的「查看思考过程」，
  //      和这个入口同名、内容还是同一份（onReasoning 同时写两处）。Grok 的思考链是加密的、一直
  //      被丢弃，所以没人看见；2026-10-10 默认换成 Kimi K3 后（GLM 5.3 也一样）明文思考流了出来，
  //      每条回复都出现两个「查看思考过程」。已删掉气泡里那份，别再加回来。
  //   4) 样式要**低调**（.think-entry 纯文字灰链），不用带边框的卡片气泡 —— 客户反馈太抢眼。
  const entryCount = Math.max(m.thinkingSteps?.length ?? 0, m.investigationSteps?.length ?? 0);
  const thinkEntry = entryCount > 0 ? (
    <div className="think-entry-row">
      <button type="button" className="think-entry" onClick={() => onOpenThinking?.(m)}>
        <span className="think-entry-ic">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
        </span>
        {t("think.entry")}
        <span className="think-entry-count">{t("think.entry.count").replace("{n}", String(entryCount))}</span>
      </button>
    </div>
  ) : null;

  return (
    <div className="row bot">
      <div className="msg">
        <div className="ts">{formatMessageTime(m.ts, locale)}</div>

        {thinkEntry}

        {m.thinking ? (
          <div className="thinking">
            <PulseWave />
            {/* 处理中：有进度行(工具调用等)就显示"正在做什么"，否则显示"思考中"。
                文案已由后端按本轮语言给好（中问中答、英问英答）。 */}
            <span>{waitingText(m.progress, t("thinking"))}<span className="tk-dots" /></span>
            <span className="tk-sep">·</span>
            <span className="tk-time">{m.thinkElapsed ?? 0}s</span>
          </div>
        ) : (
          <>
            <div className={"md" + (m.streaming ? " typing" : "")}>
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  // 所有链接新标签打开，避免在 SPA 内导航丢失会话
                  a: ({ ...props }) => <a target="_blank" rel="noopener noreferrer" {...props} />,
                  // ```chart 围栏 → 内联图表（解析失败原样显示代码，fail-open）。
                  // 流式输出中不渲染图（半截 JSON 每 token 重 parse 会闪），显示占位，输出完成后一次成图。
                  code: ({ className, children, ...props }) => {
                    if (/language-chart/.test(className || "")) {
                      if (m.streaming) {
                        return <div style={{ padding: "12px", opacity: 0.6, fontSize: 12 }}>📊 图表生成中…</div>;
                      }
                      const spec = tryParseChartSpec(String(children));
                      if (spec) return <ChartBlock spec={spec} />;
                    }
                    return <code className={className} {...props}>{children}</code>;
                  },
                }}
              >{linkifyCaseIds(stripThinking(m.text))}</ReactMarkdown>
            </div>
            {/* 调查过程入口不在这里 —— 已与「查看思考过程」合并成正文**上方**的唯一入口（见上面
                thinkEntry）。别再在正文下面加第二个过程入口。 */}
            {/* 待确认写操作（创建/回复/关闭 case）确认卡 */}
            {!m.streaming && m.actions && m.actions.length > 0 && (
              <div className="action-cards">
                {m.actions.map((a, i) => (
                  // 没有建案权限：还没执行过的建案卡换成提醒（执行过的照常显示结果）。
                  (a.type === "create_case_form" || a.type === "create_case_review")
                    && !a.done && canCreateCase === false
                    ? <CaseNoPermissionCard key={i} locale={locale} onCancel={() => onCancelAction?.(i)} />
                    : a.type === "create_case_form"
                    ? <CaseFormCard key={i} action={a} locale={locale}
                        accounts={accounts} deployAccount={deployAccount}
                        onSubmit={(edited, acctId) => onConfirmAction?.(i, edited, acctId)}
                        onCancel={() => onCancelAction?.(i)} />
                    : a.type === "create_case_review"
                    ? <CaseReviewCard key={i} action={a} locale={locale}
                        accounts={accounts} deployAccount={deployAccount}
                        onConfirm={(acctId) => onConfirmAction?.(i, undefined, acctId)}
                        onCancel={() => onCancelAction?.(i)} />
                    : <ActionCard key={i} action={a}
                        accounts={accounts} deployAccount={deployAccount}
                        onConfirm={() => onConfirmAction?.(i)}
                        onCancel={() => onCancelAction?.(i)} locale={locale} />
                ))}
              </div>
            )}
            {/* 快捷后续按钮：url 型=新标签打开(如"去 DevOps 后台生成缓解方案")；
                prompt 型=向对话发预设 prompt(如转人工支持)。 */}
            {!m.streaming && m.followups && m.followups.length > 0 && (
              <div className="followups">
                {m.followups.map((f, i) => (
                  f.url
                    ? <a key={i} className="followup-btn" href={f.url} target="_blank" rel="noopener noreferrer">{f.label}</a>
                    : <button key={i} type="button" className="followup-btn"
                        onClick={() => f.prompt && onFollowup?.(f.prompt)}>{f.label}</button>
                ))}
              </div>
            )}
            {!m.streaming && (
              /* 回复页脚**只有一行**：复制 / Sources / 署名(模型 · tokens) / 账号 ID。
                 以前是两行（署名单独一行 + 按钮一行），气泡下面留两条横向噪音；合成一行后
                 视觉安静得多。顺序按"操作 → 出处 → 谁答的 → 针对哪个账号"。
                 「DevOps 对话」/「深度调查」的回复走的也是这个页脚，所以它们同样是一行。 */
              <div className="msgbar">
                <button className={"mb-btn" + (copied ? " copied" : "")} title={copied ? t("msg.copied") : t("msg.copy")} onClick={copy}>
                  <CopyIcon />
                </button>
                {m.sources && m.sources.length > 0 && (
                  <button className="mb-btn" onClick={() => onOpenSources(m)}>
                    <SourcesIcon /> {t("msg.sources")} <span className="mb-count">{m.sources.length}</span>
                  </button>
                )}
                {/* 门条件带上 m.via：DevOps 对话的回答署名不依赖 m.model（它可能是空的，
                    因为那轮压根没用本地模型），只看 via 就能署名 "AWS DevOps Agent"。 */}
                {(m.model || m.via) && (() => {
                  const sig = modelSignature(m.model, m.usage, m.via);
                  return sig ? <span className="modelsig">{sig}</span> : null;
                })()}
                {/* 账号：多账号可切换,历史回复标明本次提问针对的账号(含 management/部署账号,
                    频繁切换时才看得出区别)。只显示 12 位 ID —— 账号名在这一行里最长、又最没有
                    信息量（真正能定位资源的是 ID）。
                    **不是徽标**：外边框+胶囊底在一行页脚里比署名重得多，读起来像个可点的东西
                    （它不可点）。改成与署名同款的普通文字，只留一颗小圆点承载"成员账号=橙 /
                    部署·management=蓝"这唯一一条颜色信息。 */}
                {/* 🔴 **STAROps 那条不显示账号**（2026-09-13）：这一行的账号是 **AWS** 账号 ID，
                    而这条回答来自客户自己的**阿里云**数字员工。两个云的账号挨着写在同一行，
                    读出来就是「这条阿里云回答对应 AWS 账号 1234…」—— 是**假信息**，而且是
                    "发出去就改不了"的那一类（客户会拿这个 ID 去核对 / 贴进工单）。
                    阿里云账号 UID 这条路径上**拿不到**，也不该拿：唯一带着它的是 STAROps 的
                    workspace 值，而那个值是**管理员专属**、不回给非管理员的。
                    所以宁可什么都不写，也不要写一个错的云的账号。别顺手把这个门条件删掉。 */}
                {accountLabel && m.via !== "starops" && (() => {
                  const tone = accountIsMember ? "var(--orange)" : "var(--blue)";
                  return (
                    <span className="mb-acct" title={locale === "en" ? "This answer is for this AWS account" : "本回复针对该 AWS 账号的提问"}>
                      <span className="mb-acct-dot" style={{ background: tone }} />
                      {accountLabel}
                    </span>
                  );
                })()}
                {/* STAROps 那一位放**数字员工 ID**（占的就是上面账号 ID 的位置）：一个阿里云
                    账号可以有多个数字员工，纳管范围与答题能力都不同，所以"谁答的"这条坐标
                    必须精确到员工，光写 "Alibaba Cloud STAROps" 不够。
                    ⚠️ 值来自**这一轮**（BFF 的 `via` 事件 + 逐条落库），不是读当前配置 ——
                    管理员换过员工之后，历史回复仍显示当时那一个，否则又是一条假信息。
                    class 故意**不叫** mb-acct：那个 class 在测试里是"AWS 账号 ID"的同义词，
                    共用会让"STAROps 页脚不许出现 AWS 账号"那条断言失去意义。 */}
                {m.via === "starops" && m.staropsEmployee && (
                  <span className="mb-emp"
                    title={locale === "en"
                      ? "The Alibaba Cloud STAROps digital employee that answered (its ID)"
                      : "回答这条的阿里云 STAROps 数字员工（ID）"}>
                    <span className="mb-emp-dot" />
                    {m.staropsEmployee}
                  </span>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
