/**
 * 「高负载」页的表格视图（2026-11 改版：按发现日期找问题）。
 *
 * ## 四列，每列只说一件事
 *
 * ```
 * 资源      严重度 · 名字 · 规格 / 服务 · 账号 · 区域
 * 指标      指标名 · 小条 · 数值 / 阈值 · 这是哪天的值
 * 现在      今天仍越线 / 已不越线，仍接近阈值 / 没有新数据 / 已解决 …（事实，不是状态机的词）
 * AI 建议   AI 的原话（建议或原因），不是「确有劣化 / 预期行为」这种分类词
 * ```
 *
 * 🔴 改前的列是「严重度 + 长期高位/缓解中 · 已持续 18 天 · AI 判读：确有劣化」。客户原话：
 *    「你凭什么帮客户定义高位、预期行为，还是劣化？劣化是怎么劣化？云里雾里。」
 *    - `chronic` 叫「长期高位」，真实含义是**已经不越线**、只是余量还没回到安全区
 *    - 「已持续 18 天」与「截至 10/29」并排，互相矛盾
 *    - 分类词把 AI 给的原因和建议压成一个词
 *
 * ## 不变的约定（与 IdleTable 同一套）
 *
 * - 一行一台资源：同一台多个指标越线 → 最紧要那条当主行，其余在指标列挂「+N」
 * - 整行是一个按钮：`role="button"` + `tabIndex` + Enter / Space；
 *   `data-finding-id` 是这一行打开的那条（primary），深链与测试靠它定位
 * - 缺失的数字不渲染成 0；「高于 / 低于」只读后端 `direction`
 */

import { useEffect, useRef } from "react";

import type { FindingRow } from "../../api/inspection";
import { capacityText, degradeTitle, evidenceText, judgementState, staleEvidenceText,
} from "./format";
import { type NowTone, nowState, valueDateText } from "./highLoadDays";
import { metricName, monthDay } from "./highLoadUtil";
import { groupByResource, type ResourceGroup, serviceColor, serviceLabel } from "./idleTableUtil";
import { SevTag } from "./tableParts";
import { C, SEV_COLOR } from "./tokens";

const ROW_H = 62;

const headCell: React.CSSProperties = {
  fontSize: 12, color: C.muted, fontWeight: 500, whiteSpace: "nowrap",
  overflow: "hidden", textOverflow: "ellipsis",
};
const cell: React.CSSProperties = {
  minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
};
const line2: React.CSSProperties = {
  ...cell, fontSize: 12, color: C.muted, marginTop: 5,
};

/** 1180px 内容区下：资源 300 · 指标 230 · 现在 170 · AI 建议其余。 */
const COLS = "minmax(260px,1.35fr) minmax(210px,1fr) 170px minmax(220px,1.4fr) 12px";
const GAP = 18;

const NOW_COLOR: Record<NowTone, string> = {
  over: "#c2410c", near: C.amber, below: C.amber, stale: C.muted,
  gone: C.amber, excluded: C.muted, fixed: "var(--green)",
};

export default function HighLoadTable({
  rows, zh, t, highlight, showAccount, onOpen, isJudged, goneDate, today, showFirstSeen = false,
}: {
  rows: FindingRow[];
  zh: boolean;
  t: (k: string) => string;
  highlight: string;
  showAccount: boolean;
  onOpen: (f: FindingRow) => void;
  isJudged: (f: FindingRow) => boolean;
  /** 资源已不存在时返回核实日期（可能是空串），否则 null。 */
  goneDate?: (f: FindingRow) => string | null;
  /** 读侧的今天（`FindingsData.today`）。 */
  today: string;
  /** 「全部未解决」视图：「现在」一列附上首次发现日（这一天视图里不用重复写）。 */
  showFirstSeen?: boolean;
}) {
  const groups = groupByResource(rows);
  return (
    /* ⚠️ 窄屏横向滚动，而不是把列挤坏：每列都是单行省略，列宽有下限。 */
    <div style={{
      border: `1px solid ${C.line}`, borderRadius: 10, overflowX: "auto",
      background: C.card,
    }}>
      <div style={{ minWidth: 960 }}>
        <div aria-hidden="true" style={{
          display: "grid", gridTemplateColumns: COLS, columnGap: GAP,
          alignItems: "center", height: 40, padding: "0 20px",
          borderBottom: `1px solid ${C.line}`,
          background: "color-mix(in srgb, var(--text) 3%, transparent)",
        }}>
          <span style={headCell}>{zh ? "资源" : "Resource"}</span>
          <span style={headCell}>{zh ? "指标" : "Metric"}</span>
          <span style={headCell}>{zh ? "现在" : "Now"}</span>
          <span style={headCell}>{zh ? "AI 建议" : "AI suggestion"}</span>
          <span />
        </div>
        {groups.map((g, i) => (
          <HighRow key={g.key} g={g} zh={zh} t={t} today={today}
            last={i === groups.length - 1} showFirstSeen={showFirstSeen}
            highlighted={!!highlight
              && [g.primary, ...g.others].some((f) => f.finding_id === highlight)}
            showAccount={showAccount} onOpen={() => onOpen(g.primary)}
            judged={isJudged(g.primary)} gone={goneDate?.(g.primary) ?? null} />
        ))}
      </div>
    </div>
  );
}

function HighRow({
  g, zh, t, today, last, highlighted, showAccount, showFirstSeen, onOpen, judged, gone,
}: {
  g: ResourceGroup;
  zh: boolean;
  t: (k: string) => string;
  today: string;
  last: boolean;
  highlighted: boolean;
  showAccount: boolean;
  showFirstSeen: boolean;
  onOpen: () => void;
  judged: boolean;
  gone: string | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const f = g.primary;
  const now = nowState(f, { today, gone, zh });
  const done = now.tone === "fixed";

  useEffect(() => {
    if (!highlighted || !ref.current) return;
    ref.current.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [highlighted]);

  const first = f.first_seen_date
    ? (zh ? `${monthDay(f.first_seen_date)} 起` : `since ${monthDay(f.first_seen_date)}`) : "";
  const nowSub = [now.sub, showFirstSeen ? first : ""].filter(Boolean).join(" · ");

  return (
    <div ref={ref} data-finding-id={f.finding_id}
      data-highlighted={highlighted ? "1" : undefined}
      data-now={now.tone}
      className="insp-trow"
      role="button" tabIndex={0}
      aria-label={zh ? `${f.instance} 的巡检详情` : `Inspection details for ${f.instance}`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        onOpen();
      }}
      style={{
        display: "grid", gridTemplateColumns: COLS, columnGap: GAP,
        alignItems: "center", minHeight: ROW_H, padding: "9px 20px",
        borderBottom: last ? undefined : `1px solid ${C.line}`,
        boxShadow: highlighted ? `inset 3px 0 0 ${C.blue}` : undefined,
        background: highlighted ? "color-mix(in srgb, var(--blue) 7%, transparent)"
          : done ? "color-mix(in srgb, var(--text) 2%, transparent)" : undefined,
      }}>
      {/* ── 资源：严重度 + 名字 + 规格 / 服务 · 账号 · 区域 ── */}
      <div style={{ minWidth: 0 }}>
        <div style={{ ...cell, display: "flex", alignItems: "center", gap: 8 }}>
          <SevTag sev={f.severity} label={t(`insp.sev.${f.severity}`)} small />
          <span title={f.instance} style={{
            fontSize: 13.5, fontWeight: 600, color: done ? C.muted : C.text,
            flex: "0 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis",
          }}>{f.instance}</span>
          {f.instance_class && (
            <span title={f.instance_class} style={{
              fontSize: 12, color: C.muted, flex: "0 100 auto", minWidth: 0,
              overflow: "hidden", textOverflow: "ellipsis",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
            }}>{f.instance_class}</span>
          )}
        </div>
        <div style={{ ...line2, display: "flex", alignItems: "center", gap: 6 }}>
          <span aria-hidden="true" style={{
            width: 7, height: 7, borderRadius: 2, flexShrink: 0,
            background: serviceColor(f.service),
          }} />
          <span>{serviceLabel(f.service)}</span>
          {/* ⚠️ 账号带 `title`：跨账号时它是区分同名实例的唯一线索（测试也按它找）。 */}
          {showAccount && <span>·</span>}
          {showAccount && <span title={zh ? "所属账号" : "Account"}
            style={{ fontVariantNumeric: "tabular-nums" }}>{f.account_id || "—"}</span>}
          {f.region && <span>· {f.region}</span>}
        </div>
      </div>

      <MetricCell f={f} others={g.others} zh={zh} today={today} done={done} />

      {/* ── 现在 ── */}
      <div style={{ minWidth: 0 }}>
        <div style={{ ...cell, display: "flex", alignItems: "center", gap: 7,
          fontSize: 12.5, fontWeight: 600, color: f.severity === "CRITICAL" && now.tone === "over"
            ? C.red : NOW_COLOR[now.tone] }}>
          <span aria-hidden="true" style={{
            width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
            background: f.severity === "CRITICAL" && now.tone === "over"
              ? C.red : NOW_COLOR[now.tone],
          }} />
          {now.label}
        </div>
        {nowSub && <div style={line2} title={nowSub}>{nowSub}</div>}
      </div>

      <AdviceCell f={f} zh={zh} t={t} judged={judged} />

      <span aria-hidden="true" className="insp-chev"
        style={{ color: C.muted, fontSize: 16, lineHeight: 1 }}>›</span>
    </div>
  );
}

/**
 * 指标那一格：`指标名 ▬▬| 92.4%` / `阈值 高于 80% · 今天的值`。
 *
 * 🔴 数字不是今天的要写出是哪天的（`chronic` / `resolving` 保留的是最后一次越线时的值），
 *    改前只有一个「截至 10/29」小标，与「已持续 18 天」并排读起来互相矛盾。
 */
function MetricCell({ f, others, zh, today, done }: {
  f: FindingRow; others: FindingRow[]; zh: boolean; today: string; done: boolean;
}) {
  const ev = evidenceText(f, zh);
  const cap = capacityText(f);
  const when = valueDateText(f, today, zh);
  /** 证据比最后一次评估还旧（chronic / resolving 留着的上一次越线的数字）→ 整句进 title。 */
  const stale = staleEvidenceText(f, zh);
  const old = !!when && when !== (zh ? "今天的值" : "today");
  const color = old ? C.amber : (SEV_COLOR[f.severity] ?? C.muted);
  const rel = ev ? (ev.relation ? `${ev.relation} ${ev.threshold}`
    : (zh ? `阈值 ${ev.threshold}` : `threshold ${ev.threshold}`)) : "";
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ ...cell, display: "flex", alignItems: "center", gap: 8 }}>
        <span title={f.metric || undefined} style={{
          fontSize: 12.5, color: C.muted, flex: "0 1 auto", minWidth: "4.2em",
          overflow: "hidden", textOverflow: "ellipsis",
        }}>{metricName(f, zh)}</span>
        {/* 百分比指标给一根带阈值刻度的小条。⚠️ 只对 `%` 画 —— 字节 / 计数 / 秒
            没有 0~100 的天然刻度，硬画会误导。 */}
        {ev && f.unit === "%" && f.observed_value !== null && f.threshold_value !== null && (
          <span aria-hidden="true" style={{
            width: 44, height: 6, borderRadius: 3, flex: "none",
            background: C.line, position: "relative", overflow: "hidden",
          }}>
            <span style={{
              position: "absolute", left: 0, top: 0, bottom: 0, borderRadius: 3,
              width: `${Math.max(2, Math.min(100, f.observed_value))}%`, background: color,
            }} />
            <span style={{
              position: "absolute", top: 0, bottom: 0, width: 2,
              left: `calc(${Math.max(0, Math.min(100, f.threshold_value))}% - 1px)`,
              background: "var(--text)", opacity: .5,
            }} />
          </span>
        )}
        {ev && (
          <b title={cap ?? undefined} style={{ flex: "none", fontSize: 14, fontWeight: 700,
            color, fontVariantNumeric: "tabular-nums" }}>{ev.value}</b>
        )}
        {!ev && done && (
          <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--green)" }}>
            {zh ? "已回到阈值内" : "back in range"}
          </span>
        )}
        {/* 比 `Tag` 窄一号：它只是「还有几条」的提示，不该和数值抢位置。 */}
        {others.length > 0 && (
          <span title={(zh ? "同一台还有：" : "Also on this resource: ")
              + others.map((x) => metricName(x, zh)).join(zh ? "、" : ", ")}
            style={{
              flex: "none", height: 20, padding: "0 6px", borderRadius: 5,
              display: "inline-flex", alignItems: "center", fontSize: 11.5, fontWeight: 500,
              color: C.muted, background: "color-mix(in srgb, var(--text) 7%, transparent)",
            }}>+{others.length}</span>
        )}
      </div>
      {(rel || when) && (
        <div style={line2} title={rel || undefined}>
          {rel}
          {rel && when ? " · " : ""}
          {when && <span title={stale ?? undefined} aria-label={stale ?? undefined}
            style={{ color: old ? C.amber : undefined }}>{when}</span>}
        </div>
      )}
    </div>
  );
}

/**
 * AI 建议那一格。
 *
 * 🔴 写 AI 的**原话**（BFF `adviceOf` 取的建议，没有建议时取原因），不写 verdict 的译名。
 *    分类词「确有劣化 / 预期行为」等于替客户下了定义；原话让客户自己判断。
 * ⚠️ 判读的七档状态仍然来自 `judgementState`（与抽屉同源）。
 */
function AdviceCell({ f, zh, t, judged }: {
  f: FindingRow; zh: boolean; t: (k: string) => string; judged: boolean;
}) {
  const state = judgementState(f, { dispatched: judged });
  const clamp: React.CSSProperties = {
    fontSize: 12.5, lineHeight: 1.55, color: C.text, minWidth: 0,
    display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical",
    overflow: "hidden", wordBreak: "break-word",
  };
  const note = (text: string, color: string, title?: string) => (
    <div style={{ ...clamp, color }} title={title}>{text}</div>
  );
  if (state === "ok") {
    const text = f.ai_action || f.ai_summary || "";
    const full = [f.ai_summary, f.ai_action].filter(Boolean).join("\n");
    return (
      <div style={{ minWidth: 0 }}>
        {text
          ? <div style={clamp} title={full}>
              {text}
              {f.ai_action && f.ai_downtime === "yes" && (
                <span style={{ color: C.amber, marginLeft: 4 }}>{zh ? "（需停机）" : "(downtime)"}</span>
              )}
            </div>
          : note(zh ? "已有分析 · 点开看" : "Analysis ready · open to read", C.muted)}
        {f.da_gate_trustworthy === false && (
          <div style={{ fontSize: 11.5, color: C.red, marginTop: 3 }}
            title={degradeTitle(f, zh, t)}>{t("insp.gate.badgeUntrusted")}</div>
        )}
        {/* 门禁有保留意见：细节在抽屉里逐条列，这里只给一个能悬停的提示。
            ⚠️ 条数进 `aria-label`（读屏与测试按它找）。 */}
        {f.da_gate_trustworthy === true && (f.da_degradations?.length ?? 0) > 0 && (
          <div title={degradeTitle(f, zh, t)}
            aria-label={t("insp.gate.badgeCaveats")
              .replace("{n}", String(f.da_degradations?.length ?? 0))}
            style={{ fontSize: 11.5, color: C.amber, marginTop: 3 }}>
            ⚠ {zh ? "判读有保留意见" : "with caveats"}
          </div>
        )}
      </div>
    );
  }
  if (state === "pending") {
    return note(zh ? "⏳ 分析中，几分钟后回来" : "⏳ Analysing, back in a few minutes", C.blue,
      t("insp.judge.dispatched"));
  }
  if (state === "failed") return note(t("insp.judge.failed"), C.amber);
  if (state === "partial") {
    return note(zh ? "分析原文没能按资源切开 · 点开看" : "Raw analysis only · open to read", C.amber);
  }
  if (state === "missing") {
    return note(zh ? "没有分析 · 可在详情里发起" : "No analysis · request one in details", C.amber);
  }
  // rule / not_needed：确定性结论（同形态沿用 / 已知模式）
  return f.conclusion ? note(f.conclusion, C.muted) : note("—", C.muted);
}
