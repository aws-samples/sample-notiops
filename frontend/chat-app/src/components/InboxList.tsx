/**
 * 事件收件箱列表（按 source 过滤）—— 从「通知」主题的多源收件箱抽出，供各主题面板复用。
 * 通知主题、调查/成本/安全主题面板都用它:传入自己关心的 source 列表即可只显示对应事件。
 *
 * 数据源:listNotifications()(与通知主题同一后端收件箱);markRead 也走同一后端,
 * 故任一处查看标已读,通知主题的已读游标同步(符合"两处一致"预期)。
 */
import { useEffect, useState } from "react";
import { listNotifications, markRead, type NotificationItem } from "../api/notifications";
import { useLocale, useT } from "../i18n";
import { IconInvestigate, IconExternal, IconWhatsNew, IconChevronRight } from "./icons";

function fmtTime(ts: number, locale: string): string {
  if (!ts) return "";
  try {
    return new Date(ts).toLocaleString(locale === "en" ? "en-US" : "zh-CN", {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    });
  } catch { return ""; }
}

function InboxEventCard({
  n, isNew, locale, t, onInvestigate, onAsk, onOpenConversation, currentUsername,
}: {
  n: NotificationItem;
  isNew: boolean;
  locale: string;
  t: (k: string) => string;
  // opts.deep=true 表示这条正文是后端给 DevOps Agent 准备的调查描述（dispatchQuery），
  // 接收方应把新会话的「深度调查（直连）」开关一起打开。见 types.ts:deepDiveTogglesFor。
  onInvestigate: (query: string, title: string, opts?: { deep?: boolean; account?: string }) => void;
  /** `opts.account` = 事件所属账号（2026-11-05 审查 A-2）：宿主据此决定新会话问哪个账号。 */
  onAsk: (query: string, opts?: { account?: string }) => void;
  /** 定时任务的通知：负责人本人可以直接打开那次运行的会话（会话按人存，别人打不开）。 */
  onOpenConversation?: (id: string) => void;
  currentUsername?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const routine = n.kind === "routine";
  const canOpenChat = routine && !!n.convId && !!onOpenConversation && !!n.owner && n.owner === currentUsername;
  const hasDetail = !!(n.description && n.description.trim());
  return (
    <div className={"notif-card sev-" + n.severity + (isNew ? " is-new" : "")}>
      <span className="notif-sevbar" />
      <div className="notif-card-body">
        <div className="notif-card-top">
          <span className="notif-src">{routine ? t("rt.source") : n.source}</span>
          <span className={"notif-sevtag sev-" + n.severity}>{t(`notif.sev.${n.severity}`)}</span>
          {isNew && <span className="notif-newtag">{t("notif.new")}</span>}
          <span className="notif-time">{fmtTime(n.ts, locale)}</span>
        </div>
        <div className="notif-card-title">{n.title}</div>
        {(n.resource || n.region || n.account) && (
          <div className="notif-card-meta">
            {n.resource && <span className="notif-res" title={n.resource}>{n.resource}</span>}
            {n.region && <span className="notif-region">{n.region}</span>}
            {/* 事件属于哪个账号（审查 A-2）：多账号部署里不写出来，点「深入调查」时看不出会查哪个账号。 */}
            {n.account && <span className="notif-region" title={n.account}>{n.account}</span>}
          </div>
        )}
        {expanded && hasDetail && (
          <div className="notif-detail">
            <div className="notif-detail-desctext">{n.description}</div>
          </div>
        )}
        <div className="notif-card-actions">
          {routine ? (
            // 定时任务的结果已经是一次跑完的调查：给报告 / 会话，**不给**「深入调查」（那会再发起一次收费的调查）。
            <>
              {n.reportUrl && (
                <a className="notif-act primary" href={n.reportUrl} target="_blank" rel="noreferrer">
                  {t("rt.notif.report")} <IconExternal size={12} />
                </a>
              )}
              {canOpenChat && (
                <button className="notif-act" onClick={() => onOpenConversation!(n.convId!)}>{t("rt.act.openChat")}</button>
              )}
            </>
          ) : (
            <button className="notif-act primary"
                    onClick={() => onInvestigate(n.dispatchQuery || n.title, n.title, { deep: true, account: n.account || undefined })}>
              <IconInvestigate size={14} /> {t("notif.investigate")}
            </button>
          )}
          <button className="notif-act" onClick={() => onAsk(`${n.title}\n\n${n.description || ""}`, { account: n.account || undefined })}>
            <IconWhatsNew size={14} /> {t("notif.ask")}
          </button>
          {n.consoleUrl && (
            <a className="notif-act" href={n.consoleUrl} target="_blank" rel="noreferrer">
              {t("notif.console")} <IconExternal size={12} />
            </a>
          )}
          {hasDetail && (
            <button className="notif-act notif-act-expand" onClick={() => setExpanded((v) => !v)}>
              <span className={"notif-expand-caret" + (expanded ? " open" : "")}><IconChevronRight size={13} /></span>
              {expanded ? t("notif.detail.hide") : t("notif.detail.show")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * @param sources 只显示 source ∈ sources 的条目(大小写不敏感、子串匹配,兼容 "CloudWatch Alarm" 等)。
 *                不传 = 显示全部(通知主题用)。
 * @param markReadOnMount 挂载即把已读游标推到最新(清红点)。通知主题传 true;各主题面板可传 false
 *                避免在别处顺手清掉全局红点(红点仍归通知主题管)。
 */
export default function InboxList({
  sources, onInvestigate, onAsk, markReadOnMount = false, onLoaded, emptyHint, onOpenConversation, currentUsername = "",
}: {
  sources?: string[];
  onInvestigate: (query: string, title: string, opts?: { deep?: boolean; account?: string }) => void;
  /** `opts.account` = 事件所属账号（2026-11-05 审查 A-2）：宿主据此决定新会话问哪个账号。 */
  onAsk: (query: string, opts?: { account?: string }) => void;
  markReadOnMount?: boolean;
  onLoaded?: () => void;
  emptyHint?: string;
  /** 定时任务的通知：负责人本人「打开会话」。不传就不显示这个按钮。 */
  onOpenConversation?: (id: string) => void;
  currentUsername?: string;
}) {
  const { locale } = useLocale();
  const t = useT();
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [lastReadTs, setLastReadTs] = useState(0);
  const [loading, setLoading] = useState(true);
  // 拉取失败 ≠ 收件箱是空的。没有这一位，一次 500 会被下面的空态画成「暂无事件」——
  // 那是一句用户会当真、且不会去重试的假话。
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let stop = false;
    setLoading(true);
    listNotifications().then((r) => {
      if (stop) return;
      setFailed(r.ok === false);
      setItems(r.items || []);
      setLastReadTs(r.lastReadTs || 0);
      setLoading(false);
      if (markReadOnMount && r.ok !== false) markRead().then(() => onLoaded?.()).catch(() => {});
    }).catch(() => { if (!stop) { setFailed(true); setLoading(false); } });
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload]);

  const norm = (sources || []).map((s) => s.toLowerCase());
  const filtered = norm.length
    ? items.filter((n) => norm.some((s) => (n.source || "").toLowerCase().includes(s)))
    : items;

  if (loading) return <div className="notif-health-empty">…</div>;
  if (failed) {
    return (
      <div style={{ color: "var(--muted)", fontSize: 13, padding: "8px 2px" }}>
        {t("notif.loadFailed")}
        <button onClick={() => setReload((n) => n + 1)}
          style={{ marginLeft: 8, fontSize: 12, fontWeight: 700, padding: "2px 10px", borderRadius: 100, border: "1px solid var(--orange)", background: "rgba(255,153,0,.10)", color: "var(--text)", cursor: "pointer" }}>
          {t("notif.retry")}</button>
      </div>
    );
  }
  if (filtered.length === 0) {
    return <div style={{ color: "var(--muted)", fontSize: 13, padding: "8px 2px" }}>{emptyHint || (locale === "en" ? "No events." : "暂无事件。")}</div>;
  }
  return (
    <div className="notif-cards">
      {filtered.map((n) => (
        <InboxEventCard key={n.id} n={n} isNew={n.ts > lastReadTs} locale={locale} t={t}
          onInvestigate={onInvestigate} onAsk={onAsk}
          onOpenConversation={onOpenConversation} currentUsername={currentUsername} />
      ))}
    </div>
  );
}
