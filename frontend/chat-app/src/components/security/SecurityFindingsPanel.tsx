/**
 * 「高危发现（全组织）」—— 安全日报一期的 Web 列表。
 *
 * 数据：GET /security/findings（bff/web-chat/security_findings.mjs），已按账号可见性过滤。
 * 版式照巡检「闲置与成本」页定下的样子（用户 2026-10 选的方案 A）：
 *
 * ```
 * ① 一行一组 finding，一行一个高度（56px）     详情全进右侧抽屉
 * ② 列表只放比较用的字段                       级别 / 发现 / 账号 / 资源 / 区域 / 依据 / 类别 / 更新
 * ③ 只显示例外                                 「依据」列只在有利用代码、公网可达、样例时才有内容；
 *                                              「类别」列存量不写字
 * ④ 读不到数据要如实说                         账号级失败、区域失败、刷新失败都单独一条提示，
 *                                              绝不显示成「没有高危发现」
 * ⑤ 已忽略的默认收起                           「已忽略 N」切换显示；计数都不含它们。管理员在抽屉里
 *                                              可以忽略（单条 / 按漏洞编号），撤销在「管理 → 安全服务 ⑦」
 * ```
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useLocale } from "../../i18n";
import {
  createSecurityIgnore, getSecurityFindings, refreshSecurityFindings,
  type Fail, type FindingClass, type SecFindingRow, type SecFindingsData, type SecService,
} from "../../api/securityFindings";
import { Alert, Btn, Chip, Drawer, Empty, Field, KV, KVGrid, PageHeader, RefreshBar, Segmented, Skeleton } from "../inspection/ui";
import { SevTag, Tag } from "../inspection/tableParts";
import { C, inner, input, page } from "../inspection/tokens";
import { RegionList } from "./parts";
import {
  accountStateLabel, ago, classLabel, isRealProblem, levelLabel, localDate, localTime, platformLabel, reachLabel,
  reasonLabel, regionStatusLabel, regionSummary, resourceSummary, resourceTypeLabel, rowHeadline, SERVICE_LABEL,
  sevKey,
} from "./secText";

/** 与 BFF 的 VULN_RE（= Python commands.py 的 `_VULN`）一致：只有这两种编号能按编号忽略。 */
const VULN_RE = /^(CVE-\d{4}-\d{4,7}|GHSA(?:-[0-9a-z]{4}){3})$/i;
const IGNORE_MAX_REASON = 200;
const IGNORE_MAX_DAYS = 180;

const ROW_H = 56;
const POLL_MS = 5000;
const POLL_MAX_MS = 4 * 60 * 1000;

const headCell: React.CSSProperties = {
  fontSize: 12, color: C.muted, fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
};
const cell: React.CSSProperties = { minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };
// 「类别」（新增 / 变化）是这页的例外标记，紧跟「发现」：侧栏展开时内容区约 843px（1440px 屏），
// 前六列（到「依据」）加左内边距 814px，不用横向滚动就能看到。
const COLS = [
  "88px",                 // 级别
  "minmax(200px,1fr)",    // 发现
  "52px",                 // 类别
  "140px",                // 账号
  "104px",                // 资源
  "minmax(120px,180px)",  // 依据
  "108px",                // 区域
  "76px",                 // 更新
  "12px",
].join(" ");
// 网格的最小宽度：列最小宽度 900 + 8 个 18px 间距 + 左右各 20px 内边距。外层不能比它窄，否则最后几列被切掉。
const TABLE_MIN_W = 900 + 8 * 18 + 2 * 20;

type Svc = "all" | SecService;
type Cls = "all" | FindingClass;

export default function SecurityFindingsPanel({ canAdmin = false }: {
  /** 管理员（nav:admin）才在抽屉里给「忽略」；后端 /admin/* 照样要 nav:admin。 */
  canAdmin?: boolean;
} = {}) {
  const { locale } = useLocale();
  const zh = locale !== "en";
  const [data, setData] = useState<SecFindingsData | Fail | null>(null);
  const [svc, setSvc] = useState<Svc>("all");
  const [cls, setCls] = useState<Cls>("all");
  const [showIgnored, setShowIgnored] = useState(false);
  const [open, setOpen] = useState<SecFindingRow | null>(null);
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [refreshing, setRefreshing] = useState<{ since: number } | null>(null);
  const [refreshErr, setRefreshErr] = useState("");
  const timer = useRef<number | undefined>(undefined);

  const load = useCallback(async () => {
    const d = await getSecurityFindings();
    setData(d);
    return d;
  }, []);

  useEffect(() => {
    let alive = true;
    void getSecurityFindings().then((d) => { if (alive) setData(d); });
    return () => { alive = false; window.clearTimeout(timer.current); };
  }, []);

  // 刷新是异步的：轮询到「最近一次尝试」的开始时间晚于点下按钮的时刻为止。
  useEffect(() => {
    if (!refreshing) return;
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      const d = await load();
      const started = d && d.ok ? Date.parse(d.lastAttempt?.started_at || "") : NaN;
      const done = d && d.ok && !Number.isNaN(started) && started >= refreshing.since - 5000
        && !!d.lastAttempt?.finished_at;
      if (done || Date.now() - refreshing.since > POLL_MAX_MS) {
        setRefreshing(null);
        return;
      }
      timer.current = window.setTimeout(tick, POLL_MS);
    };
    timer.current = window.setTimeout(tick, POLL_MS);
    return () => { stopped = true; window.clearTimeout(timer.current); };
  }, [refreshing, load]);

  const onRefresh = async () => {
    setRefreshErr("");
    const r = await refreshSecurityFindings();
    if (!r.ok) { setRefreshErr(r.code); return; }
    setRefreshing({ since: Date.now() });
  };

  const ok = data && data.ok ? data : null;
  const rows = useMemo(() => (ok?.rows || []).filter((r) => (showIgnored || !r.ignored)
    && (svc === "all" || r.service === svc) && (cls === "all" || r.cls === cls)), [ok, svc, cls, showIgnored]);
  const ignoredN = ok?.counts?.ignored ?? 0;

  if (!data) {
    return (
      <div style={page}><div style={inner}>
        <Skeleton w={260} h={22} />
        <Skeleton w="70%" h={13} style={{ marginTop: 10 }} />
        <Skeleton h={220} style={{ marginTop: 20 }} />
      </div></div>
    );
  }
  if (!data.ok) {
    return (
      <div style={page}><div style={inner}>
        <Alert type="error" header={zh ? "加载失败" : "Failed to load"}
          action={<Btn size="small" onClick={() => void load()}>{zh ? "重试" : "Retry"}</Btn>}>
          {data.code === "security_findings_unavailable"
            ? (zh ? "这个部署方式不包含安全日报后端。" : "This deployment does not include the security digest backend.")
            : (zh ? `没取到数据（${data.code}）。这不代表没有高危发现。` : `Could not load (${data.code}). This does not mean there are no findings.`)}
        </Alert>
      </div></div>
    );
  }

  const run = data.run;
  const attempt = data.lastAttempt;
  const attemptFailed = !!attempt && attempt.status === "error" && attempt.run_id !== run?.runId;
  const th = data.thresholds;
  const desc = (
    <>
      GuardDuty ≥ {levelLabel(th.guardduty, zh)} · Inspector ≥ {levelLabel(th.inspector, zh)}
      {run && <> · {zh ? "更新于" : "Updated"} {localTime(run.finishedAt || run.startedAt)}（{ago(run.finishedAt || run.startedAt, zh)}）</>}
    </>
  );
  const refreshBtn = (
    <Btn onClick={() => void onRefresh()} loading={!!refreshing}
      disabledReason={!data.configured ? (zh ? "还没设置委派管理员账号" : "Delegated admin not set") : ""}>
      {refreshing ? (zh ? "刷新中" : "Refreshing") : (zh ? "立即刷新" : "Refresh now")}
    </Btn>
  );

  return (
    <div style={page}><div style={inner}>
      <RefreshBar on={!!refreshing && !!run} />
      <PageHeader title={zh ? "高危发现（全组织）" : "High-severity findings (organization)"}
        count={run ? ok?.counts?.groups ?? 0 : undefined} description={desc} actions={refreshBtn} />

      {refreshErr && (
        <Alert type="error" onDismiss={() => setRefreshErr("")}
          header={zh ? "没能触发刷新" : "Could not start a refresh"}>{refreshErr}</Alert>
      )}
      {refreshing && (
        <Alert type="in-progress" header={zh ? "正在从委派管理员账号拉取" : "Pulling from the delegated admin account"}>
          {zh ? "通常 1 分钟内完成，完成后自动更新。" : "Usually done within a minute; the page updates itself."}
        </Alert>
      )}
      {attemptFailed && (
        <Alert type="warning" header={zh ? "最近一次刷新失败" : "The latest refresh failed"}>
          {zh
            ? `${localTime(attempt?.started_at || "")} 那次失败（${attempt?.error_code || "error"}）。下面是上一次成功时的数据。`
            : `The run at ${localTime(attempt?.started_at || "")} failed (${attempt?.error_code || "error"}). Showing the last successful data.`}
        </Alert>
      )}

      {!data.configured ? (
        <Empty icon="⚙" title={zh ? "还没设置委派管理员账号" : "Delegated admin account not set"}
          hint={zh ? "请管理员在「管理 → 安全服务」里识别并保存 GuardDuty / Inspector 的委派管理员账号。"
            : "Ask an administrator to detect and save the GuardDuty / Inspector delegated admin in Admin → Security services."} />
      ) : !run ? (
        <Empty icon="○" title={zh ? "还没有拉取过" : "Nothing pulled yet"}
          hint={zh ? "设置已保存。点「立即刷新」拉取一次，之后每小时自动刷新。" : "Settings are saved. Refresh once now; it then refreshes hourly."}
          action={refreshBtn} />
      ) : (
        <>
          <ServiceProblems data={data} zh={zh} />
          {data.ignoreError && (
            <Alert type="warning" header={zh ? "忽略清单没读出来" : "The ignore list could not be read"}>
              {zh ? "下面没有排除已忽略的条目。" : "Ignored items are not hidden below."}
            </Alert>
          )}
          <CoverageLine data={data} zh={zh} onOpen={() => setCoverageOpen(true)} />
          <Kpis data={data} zh={zh} />

          <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", margin: "18px 0 12px" }}>
            <Segmented label={zh ? "按服务筛选" : "Filter by service"} value={svc} onChange={setSvc} options={[
              { value: "all", label: zh ? "全部" : "All", count: showIgnored ? ok?.rows.length ?? 0 : ok?.counts?.groups ?? 0 },
              { value: "guardduty", label: "GuardDuty", count: ok?.counts?.byService.guardduty ?? 0 },
              { value: "inspector", label: "Inspector", count: ok?.counts?.byService.inspector ?? 0 },
            ]} />
            <Segmented label={zh ? "按类别筛选" : "Filter by class"} value={cls} onChange={setCls} options={[
              { value: "all", label: zh ? "全部" : "All" },
              { value: "new", label: classLabel("new", zh), count: ok?.counts?.byClass.new ?? 0 },
              { value: "changed", label: classLabel("changed", zh), count: ok?.counts?.byClass.changed ?? 0 },
              { value: "backlog", label: classLabel("backlog", zh), count: ok?.counts?.byClass.backlog ?? 0 },
            ]} />
            {ignoredN > 0 && (
              <Chip active={showIgnored} onClick={() => setShowIgnored((v) => !v)}
                title={zh ? "被忽略清单盖住的，默认不显示" : "Rows covered by the ignore list are hidden by default"}>
                {zh ? `已忽略 ${ignoredN}` : `Ignored ${ignoredN}`}
              </Chip>
            )}
          </div>

          {rows.length === 0 ? (
            <NoRows data={data} zh={zh} filtered={svc !== "all" || cls !== "all"} ignored={showIgnored ? 0 : ignoredN} />
          ) : (
            <Table rows={rows} zh={zh} onOpen={setOpen} />
          )}
          {data.truncated && (
            <div style={{ color: C.muted, fontSize: 12, marginTop: 10 }}>
              {zh ? "只显示前 1000 组。" : "Showing the first 1000 groups."}
            </div>
          )}
        </>
      )}

      {open && <FindingDrawer row={open} zh={zh} onClose={() => setOpen(null)} canAdmin={canAdmin}
        sameVuln={ok?.rows.filter((r) => !!open.vulnerabilityId
          && r.vulnerabilityId.toUpperCase() === open.vulnerabilityId.toUpperCase()) ?? []}
        onIgnored={async () => { setOpen(null); await load(); }} />}
      {coverageOpen && <CoverageDrawer data={data} zh={zh} onClose={() => setCoverageOpen(false)} />}
    </div></div>
  );
}

/** 账号级失败（委派管理员没接入、角色进不去…）—— 这一类意味着某个服务**一条都没读到**。 */
function ServiceProblems({ data, zh }: { data: SecFindingsData; zh: boolean }) {
  const bad = (data.run?.services || []).filter((s) => s.account_state !== "ok" && s.account_state !== "not_configured");
  if (!bad.length) return null;
  return (
    <>
      {bad.map((s) => (
        <Alert key={s.service} type="error"
          header={zh ? `${SERVICE_LABEL[s.service]}：没读到任何数据` : `${SERVICE_LABEL[s.service]}: no data was read`}>
          {accountStateLabel(s.account_state, zh)}
          {s.admin_account ? `（${s.admin_account}）` : ""}
          {s.account_state === "not_onboarded" && (zh
            ? "。请先在「管理 → 账户」接入这个账号。"
            : ". Onboard this account in Admin → Accounts first.")}
        </Alert>
      ))}
    </>
  );
}

/** 一行覆盖说明 + 「区域状态」入口。区域明细在抽屉里。 */
function CoverageLine({ data, zh, onOpen }: { data: SecFindingsData; zh: boolean; onOpen: () => void }) {
  const run = data.run!;
  const cov = data.coverage;
  const parts: React.ReactNode[] = [];
  if (cov?.orgId) {
    parts.push(<span key="org">{zh ? "组织" : "Org"} {cov.orgId}{cov.orgAccounts !== null
      ? (zh ? ` · ${cov.orgAccounts} 个账号` : ` · ${cov.orgAccounts} accounts`) : ""}</span>);
  }
  let failing = 0;
  for (const svc of ["guardduty", "inspector"] as const) {
    const st = run.services.find((s) => s.service === svc);
    if (!st || st.account_state !== "ok") continue;
    const sum = regionSummary(run.regions, svc);
    failing += sum.problems.filter((p) => isRealProblem(p.status)).reduce((n, p) => n + p.regions.length, 0);
    parts.push(<span key={svc}>{SERVICE_LABEL[svc]} {zh ? `${sum.ok} 个区域` : `${sum.ok} regions`}</span>);
  }
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 12.5,
      color: C.muted, margin: "2px 0 14px" }}>
      {parts.map((p, i) => <span key={i}>{i > 0 && <span style={{ margin: "0 8px 0 0", opacity: .5 }}>·</span>}{p}</span>)}
      {failing > 0 && (
        <span style={{ color: C.red, fontWeight: 600 }}>
          {zh ? `${failing} 个区域读取失败` : `${failing} region(s) failed`}
        </span>
      )}
      {!!cov?.outsideOrg.length && (
        <span style={{ color: C.amber }} title={cov.outsideOrg.join(", ")}>
          {zh ? `未覆盖：${cov.outsideOrg.length} 个已接入账号不在这个组织（一期不支持跨 payer）`
            : `Not covered: ${cov.outsideOrg.length} onboarded account(s) outside this organization`}
        </span>
      )}
      <Btn variant="link" size="small" onClick={onOpen}>{zh ? "区域状态" : "Region status"}</Btn>
    </div>
  );
}

function Kpis({ data, zh }: { data: SecFindingsData; zh: boolean }) {
  const c = data.counts;
  const tiles: { k: FindingClass; tone: string }[] = [
    { k: "new", tone: C.blue }, { k: "changed", tone: C.amber }, { k: "backlog", tone: C.muted },
  ];
  const below = data.belowThreshold;
  return (
    <div style={{ display: "flex", gap: 12, alignItems: "stretch", flexWrap: "wrap" }}>
      {tiles.map((t) => (
        <div key={t.k} style={{ background: C.card, border: `1px solid ${C.line}`, borderRadius: 10,
          padding: "14px 16px", minWidth: 132 }}>
          <div style={{ fontSize: 12, color: C.muted }}>{classLabel(t.k, zh)}</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: (c?.byClass[t.k] || 0) > 0 ? t.tone : C.muted,
            fontVariantNumeric: "tabular-nums", marginTop: 4 }}>{c?.byClass[t.k] ?? 0}</div>
        </div>
      ))}
      {below && below.count > 0 && (
        <div style={{ alignSelf: "center", fontSize: 12.5, color: C.muted, marginLeft: 6, maxWidth: 360, lineHeight: 1.6 }}>
          {zh
            ? `GuardDuty 另有 ${levelLabel(below.level, zh)} ${below.count} 条未达门槛（挖矿、凭证外泄多在这一档，可在「管理 → 安全服务」调低门槛）`
            : `GuardDuty has ${below.count} more ${levelLabel(below.level, zh)} finding(s) below the threshold.`}
        </div>
      )}
    </div>
  );
}

function NoRows({ data, zh, filtered, ignored }: { data: SecFindingsData; zh: boolean; filtered: boolean; ignored: number }) {
  if (filtered) return <Empty title={zh ? "筛选条件下没有结果" : "Nothing matches the filters"} />;
  if (ignored > 0) {
    return (
      <Empty icon="✓" tone={C.green} title={zh ? "没有未忽略的活跃 finding" : "No active findings outside the ignore list"}
        hint={zh ? `另有 ${ignored} 组已忽略，点上面的「已忽略」查看。` : `${ignored} ignored group(s); use "Ignored" above to show them.`} />
    );
  }
  const anyOk = (data.run?.regions || []).some((r) => r.status === "ok");
  if (!anyOk) {
    return (
      <Empty icon="⚠" tone={C.red} title={zh ? "一个区域都没读成功" : "No region was read successfully"}
        hint={zh ? "看「区域状态」里的原因。这不代表没有高危发现。" : "See Region status. This does not mean there are no findings."} />
    );
  }
  return (
    <Empty icon="✓" tone={C.green} title={zh ? "没有达到门槛的活跃 finding" : "No active findings at or above the threshold"}
      hint={data.coverage?.restricted
        ? (zh ? "只算你有权限查看的账号。" : "Only the accounts you are allowed to see are counted.") : undefined} />
  );
}

function Table({ rows, zh, onOpen }: { rows: SecFindingRow[]; zh: boolean; onOpen: (r: SecFindingRow) => void }) {
  return (
    <div style={{ border: `1px solid ${C.line}`, borderRadius: 10, overflowX: "auto", background: C.card }}>
      <div style={{ minWidth: TABLE_MIN_W }}>
        <div aria-hidden="true" style={{
          display: "grid", gridTemplateColumns: COLS, columnGap: 18, alignItems: "center", height: 42,
          padding: "0 20px", borderBottom: `1px solid ${C.line}`,
          background: "color-mix(in srgb, var(--text) 3%, transparent)",
        }}>
          <span style={headCell}>{zh ? "级别" : "Severity"}</span>
          <span style={headCell}>{zh ? "发现" : "Finding"}</span>
          <span style={headCell}>{zh ? "类别" : "Class"}</span>
          <span style={headCell}>{zh ? "账号" : "Account"}</span>
          <span style={headCell}>{zh ? "资源" : "Resources"}</span>
          <span style={headCell}>{zh ? "依据" : "Signals"}</span>
          <span style={headCell}>{zh ? "区域" : "Region"}</span>
          <span style={{ ...headCell, textAlign: "right" }}>{zh ? "更新" : "Updated"}</span>
          <span />
        </div>
        {rows.map((r, i) => <Row key={r.key} r={r} zh={zh} last={i === rows.length - 1} onOpen={() => onOpen(r)} />)}
      </div>
    </div>
  );
}

function signals(r: SecFindingRow, zh: boolean): { text: string; tone: "amber" | "neutral" | "idle"; title?: string }[] {
  const out: { text: string; tone: "amber" | "neutral" | "idle"; title?: string }[] = [];
  if (r.sample) out.push({ text: zh ? "样例" : "Sample", tone: "neutral",
    title: zh ? "GuardDuty 生成的样例 finding，不是真实事件" : "GuardDuty sample finding, not a real event" });
  if (r.exploitAvailable === "YES") out.push({ text: zh ? "有利用代码" : "Exploit", tone: "amber" });
  if (r.publicReachable === "yes") out.push({ text: zh ? "公网可达" : "Internet-reachable", tone: "amber" });
  if (r.runtimeReachable === "yes") out.push({ text: zh ? "进程在运行" : "In use", tone: "idle" });
  if (r.isAttackSequence && r.signalCount) out.push({ text: zh ? `${r.signalCount} 个信号` : `${r.signalCount} signals`, tone: "neutral" });
  return out;
}

function Row({ r, zh, last, onOpen }: { r: SecFindingRow; zh: boolean; last: boolean; onOpen: () => void }) {
  const h = rowHeadline(r);
  const sig = signals(r, zh);
  const shown = sig.slice(0, 2);
  const acct = r.accountName || r.accountId;
  return (
    <div className="insp-trow" role="button" tabIndex={0} data-key={r.key}
      aria-label={zh ? `${h.main} 的详情` : `Details for ${h.main}`}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } }}
      data-ignored={r.ignored ? "1" : undefined}
      style={{ display: "grid", gridTemplateColumns: COLS, columnGap: 18, alignItems: "center", height: ROW_H,
        padding: "0 20px", borderBottom: last ? undefined : `1px solid ${C.line}`, opacity: r.ignored ? 0.62 : 1 }}>
      <div style={cell}><SevTag sev={sevKey(r.level)} label={levelLabel(r.level, zh)} /></div>

      {/* 发现：漏洞编号 / finding 类型是这一行的身份，不参与收缩；包名在后面，先被省略。 */}
      <div style={{ ...cell, display: "flex", alignItems: "baseline", gap: 8 }}>
        <span title={r.title} style={{ fontSize: 13.5, fontWeight: 600, color: C.text, flex: "none",
          maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis" }}>{h.main}</span>
        {h.sub && <span title={h.sub} style={{ fontSize: 12, color: C.muted, flex: "0 100 auto", minWidth: 0,
          overflow: "hidden", textOverflow: "ellipsis" }}>{h.sub}</span>}
      </div>

      <div style={cell}>
        {r.ignored && <Tag tone="neutral" title={r.ignored.reason}>{zh ? "已忽略" : "Ignored"}</Tag>}
        {!r.ignored && r.cls === "new" && <span style={{ fontSize: 12.5, fontWeight: 600, color: C.blue }}>{classLabel("new", zh)}</span>}
        {!r.ignored && r.cls === "changed" && (
          <span style={{ fontSize: 12.5, fontWeight: 600, color: C.amber }}
            title={r.reasons.map((x) => reasonLabel(x, zh)).join(" · ")}>{classLabel("changed", zh)}</span>
        )}
      </div>

      <div style={{ ...cell, display: "flex", alignItems: "baseline", gap: 6, fontSize: 12.5 }} title={r.accountId}>
        <span style={{ color: C.text, overflow: "hidden", textOverflow: "ellipsis" }}>{acct}</span>
        {!r.onboarded && <span style={{ fontSize: 11, color: C.amber, flexShrink: 0 }}>{zh ? "未接入" : "not onboarded"}</span>}
      </div>

      <div style={{ ...cell, fontSize: 12.5, color: C.text }}>{resourceSummary(r, zh)}</div>

      <div style={{ ...cell, display: "flex", alignItems: "center", gap: 6 }}>
        {shown.map((s) => <Tag key={s.text} tone={s.tone} title={s.title}>{s.text}</Tag>)}
        {sig.length > shown.length && (
          <span style={{ fontSize: 11.5, color: C.muted }} title={sig.slice(2).map((s) => s.text).join(" · ")}>
            +{sig.length - shown.length}
          </span>
        )}
      </div>

      <div style={{ ...cell, fontSize: 12.5, color: C.muted }} title={r.regions.join(", ")}>
        {r.regions[0] || "—"}{r.regions.length > 1 ? ` +${r.regions.length - 1}` : ""}
      </div>

      <div style={{ ...cell, textAlign: "right", fontSize: 12.5, color: C.muted, fontVariantNumeric: "tabular-nums" }}
        title={localTime(r.updatedAt)}>{ago(r.updatedAt, zh)}</div>

      <span aria-hidden="true" className="insp-chev" style={{ color: C.muted, fontSize: 16, lineHeight: 1 }}>›</span>
    </div>
  );
}

const sectionTitle: React.CSSProperties = { fontSize: 12, fontWeight: 600, color: C.muted, margin: "28px 0 10px",
  textTransform: "uppercase", letterSpacing: ".05em" };
const tile: React.CSSProperties = { background: C.card, border: `1px solid ${C.line}`, borderRadius: 10,
  padding: "14px 16px", minWidth: 0 };

function FindingDrawer({ row: r, zh, onClose, canAdmin, sameVuln, onIgnored }: {
  row: SecFindingRow; zh: boolean; onClose: () => void; canAdmin: boolean; sameVuln: SecFindingRow[];
  onIgnored: () => Promise<void>;
}) {
  const h = rowHeadline(r);
  const yn = (v: string) => (v === "YES" ? (zh ? "有" : "Yes") : v === "NO" ? (zh ? "没有" : "No")
    : v === "PARTIAL" ? (zh ? "部分有" : "Partial") : (zh ? "未知" : "Unknown"));
  return (
    <Drawer width={600} onClose={onClose}
      title={<span style={{ display: "inline-flex", gap: 10, alignItems: "center" }}>
        <SevTag sev={sevKey(r.level)} label={levelLabel(r.level, zh)} small />{h.main}</span>}
      subtitle={`${SERVICE_LABEL[r.service]} · ${r.accountName || r.accountId}${r.accountName ? ` (${r.accountId})` : ""} · ${r.regions.join(", ")}`}
      footer={r.consoleUrl ? (
        <a href={r.consoleUrl} target="_blank" rel="noopener noreferrer" style={{ color: C.blue, fontSize: 13 }}>
          {zh ? "在控制台打开（需登录委派管理员账号）↗" : "Open in console (sign in to the delegated admin account) ↗"}
        </a>
      ) : undefined}>
      {r.sample && (
        <Alert type="info" header={zh ? "这是样例 finding" : "This is a sample finding"}>
          {zh ? "由 GuardDuty CreateSampleFindings 生成，用来测试，不是真实事件。" : "Generated by GuardDuty CreateSampleFindings for testing."}
        </Alert>
      )}
      {r.ignored && (
        <Alert type="info" header={zh ? `已忽略（到 ${localDate(r.ignored.expiresAt)}）` : `Ignored until ${localDate(r.ignored.expiresAt)}`}>
          {zh ? "原因：" : "Reason: "}{r.ignored.reason || "—"}
          {r.ignored.createdBy && <>{zh ? "。" : ". "}{zh ? "由 " : "By "}{r.ignored.createdBy.name || "—"}
            {` · ${platformLabel(r.ignored.createdBy.platform, zh)}`}</>}
          {zh ? "。只影响 NotiOps，AWS 里的状态不变；撤销在「管理 → 安全服务 ⑦ 忽略清单」。"
            : ". Affects NotiOps only. Revoke it in Admin → Security services ⑦."}
        </Alert>
      )}
      {canAdmin && !r.ignored && <IgnoreForm row={r} zh={zh} sameVuln={sameVuln} onDone={onIgnored} />}
      {!r.onboarded && (
        <Alert type="warning" header={zh ? "账号未接入 NotiOps" : "Account not onboarded to NotiOps"}>
          {zh ? "finding 从委派管理员账号读取。这个账号没有 NotiOps 的只读角色，不能深挖，名称来自 Organizations。"
            : "Read from the delegated admin. Without NotiOps' read role in this account, no deep dive is possible."}
        </Alert>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0,1fr))", gap: 12 }}>
        <div style={tile}>
          <div style={{ fontSize: 12, color: C.muted }}>{zh ? "分数" : "Score"}</div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: C.text }}>{r.score ?? "—"}</div>
        </div>
        {/* 攻击序列没有「受影响资源数」这个概念（资源在序列里），换成信号数。 */}
        <div style={tile}>
          <div style={{ fontSize: 12, color: C.muted }}>
            {r.isAttackSequence ? (zh ? "攻击信号" : "Signals") : (zh ? "受影响资源" : "Resources")}
          </div>
          <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4, color: C.text }}>
            {r.isAttackSequence ? r.signalCount : r.resourceCount}
          </div>
        </div>
        <div style={tile}>
          <div style={{ fontSize: 12, color: C.muted }}>{zh ? "首次发现" : "First seen"}</div>
          <div style={{ fontSize: 14, fontWeight: 600, marginTop: 8, color: C.text }}>{localTime(r.createdAt)}</div>
        </div>
      </div>

      {r.cls !== "backlog" && (
        <>
          <div style={sectionTitle}>{classLabel(r.cls, zh)}</div>
          <div style={{ fontSize: 13, color: C.text, lineHeight: 1.7 }}>
            {r.cls === "new"
              ? (zh ? "在本期窗口内首次出现。" : "First seen in this window.")
              : r.reasons.map((x) => reasonLabel(x, zh)).join(zh ? "；" : "; ")}
          </div>
        </>
      )}

      <div style={sectionTitle}>{zh ? "判断依据" : "Evidence"}</div>
      <KVGrid cols={3}>
        {r.service === "inspector" ? (
          <>
            <KV label={zh ? "公网可达" : "Internet-reachable"}>{reachLabel(r.publicReachable, zh)}</KV>
            <KV label={zh ? "进程在运行" : "Package in use"}>{reachLabel(r.runtimeReachable, zh)}</KV>
            <KV label={zh ? "公开利用代码" : "Exploit available"}>{yn(r.exploitAvailable)}</KV>
            <KV label={zh ? "修复版本" : "Fixed in"}>{r.fixedIn || yn(r.fixAvailable)}</KV>
            <KV label="CVSS">{r.cvss ?? "—"}</KV>
            <KV label="EPSS">{r.epss !== null ? `${(r.epss * 100).toFixed(1)}%` : "—"}</KV>
          </>
        ) : (
          <>
            <KV label={zh ? "类型" : "Type"}>{r.type}</KV>
            <KV label={zh ? "合并的 finding" : "Findings merged"}>{r.findingCount}</KV>
            <KV label={zh ? "最近一次活动" : "Last activity"}>{localTime(r.lastSeenAt)}</KV>
          </>
        )}
      </KVGrid>
      {r.service === "inspector" && r.publicReachable === "unknown" && (
        <div style={{ fontSize: 12, color: C.muted, marginTop: 10, lineHeight: 1.6 }}>
          {zh ? "软件包漏洞本身不带「公网可达」信息；这些资源也没有网络可达性 finding，深挖时再确认网络路径。"
            : "Package findings carry no reachability; no network-reachability finding exists for this resource."}
        </div>
      )}

      {!r.isAttackSequence && r.resources.length > 0 && (
        <>
          <div style={sectionTitle}>{zh ? `受影响资源（共 ${r.resourceCount}）` : `Resources (${r.resourceCount})`}</div>
          <div style={{ border: `1px solid ${C.line}`, borderRadius: 8 }}>
            {r.resources.map((x, i) => (
              <div key={`${x.type}#${x.id}`} style={{ padding: "12px 14px", display: "flex", gap: 12, alignItems: "baseline",
                borderTop: i ? `1px solid ${C.line}` : undefined }}>
                <span style={{ fontSize: 12, color: C.muted, flex: "none", width: 64 }}>{resourceTypeLabel(x.type, zh)}</span>
                <span style={{ fontSize: 13, color: C.text, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis",
                  whiteSpace: "nowrap", flex: 1 }} title={x.id}>{x.name || x.id}</span>
                <span style={{ fontSize: 12, color: C.muted, flex: "none" }}>{x.region}</span>
              </div>
            ))}
          </div>
          {r.resourceCount > r.resources.length && (
            <div style={{ fontSize: 12, color: C.muted, marginTop: 8 }}>
              {zh ? `只列前 ${r.resources.length} 个。` : `First ${r.resources.length} shown.`}
            </div>
          )}
        </>
      )}

      {r.ips.length > 0 && (
        <>
          <div style={sectionTitle}>{zh ? "相关 IP" : "Related IPs"}</div>
          <div style={{ fontSize: 13, color: C.text, fontFamily: "ui-monospace, Menlo, monospace" }}>{r.ips.join("  ")}</div>
        </>
      )}

      {(r.title || r.description) && (
        <>
          <div style={sectionTitle}>{zh ? "描述（来自 AWS）" : "Description (from AWS)"}</div>
          {r.title && r.title !== h.main && <div style={{ fontSize: 13, fontWeight: 600, color: C.text, marginBottom: 6 }}>{r.title}</div>}
          <div style={{ fontSize: 13, color: C.muted, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{r.description}</div>
        </>
      )}
    </Drawer>
  );
}

function CoverageDrawer({ data, zh, onClose }: { data: SecFindingsData; zh: boolean; onClose: () => void }) {
  const run = data.run!;
  return (
    <Drawer width={560} onClose={onClose} title={zh ? "区域状态" : "Region status"}
      subtitle={`${zh ? "本次拉取" : "Run"} ${localTime(run.startedAt)}`}>
      {(["guardduty", "inspector"] as const).map((svc) => {
        const st = run.services.find((s) => s.service === svc);
        const sum = regionSummary(run.regions, svc);
        return (
          <div key={svc} style={{ marginBottom: 28 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: C.text, marginBottom: 10 }}>
              {SERVICE_LABEL[svc]}
              {st?.admin_account && <span style={{ fontWeight: 400, color: C.muted, fontSize: 12.5, marginLeft: 8 }}>
                {zh ? "委派管理员" : "Delegated admin"} {st.admin_account}</span>}
            </div>
            {!st || st.account_state !== "ok" ? (
              <div style={{ fontSize: 13, color: st?.account_state === "not_configured" ? C.muted : C.red }}>
                {accountStateLabel(st?.account_state || "not_configured", zh)}
              </div>
            ) : (
              <div style={{ border: `1px solid ${C.line}`, borderRadius: 8 }}>
                <StatusRow label={regionStatusLabel("ok", zh)} color={C.green} regions={sum.okRegions} />
                {sum.problems.map((p) => (
                  <StatusRow key={p.status} label={regionStatusLabel(p.status, zh)} regions={p.regions}
                    color={isRealProblem(p.status) ? C.red : C.muted} />
                ))}
              </div>
            )}
            {sum.truncated && (
              <div style={{ fontSize: 12, color: C.amber, marginTop: 8 }}>
                {zh ? "有区域超过单区域上限（5000 条），只取了前面的。" : "Some regions exceeded the per-region cap (5000)."}
              </div>
            )}
          </div>
        );
      })}
      <div style={{ fontSize: 12, color: C.muted, lineHeight: 1.7 }}>
        {zh ? "「没开通服务」「没登记委派管理员」是你们环境的配置，不是故障；这些区域不读，免得把委派管理员账号自己的 finding 误当成全组织。"
          : "\"Not enabled\" / \"no delegated admin\" reflect your configuration; those regions are skipped on purpose."}
      </div>
    </Drawer>
  );
}

function StatusRow({ label, color, regions }: { label: string; color: string; regions: string[] }) {
  if (!regions.length) return null;
  return (
    <div style={{ padding: "12px 14px", borderTop: `1px solid ${C.line}`, marginTop: -1 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <span aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: color }} />
        <span style={{ fontSize: 13, fontWeight: 600, color: C.text }}>{label}</span>
        <span style={{ fontSize: 12, color: C.muted }}>{regions.length}</span>
      </div>
      <RegionList regions={regions} />
    </div>
  );
}

/**
 * 抽屉里的「忽略」（管理员）。单条 = 这一组；按漏洞编号 = 你能看到的账号里同一个编号的全部（以后新出现的也算）。
 * 原因必填、天数 1–180；提交前先给数量，不再二次确认。
 */
function IgnoreForm({ row: r, zh, sameVuln, onDone }: {
  row: SecFindingRow; zh: boolean; sameVuln: SecFindingRow[]; onDone: () => Promise<void>;
}) {
  const [mode, setMode] = useState<"" | "finding" | "vuln">("");
  const [reason, setReason] = useState("");
  const [days, setDays] = useState("90");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const vulnOk = r.service === "inspector" && VULN_RE.test(r.vulnerabilityId || "");
  const d = Number(days);
  const daysBad = !Number.isInteger(d) || d < 1 || d > IGNORE_MAX_DAYS;
  const reasonBad = !reason.trim() || [...reason.trim()].length > IGNORE_MAX_REASON;
  const vulnFindings = sameVuln.reduce((n, x) => n + x.findingCount, 0);
  const vulnAccounts = new Set(sameVuln.map((x) => x.accountId)).size;

  const submit = async () => {
    if (!mode) return;
    setBusy(true);
    setErr("");
    const res = await createSecurityIgnore(mode === "finding"
      ? { kind: "finding", key: r.key, reason: reason.trim(), days: d }
      : { kind: "vuln", vulnerabilityId: r.vulnerabilityId, reason: reason.trim(), days: d });
    setBusy(false);
    if (!res.ok) { setErr(res.code); return; }
    await onDone();
  };

  if (!mode) {
    return (
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 20 }}>
        <Btn size="small" onClick={() => setMode("finding")}>{zh ? "忽略这一条" : "Ignore this finding"}</Btn>
        {vulnOk && (
          <Btn size="small" onClick={() => setMode("vuln")}>{zh ? `按漏洞编号忽略（${r.vulnerabilityId}）` : `Ignore ${r.vulnerabilityId}`}</Btn>
        )}
      </div>
    );
  }
  return (
    <div style={{ border: `1px solid ${C.line}`, borderRadius: 10, padding: "16px 18px", marginBottom: 22 }}>
      <div style={{ fontSize: 13.5, fontWeight: 600, color: C.text, marginBottom: 6 }}>
        {mode === "finding" ? (zh ? "忽略这一条" : "Ignore this finding")
          : (zh ? `按漏洞编号忽略 ${r.vulnerabilityId}` : `Ignore ${r.vulnerabilityId}`)}
      </div>
      <div style={{ fontSize: 12.5, color: C.muted, lineHeight: 1.7, marginBottom: 14 }}>
        {mode === "finding"
          ? (zh ? "严重级别上升，或出现忽略时没有的资源，就照常报。" : "Reported again if severity rises or a new resource appears.")
          : (zh ? `你能看到的账号里共 ${vulnFindings} 条（${vulnAccounts} 个账号）。以后新出现的同一编号也算已忽略；严重级别上升就照常报。`
            : `${vulnFindings} finding(s) in ${vulnAccounts} account(s) you can see. New resources with this ID count as ignored.`)}
        {zh ? " 只影响 NotiOps，AWS 里的状态不变。" : " NotiOps only; AWS state is unchanged."}
      </div>
      <Field label={zh ? "原因" : "Reason"} required
        error={reason && reasonBad ? (zh ? `最多 ${IGNORE_MAX_REASON} 个字` : `At most ${IGNORE_MAX_REASON} characters`) : ""}>
        <textarea aria-label={zh ? "忽略原因" : "Ignore reason"} style={{ ...input, minHeight: 64, resize: "vertical" }}
          value={reason} onChange={(e) => setReason(e.target.value)}
          placeholder={zh ? "例如：补丁已排期 12 月中；这个函数不对外" : "e.g. patch scheduled; not internet-facing"} />
      </Field>
      <Field label={zh ? "多少天后到期" : "Expires after (days)"} error={daysBad ? (zh ? "1–180 天" : "1–180 days") : ""}>
        <input aria-label={zh ? "忽略天数" : "Ignore days"} style={{ ...input, maxWidth: 120 }} inputMode="numeric"
          value={days} onChange={(e) => setDays(e.target.value)} />
      </Field>
      {err && <Alert type="error" onDismiss={() => setErr("")} header={zh ? "没能忽略" : "Could not ignore"}>{err}</Alert>}
      <div style={{ display: "flex", gap: 10, marginTop: 6 }}>
        <Btn variant="primary" loading={busy} onClick={() => void submit()}
          disabledReason={reasonBad ? (zh ? "先填原因" : "Enter a reason") : daysBad ? (zh ? "天数不对" : "Fix the days") : ""}>
          {zh ? "忽略" : "Ignore"}
        </Btn>
        <Btn onClick={() => { setMode(""); setErr(""); }}>{zh ? "取消" : "Cancel"}</Btn>
      </div>
    </div>
  );
}
