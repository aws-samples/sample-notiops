/**
 * 安全日报 · Web 侧客户端（bff/web-chat/security_findings.mjs）。
 *
 *   GET  /security/findings                  全组织高危 findings（已按账号可见性过滤）
 *   POST /security/findings/refresh          异步刷新
 *   GET  /admin/security-services            设置 + 最近一次识别结果
 *   PUT  /admin/security-services            保存设置
 *   POST /admin/security-services/detect     异步识别委派管理员
 *   GET  /admin/security-services/ignores    忽略清单 + 审计
 *   POST /admin/security-services/ignores    新建忽略（单条 / 按漏洞编号）
 *   POST /admin/security-services/ignores/<id>/revoke   撤销
 *
 * 失败一律返回 `{ ok:false, code }`，**不回 null**：调用方要区分「没问到」和「问到了、没有」。
 * 前者是我们的问题（可重试），后者是关于客户环境的事实。
 */
import { signedClient } from "./chat";

export type SecService = "guardduty" | "inspector";
export type SecLevel = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "INFORMATIONAL";
export type Reach = "yes" | "no" | "unknown";
export type FindingClass = "new" | "changed" | "backlog";

export interface SecResource { type: string; id: string; name: string; region: string }

export interface SecFindingRow {
  key: string;
  groupKey: string;
  accountId: string;
  accountName: string;
  onboarded: boolean;
  service: SecService;
  level: SecLevel;
  score: number | null;
  title: string;
  type: string;
  vulnerabilityId: string;
  packageName: string;
  fixedIn: string;
  regions: string[];
  resourceCount: number;
  resources: SecResource[];
  findingCount: number;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string;
  exploitAvailable: string;
  fixAvailable: string;
  cvss: number | null;
  epss: number | null;
  publicReachable: Reach;
  runtimeReachable: Reach;
  isAttackSequence: boolean;
  signalCount: number;
  sample: boolean;
  cls: FindingClass;
  reasons: string[];
  ips: string[];
  consoleUrl: string;
  description: string;
  /** 被忽略清单盖住时是那条规则（只影响 NotiOps，AWS 里的状态不变）。 */
  ignored?: SecRowIgnore | null;
}

export interface SecRowIgnore {
  ruleId: string;
  kind: "finding" | "vuln";
  reason: string;
  expiresAt: string;
  createdBy: { platform: string; name: string } | null;
}

export interface SecActor { platform: string; userId: string; name: string }

export interface SecIgnoreRule {
  ruleId: string;
  kind: "finding" | "vuln";
  status: "active" | "expired" | "revoked";
  vulnerabilityId: string;
  groupKeys: string[];
  /** vuln：作用范围（"*" = 全部账号）；finding：组键里的账号。 */
  accounts: "*" | string[];
  levelAt: string;
  /** 忽略时记下的资源数（样本）。 */
  resourcesAt: number;
  reason: string;
  createdAt: string;
  expiresAt: string;
  createdBy: SecActor | null;
  confirmedBy: SecActor | null;
  revokedBy: SecActor | null;
  revokedAt: string;
  /** 发起时引用的日报编号（#1201-3），只用于展示。 */
  ref: string;
  headline: string;
  /** 最近一次快照里、你看得见的、现在被它盖住的组（最多 50 组；总数见 hitCount）。 */
  hits?: SecRuleHit[];
  hitCount?: number;
  hitFindings?: number;
  /** 规则还在，但它针对的组因严重级别上升 / 新资源不再被盖住（日报照常报）："" = 没有。 */
  broken?: "" | "severity_up" | "new_resource";
}

export interface SecRuleHit {
  key: string;
  accountId: string;
  accountName: string;
  service: SecService;
  level: SecLevel;
  headline: string;
  regions: string[];
  resourceCount: number;
  findingCount: number;
}

export interface SecAuditEntry {
  id: string;
  at: string;
  action: string;
  platform: string;
  chatId: string;
  userId: string;
  userName: string;
  ruleIds: string[];
  refs: string[];
  vulns: string[];
  reason: string;
  expiresAt: string;
  code: string;
  findings: number | null;
}

export interface SecIgnoresData {
  ok: true;
  rules: SecIgnoreRule[];
  audit: SecAuditEntry[];
  now: string;
}

export type SecIgnoreCreate =
  | { kind: "finding"; key: string; reason: string; days: number }
  | { kind: "vuln"; vulnerabilityId: string; reason: string; days: number };

export interface SecRegionStatus {
  service: SecService;
  region: string;
  status: "ok" | "service_not_enabled" | "no_delegated_admin" | "access_denied" | "throttled" | "error";
  error_code?: string;
  findings: number;
  truncated?: boolean;
}

export interface SecServiceSummary {
  service: SecService;
  admin_account: string;
  account_state: "ok" | "not_configured" | "not_onboarded" | "disabled" | "cross_account_locked"
    | "assume_failed" | "regions_failed";
  threshold: SecLevel;
  member_counts?: Record<string, number>;
}

export interface SecAttempt {
  run_id?: string; started_at?: string; finished_at?: string; trigger?: string;
  status?: string; error_code?: string;
}

export interface SecFindingsData {
  ok: true;
  configured: boolean;
  lastAttempt: SecAttempt | null;
  thresholds: { guardduty: SecLevel; inspector: SecLevel };
  run: null | {
    runId: string; startedAt: string; finishedAt: string; trigger: string; status: string;
    windowStart: string; baseline: boolean;
    services: SecServiceSummary[];
    regions: SecRegionStatus[];
    normalize: { dropped_no_account?: number; dropped_malformed?: number; samples?: number };
  };
  coverage?: {
    orgId: string; orgError: string; orgAccounts: number | null; outsideOrg: string[];
    unonboardedWithFindings: string[]; excludedUnonboardedFindings: number; restricted: boolean;
  };
  counts?: {
    groups: number; findings: number;
    byClass: Record<FindingClass, number>; byLevel: Record<string, number>; byService: Record<string, number>;
    /** 被忽略的组数（上面几项都不含它们）。 */
    ignored?: number;
  };
  /** 忽略清单没读出来：这一次没有排除已忽略的。 */
  ignoreError?: boolean;
  belowThreshold?: { service: SecService; level: SecLevel; count: number } | null;
  rows: SecFindingRow[];
  truncated?: boolean;
  accountNames?: Record<string, string>;
}

export type Fail = { ok: false; code: string; details?: string[] };

export interface SecSettings {
  guardduty_admin: string;
  inspector_admin: string;
  guardduty_threshold: SecLevel;
  inspector_threshold: SecLevel;
  include_unonboarded: boolean;
  show_account_names: boolean;
  show_ips_arns: boolean;
  regions: string[];
  collect_enabled: boolean;
  digest_enabled: boolean;
  /** 本地时间 HH:MM */
  digest_time: string;
  digest_tz: string;
  /** 0 = 周一 */
  digest_weekdays: number[];
  digest_targets: DigestTarget[];
  digest_max_items: number;
  digest_send_when_empty: boolean;
  updated_at: string;
  updated_by: string;
}

export interface DigestTarget {
  platform: "feishu" | "slack" | "dingtalk";
  chat_id: string;
  locale: "zh" | "en";
  accounts: "*" | string[];
}

export interface SecDetectCandidate {
  account_id: string;
  regions: string[];
  onboarded: boolean;
  delegated_services?: string[] | null;
  delegated_for_service?: boolean | null;
}

export interface SecDetect {
  status: string;
  finished_at?: string;
  error_code?: string;
  probed_accounts?: string[];
  skipped_accounts?: { account_id: string; reason: string }[];
  regions?: string[];
  services?: Record<SecService, { suggested: string; candidates: SecDetectCandidate[] }>;
}

export interface SecSettingsData {
  ok: true;
  settings: SecSettings;
  saved: boolean;
  detect: SecDetect | null;
  choices: Record<SecService, SecLevel[]>;
  deployAccount: string;
}

async function call<T>(method: "GET" | "PUT" | "POST", path: string, body?: unknown): Promise<T | Fail> {
  const s = await signedClient();
  if (!s) return { ok: false, code: "not_authenticated" };
  try {
    const r = await s.aws.fetch(`${s.base}${path}`, {
      method,
      headers: { "x-notiops-id-token": s.idToken, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const j = (await r.json().catch(() => ({}))) as { error?: string; details?: string[] };
    if (!r.ok) {
      return { ok: false, code: String(j.error || `http_${r.status}`), details: j.details };
    }
    return { ok: true, ...j } as T;
  } catch {
    return { ok: false, code: "fetch_failed" };
  }
}

export const getSecurityFindings = () => call<SecFindingsData>("GET", "/security/findings");
export const refreshSecurityFindings = () => call<{ ok: true; accepted_at: string }>("POST", "/security/findings/refresh");
export const getSecuritySettings = () => call<SecSettingsData>("GET", "/admin/security-services");
export const saveSecuritySettings = (s: Partial<SecSettings>) =>
  call<{ ok: true; settings: SecSettings }>("PUT", "/admin/security-services", s);
export const detectSecurityAdmins = () => call<{ ok: true; accepted_at: string }>("POST", "/admin/security-services/detect");
export const testSecurityDigest = (target?: DigestTarget) =>
  call<{ ok: true; accepted_at: string }>("POST", "/admin/security-services/test-digest", target ? { target } : {});
export const listSecurityIgnores = () => call<SecIgnoresData>("GET", "/admin/security-services/ignores");
export const createSecurityIgnore = (body: SecIgnoreCreate) =>
  call<{ ok: true; rule: SecIgnoreRule; findings: number }>("POST", "/admin/security-services/ignores", body);
export const revokeSecurityIgnore = (ruleId: string) =>
  call<{ ok: true; rule: SecIgnoreRule }>("POST", `/admin/security-services/ignores/${encodeURIComponent(ruleId)}/revoke`);
