/**
 * 安全日报 · 界面文案与小工具（纯函数，不导出组件 —— react-refresh 的约定）。
 *
 * 状态码 → 文案的唯一出处。Python 侧只产出码（`security_digest/domain/model.py` 的
 * RegionStatus / AccountState），不产出任何界面文字。
 */
import type {
  FindingClass, Reach, SecFindingRow, SecLevel, SecRegionStatus, SecService, SecServiceSummary,
} from "../../api/securityFindings";

type L = { zh: string; en: string };
const pick = (l: L, zh: boolean) => (zh ? l.zh : l.en);

export const SERVICE_LABEL: Record<SecService, string> = { guardduty: "GuardDuty", inspector: "Inspector" };

const LEVEL: Record<SecLevel, L> = {
  CRITICAL: { zh: "严重", en: "Critical" },
  HIGH: { zh: "高", en: "High" },
  MEDIUM: { zh: "中", en: "Medium" },
  LOW: { zh: "低", en: "Low" },
  INFORMATIONAL: { zh: "提示", en: "Informational" },
};
export const levelLabel = (lv: string, zh: boolean) => (LEVEL[lv as SecLevel] ? pick(LEVEL[lv as SecLevel], zh) : lv);

/** 与 inspection 的 SevTag 共用一套色（Severity 只有四档；LOW / INFORMATIONAL 归到 INFO 色）。 */
export function sevKey(lv: string): "CRITICAL" | "HIGH" | "MEDIUM" | "INFO" {
  return lv === "CRITICAL" || lv === "HIGH" || lv === "MEDIUM" ? lv : "INFO";
}

const REGION_STATUS: Record<SecRegionStatus["status"], L> = {
  ok: { zh: "正常", en: "OK" },
  service_not_enabled: { zh: "该区域没开通服务", en: "Service not enabled in this region" },
  no_delegated_admin: { zh: "该区域没登记委派管理员", en: "No delegated admin registered in this region" },
  access_denied: { zh: "权限不足", en: "Access denied" },
  throttled: { zh: "被限流（重试后仍失败）", en: "Throttled (retries exhausted)" },
  error: { zh: "读取失败", en: "Read failed" },
};
export const regionStatusLabel = (s: string, zh: boolean) =>
  REGION_STATUS[s as SecRegionStatus["status"]] ? pick(REGION_STATUS[s as SecRegionStatus["status"]], zh) : s;

const ACCOUNT_STATE: Record<SecServiceSummary["account_state"], L> = {
  ok: { zh: "正常", en: "OK" },
  not_configured: { zh: "还没设置委派管理员账号", en: "Delegated admin account not set" },
  not_onboarded: { zh: "委派管理员账号未接入 NotiOps", en: "Delegated admin account is not onboarded to NotiOps" },
  disabled: { zh: "委派管理员账号在「账户」页被停用了", en: "Delegated admin account is disabled on the Accounts page" },
  cross_account_locked: { zh: "单账号部署，跨账号已关闭", en: "Single-account deployment: cross-account access is off" },
  assume_failed: { zh: "进不去委派管理员账号（只读角色不存在或信任策略不对）",
    en: "Cannot assume the read-only role in the delegated admin account" },
  regions_failed: { zh: "列不出区域（缺 ec2:DescribeRegions）", en: "Cannot list regions (ec2:DescribeRegions)" },
};
export const accountStateLabel = (s: string, zh: boolean) =>
  ACCOUNT_STATE[s as SecServiceSummary["account_state"]]
    ? pick(ACCOUNT_STATE[s as SecServiceSummary["account_state"]], zh) : s;

const CLASS: Record<FindingClass, L> = {
  new: { zh: "新增", en: "New" },
  changed: { zh: "变化", en: "Changed" },
  backlog: { zh: "存量", en: "Backlog" },
};
export const classLabel = (c: string, zh: boolean) => (CLASS[c as FindingClass] ? pick(CLASS[c as FindingClass], zh) : c);

const REASON: Record<string, L> = {
  severity_up: { zh: "严重级别上升", en: "Severity went up" },
  reactivated: { zh: "重新变为活跃", en: "Reactivated" },
  new_resource: { zh: "出现在新资源上", en: "Found on new resources" },
  entered: { zh: "新进入门槛（重新活跃或严重级别刚升上来）", en: "Newly above threshold (reactivated or severity rose)" },
};
export const reasonLabel = (r: string, zh: boolean) => (REASON[r] ? pick(REASON[r], zh) : r);

const REACH: Record<Reach, L> = {
  yes: { zh: "是", en: "Yes" }, no: { zh: "否", en: "No" }, unknown: { zh: "未知", en: "Unknown" },
};
export const reachLabel = (r: string, zh: boolean) => (REACH[r as Reach] ? pick(REACH[r as Reach], zh) : r);

const RESOURCE_TYPE: Record<string, L> = {
  AWS_LAMBDA_FUNCTION: { zh: "Lambda", en: "Lambda" },
  AWS_EC2_INSTANCE: { zh: "EC2", en: "EC2" },
  AWS_ECR_CONTAINER_IMAGE: { zh: "ECR 镜像", en: "ECR image" },
  Instance: { zh: "EC2", en: "EC2" },
  AccessKey: { zh: "访问密钥", en: "Access key" },
  S3Bucket: { zh: "S3 桶", en: "S3 bucket" },
  AttackSequence: { zh: "攻击序列", en: "Attack sequence" },
  EKSCluster: { zh: "EKS 集群", en: "EKS cluster" },
  ECSCluster: { zh: "ECS 集群", en: "ECS cluster" },
  Lambda: { zh: "Lambda", en: "Lambda" },
  RDSDBInstance: { zh: "RDS", en: "RDS" },
};
export const resourceTypeLabel = (t: string, zh: boolean) => (RESOURCE_TYPE[t] ? pick(RESOURCE_TYPE[t], zh) : t || "—");

/** 列表「资源」列：「2 个 Lambda」/「1 台 EC2」/「攻击序列」。 */
export function resourceSummary(r: SecFindingRow, zh: boolean): string {
  const type = r.resources[0]?.type || "";
  const label = resourceTypeLabel(type, zh);
  if (r.isAttackSequence) return label;
  const n = r.resourceCount || r.findingCount || 0;
  if (!zh) return `${n} ${label}`;
  return `${n} ${type === "AWS_EC2_INSTANCE" || type === "Instance" ? "台" : "个"} ${label}`;
}

/** 列表「发现」列的主文案：Inspector 用漏洞编号（+ 包名），GuardDuty 用 finding 类型。 */
export function rowHeadline(r: SecFindingRow): { main: string; sub: string } {
  if (r.service === "inspector" && r.vulnerabilityId) return { main: r.vulnerabilityId, sub: r.packageName };
  // 攻击序列：「AttackSequence:」前缀每行都一样（资源列已写「攻击序列」），去掉它，
  // 让真正区分各行的那半段（IAM/CompromisedCredentials）不被截断。
  const type = r.type || r.title;
  if (r.isAttackSequence && type.startsWith("AttackSequence:")) return { main: type.slice("AttackSequence:".length), sub: "" };
  return { main: type, sub: "" };
}

/** 「3 天前」/「2 小时前」。时间是 ISO UTC。 */
export function ago(iso: string, zh: boolean, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!iso || Number.isNaN(t)) return "—";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 3600) {
    const m = Math.max(1, Math.round(s / 60));
    return zh ? `${m} 分钟前` : `${m}m ago`;
  }
  if (s < 86400) {
    const h = Math.round(s / 3600);
    return zh ? `${h} 小时前` : `${h}h ago`;
  }
  const d = Math.round(s / 86400);
  return zh ? `${d} 天前` : `${d}d ago`;
}

/** 本地时间 `2026-12-01 14:03`（只在渲染时转时区，存储一律 UTC）。 */
export function localTime(iso: string): string {
  const t = Date.parse(iso);
  if (!iso || Number.isNaN(t)) return "—";
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 区域状态按服务汇总：`{ ok: n, problems: [{status, regions[]}] }`。 */
export function regionSummary(regions: SecRegionStatus[], service: SecService) {
  const mine = regions.filter((r) => r.service === service);
  const ok = mine.filter((r) => r.status === "ok");
  const byStatus = new Map<string, string[]>();
  for (const r of mine) {
    if (r.status === "ok") continue;
    byStatus.set(r.status, [...(byStatus.get(r.status) || []), r.region]);
  }
  return {
    ok: ok.length, total: mine.length, okRegions: ok.map((r) => r.region),
    truncated: mine.some((r) => r.truncated),
    problems: [...byStatus.entries()].map(([status, rs]) => ({ status, regions: rs.sort() })),
  };
}

/** 「没开通服务」是客户环境的常态（不是故障），其余非 ok 状态才算问题。 */
export const isRealProblem = (status: string) => status !== "service_not_enabled" && status !== "no_delegated_admin";

/** 严重级别说明（文档链接见设置页）。 */
export const SEVERITY_TABLE: { level: SecLevel; gd: L | null; insp: L }[] = [
  { level: "CRITICAL",
    gd: { zh: "9.0–10.0：攻击序列可能正在发生或刚发生，资源可能已被攻破。目前默认为 Critical 的基本只有 AttackSequence:* 类型",
      en: "9.0–10.0: an attack sequence is likely in progress or just happened. Today this is almost only AttackSequence:* types" },
    insp: { zh: "9.0–10.0", en: "9.0–10.0" } },
  { level: "HIGH",
    gd: { zh: "7.0–8.9：资源已被攻破，正被用于未授权用途。挖矿、凭证外泄这类单点威胁多在这一档",
      en: "7.0–8.9: the resource is compromised and used for unauthorised purposes (crypto mining, credential exfiltration…)" },
    insp: { zh: "7.0–8.9", en: "7.0–8.9" } },
  { level: "MEDIUM",
    gd: { zh: "4.0–6.9：可疑活动，偏离正常行为", en: "4.0–6.9: suspicious activity that deviates from normal" },
    insp: { zh: "4.0–6.9", en: "4.0–6.9" } },
  { level: "LOW",
    gd: { zh: "1.0–3.9：有尝试但未得手（例如端口扫描）", en: "1.0–3.9: attempted but unsuccessful (e.g. port scans)" },
    insp: { zh: "0.1–3.9", en: "0.1–3.9" } },
  { level: "INFORMATIONAL", gd: null, insp: { zh: "0（无风险）", en: "0 (no risk)" } },
];

// ── 忽略清单（M3b）──────────────────────────────────────────────────

/** 到期还剩几天（向上取整；已过期 ≤ 0）。 */
export function daysLeft(iso: string, now = Date.now()): number {
  const t = Date.parse(iso);
  if (!iso || Number.isNaN(t)) return 0;
  return Math.ceil((t - now) / 86400000);
}

/** 7 天内到期的生效规则要提醒（「7 天内到期」标签）。 */
export const EXPIRING_DAYS = 7;

export const localDate = (iso: string) => localTime(iso).slice(0, 10);

const PLATFORM: Record<string, L> = {
  feishu: { zh: "飞书", en: "Feishu" }, slack: { zh: "Slack", en: "Slack" },
  dingtalk: { zh: "钉钉", en: "DingTalk" }, web: { zh: "Web", en: "Web" },
};
export const platformLabel = (p: string, zh: boolean) => (PLATFORM[p] ? pick(PLATFORM[p], zh) : p || "—");

const IGNORE_STATUS: Record<string, L> = {
  active: { zh: "生效中", en: "Active" }, expired: { zh: "已到期", en: "Expired" },
  revoked: { zh: "已撤销", en: "Revoked" },
};
export const ignoreStatusLabel = (s: string, zh: boolean) => (IGNORE_STATUS[s] ? pick(IGNORE_STATUS[s], zh) : s);

const IGNORE_KIND: Record<string, L> = {
  finding: { zh: "单条", en: "Single" }, vuln: { zh: "按漏洞编号", en: "By vuln ID" },
};
export const ignoreKindLabel = (k: string, zh: boolean) => (IGNORE_KIND[k] ? pick(IGNORE_KIND[k], zh) : k);

const AUDIT_ACTION: Record<string, L> = {
  explain: { zh: "追问", en: "Asked" },
  ignore_finding: { zh: "忽略单条", en: "Ignored a finding" },
  ignore_vuln: { zh: "按漏洞编号忽略", en: "Ignored a vuln ID" },
  ignore_vuln_request: { zh: "发起按漏洞编号忽略", en: "Requested a vuln-ID ignore" },
  ignore_vuln_confirm: { zh: "确认按漏洞编号忽略", en: "Confirmed a vuln-ID ignore" },
  ignore_vuln_cancel: { zh: "取消按漏洞编号忽略", en: "Canceled a vuln-ID ignore" },
  refused: { zh: "被拒绝", en: "Refused" },
  revoke: { zh: "撤销忽略", en: "Revoked an ignore" },
};
export const auditActionLabel = (a: string, zh: boolean) => (AUDIT_ACTION[a] ? pick(AUDIT_ACTION[a], zh) : a);
