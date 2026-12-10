/**
 * 高负载页「按发现日期找问题」的纯函数（2026-11 改版）。
 *
 * ## 为什么这一页按日期组织
 *
 * 客户原话：「客户甚至没有办法去按照日期查哪天出了哪些高危问题……根本无法从这四五十条
 * 里面找到昨天出现的问题。」改前一页 43 行按「严重度 → 已持续天数」降序排，新出现的
 * 反而沉到最下面，只靠一个「新增」小标签区分。
 *
 * ```
 * 日历每格的数字 = 那天**第一次发现**的台数（同一台多个指标越线算一台）
 * 点一天        → 列表只列那天第一次发现的
 * 「现在」一列   → 事实（今天仍越线 / 已不越线 / 没有新数据 / 已解决），不是状态机的词
 * ```
 *
 * 🔴 「长期高位」「缓解中」这类状态词不再上表格：`chronic` 的真实含义是「连续 2 轮
 *    **已经不越线**，只是余量还没回到安全区」，字面意思正好反了。
 *
 * ⚠️ 单独成文件：组件文件只导出组件（react-refresh 的约定）。
 * ⚠️ 日期一律是 `YYYY-MM-DD`（UTC，与后端 `first_seen_date` / `last_run_date` 同一个时钟），
 *    运算用 UTC 解析 —— 本地时区会在跨日边界上差一天。
 */

import type { FindingRow, RunDay } from "../../api/inspection";
import { isStale } from "./format";
import { monthDay } from "./highLoadUtil";
import { resourceKey } from "./idleTableUtil";

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` → UTC 毫秒。坏值 → NaN。 */
function ms(iso: string): number {
  return Date.parse(`${String(iso || "").slice(0, 10)}T00:00:00Z`);
}

/** UTC 毫秒 → `YYYY-MM-DD`。 */
function iso(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  const t = ms(day);
  return Number.isFinite(t) ? iso(t + n * DAY_MS) : day;
}

/** 0 = 周日 … 6 = 周六（UTC）。 */
export function weekdayOf(day: string): number {
  return new Date(ms(day)).getUTCDay();
}

const WD_ZH = "日一二三四五六";
const WD_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** 「今天 · 11/2 周一」/「昨天 · 11/1 周日」/「10/29 周四」。 */
export function dayTitle(day: string, today: string, zh: boolean): string {
  const w = weekdayOf(day);
  const base = zh ? `${monthDay(day)} 周${WD_ZH[w]}` : `${WD_EN[w]} ${monthDay(day)}`;
  if (day === today) return zh ? `今天 · ${base}` : `Today · ${base}`;
  if (day === addDays(today, -1)) return zh ? `昨天 · ${base}` : `Yesterday · ${base}`;
  return base;
}

/**
 * 日历的 35 格：5 周、周日起头，第 `page` 页（0 = 含今天那一周在最后一行）。
 */
export const CAL_WEEKS = 5;
export function calendarDays(today: string, page = 0): string[] {
  const endWeekStart = addDays(today, -weekdayOf(today) - page * CAL_WEEKS * 7);
  const start = addDays(endWeekStart, -(CAL_WEEKS - 1) * 7);
  return Array.from({ length: CAL_WEEKS * 7 }, (_, i) => addDays(start, i));
}

/** 一天的发现量。全部按**台**算。 */
export interface DayStat {
  /** 那天第一次发现的台数（含已解决的 —— 发现过就是发现过）。 */
  n: number;
  /** 其中还没解决、还需要处置的台数。 */
  open: number;
  /** 其中有没解决的紧急。 */
  crit: boolean;
}

/**
 * 按首次发现日聚合。
 *
 * ⚠️ 一台资源两个指标在不同天首次越线 → 两天各算一次（各自那天它确实是新问题）。
 * ⚠️ `inactive`（资源已不存在 / 已移出巡检范围）的算进 `n`，不算进 `open`。
 */
export function dayStats(
  rows: FindingRow[], inactive: (f: FindingRow) => boolean,
): Map<string, DayStat> {
  const all = new Map<string, Set<string>>();
  const open = new Map<string, Set<string>>();
  const crit = new Set<string>();
  for (const f of rows) {
    const d = String(f.first_seen_date || "").slice(0, 10);
    if (!d) continue;
    const k = resourceKey(f);
    if (!all.has(d)) all.set(d, new Set());
    all.get(d)!.add(k);
    if (f.state !== "resolved" && !inactive(f)) {
      if (!open.has(d)) open.set(d, new Set());
      open.get(d)!.add(k);
      if (f.severity === "CRITICAL") crit.add(d);
    }
  }
  const out = new Map<string, DayStat>();
  for (const [d, s] of all) {
    out.set(d, { n: s.size, open: open.get(d)?.size ?? 0, crit: crit.has(d) });
  }
  return out;
}

/** 某天的巡检情况 → 日历格子上的一句话。空串 = 正常跑完了，不标。 */
export type RunMark = "" | "none" | "failed" | "running" | "partial";
export function runMark(rd: RunDay | undefined): { mark: RunMark; missing: number } {
  if (!rd || rd.expected <= 0) return { mark: "", missing: 0 };
  if (rd.ran === 0) {
    if (rd.running > 0) return { mark: "running", missing: 0 };
    return { mark: rd.failed > 0 ? "failed" : "none", missing: rd.expected };
  }
  const missing = rd.expected - rd.ran - rd.running;
  return missing > 0 ? { mark: "partial", missing } : { mark: "", missing: 0 };
}

/**
 * 默认选中哪一天：最近一次**正式巡检跑过**的那天（日历拿不到时用今天）。
 * ⚠️ 不是「最近一个有新发现的日子」：今天跑完了、没有新问题，那就是客户要知道的事。
 */
export function defaultDay(today: string, runDays: RunDay[] | null | undefined): string {
  if (!runDays?.length) return today;
  const ran = runDays.filter((r) => r.ran > 0 && r.date <= today)
    .map((r) => r.date).sort();
  return ran.length ? ran[ran.length - 1] : today;
}

/** 早于 `day` 的最近一个有新发现的日子（空态里的「去看 10/29」）。 */
export function previousDayWithNew(day: string, stats: Map<string, DayStat>): string {
  let best = "";
  for (const [d, s] of stats) if (s.n > 0 && d < day && d > best) best = d;
  return best;
}

/** 截至今天往前 `n` 天（含今天）第一次发现的台数。 */
export function newInLastDays(
  rows: FindingRow[], today: string, n: number,
): number {
  const from = addDays(today, -(n - 1));
  const keys = new Set<string>();
  for (const f of rows) {
    const d = String(f.first_seen_date || "").slice(0, 10);
    if (d && d >= from && d <= today) keys.add(`${d}#${resourceKey(f)}`);
  }
  return keys.size;
}

// ---------------------------------------------------------------------------
// 「现在」一列
// ---------------------------------------------------------------------------

/**
 * 这一条**现在**怎么样。只说事实，不用状态机的词。
 *
 * ```
 * over       今天（或最近一次评估那天）仍越线          new / active
 * near       已不越线，仍接近阈值                      chronic
 * below      最近一次没越线，再观察一天                 resolving
 * stale      没有新数据（之后的正式巡检没评估到它）
 * gone       资源已不存在
 * excluded   已移出巡检范围（等下一次正式巡检关闭）
 * fixed      已解决
 * ```
 */
export type NowTone = "over" | "near" | "below" | "stale" | "gone" | "excluded" | "fixed";

export const NOW_ORDER: Record<NowTone, number> = {
  over: 0, near: 1, below: 2, stale: 3, gone: 4, excluded: 5, fixed: 9,
};

export function nowState(f: FindingRow, {
  today, gone, zh,
}: { today: string; gone: string | null; zh: boolean }): {
  tone: NowTone; label: string; sub: string;
} {
  const run = String(f.last_run_date || "").slice(0, 10);
  const onDay = (zhTxt: string, enTxt: string) => (run && run !== today
    ? (zh ? `${monthDay(run)} ${zhTxt}` : `${enTxt} on ${monthDay(run)}`)
    : (zh ? `今天${zhTxt}` : `${enTxt} today`));
  if (f.state === "resolved") {
    const sub = f.resolution_kind === "out_of_scope"
      ? (zh ? "移出了巡检范围" : "removed from scope")
      : f.resolution_kind === "resource_gone"
        ? (zh ? "资源已删除" : "resource deleted")
        : (run ? (zh ? `${monthDay(run)} 回到阈值内` : `back in range ${monthDay(run)}`) : "");
    return { tone: "fixed", label: zh ? "已解决" : "Resolved", sub };
  }
  if (gone !== null) {
    return {
      tone: "gone", label: zh ? "资源已不存在" : "Resource gone",
      sub: gone ? (zh ? `${monthDay(gone)} 核实` : `checked ${monthDay(gone)}`) : "",
    };
  }
  if (f.excluded_by) {
    return {
      tone: "excluded", label: zh ? "已移出巡检范围" : "Out of scope",
      sub: zh ? "下一次正式巡检会关闭它" : "closes on the next official run",
    };
  }
  if (isStale(f)) {
    return {
      tone: "stale", label: zh ? "没有新数据" : "No new data",
      sub: run ? (zh ? `${monthDay(run)} 之后没评估到它` : `not evaluated since ${monthDay(run)}`) : "",
    };
  }
  if (f.state === "chronic") {
    const ev = String(f.evidence_as_of || "").slice(0, 10);
    return {
      tone: "near", label: zh ? "已不越线，仍接近阈值" : "Back under, still close",
      sub: ev ? (zh ? `${monthDay(ev)} 最后一次越线` : `last over on ${monthDay(ev)}`) : "",
    };
  }
  if (f.state === "resolving") {
    return {
      tone: "below", label: onDay("未越线", "Under"),
      sub: zh ? "连续 2 天不越线算解决" : "resolves after 2 days under",
    };
  }
  return {
    tone: "over", label: onDay("仍越线", "Still over"),
    sub: f.state === "new" ? (zh ? "第一次越线" : "first time over") : "",
  };
}

/** 指标那一格第二行的「今天的值 / 10/30 的值」。没有实测值时空串。 */
export function valueDateText(f: FindingRow, today: string, zh: boolean): string {
  if (f.observed_value === null || f.observed_value === undefined) return "";
  const ev = String(f.evidence_as_of || "").slice(0, 10);
  if (!ev || ev === today) return zh ? "今天的值" : "today";
  return zh ? `${monthDay(ev)} 的值` : `value of ${monthDay(ev)}`;
}

/** 表格里的排序：现在的状态（越线在前、已解决沉底）→ 严重度 → finding_id。 */
export function sortByNow(
  rows: FindingRow[], toneOf: (f: FindingRow) => NowTone,
): FindingRow[] {
  const sev = ["CRITICAL", "HIGH", "MEDIUM", "INFO"];
  return [...rows].sort((a, b) => NOW_ORDER[toneOf(a)] - NOW_ORDER[toneOf(b)]
    || sev.indexOf(a.severity) - sev.indexOf(b.severity)
    || a.finding_id.localeCompare(b.finding_id));
}
