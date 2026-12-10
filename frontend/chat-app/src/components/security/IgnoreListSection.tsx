/**
 * 管理 → 安全服务 ⑦ 忽略清单：查看、搜索、撤销、到期提醒、审计。
 *
 * 数据：GET /admin/security-services/ignores（bff/web-chat/security_findings.mjs），已按账号可见性过滤：
 * 规则涉及的账号全部看得见才列出来，"*" 范围的只给能看全部账号的人。
 *
 * ```
 * ① 一行一条规则，56px            列表只放比较用的字段；谁发起 / 确认、账号明细、这条规则的审计进右侧抽屉
 * ② 默认只看「生效中」           已到期 / 已撤销切过去才看；7 天内到期、已失效（级别上升 / 新资源）的标出来
 * ③ 撤销在抽屉里，要再点一次确认  撤销后下一期日报照常报
 * ```
 * 新建忽略不在这里：IM 里「@机器人 忽略 …」（日报话题里也要 @），或「高危发现」列表的抽屉里点「忽略」。
 */
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  listSecurityIgnores, revokeSecurityIgnore,
  type Fail, type SecActor, type SecAuditEntry, type SecIgnoreRule, type SecIgnoresData,
} from "../../api/securityFindings";
import { Alert, Btn, Drawer, Empty, KV, KVGrid, Segmented, Skeleton } from "../inspection/ui";
import { SevTag, Tag } from "../inspection/tableParts";
import { C, input } from "../inspection/tokens";
import {
  auditActionLabel, daysLeft, EXPIRING_DAYS, ignoreKindLabel, ignoreStatusLabel, levelLabel, localDate, localTime,
  platformLabel, reasonLabel, sevKey,
} from "./secText";

const ROW_H = 56;
// 设置页是定宽表单（FORM_MAXW + 140），表格要在 ~810px 里放下，所以「谁」只在抽屉里。
const COLS = [
  "88px",                 // 方式
  "minmax(150px,1.2fr)",  // 忽略了什么
  "minmax(120px,1fr)",    // 原因
  "104px",                // 范围
  "172px",                // 到期（+「7 天内到期」）
  "12px",
].join(" ");
const headCell: React.CSSProperties = {
  fontSize: 12, color: C.muted, fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
};
const cell: React.CSSProperties = { minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };
const card: React.CSSProperties = {
  background: C.card, border: `1px solid ${C.line}`, borderRadius: 10, padding: "20px 24px", marginBottom: 20,
};
const sectionTitle: React.CSSProperties = { fontSize: 12, fontWeight: 600, color: C.muted, margin: "28px 0 10px",
  textTransform: "uppercase", letterSpacing: ".05em" };

type St = "active" | "expired" | "revoked";

/** 规则「忽略了什么」：按漏洞编号的是编号本身；单条的是当时的标题（再带日报编号）。 */
export function ruleTarget(r: SecIgnoreRule): { main: string; sub: string } {
  if (r.kind === "vuln") return { main: r.vulnerabilityId || r.headline, sub: r.ref };
  const key = r.groupKeys[0] || "";
  const main = r.headline || key.split("#").slice(-1)[0] || key;
  // 与「高危发现」列表同一个写法：攻击序列去掉每行都一样的「AttackSequence:」前缀。
  return { main: main.startsWith("AttackSequence:") ? main.slice("AttackSequence:".length) : main, sub: r.ref };
}

const actorText = (a: SecActor | null, zh: boolean) =>
  (a ? `${a.name || a.userId || "—"} · ${platformLabel(a.platform, zh)}` : "—");

const scopeText = (r: SecIgnoreRule, zh: boolean) => (r.accounts === "*"
  ? (zh ? "全部账号" : "All accounts")
  : r.accounts.length === 1 ? r.accounts[0] : (zh ? `${r.accounts.length} 个账号` : `${r.accounts.length} accounts`));

export default function IgnoreListSection({ zh }: { zh: boolean }) {
  const [data, setData] = useState<SecIgnoresData | Fail | null>(null);
  const [q, setQ] = useState("");
  const [st, setSt] = useState<St>("active");
  const [open, setOpen] = useState<SecIgnoreRule | null>(null);
  const [auditOpen, setAuditOpen] = useState(false);

  const load = useCallback(async () => {
    const d = await listSecurityIgnores();
    setData(d);
    return d;
  }, []);
  useEffect(() => {
    let alive = true;
    void listSecurityIgnores().then((d) => { if (alive) setData(d); });
    return () => { alive = false; };
  }, []);

  const ok = data && data.ok ? data : null;
  const counts = useMemo(() => {
    const c = { active: 0, expired: 0, revoked: 0 } as Record<St, number>;
    for (const r of ok?.rules || []) c[r.status] += 1;
    return c;
  }, [ok]);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (ok?.rules || []).filter((r) => r.status === st && (!needle || [
      r.vulnerabilityId, r.headline, r.ref, r.reason, r.createdBy?.name, r.confirmedBy?.name,
      ...(r.accounts === "*" ? [] : r.accounts), ...r.groupKeys,
    ].some((v) => String(v || "").toLowerCase().includes(needle))));
  }, [ok, q, st]);

  return (
    <div style={card}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginBottom: 4 }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: C.text }}>{zh ? "⑦ 忽略清单" : "⑦ Ignore list"}</div>
        <div style={{ flex: 1 }} />
        {ok && <Btn variant="link" size="small" onClick={() => setAuditOpen(true)}>{zh ? "审计记录" : "Audit log"}</Btn>}
      </div>
      <div style={{ fontSize: 12.5, color: C.muted, lineHeight: 1.6, marginBottom: 16 }}>
        {zh ? "只影响 NotiOps 的日报和「高危发现」列表，AWS 里的 finding 状态不变。在 IM 里「@机器人 忽略 …」（日报话题里也要 @），或在「高危发现」的详情抽屉里添加。"
          : "Affects only NotiOps' digest and findings list; AWS finding state is unchanged. Add ignores from IM (\"@the bot ignore …\", also inside a digest thread) or from a finding's drawer."}
      </div>

      {!data ? (
        <Skeleton h={120} />
      ) : !data.ok ? (
        <Alert type="error" header={zh ? "忽略清单没读出来" : "Could not load the ignore list"}
          action={<Btn size="small" onClick={() => void load()}>{zh ? "重试" : "Retry"}</Btn>}>
          {data.code}
        </Alert>
      ) : (
        <>
          <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginBottom: 14 }}>
            <input aria-label={zh ? "搜索忽略规则" : "Search ignore rules"} style={{ ...input, maxWidth: 320 }}
              value={q} onChange={(e) => setQ(e.target.value)}
              placeholder={zh ? "搜漏洞编号、原因、账号、发起人" : "Search vuln ID, reason, account, person"} />
            <Segmented label={zh ? "按状态筛选" : "Filter by status"} value={st} onChange={setSt} options={[
              { value: "active", label: ignoreStatusLabel("active", zh), count: counts.active },
              { value: "expired", label: ignoreStatusLabel("expired", zh), count: counts.expired },
              { value: "revoked", label: ignoreStatusLabel("revoked", zh), count: counts.revoked },
            ]} />
          </div>
          {rows.length === 0 ? (
            <Empty title={q.trim() ? (zh ? "没有匹配的规则" : "No matching rules")
              : st === "active" ? (zh ? "没有生效中的忽略规则" : "No active ignore rules")
                : (zh ? "这一类是空的" : "Nothing here")} />
          ) : (
            <RuleTable rows={rows} zh={zh} onOpen={setOpen} />
          )}
        </>
      )}

      {open && ok && (
        <RuleDrawer rule={open} audit={ok.audit} zh={zh} onClose={() => setOpen(null)}
          onRevoked={async () => { setOpen(null); await load(); }} />
      )}
      {auditOpen && ok && <AuditDrawer audit={ok.audit} zh={zh} onClose={() => setAuditOpen(false)} />}
    </div>
  );
}

function RuleTable({ rows, zh, onOpen }: { rows: SecIgnoreRule[]; zh: boolean; onOpen: (r: SecIgnoreRule) => void }) {
  return (
    <div style={{ border: `1px solid ${C.line}`, borderRadius: 10, overflowX: "auto", background: C.card }}>
      <div style={{ minWidth: 720 }}>
        <div aria-hidden="true" style={{
          display: "grid", gridTemplateColumns: COLS, columnGap: 18, alignItems: "center", height: 42,
          padding: "0 20px", borderBottom: `1px solid ${C.line}`,
          background: "color-mix(in srgb, var(--text) 3%, transparent)",
        }}>
          <span style={headCell}>{zh ? "方式" : "Kind"}</span>
          <span style={headCell}>{zh ? "忽略了什么" : "Ignored"}</span>
          <span style={headCell}>{zh ? "原因" : "Reason"}</span>
          <span style={headCell}>{zh ? "范围" : "Scope"}</span>
          <span style={headCell}>{zh ? "到期" : "Expires"}</span>
          <span />
        </div>
        {rows.map((r, i) => <RuleRow key={r.ruleId} r={r} zh={zh} last={i === rows.length - 1} onOpen={() => onOpen(r)} />)}
      </div>
    </div>
  );
}

function ExpiryCell({ r, zh }: { r: SecIgnoreRule; zh: boolean }) {
  const left = daysLeft(r.expiresAt);
  // 一格只放一个例外标签：「已失效」（日报已经在照常报它）比「快到期」更要紧。
  const broken = r.status === "active" && !!r.broken;
  return (
    <div style={{ ...cell, display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: C.muted,
      fontVariantNumeric: "tabular-nums" }} title={localTime(r.expiresAt)}>
      <span>{localDate(r.expiresAt)}</span>
      {broken ? (
        <Tag tone="amber" title={reasonLabel(r.broken || "", zh)}>{zh ? "已失效" : "Broken"}</Tag>
      ) : r.status === "active" && left <= EXPIRING_DAYS && (
        <Tag tone="amber">{zh ? `${EXPIRING_DAYS} 天内到期` : `≤ ${EXPIRING_DAYS} days`}</Tag>
      )}
    </div>
  );
}

function RuleRow({ r, zh, last, onOpen }: { r: SecIgnoreRule; zh: boolean; last: boolean; onOpen: () => void }) {
  const tgt = ruleTarget(r);
  return (
    <div className="insp-trow" role="button" tabIndex={0} data-rule={r.ruleId}
      aria-label={zh ? `${tgt.main} 的忽略详情` : `Ignore details for ${tgt.main}`}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } }}
      style={{ display: "grid", gridTemplateColumns: COLS, columnGap: 18, alignItems: "center", height: ROW_H,
        padding: "0 20px", borderBottom: last ? undefined : `1px solid ${C.line}` }}>
      <div style={cell}><Tag tone="neutral">{ignoreKindLabel(r.kind, zh)}</Tag></div>
      <div style={{ ...cell, display: "flex", alignItems: "baseline", gap: 8 }}>
        <span title={tgt.main} style={{ fontSize: 13.5, fontWeight: 600, color: C.text, overflow: "hidden",
          textOverflow: "ellipsis" }}>{tgt.main}</span>
        {tgt.sub && <span style={{ fontSize: 12, color: C.muted, flex: "none" }}>{tgt.sub}</span>}
      </div>
      <div style={{ ...cell, fontSize: 12.5, color: C.text }} title={r.reason}>{r.reason || "—"}</div>
      <div style={{ ...cell, fontSize: 12.5, color: C.muted }}
        title={r.accounts === "*" ? undefined : r.accounts.join(", ")}>{scopeText(r, zh)}</div>
      <ExpiryCell r={r} zh={zh} />
      <span aria-hidden="true" className="insp-chev" style={{ color: C.muted, fontSize: 16, lineHeight: 1 }}>›</span>
    </div>
  );
}

function RuleDrawer({ rule: r, audit, zh, onClose, onRevoked }: {
  rule: SecIgnoreRule; audit: SecAuditEntry[]; zh: boolean; onClose: () => void; onRevoked: () => Promise<void>;
}) {
  const tgt = ruleTarget(r);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const trail = audit.filter((a) => a.ruleIds.includes(r.ruleId));
  const onRevoke = async () => {
    setBusy(true);
    setErr("");
    const res = await revokeSecurityIgnore(r.ruleId);
    setBusy(false);
    if (!res.ok) { setErr(res.code); return; }
    await onRevoked();
  };
  return (
    <Drawer width={600} onClose={onClose} title={tgt.main}
      subtitle={`${ignoreKindLabel(r.kind, zh)} · ${ignoreStatusLabel(r.status, zh)}${tgt.sub ? ` · ${tgt.sub}` : ""}`}
      footer={r.status === "active" ? (
        confirming ? (
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ fontSize: 13, color: C.text }}>
              {zh ? "撤销后，下一期日报和列表照常显示它。" : "After revoking, the digest and list show it again."}
            </span>
            <Btn variant="danger" loading={busy} onClick={() => void onRevoke()}>{zh ? "确认撤销" : "Revoke"}</Btn>
            <Btn onClick={() => setConfirming(false)}>{zh ? "取消" : "Cancel"}</Btn>
          </div>
        ) : <Btn onClick={() => setConfirming(true)}>{zh ? "撤销忽略" : "Revoke ignore"}</Btn>
      ) : undefined}>
      {err && <Alert type="error" onDismiss={() => setErr("")} header={zh ? "没能撤销" : "Could not revoke"}>{err}</Alert>}
      {r.status === "active" && r.broken && (
        <Alert type="warning" header={zh ? "这条规则已失效，日报照常报" : "This rule no longer applies; the digest reports it again"}>
          {reasonLabel(r.broken, zh)}
        </Alert>
      )}
      <div style={{ fontSize: 13.5, color: C.text, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{r.reason || "—"}</div>
      <div style={sectionTitle}>{zh ? "规则" : "Rule"}</div>
      <KVGrid cols={2}>
        <KV label={zh ? "到期" : "Expires"}>{localTime(r.expiresAt)}</KV>
        <KV label={zh ? "范围" : "Scope"}>{scopeText(r, zh)}</KV>
        <KV label={zh ? "忽略时的级别" : "Severity when ignored"}>{r.levelAt ? levelLabel(r.levelAt, zh) : "—"}</KV>
        <KV label={zh ? "忽略时的资源" : "Resources when ignored"}>{r.resourcesAt}</KV>
      </KVGrid>
      {r.accounts !== "*" && r.accounts.length > 1 && (
        <div style={{ fontSize: 12.5, color: C.muted, marginTop: 10, fontFamily: "ui-monospace, Menlo, monospace" }}>
          {r.accounts.join("  ")}
        </div>
      )}
      <div style={{ fontSize: 12, color: C.muted, marginTop: 12, lineHeight: 1.7 }}>
        {r.kind === "vuln"
          ? (zh ? "严重级别上升就照常报；之后新出现的资源算已忽略，日报里只给一行「忽略规则新命中 N 条」。"
            : "Reported again if severity rises; new resources with this ID count as ignored (one summary line).")
          : (zh ? "严重级别上升，或这一组出现了忽略时没有的资源，就照常报。"
            : "Reported again if severity rises or a resource appears that was not there when ignored.")}
      </div>

      {r.status === "active" && <RuleHits r={r} zh={zh} />}

      <div style={sectionTitle}>{zh ? "谁" : "People"}</div>
      <KVGrid cols={2}>
        <KV label={zh ? "发起" : "Created by"}>{actorText(r.createdBy, zh)}</KV>
        <KV label={zh ? "时间" : "At"}>{localTime(r.createdAt)}</KV>
        {r.confirmedBy && <KV label={zh ? "确认" : "Confirmed by"}>{actorText(r.confirmedBy, zh)}</KV>}
        {r.revokedBy && <KV label={zh ? "撤销" : "Revoked by"}>{actorText(r.revokedBy, zh)}</KV>}
        {r.revokedBy && <KV label={zh ? "撤销时间" : "Revoked at"}>{localTime(r.revokedAt)}</KV>}
      </KVGrid>

      <div style={sectionTitle}>{zh ? "审计" : "Audit"}</div>
      {trail.length ? <AuditList rows={trail} zh={zh} /> : (
        <div style={{ fontSize: 12.5, color: C.muted }}>{zh ? "最近 200 行审计里没有这条规则的记录。" : "No entries in the latest 200 audit rows."}</div>
      )}
    </Drawer>
  );
}

/** 「现在盖住的」：最近一次拉取里被这条规则盖住、你看得见的组。 */
function RuleHits({ r, zh }: { r: SecIgnoreRule; zh: boolean }) {
  const hits = r.hits || [];
  const n = r.hitCount ?? hits.length;
  return (
    <>
      <div style={sectionTitle}>
        {zh ? `现在盖住的（${n} 组 · ${r.hitFindings ?? 0} 条）` : `Covered now (${n} groups · ${r.hitFindings ?? 0} findings)`}
      </div>
      {!hits.length ? (
        <div style={{ fontSize: 12.5, color: C.muted, lineHeight: 1.7 }}>
          {r.kind === "vuln"
            ? (zh ? "最近一次拉取里没有这个编号的 finding；以后出现的会算已忽略。" : "No findings with this ID in the latest pull; future ones count as ignored.")
            : (zh ? "最近一次拉取里没有它盖住的 finding。" : "Nothing in the latest pull is covered by this rule.")}
        </div>
      ) : (
        <div style={{ border: `1px solid ${C.line}`, borderRadius: 8 }}>
          {hits.map((h, i) => (
            <div key={h.key} style={{ padding: "12px 14px", display: "flex", gap: 12, alignItems: "center",
              borderTop: i ? `1px solid ${C.line}` : undefined }}>
              <SevTag sev={sevKey(h.level)} label={levelLabel(h.level, zh)} small />
              <span style={{ fontSize: 13, color: C.text, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis",
                whiteSpace: "nowrap", flex: 1 }} title={h.headline}>{h.headline}</span>
              <span style={{ fontSize: 12, color: C.muted, flex: "none" }} title={h.accountId}>{h.accountName || h.accountId}</span>
              <span style={{ fontSize: 12, color: C.muted, flex: "none", fontVariantNumeric: "tabular-nums" }}>
                {zh ? `${h.findingCount} 条` : `${h.findingCount}`}</span>
            </div>
          ))}
        </div>
      )}
      {n > hits.length && (
        <div style={{ fontSize: 12, color: C.muted, marginTop: 8 }}>
          {zh ? `只列前 ${hits.length} 组；在「高危发现」里点「已忽略」看全部。` : `First ${hits.length} shown; see "Ignored" in the findings list.`}
        </div>
      )}
    </>
  );
}

function AuditList({ rows, zh }: { rows: SecAuditEntry[]; zh: boolean }) {
  return (
    <div style={{ border: `1px solid ${C.line}`, borderRadius: 8 }}>
      {rows.map((a, i) => (
        <div key={a.id} data-audit={a.action} style={{ padding: "12px 14px", display: "flex", gap: 12, alignItems: "baseline",
          borderTop: i ? `1px solid ${C.line}` : undefined }}>
          <span style={{ fontSize: 12, color: C.muted, flex: "none", width: 118, fontVariantNumeric: "tabular-nums" }}>
            {localTime(a.at)}</span>
          <span style={{ fontSize: 13, color: a.action === "refused" ? C.amber : C.text, flex: "none" }}>
            {auditActionLabel(a.action, zh)}</span>
          <span style={{ fontSize: 12.5, color: C.muted, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis",
            whiteSpace: "nowrap", flex: 1 }} title={[...a.vulns, ...a.refs, a.reason, a.code].filter(Boolean).join(" · ")}>
            {[...a.vulns, ...a.refs, a.code].filter(Boolean).join(" · ")}
          </span>
          <span style={{ fontSize: 12, color: C.muted, flex: "none" }}>
            {a.userName || a.userId || "—"} · {platformLabel(a.platform, zh)}</span>
        </div>
      ))}
    </div>
  );
}

function AuditDrawer({ audit, zh, onClose }: { audit: SecAuditEntry[]; zh: boolean; onClose: () => void }) {
  return (
    <Drawer width={640} onClose={onClose} title={zh ? "审计记录" : "Audit log"}
      subtitle={zh ? "最近 200 行：IM 里的追问、忽略、确认、取消、被拒绝，Web 上的忽略和撤销" : "Latest 200 rows from IM and the Web"}>
      {audit.length ? <AuditList rows={audit} zh={zh} /> : <Empty title={zh ? "还没有记录" : "No entries yet"} />}
    </Drawer>
  );
}
