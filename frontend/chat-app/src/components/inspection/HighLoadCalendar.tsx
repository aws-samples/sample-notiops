/**
 * 高负载页的发现日历（2026-11）。5 周、周日起头，每格 = 那天第一次发现的台数。
 *
 * ```
 * 数字颜色   还有没解决的 → 橙；含紧急 → 红；已全部解决 → 灰
 * 斜纹       那天没有正式巡检（「0 台」与「没巡检」必须分得开，R9.11 按天的粒度）
 * 选中       蓝框；今天 → 日期蓝底
 * ```
 *
 * ⚠️ 格子是按钮（`aria-pressed`），键盘可达。未来的日子不可点。
 * ⚠️ 巡检记录只回 35 天（BFF `CALENDAR_RUN_DAYS`）；翻到更早的页时不标「没有巡检」，
 *    页头说明一句 —— 拿不到记录不等于没跑。
 */

import type { RunDay } from "../../api/inspection";
import { calendarDays, type DayStat, runMark } from "./highLoadDays";
import { monthDay } from "./highLoadUtil";
import { C } from "./tokens";

const WD_ZH = "日一二三四五六";
const WD_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ORANGE = "#e8590c";
const STRIPE = "repeating-linear-gradient(135deg, color-mix(in srgb, var(--text) 3%, transparent) 0 6px, color-mix(in srgb, var(--text) 8%, transparent) 6px 12px)";

export default function HighLoadCalendar({
  today, stats, runDays, selected, onSelect, page, onPage, zh,
}: {
  today: string;
  stats: Map<string, DayStat>;
  /** `null` = 巡检记录读不到（不标「没有巡检」）。 */
  runDays: RunDay[] | null | undefined;
  selected: string;
  onSelect: (day: string) => void;
  page: number;
  onPage: (p: number) => void;
  zh: boolean;
}) {
  const days = calendarDays(today, page);
  const rd = new Map((runDays ?? []).map((r) => [r.date, r]));
  const oldest = runDays?.length ? runDays.map((r) => r.date).sort()[0] : "";
  const beyond = !!oldest && days[0] < oldest;
  const btn: React.CSSProperties = {
    width: 26, height: 26, border: `1px solid ${C.line}`, borderRadius: 6,
    background: "transparent", color: C.muted, cursor: "pointer", fontSize: 13,
    display: "inline-flex", alignItems: "center", justifyContent: "center",
  };
  const legend = (color: string, text: string, bg?: string) => (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
      <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 3,
        background: bg ?? color }} />
      {text}
    </span>
  );
  return (
    <section aria-label={zh ? "按发现日期" : "By date found"} style={{
      border: `1px solid ${C.line}`, borderRadius: 10, overflow: "hidden",
      background: C.card, marginBottom: 4,
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "9px 14px",
        borderBottom: `1px solid ${C.line}`, flexWrap: "wrap" }}>
        <button type="button" style={btn} onClick={() => onPage(page + 1)}
          aria-label={zh ? "更早的 5 周" : "Earlier 5 weeks"}>‹</button>
        <b style={{ fontSize: 14, color: C.text, fontVariantNumeric: "tabular-nums" }}>
          {monthDay(days[0])} – {monthDay(days[days.length - 1])}
        </b>
        <button type="button" style={{ ...btn, opacity: page === 0 ? .4 : 1,
          cursor: page === 0 ? "default" : "pointer" }}
          disabled={page === 0} onClick={() => onPage(Math.max(0, page - 1))}
          aria-label={zh ? "更近的 5 周" : "Later 5 weeks"}>›</button>
        {page > 0 && (
          <button type="button" onClick={() => { onPage(0); onSelect(today); }} style={{
            border: 0, background: "transparent", color: C.blue, cursor: "pointer",
            fontSize: 12.5, fontWeight: 600, padding: 0,
          }}>{zh ? "回到今天" : "Today"}</button>
        )}
        {beyond && (
          <span style={{ fontSize: 12, color: C.muted }}>
            {zh ? `${monthDay(oldest)} 以前没有巡检记录可查，只显示发现数`
              : `No run records before ${monthDay(oldest)}; counts only`}
          </span>
        )}
        <div style={{ marginLeft: "auto", display: "flex", gap: 14, flexWrap: "wrap",
          fontSize: 12, color: C.muted }}>
          <span>{zh ? "数字 = 当天第一次发现的台数" : "Number = resources first found that day"}</span>
          {legend(ORANGE, zh ? "还有没解决的" : "still open")}
          {legend(C.red, zh ? "含紧急" : "has critical")}
          {legend("#b8bfc7", zh ? "已全部解决" : "all resolved")}
          {legend("", zh ? "没有巡检" : "no run", STRIPE)}
        </div>
      </div>
      <div role="grid" style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)" }}>
        {(zh ? [...WD_ZH].map((c) => `周${c}`) : WD_EN).map((w) => (
          <div key={w} role="columnheader" style={{ fontSize: 12, color: C.muted,
            textAlign: "center", padding: "6px 0", borderBottom: `1px solid ${C.line}`,
            background: "color-mix(in srgb, var(--text) 3%, transparent)" }}>{w}</div>
        ))}
        {days.map((d, i) => (
          <Cell key={d} day={d} today={today} stat={stats.get(d)} run={rd.get(d)}
            selected={d === selected} onSelect={onSelect} zh={zh}
            first={i === 0} lastCol={i % 7 === 6} lastRow={i >= days.length - 7} />
        ))}
      </div>
    </section>
  );
}

function Cell({ day, today, stat, run, selected, onSelect, zh, first, lastCol, lastRow }: {
  day: string; today: string; stat?: DayStat; run?: RunDay; selected: boolean;
  onSelect: (d: string) => void; zh: boolean; first: boolean; lastCol: boolean;
  lastRow: boolean;
}) {
  const future = day > today;
  const isToday = day === today;
  const { mark, missing } = runMark(run);
  const n = stat?.n ?? 0;
  const label = first || day.endsWith("-01") ? monthDay(day) : String(Number(day.slice(8)));
  const color = !stat || n === 0 ? "#c3c9d0"
    : stat.open === 0 ? "#9aa3ad" : stat.crit ? C.red : ORANGE;
  const sub = !stat || n === 0 ? ""
    : stat.open === 0 ? (zh ? "已全部解决" : "all resolved")
      : stat.open < n ? (zh ? `${stat.open} 台未解决` : `${stat.open} open`) : "";
  const noRun = !future && (mark === "none" || mark === "failed") && n === 0;
  const note = future ? ""
    : mark === "none" ? (zh ? "没有巡检" : "no run")
      : mark === "failed" ? (zh ? "巡检失败" : "run failed")
        : mark === "running" ? (zh ? "巡检中" : "running")
          : mark === "partial" ? (zh ? `${missing} 个账号没巡检` : `${missing} acct(s) not run`)
            : "";
  const aria = zh
    ? `${day}：${future ? "未来" : `第一次发现 ${n} 台${sub ? `，${sub}` : ""}${note ? `，${note}` : ""}`}`
    : `${day}: ${future ? "future" : `${n} first found${note ? `, ${note}` : ""}`}`;
  return (
    <button type="button" role="gridcell" disabled={future}
      aria-pressed={selected} aria-label={aria} data-day={day}
      onClick={() => onSelect(day)}
      style={{
        position: "relative", height: 70, padding: "6px 9px", textAlign: "left",
        border: 0, borderRight: lastCol ? 0 : `1px solid ${C.line}`,
        borderBottom: lastRow ? 0 : `1px solid ${C.line}`,
        background: selected ? "color-mix(in srgb, var(--blue) 9%, transparent)"
          : noRun ? STRIPE : future ? "color-mix(in srgb, var(--text) 1.5%, transparent)"
            : "transparent",
        boxShadow: selected ? `inset 0 0 0 2px ${C.blue}` : undefined,
        cursor: future ? "default" : "pointer", color: C.text, font: "inherit",
      }}>
      {/* ⚠️ 绝对定位：`<button>` 默认把内容垂直居中，日期会掉到格子中间。 */}
      <span style={{
        position: "absolute", left: 9, top: 6,
        display: "inline-block", fontSize: 12, lineHeight: "20px", height: 20,
        color: future ? "#c3c9d0" : isToday ? "#fff" : C.muted,
        background: isToday ? C.blue : undefined, borderRadius: 10,
        padding: isToday ? "0 7px" : 0, fontWeight: isToday ? 600 : 400,
      }}>{isToday ? (zh ? `${label} 今天` : `${label} today`) : label}</span>
      {stat?.crit && stat.open > 0 && (
        <span style={{ position: "absolute", right: 8, top: 8, fontSize: 11,
          color: C.red, fontWeight: 600 }}>● {zh ? "含紧急" : "critical"}</span>
      )}
      {!future && (
        <span style={{ position: "absolute", left: 9, bottom: 7, display: "flex",
          alignItems: "baseline", gap: 5, maxWidth: "calc(100% - 18px)", overflow: "hidden",
          whiteSpace: "nowrap" }}>
          {noRun ? (
            <span style={{ fontSize: 12, color: C.muted }}>{note}</span>
          ) : (
            <>
              <b style={{ fontSize: n ? 21 : 15, fontWeight: n ? 700 : 500, lineHeight: 1,
                color, fontVariantNumeric: "tabular-nums" }}>{n}</b>
              {n > 0 && <span style={{ fontSize: 12, color: C.muted }}>{zh ? "台" : ""}</span>}
              {sub && <span style={{ fontSize: 11.5,
                color: stat?.open === 0 ? "var(--green)" : C.muted }}>{sub}</span>}
              {note && <span style={{ fontSize: 11, color: C.amber }}>{note}</span>}
            </>
          )}
        </span>
      )}
    </button>
  );
}
