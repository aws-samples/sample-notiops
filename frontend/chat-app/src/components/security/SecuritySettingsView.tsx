/**
 * 管理 → 安全服务：安全日报的委派管理员、严重级别门槛、账号范围、隐私。
 *
 * ```
 * ① 委派管理员   两个服务分别填；「自动识别」异步跑，结果给建议，点「使用」才填进表单
 * ② 区域状态     取最近一次拉取的结果（/security/findings 的 run.regions）
 * ③ 门槛         两个服务分别选；下面一张表写清每一档的含义 + 官方文档链接
 * ④ 账号范围     没接入 NotiOps 的账号要不要纳入（默认纳入）
 * ⑤ 隐私 / 刷新  IM 卡片里显示什么（M2 起生效）；每小时自动刷新开关
 * ⑥ 每日日报     发送时间 / 时区 / 星期 / 投递目标
 * ⑦ 忽略清单     查看、搜索、撤销、审计（IgnoreListSection，独立读写，不跟「保存」走）
 * ```
 * 保存前不改任何东西；识别结果只是建议。运行时对 AWS 安全服务只读。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { useLocale } from "../../i18n";
import {
  detectSecurityAdmins, getSecurityFindings, getSecuritySettings, refreshSecurityFindings, saveSecuritySettings,
  testSecurityDigest, type DigestTarget, type SecDetect, type SecFindingsData, type SecLevel, type SecService, type SecSettings, type SecSettingsData,
} from "../../api/securityFindings";
import { Alert, Btn, Field, Segmented, Skeleton } from "../inspection/ui";
import { SevTag } from "../inspection/tableParts";
import { C, FORM_MAXW, input } from "../inspection/tokens";
import IgnoreListSection from "./IgnoreListSection";
import { RegionList } from "./parts";
import {
  accountStateLabel, isRealProblem, levelLabel, localTime, regionStatusLabel, regionSummary,
  SERVICE_LABEL, SEVERITY_TABLE, sevKey,
} from "./secText";

const ACCT_RE = /^[0-9]{12}$/;
const DETECT_POLL_MS = 4000;
const DETECT_MAX_MS = 120000;

const DOCS = {
  gd: "https://docs.aws.amazon.com/guardduty/latest/ug/guardduty_findings-severity.html",
  gdTypes: "https://docs.aws.amazon.com/guardduty/latest/ug/guardduty_finding-types-active.html",
  insp: "https://docs.aws.amazon.com/inspector/latest/user/findings-understanding-severity.html",
};

const card: React.CSSProperties = {
  background: C.card, border: `1px solid ${C.line}`, borderRadius: 10, padding: "20px 24px", marginBottom: 20,
};
const h2: React.CSSProperties = { fontSize: 15, fontWeight: 700, color: C.text, marginBottom: 4 };
const sub: React.CSSProperties = { fontSize: 12.5, color: C.muted, lineHeight: 1.6, marginBottom: 16 };

export default function SecuritySettingsView() {
  const { locale } = useLocale();
  const zh = locale !== "en";
  const [loaded, setLoaded] = useState<SecSettingsData | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [form, setForm] = useState<SecSettings | null>(null);
  const [sameAdmin, setSameAdmin] = useState(true);
  const [regionsText, setRegionsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [detecting, setDetecting] = useState<number | null>(null);
  const [detectErr, setDetectErr] = useState("");
  const [findings, setFindings] = useState<SecFindingsData | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const load = useCallback(async () => {
    const r = await getSecuritySettings();
    if (!r.ok) { setLoadErr(r.code); return null; }
    setLoaded(r);
    return r;
  }, []);

  useEffect(() => {
    void (async () => {
      const r = await load();
      if (r) {
        setForm(r.settings);
        setSameAdmin(!r.settings.inspector_admin || r.settings.inspector_admin === r.settings.guardduty_admin);
        setRegionsText(r.settings.regions.join(", "));
      }
      const f = await getSecurityFindings();
      if (f.ok) setFindings(f);
    })();
    return () => window.clearTimeout(timer.current);
  }, [load]);

  // 识别是异步的：轮询到 detect.finished_at 晚于点下按钮的时刻。
  useEffect(() => {
    if (detecting === null) return;
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      const r = await load();
      const fin = Date.parse(r?.detect?.finished_at || "");
      if ((!Number.isNaN(fin) && fin >= detecting - 5000) || Date.now() - detecting > DETECT_MAX_MS) {
        setDetecting(null);
        if (Number.isNaN(fin) || fin < detecting - 5000) setDetectErr(zh ? "识别超时，稍后再试" : "Detection timed out");
        return;
      }
      timer.current = window.setTimeout(tick, DETECT_POLL_MS);
    };
    timer.current = window.setTimeout(tick, DETECT_POLL_MS);
    return () => { stopped = true; window.clearTimeout(timer.current); };
  }, [detecting, load, zh]);

  if (loadErr) {
    return (
      <Alert type="error" header={zh ? "加载失败" : "Failed to load"}>
        {loadErr === "security_findings_unavailable"
          ? (zh ? "这个部署方式不包含安全日报后端（需要分步部署的后端栈）。" : "This deployment does not include the security digest backend.")
          : loadErr}
      </Alert>
    );
  }
  if (!loaded || !form) return <div><Skeleton w={240} h={20} /><Skeleton h={180} style={{ marginTop: 16 }} /></div>;

  const set = <K extends keyof SecSettings>(k: K, v: SecSettings[K]) => {
    setForm((f) => (f ? { ...f, [k]: v } : f));
    setSaveMsg(null);
  };
  const setAdmin = (svc: SecService, v: string) => {
    const val = v.replace(/\s/g, "");
    if (svc === "guardduty") {
      setForm((f) => (f ? { ...f, guardduty_admin: val, ...(sameAdmin ? { inspector_admin: val } : {}) } : f));
    } else {
      set("inspector_admin", val);
    }
    setSaveMsg(null);
  };
  const adminErr = (v: string) => (v && !ACCT_RE.test(v) ? (zh ? "要填 12 位账号号" : "Must be a 12-digit account id") : "");
  const regions = regionsText.split(/[\s,，]+/).map((s) => s.trim()).filter(Boolean);
  const regionsErr = regions.some((r) => !/^[a-z]{2}(-[a-z]+)+-\d$/.test(r)) ? (zh ? "区域名不对，例如 us-east-1" : "Invalid region name") : "";
  // 钉钉的日报走自定义机器人 webhook，一套部署只绑一个群：第二个钉钉目标标错（与 BFF 校验同一条）。
  const targetErrs = form.digest_targets.map((t, i) => targetErr(t, zh)
    || (t.platform === "dingtalk" && form.digest_targets.findIndex((x) => x.platform === "dingtalk") < i
      ? (zh ? "钉钉只能有一个投递目标（自定义机器人只绑一个群）" : "Only one DingTalk target is supported") : ""));
  const digestErr = form.digest_enabled && !form.digest_targets.length
    ? (zh ? "启用前先添加至少一个投递目标" : "Add at least one target before enabling") : "";
  const invalid = !!(adminErr(form.guardduty_admin) || adminErr(form.inspector_admin) || regionsErr
    || targetErrs.some(Boolean) || digestErr);

  const onSave = async (andRefresh: boolean) => {
    setSaving(true);
    setSaveMsg(null);
    const body: Partial<SecSettings> = {
      guardduty_admin: form.guardduty_admin, inspector_admin: sameAdmin ? form.guardduty_admin : form.inspector_admin,
      guardduty_threshold: form.guardduty_threshold, inspector_threshold: form.inspector_threshold,
      include_unonboarded: form.include_unonboarded, show_account_names: form.show_account_names,
      show_ips_arns: form.show_ips_arns, collect_enabled: form.collect_enabled, regions,
      digest_enabled: form.digest_enabled, digest_time: form.digest_time, digest_tz: form.digest_tz,
      digest_weekdays: form.digest_weekdays, digest_targets: form.digest_targets.map(cleanTarget),
      digest_max_items: form.digest_max_items, digest_send_when_empty: form.digest_send_when_empty,
    };
    const r = await saveSecuritySettings(body);
    if (!r.ok) {
      setSaving(false);
      setSaveMsg({ type: "error", text: (r.details || [r.code]).join("；") });
      return;
    }
    setForm(r.settings);
    let text = zh ? "已保存。" : "Saved.";
    if (andRefresh) {
      const rr = await refreshSecurityFindings();
      text += rr.ok ? (zh ? "已开始拉取，约 1 分钟后到「安全态势 → 高危发现」查看。" : " A pull has started.")
        : (zh ? `但刷新没触发（${rr.code}）。` : ` Refresh failed (${rr.code}).`);
    }
    setSaving(false);
    setSaveMsg({ type: "success", text });
    void load();
  };

  const onDetect = async () => {
    setDetectErr("");
    const r = await detectSecurityAdmins();
    if (!r.ok) { setDetectErr(r.code); return; }
    setDetecting(Date.now());
  };

  const det = loaded.detect;
  const run = findings?.run || null;

  return (
    <div style={{ maxWidth: FORM_MAXW + 140 }}>
      <div style={{ fontSize: 19, fontWeight: 700, color: C.text }}>{zh ? "安全服务" : "Security services"}</div>
      <div style={{ ...sub, marginTop: 4 }}>
        {zh ? "安全日报从 GuardDuty / Inspector 的委派管理员账号读取全组织的高危 findings。NotiOps 只读，不改 AWS 里的任何状态。"
          : "The security digest reads organization-wide findings from the GuardDuty / Inspector delegated admin. Read-only."}
      </div>

      {/* ① 委派管理员 */}
      <div style={card}>
        <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
          <div style={{ flex: 1 }}>
            <div style={h2}>{zh ? "① 委派管理员账号" : "① Delegated admin account"}</div>
            <div style={sub}>
              {zh ? "这个账号要先在「账户」页接入 NotiOps（部署账号本身除外）。自动识别会在已接入的账号里逐区域问 GuardDuty 和 Inspector，不用 Security Hub。"
                : "Onboard this account on the Accounts page first (unless it is the deployment account)."}
            </div>
          </div>
          <Btn onClick={() => void onDetect()} loading={detecting !== null}>
            {detecting !== null ? (zh ? "识别中" : "Detecting") : (zh ? "自动识别" : "Detect")}
          </Btn>
        </div>
        {detectErr && <Alert type="error" onDismiss={() => setDetectErr("")}>{detectErr}</Alert>}
        {det && <DetectResult det={det} zh={zh} deployAccount={loaded.deployAccount}
          onUse={(svc, acct) => setAdmin(svc, acct)} />}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18, marginTop: 8 }}>
          <Field label="GuardDuty" error={adminErr(form.guardduty_admin)}>
            <input aria-label="GuardDuty delegated admin" style={input} value={form.guardduty_admin}
              placeholder="123456789012" onChange={(e) => setAdmin("guardduty", e.target.value)} />
          </Field>
          <Field label="Inspector" error={sameAdmin ? "" : adminErr(form.inspector_admin)}>
            <input aria-label="Inspector delegated admin" style={{ ...input, opacity: sameAdmin ? 0.6 : 1 }}
              value={sameAdmin ? form.guardduty_admin : form.inspector_admin} disabled={sameAdmin}
              placeholder="123456789012" onChange={(e) => setAdmin("inspector", e.target.value)} />
          </Field>
        </div>
        <label style={{ display: "inline-flex", gap: 8, alignItems: "center", fontSize: 12.5, color: C.text, marginTop: 12 }}>
          <input type="checkbox" checked={sameAdmin} onChange={(e) => {
            setSameAdmin(e.target.checked);
            if (e.target.checked) set("inspector_admin", form.guardduty_admin);
          }} />
          {zh ? "Inspector 与 GuardDuty 用同一个账号" : "Inspector uses the same account as GuardDuty"}
        </label>
      </div>

      {/* ② 区域状态 */}
      <div style={card}>
        <div style={h2}>{zh ? "② 逐区域状态" : "② Status by region"}</div>
        <div style={sub}>
          {run ? (zh ? `最近一次拉取：${localTime(run.startedAt)}。Inspector 的委派管理员是逐区域登记的，可能只登记了部分区域。`
            : `Latest pull: ${localTime(run.startedAt)}. Inspector delegated admins are registered per region.`)
            : (zh ? "还没有拉取过。保存后点「保存并刷新」。" : "Nothing pulled yet.")}
        </div>
        {run && (["guardduty", "inspector"] as const).map((svc) => {
          const st = run.services.find((s) => s.service === svc);
          const sum = regionSummary(run.regions, svc);
          return (
            <div key={svc} style={{ display: "flex", gap: 14, padding: "12px 0", borderTop: `1px solid ${C.line}`, alignItems: "baseline" }}>
              <div style={{ width: 92, fontSize: 13, fontWeight: 600, color: C.text, flex: "none" }}>{SERVICE_LABEL[svc]}</div>
              <div style={{ fontSize: 12.5, lineHeight: 1.8, minWidth: 0 }}>
                {!st || st.account_state !== "ok" ? (
                  <span style={{ color: st?.account_state === "not_configured" ? C.muted : C.red }}>
                    {accountStateLabel(st?.account_state || "not_configured", zh)}
                  </span>
                ) : (
                  <>
                    <span style={{ color: C.green }}>✓ {zh ? `${sum.ok} 个区域正常` : `${sum.ok} regions OK`}</span>
                    {sum.problems.map((p) => (
                      <div key={p.status} style={{ marginTop: 8 }}>
                        <span style={{ color: isRealProblem(p.status) ? C.red : C.muted, fontWeight: 600 }}>
                          {regionStatusLabel(p.status, zh)} · {p.regions.length}
                        </span>
                        <RegionList regions={p.regions} />
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* ③ 门槛 */}
      <div style={card}>
        <div style={h2}>{zh ? "③ 严重级别门槛" : "③ Severity threshold"}</div>
        <div style={sub}>
          {zh ? "达到门槛的活跃 finding 才进日报和列表。两个服务默认都是「严重」。GuardDuty 的「严重」目前基本只有攻击序列，挖矿、凭证外泄这类在「高」，需要的话调低。"
            : "Only active findings at or above the threshold are included. Both default to Critical."}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18 }}>
          {(["guardduty", "inspector"] as const).map((svc) => (
            <Field key={svc} label={SERVICE_LABEL[svc]}>
              <Segmented<SecLevel> label={`${SERVICE_LABEL[svc]} threshold`}
                value={svc === "guardduty" ? form.guardduty_threshold : form.inspector_threshold}
                onChange={(v) => set(svc === "guardduty" ? "guardduty_threshold" : "inspector_threshold", v)}
                options={loaded.choices[svc].filter((l) => l !== "INFORMATIONAL")
                  .map((l) => ({ value: l, label: `≥ ${levelLabel(l, zh)}` }))} />
            </Field>
          ))}
        </div>
        <SeverityTable zh={zh} />
      </div>

      {/* ④ 账号范围 */}
      <div style={card}>
        <div style={h2}>{zh ? "④ 账号范围" : "④ Account scope"}</div>
        <Toggle checked={form.include_unonboarded} onChange={(v) => set("include_unonboarded", v)}
          label={zh ? "包含没接入 NotiOps 的账号" : "Include accounts not onboarded to NotiOps"}
          hint={zh ? "findings 一样从委派管理员账号读。差别：这些账号只有「可见范围是全部账号」的用户和群能看到；名称取自 Organizations；不能深挖。"
            : "Still read from the delegated admin. Only users and groups that see all accounts can see them; no deep dive."} />
        <Toggle checked={form.collect_enabled} onChange={(v) => set("collect_enabled", v)}
          label={zh ? "每小时自动刷新列表" : "Refresh the list hourly"}
          hint={zh ? "关掉后只能手动刷新。" : "When off, refresh manually."} />
        <Field label={zh ? "只读这些区域（可选）" : "Only these regions (optional)"} error={regionsErr}
          hint={zh ? "留空 = 委派管理员账号启用的全部区域。用逗号分隔。" : "Empty = every enabled region. Comma-separated."}>
          <input aria-label="regions" style={input} value={regionsText}
            placeholder={zh ? "留空 = 全部区域；例如 us-east-1, ap-northeast-1" : "Empty = all regions"}
            onChange={(e) => { setRegionsText(e.target.value); setSaveMsg(null); }} />
        </Field>
      </div>

      {/* ⑤ 隐私 */}
      <div style={card}>
        <div style={h2}>{zh ? "⑤ IM 卡片隐私" : "⑤ IM card privacy"}</div>
        <div style={sub}>{zh ? "群里可能有外部成员。这两项只影响 IM 卡片；Web 详情照常显示。日报上线后生效。"
          : "Groups may include external members. These only affect IM cards."}</div>
        <Toggle checked={form.show_account_names} onChange={(v) => set("show_account_names", v)}
          label={zh ? "显示账号名称（关掉则显示账号号）" : "Show account names (otherwise account ids)"} />
        <Toggle checked={form.show_ips_arns} onChange={(v) => set("show_ips_arns", v)}
          label={zh ? "显示 IP 和资源 ARN" : "Show IPs and resource ARNs"} />
      </div>

      {/* ⑥ 每日日报 */}
      <DigestSection form={form} set={set} zh={zh} targetErrs={targetErrs} digestErr={digestErr}
        savedTargets={loaded.settings.digest_targets} />

      {saveMsg && <Alert type={saveMsg.type} onDismiss={() => setSaveMsg(null)}>{saveMsg.text}</Alert>}
      <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 32 }}>
        <Btn variant="primary" loading={saving} onClick={() => void onSave(false)}
          disabledReason={invalid ? (zh ? "有字段没填对" : "Fix the fields first") : ""}>{zh ? "保存" : "Save"}</Btn>
        <Btn loading={saving} onClick={() => void onSave(true)}
          disabledReason={invalid ? (zh ? "有字段没填对" : "Fix the fields first")
            : !form.guardduty_admin && !form.inspector_admin ? (zh ? "先填委派管理员账号" : "Set a delegated admin first") : ""}>
          {zh ? "保存并刷新" : "Save and refresh"}
        </Btn>
        {form.updated_at && (
          <span style={{ fontSize: 12, color: C.muted }}>
            {zh ? `上次保存 ${localTime(form.updated_at)}${form.updated_by ? ` · ${form.updated_by}` : ""}`
              : `Last saved ${localTime(form.updated_at)}`}
          </span>
        )}
      </div>
      {/* ⑦ 忽略清单：自己读写（撤销即时生效），不跟上面的「保存」走，所以放在保存按钮下面。 */}
      <IgnoreListSection zh={zh} />
    </div>
  );
}

function Toggle({ checked, onChange, label, hint }: {
  checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string;
}) {
  return (
    <label style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "8px 0 14px", cursor: "pointer" }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} style={{ marginTop: 3 }} />
      <span>
        <span style={{ fontSize: 13, color: C.text, fontWeight: 500 }}>{label}</span>
        {hint && <span style={{ display: "block", fontSize: 12, color: C.muted, lineHeight: 1.6, marginTop: 3 }}>{hint}</span>}
      </span>
    </label>
  );
}

function SeverityTable({ zh }: { zh: boolean }) {
  return (
    <div style={{ marginTop: 20, border: `1px solid ${C.line}`, borderRadius: 8, overflow: "hidden" }}>
      <div style={{ display: "grid", gridTemplateColumns: "96px 1fr 120px", columnGap: 16, padding: "10px 16px",
        fontSize: 12, color: C.muted, background: "color-mix(in srgb, var(--text) 3%, transparent)" }}>
        <span>{zh ? "级别" : "Level"}</span><span>GuardDuty（1.0–10.0）</span><span>Inspector</span>
      </div>
      {SEVERITY_TABLE.map((row) => (
        <div key={row.level} style={{ display: "grid", gridTemplateColumns: "96px 1fr 120px", columnGap: 16,
          padding: "12px 16px", borderTop: `1px solid ${C.line}`, alignItems: "baseline" }}>
          <span><SevTag sev={sevKey(row.level)} label={levelLabel(row.level, zh)} small /></span>
          <span style={{ fontSize: 12.5, color: row.gd ? C.text : C.muted, lineHeight: 1.6 }}>
            {row.gd ? (zh ? row.gd.zh : row.gd.en) : "—"}
          </span>
          <span style={{ fontSize: 12.5, color: C.text }}>{zh ? row.insp.zh : row.insp.en}</span>
        </div>
      ))}
      <div style={{ padding: "12px 16px", borderTop: `1px solid ${C.line}`, fontSize: 12, color: C.muted, lineHeight: 1.7 }}>
        {zh ? "Inspector 一栏只适用于软件包漏洞（以 NVD / CVSS 为基础，部分发行版用厂商评级）；网络可达类按端口和路径定级，最高只到「高」。厂商还没给分的（Untriaged）不纳入。"
          : "The Inspector column applies to package vulnerabilities; network reachability findings top out at High. Untriaged is excluded."}
        <br />
        {zh ? "来源：" : "Sources: "}
        <a href={DOCS.gd} target="_blank" rel="noopener noreferrer" style={{ color: C.blue }}>GuardDuty {zh ? "严重级别" : "severity"}</a>
        {" · "}
        <a href={DOCS.gdTypes} target="_blank" rel="noopener noreferrer" style={{ color: C.blue }}>GuardDuty {zh ? "finding 类型" : "finding types"}</a>
        {" · "}
        <a href={DOCS.insp} target="_blank" rel="noopener noreferrer" style={{ color: C.blue }}>Inspector {zh ? "严重级别" : "severity"}</a>
      </div>
    </div>
  );
}

function DetectResult({ det, zh, deployAccount, onUse }: {
  det: SecDetect; zh: boolean; deployAccount: string; onUse: (svc: SecService, acct: string) => void;
}) {
  if (det.status !== "ok") {
    return <Alert type="error" header={zh ? "识别失败" : "Detection failed"}>{det.error_code || det.status}</Alert>;
  }
  return (
    <div style={{ border: `1px solid ${C.line}`, borderRadius: 8, marginBottom: 16 }}>
      <div style={{ padding: "10px 16px", fontSize: 12, color: C.muted, borderBottom: `1px solid ${C.line}` }}>
        {zh ? `识别结果 · ${localTime(det.finished_at || "")} · 问了 ${det.probed_accounts?.length ?? 0} 个账号、${det.regions?.length ?? 0} 个区域`
          : `Detection · ${localTime(det.finished_at || "")}`}
      </div>
      {(["guardduty", "inspector"] as const).map((svc) => {
        const s = det.services?.[svc];
        const c = s?.candidates?.[0];
        return (
          <div key={svc} style={{ display: "flex", gap: 14, alignItems: "center", padding: "12px 16px", borderTop: `1px solid ${C.line}`, marginTop: -1 }}>
            <div style={{ width: 92, fontSize: 13, fontWeight: 600, color: C.text, flex: "none" }}>{SERVICE_LABEL[svc]}</div>
            {!c ? (
              <div style={{ fontSize: 12.5, color: C.muted, flex: 1 }}>
                {zh ? "没找到委派管理员（可能没开通，或没设委派管理员）" : "No delegated admin found"}
              </div>
            ) : (
              <>
                <div style={{ flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 1.7 }}>
                  <span style={{ fontWeight: 600, color: C.text, fontVariantNumeric: "tabular-nums" }}>{c.account_id}</span>
                  {c.account_id === deployAccount && <span style={{ color: C.muted }}>{zh ? "（部署账号）" : " (deployment account)"}</span>}
                  <span style={{ color: C.muted }}>{zh ? ` · ${c.regions.length} 个区域` : ` · ${c.regions.length} regions`}</span>
                  {c.delegated_for_service === true && <span style={{ color: C.green }}> · {zh ? "Organizations 确认已委派" : "confirmed by Organizations"}</span>}
                  {c.delegated_for_service === false && <span style={{ color: C.amber }}> · {zh ? "Organizations 里没查到委派" : "not listed in Organizations"}</span>}
                  {!c.onboarded && c.account_id !== deployAccount && (
                    <div style={{ color: C.amber }}>{zh ? "这个账号还没接入 NotiOps，先去「账户」页接入。" : "Not onboarded yet: onboard it on the Accounts page."}</div>
                  )}
                  {(s?.candidates?.length ?? 0) > 1 && (
                    <div style={{ color: C.muted }}>
                      {zh ? "其他候选：" : "Other candidates: "}{s!.candidates.slice(1).map((x) => `${x.account_id}（${x.regions.length}）`).join("，")}
                    </div>
                  )}
                </div>
                <Btn size="small" onClick={() => onUse(svc, c.account_id)}>{zh ? "使用" : "Use"}</Btn>
              </>
            )}
          </div>
        );
      })}
      {!!det.skipped_accounts?.length && (
        <div style={{ padding: "10px 16px", borderTop: `1px solid ${C.line}`, fontSize: 12, color: C.muted }}>
          {zh ? "没问到的账号：" : "Skipped: "}{det.skipped_accounts.map((x) => `${x.account_id}（${accountStateLabel(x.reason, zh)}）`).join("，")}
        </div>
      )}
    </div>
  );
}

const TZS = ["Asia/Shanghai", "Asia/Tokyo", "Asia/Singapore", "Asia/Hong_Kong", "UTC", "Europe/London",
  "America/Los_Angeles", "America/New_York"];
const WEEKDAYS_ZH = ["一", "二", "三", "四", "五", "六", "日"];
const WEEKDAYS_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function cleanTarget(t: DigestTarget): DigestTarget {
  return { ...t, chat_id: t.chat_id.trim(),
    accounts: t.accounts === "*" ? "*" : t.accounts.map((a) => a.trim()).filter(Boolean) };
}

function targetErr(t: DigestTarget, zh: boolean): string {
  const c = t.chat_id.trim();
  if (t.platform === "feishu" && !/^oc_[0-9a-zA-Z]{8,64}$/.test(c)) return zh ? "飞书群 chat_id 以 oc_ 开头" : "Feishu chat_id starts with oc_";
  if (t.platform === "slack" && !/^[CGD][0-9A-Z]{6,20}$/.test(c)) return zh ? "Slack 频道 ID 形如 C0123456" : "Slack channel id looks like C0123456";
  if (t.platform === "dingtalk" && c && !/^cid[0-9A-Za-z+/=_-]{6,128}$/.test(c)) {
    return zh ? "钉钉群的 openConversationId 以 cid 开头（也可以留空）" : "The DingTalk openConversationId starts with cid (or leave it empty)";
  }
  if (t.accounts !== "*" && (!t.accounts.length || t.accounts.some((a) => !/^[0-9]{12}$/.test(a.trim())))) {
    return zh ? "账号要是 12 位账号号，逗号分隔" : "Accounts must be 12-digit ids";
  }
  return "";
}

function DigestSection({ form, set, zh, targetErrs, digestErr, savedTargets }: {
  form: SecSettings;
  set: <K extends keyof SecSettings>(k: K, v: SecSettings[K]) => void;
  zh: boolean;
  targetErrs: string[];
  digestErr: string;
  savedTargets: DigestTarget[];
}) {
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const days = zh ? WEEKDAYS_ZH : WEEKDAYS_EN;
  const updateTarget = (i: number, patch: Partial<DigestTarget>) =>
    set("digest_targets", form.digest_targets.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const onTest = async () => {
    setTesting(true);
    setTestMsg(null);
    const r = await testSecurityDigest();
    setTesting(false);
    setTestMsg(r.ok
      ? { type: "success", text: zh ? "已开始生成，约 1 分钟后到群（测试不影响正式日报的「新增」）。" : "Started; it reaches the group in about a minute." }
      : { type: "error", text: r.code });
  };
  const unsaved = JSON.stringify(savedTargets) !== JSON.stringify(form.digest_targets.map(cleanTarget));
  return (
    <div style={card}>
      <div style={h2}>{zh ? "⑥ 每日日报" : "⑥ Daily digest"}</div>
      <div style={sub}>
        {zh ? "每天按下面的时间发 1 条 IM 消息：新增和变化逐条列出并给出 AI 判断，存量只给数字。读不到数据时会写明原因，不会说「没有问题」。"
          : "One IM message a day: new and changed findings itemised with an AI verdict, the backlog as a number."}
      </div>
      <Toggle checked={form.digest_enabled} onChange={(v) => set("digest_enabled", v)}
        label={zh ? "启用每日日报" : "Enable the daily digest"} />
      {digestErr && <div style={{ color: C.red, fontSize: 12, margin: "-6px 0 10px 24px" }}>{digestErr}</div>}
      <div style={{ display: "grid", gridTemplateColumns: "140px 220px 1fr", gap: 18, alignItems: "end" }}>
        <Field label={zh ? "发送时间" : "Time"}>
          <input aria-label="digest time" type="time" style={input} value={form.digest_time}
            onChange={(e) => set("digest_time", e.target.value || "09:30")} />
        </Field>
        <Field label={zh ? "时区" : "Time zone"}>
          <select aria-label="digest time zone" style={input} value={form.digest_tz}
            onChange={(e) => set("digest_tz", e.target.value)}>
            {(TZS.includes(form.digest_tz) ? TZS : [form.digest_tz, ...TZS]).map((z) => <option key={z} value={z}>{z}</option>)}
          </select>
        </Field>
        <Field label={zh ? "星期" : "Days"}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {days.map((d, i) => {
              const on = form.digest_weekdays.includes(i);
              return (
                <button key={d} type="button" aria-pressed={on}
                  onClick={() => {
                    const next = on ? form.digest_weekdays.filter((x) => x !== i) : [...form.digest_weekdays, i].sort();
                    if (next.length) set("digest_weekdays", next);
                  }}
                  style={{ height: 30, minWidth: 36, padding: "0 8px", borderRadius: 6, cursor: "pointer", fontSize: 12.5,
                    border: `1px solid ${on ? C.blue : C.line}`, background: on ? "color-mix(in srgb, var(--blue) 14%, transparent)" : "transparent",
                    color: on ? C.text : C.muted, fontWeight: on ? 600 : 400 }}>{d}</button>
              );
            })}
          </div>
        </Field>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "140px 1fr", gap: 18, marginTop: 16, alignItems: "start" }}>
        <Field label={zh ? "每期最多列几条" : "Max items"}>
          <input aria-label="digest max items" type="number" min={1} max={20} style={input} value={form.digest_max_items}
            onChange={(e) => set("digest_max_items", Math.max(1, Math.min(20, Number(e.target.value) || 10)))} />
        </Field>
        <div style={{ paddingTop: 18 }}>
          <Toggle checked={form.digest_send_when_empty} onChange={(v) => set("digest_send_when_empty", v)}
            label={zh ? "没有新增和变化时也发「今日无新增」" : "Send \"nothing new\" on quiet days"}
            hint={zh ? "关掉的话，安静的日子不发消息。读不到数据时照样会发，写明原因。" : "Failures to read data are always sent."} />
        </div>
      </div>

      <div style={{ fontSize: 13, fontWeight: 600, color: C.text, margin: "10px 0 8px" }}>{zh ? "投递目标" : "Targets"}</div>
      {form.digest_targets.length === 0 && (
        <div style={{ fontSize: 12.5, color: C.muted, marginBottom: 10 }}>{zh ? "还没有投递目标。" : "No targets yet."}</div>
      )}
      {form.digest_targets.map((t, i) => (
        <div key={i} style={{ border: `1px solid ${C.line}`, borderRadius: 8, padding: "12px 14px", marginBottom: 10 }}>
          <div style={{ display: "grid", gridTemplateColumns: "110px 1fr 90px 1fr auto", gap: 12, alignItems: "center" }}>
            <select aria-label={`target ${i + 1} platform`} style={input} value={t.platform}
              onChange={(e) => updateTarget(i, { platform: e.target.value as DigestTarget["platform"] })}>
              <option value="feishu">{zh ? "飞书" : "Feishu"}</option>
              <option value="slack">Slack</option>
              <option value="dingtalk">{zh ? "钉钉" : "DingTalk"}</option>
            </select>
            <input aria-label={`target ${i + 1} chat id`} style={input}
              placeholder={t.platform === "dingtalk" ? (zh ? "群的 openConversationId（cid…，可留空）" : "openConversationId (cid…, optional)")
                : t.platform === "slack" ? "C0123456" : "oc_…"}
              value={t.chat_id} onChange={(e) => updateTarget(i, { chat_id: e.target.value })} />
            <select aria-label={`target ${i + 1} language`} style={input} value={t.locale}
              onChange={(e) => updateTarget(i, { locale: e.target.value as "zh" | "en" })}>
              <option value="zh">中文</option>
              <option value="en">English</option>
            </select>
            <input aria-label={`target ${i + 1} accounts`} style={input}
              placeholder={zh ? "全部账号（或填账号号，逗号分隔）" : "All accounts (or ids, comma-separated)"}
              value={t.accounts === "*" ? "" : t.accounts.join(", ")}
              onChange={(e) => {
                const v = e.target.value.split(/[\s,，]+/).filter(Boolean);
                updateTarget(i, { accounts: v.length ? v : "*" });
              }} />
            <Btn variant="link" size="small" onClick={() => set("digest_targets", form.digest_targets.filter((_, j) => j !== i))}>
              {zh ? "删除" : "Remove"}
            </Btn>
          </div>
          {targetErrs[i] && <div style={{ color: C.red, fontSize: 12, marginTop: 6 }}>{targetErrs[i]}</div>}
          {!targetErrs[i] && t.platform === "dingtalk" && !t.chat_id.trim() && (
            <div style={{ color: C.muted, fontSize: 12, marginTop: 6 }}>
              {zh ? "日报照常走自定义机器人 webhook 发；不填 openConversationId 的话，群里的「@机器人 #编号 是什么 / 忽略」不会生效。"
                : "The digest still goes out through the webhook; without the openConversationId, bot commands (\"@the bot #n what is / ignore\") in that group won't work."}
            </div>
          )}
          {!targetErrs[i] && t.accounts !== "*" && (
            <div style={{ color: C.muted, fontSize: 12, marginTop: 6 }}>
              {zh ? "只发这些账号的 finding；没接入 NotiOps 的账号不会出现在这个群里。" : "Only these accounts; accounts not onboarded are never shown here."}
            </div>
          )}
        </div>
      ))}
      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <Btn size="small" onClick={() => set("digest_targets", [...form.digest_targets,
          { platform: "feishu", chat_id: "", locale: zh ? "zh" : "en", accounts: "*" }])}
          disabledReason={form.digest_targets.length >= 10 ? (zh ? "最多 10 个" : "Max 10") : ""}>
          {zh ? "添加投递目标" : "Add target"}
        </Btn>
        <Btn size="small" loading={testing} onClick={() => void onTest()}
          disabledReason={!savedTargets.length ? (zh ? "先保存投递目标" : "Save a target first")
            : unsaved ? (zh ? "投递目标有改动，先保存" : "Save the target changes first") : ""}>
          {zh ? "发一张测试日报" : "Send a test digest"}
        </Btn>
      </div>
      {testMsg && <div style={{ marginTop: 10 }}><Alert type={testMsg.type} onDismiss={() => setTestMsg(null)}>{testMsg.text}</Alert></div>}
    </div>
  );
}
