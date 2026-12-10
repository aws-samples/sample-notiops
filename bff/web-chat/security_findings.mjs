/**
 * 安全日报 · Web 侧（一期 M1）：「安全服务」设置页 + 高危 findings 列表。
 *
 * ```
 * 写（nav:admin）   GET/PUT /admin/security-services          设置（PK=secset）
 *                   POST    /admin/security-services/detect   异步 invoke 识别 → 结果在 secdetect/latest
 *                   GET     /admin/security-services/ignores  忽略清单 + 审计（按可见性过滤）
 *                   POST    /admin/security-services/ignores  新建忽略（单条 / 按漏洞编号），写审计
 *                   POST    /admin/security-services/ignores/<id>/revoke   撤销，写审计
 * 读（nav:security:findings）
 *                   GET     /security/findings                最近一次快照（按可见性过滤）
 *                   POST    /security/findings/refresh        异步 invoke 采集
 * ```
 *
 * 数据由 Python Lambda `notiops-security-digest` 写进 `notiops-security` 表（键见
 * `security_digest/adapters/keys.py`）。这里**只读**快照，只写设置、忽略规则和审计 —— 不调任何安全服务 API，
 * 忽略也只在 NotiOps 自己的表里，AWS 里的 finding 状态不变。
 *
 * ## 可见性（与 MR !381 一致；Python 侧同一规则在 security_digest/domain/visibility.py）
 *
 * ```
 * 可见集合 "*"            → 全部账号，包括没接入 NotiOps 的
 * 部署账号                → 恒可见
 * 没接入 NotiOps 的账号   → 视为不在任何指定列表里：只有 "*" 能看到
 * 其余                    → 在可见集合里才可见
 * 账号字段为空的行        → 一律不给（index.mjs 对空账号行不做过滤，那条路不能走）
 * ```
 * 计数、覆盖信息、「另有 High N 条」都在**过滤之后**重算，不能把全组织的数字给受限用户。
 *
 * ⚠️ 键名与 Python 侧逐字一致（跨语言没法 import）；tests/security_findings.test.mjs 末尾会对一遍。
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { randomBytes } from "node:crypto";
import {
  DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";

const TABLE = () => process.env.SECURITY_TABLE || "";
const FUNCTION = () => process.env.SECURITY_DIGEST_FUNCTION || "";
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

export const KEYS = Object.freeze({
  SETTINGS_PK: "secset", SETTINGS_SK: "meta",
  DETECT_PK: "secdetect", DETECT_SK: "latest",
  RUN_PK: "secrun", RUN_LATEST_SK: "latest",
  GROUP_PK_PREFIX: "secgrp#", FINDING_PK_PREFIX: "secfind#",
  IGNORE_RULES_PK: "secign#rules", AUDIT_PK: "secaudit#log",
});

/** 与 security_digest/domain/model.py::THRESHOLD_CHOICES 一致。 */
export const THRESHOLD_CHOICES = Object.freeze({
  guardduty: ["CRITICAL", "HIGH", "MEDIUM", "LOW"],
  inspector: ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFORMATIONAL"],
});
export const DEFAULT_THRESHOLD = "CRITICAL";
const ACCT_RE = /^[0-9]{12}$/;
const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;
const LEVEL_RANK = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFORMATIONAL: 4 };
/** 列表一次最多回多少行。前端分组展示，超过的给 truncated 标记。 */
export const MAX_ROWS = 1000;

export function configured() { return !!TABLE(); }

const notConfigured = () => ({ status: 404, body: { error: "security_findings_unavailable" } });

// ── 设置 ─────────────────────────────────────────────────────────────

export function defaultSettings() {
  return {
    guardduty_admin: "", inspector_admin: "",
    guardduty_threshold: DEFAULT_THRESHOLD, inspector_threshold: DEFAULT_THRESHOLD,
    include_unonboarded: true, show_account_names: true, show_ips_arns: false,
    regions: [], collect_enabled: true,
    // 日报定时发送（与 security_digest/domain/settings.py 同名同默认）
    digest_enabled: false, digest_time: "09:30", digest_tz: "Asia/Shanghai",
    digest_weekdays: [0, 1, 2, 3, 4, 5, 6], digest_targets: [], digest_max_items: 10,
    digest_send_when_empty: true,
    updated_at: "", updated_by: "",
  };
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const TZ_RE = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/;
const FEISHU_CHAT_RE = /^oc_[0-9a-zA-Z]{8,64}$/;
const SLACK_CHAT_RE = /^[CGD][0-9A-Z]{6,20}$/;
/** 钉钉群的 openConversationId（可选）。填了 IM 命令才认得这个群；投递仍走自定义机器人 webhook。 */
const DINGTALK_CHAT_RE = /^cid[0-9A-Za-z+/=_-]{6,128}$/;
export const MAX_DIGEST_TARGETS = 10;

/** 一个投递目标的形状（与 security_digest/jobs.py::parse_target 同口径）。返回规整后的对象或错误字符串。 */
export function normalizeTarget(t) {
  const x = t || {};
  const platform = String(x.platform || "").toLowerCase();
  const chat = String(x.chat_id || "").trim();
  if (!["feishu", "slack", "dingtalk"].includes(platform)) return "platform must be feishu/slack/dingtalk";
  if (platform === "feishu" && !FEISHU_CHAT_RE.test(chat)) return "feishu chat_id must look like oc_xxx";
  if (platform === "slack" && !SLACK_CHAT_RE.test(chat)) return "slack chat_id must look like C0123456";
  if (platform === "dingtalk" && chat && !DINGTALK_CHAT_RE.test(chat)) {
    return "dingtalk chat_id must be the group's openConversationId (cid…) or empty";
  }
  let accounts = x.accounts ?? "*";
  if (accounts !== "*") {
    if (!Array.isArray(accounts) || !accounts.length || !accounts.every((a) => ACCT_RE.test(String(a)))) {
      return "accounts must be \"*\" or a non-empty list of 12-digit ids";
    }
    accounts = [...new Set(accounts.map(String))].sort();
  }
  const locale = String(x.locale || "zh").toLowerCase().startsWith("en") ? "en" : "zh";
  return { platform, chat_id: chat, locale, accounts };
}

/** 读侧兜底：非法值回默认（与 Python parse_settings 同口径）。 */
export function normalizeSettings(item) {
  const d = defaultSettings();
  const it = item || {};
  const acct = (v) => (ACCT_RE.test(String(v || "").trim()) ? String(v).trim() : "");
  const th = (v, svc) => {
    const s = String(v || "").trim().toUpperCase();
    return THRESHOLD_CHOICES[svc].includes(s) ? s : DEFAULT_THRESHOLD;
  };
  const bool = (v, dflt) => (v === undefined || v === null ? dflt : v === true || v === "true");
  return {
    ...d,
    guardduty_admin: acct(it.guardduty_admin), inspector_admin: acct(it.inspector_admin),
    guardduty_threshold: th(it.guardduty_threshold, "guardduty"),
    inspector_threshold: th(it.inspector_threshold, "inspector"),
    include_unonboarded: bool(it.include_unonboarded, true),
    show_account_names: bool(it.show_account_names, true),
    show_ips_arns: bool(it.show_ips_arns, false),
    regions: [...new Set((it.regions || []).map((r) => String(r).trim()).filter((r) => REGION_RE.test(r)))].sort(),
    collect_enabled: bool(it.collect_enabled, true),
    digest_enabled: bool(it.digest_enabled, false),
    digest_time: HHMM_RE.test(String(it.digest_time || "")) ? String(it.digest_time) : d.digest_time,
    digest_tz: TZ_RE.test(String(it.digest_tz || "")) ? String(it.digest_tz) : d.digest_tz,
    digest_weekdays: (() => {
      const w = Array.isArray(it.digest_weekdays)
        ? [...new Set(it.digest_weekdays.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort()
        : [];
      return w.length ? w : d.digest_weekdays;
    })(),
    digest_targets: (Array.isArray(it.digest_targets) ? it.digest_targets : [])
      .map(normalizeTarget).filter((t) => typeof t === "object").slice(0, MAX_DIGEST_TARGETS),
    digest_max_items: Number.isInteger(Number(it.digest_max_items))
      ? Math.max(1, Math.min(20, Number(it.digest_max_items))) : d.digest_max_items,
    digest_send_when_empty: bool(it.digest_send_when_empty, true),
    updated_at: String(it.updated_at || ""), updated_by: String(it.updated_by || ""),
  };
}

/** 写侧校验：非法值**拒绝**（不静默改成默认 —— 管理员要知道自己填错了）。 */
export function validateSettings(body) {
  const b = body || {};
  const errs = [];
  for (const k of ["guardduty_admin", "inspector_admin"]) {
    const v = String(b[k] ?? "").trim();
    if (v && !ACCT_RE.test(v)) errs.push(`${k}: must be a 12-digit account id`);
  }
  for (const svc of ["guardduty", "inspector"]) {
    const k = `${svc}_threshold`;
    if (b[k] !== undefined && !THRESHOLD_CHOICES[svc].includes(String(b[k]).toUpperCase())) {
      errs.push(`${k}: must be one of ${THRESHOLD_CHOICES[svc].join("/")}`);
    }
  }
  for (const k of ["include_unonboarded", "show_account_names", "show_ips_arns", "collect_enabled"]) {
    if (b[k] !== undefined && typeof b[k] !== "boolean") errs.push(`${k}: must be boolean`);
  }
  for (const k of ["digest_enabled", "digest_send_when_empty"]) {
    if (b[k] !== undefined && typeof b[k] !== "boolean") errs.push(`${k}: must be boolean`);
  }
  if (b.digest_time !== undefined && !HHMM_RE.test(String(b.digest_time))) errs.push("digest_time: must be HH:MM");
  if (b.digest_tz !== undefined && !TZ_RE.test(String(b.digest_tz))) errs.push("digest_tz: must be an IANA time zone");
  if (b.digest_weekdays !== undefined && (!Array.isArray(b.digest_weekdays) || !b.digest_weekdays.length
      || !b.digest_weekdays.every((n) => Number.isInteger(n) && n >= 0 && n <= 6))) {
    errs.push("digest_weekdays: must be a non-empty list of 0-6 (0 = Monday)");
  }
  if (b.digest_max_items !== undefined && !(Number.isInteger(b.digest_max_items)
      && b.digest_max_items >= 1 && b.digest_max_items <= 20)) errs.push("digest_max_items: must be 1-20");
  if (b.digest_targets !== undefined) {
    if (!Array.isArray(b.digest_targets) || b.digest_targets.length > MAX_DIGEST_TARGETS) {
      errs.push(`digest_targets: must be a list (max ${MAX_DIGEST_TARGETS})`);
    } else {
      b.digest_targets.forEach((t, i) => {
        const r = normalizeTarget(t);
        if (typeof r === "string") errs.push(`digest_targets[${i}]: ${r}`);
      });
      // 钉钉的日报走自定义机器人 webhook，一套部署只绑一个群（与 inspection/domain/targets.py 同一条规则）。
      const dingtalk = b.digest_targets.filter((t) => String((t || {}).platform || "").toLowerCase() === "dingtalk");
      if (dingtalk.length > 1) errs.push("digest_targets: only one dingtalk target is supported");
    }
  }
  if (b.digest_enabled === true && Array.isArray(b.digest_targets) && !b.digest_targets.length) {
    errs.push("digest_targets: add at least one target before enabling the digest");
  }
  if (b.regions !== undefined) {
    if (!Array.isArray(b.regions) || b.regions.length > 40) errs.push("regions: must be an array (max 40)");
    else if (b.regions.some((r) => !REGION_RE.test(String(r)))) errs.push("regions: invalid region name");
  }
  return errs;
}

export async function apiGetSecuritySettings() {
  if (!configured()) return notConfigured();
  const [s, d] = await Promise.all([
    ddb.send(new GetCommand({ TableName: TABLE(), Key: { PK: KEYS.SETTINGS_PK, SK: KEYS.SETTINGS_SK } })),
    ddb.send(new GetCommand({ TableName: TABLE(), Key: { PK: KEYS.DETECT_PK, SK: KEYS.DETECT_SK } })),
  ]);
  return {
    status: 200,
    body: {
      settings: normalizeSettings(s.Item),
      saved: !!s.Item,
      detect: d.Item ? publicDetect(d.Item) : null,
      choices: THRESHOLD_CHOICES,
      deployAccount: String(process.env.DEPLOY_ACCOUNT_ID || ""),
    },
  };
}

function publicDetect(it) {
  // 只回识别结论需要的字段（probes 明细保留，前端折叠展示）。
  const { PK, SK, ttl, ...rest } = it; // eslint-disable-line no-unused-vars
  return rest;
}

export async function apiPutSecuritySettings(body, actor) {
  if (!configured()) return notConfigured();
  const errs = validateSettings(body);
  if (errs.length) return { status: 400, body: { error: "invalid_settings", details: errs } };
  const cur = await ddb.send(new GetCommand({ TableName: TABLE(), Key: { PK: KEYS.SETTINGS_PK, SK: KEYS.SETTINGS_SK } }));
  const merged = normalizeSettings({ ...(cur.Item || {}), ...body });
  merged.updated_at = new Date().toISOString();
  merged.updated_by = String(actor?.username || actor?.sub || "");
  await ddb.send(new PutCommand({
    TableName: TABLE(),
    Item: { PK: KEYS.SETTINGS_PK, SK: KEYS.SETTINGS_SK, ...merged },
  }));
  console.log("security_settings.update", JSON.stringify({
    by: merged.updated_by, gd: merged.guardduty_admin, insp: merged.inspector_admin,
    gdTh: merged.guardduty_threshold, inspTh: merged.inspector_threshold,
    unonboarded: merged.include_unonboarded,
  }));
  return { status: 200, body: { settings: merged } };
}

// ── 异步触发（识别 / 刷新）────────────────────────────────────────────

async function invokeAsync(payload) {
  const fn = FUNCTION();
  if (!fn) return { status: 404, body: { error: "security_findings_unavailable" } };
  try {
    const { LambdaClient, InvokeCommand } = await import("@aws-sdk/client-lambda");
    await new LambdaClient({}).send(new InvokeCommand({
      FunctionName: fn, InvocationType: "Event", Payload: Buffer.from(JSON.stringify(payload)),
    }));
    return { status: 202, body: { ok: true, accepted_at: new Date().toISOString() } };
  } catch (e) {
    console.error("security_digest.invoke_failed", e?.name || "Error");
    return { status: 502, body: { error: "invoke_failed", code: e?.name || "Error" } };
  }
}

export async function apiDetectSecurityAdmins(actor) {
  if (!configured()) return notConfigured();
  return invokeAsync({ action: "detect", requested_by: String(actor?.username || actor?.sub || "") });
}

/**
 * 「发一张测试日报」：用**当前已保存**的投递目标（或 body 里指定的一个目标）异步发一次，test=true 不推进水位。
 * 异步：采集 + 模型总结要 20 秒到几分钟，超过 Function URL 的 30 秒。
 */
export async function apiTestSecurityDigest(body, actor) {
  if (!configured()) return notConfigured();
  let targets;
  if (body && body.target) {
    const t = normalizeTarget(body.target);
    if (typeof t === "string") return { status: 400, body: { error: "invalid_target", details: [t] } };
    targets = [t];
  } else {
    const s = await ddb.send(new GetCommand({ TableName: TABLE(), Key: { PK: KEYS.SETTINGS_PK, SK: KEYS.SETTINGS_SK } }));
    targets = normalizeSettings(s.Item).digest_targets;
  }
  if (!targets.length) return { status: 400, body: { error: "no_targets" } };
  return invokeAsync({ action: "send", test: true, refresh: !!(body && body.refresh), targets,
    requested_by: String(actor?.username || actor?.sub || "") });
}

export async function apiRefreshSecurityFindings(actor) {
  if (!configured()) return notConfigured();
  return invokeAsync({ action: "collect", trigger: "manual",
    requested_by: String(actor?.username || actor?.sub || "") });
}

// ── 列表 ─────────────────────────────────────────────────────────────

/** 一行能不能给这个用户看（见文件头）。 */
export function rowVisible(accountId, visible, onboarded, deployAccount) {
  const id = String(accountId || "").trim();
  if (!ACCT_RE.test(id)) return false;
  if (visible === "*") return true;
  if (deployAccount && id === deployAccount) return true;
  if (!onboarded.has(id)) return false;
  return !!visible && typeof visible.has === "function" && visible.has(id);
}

async function queryAll(pk) {
  const out = [];
  let ExclusiveStartKey;
  do {
    const r = await ddb.send(new QueryCommand({
      TableName: TABLE(), KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": pk }, ExclusiveStartKey,
    }));
    out.push(...(r.Items || []));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out;
}

/** 已接入账号：注册表 enabled + role_arn（与 Python registry.load 同口径），外加部署账号。 */
async function onboardedAccounts(deployAccount) {
  const out = new Map();
  const cfg = process.env.CONFIG_TABLE || "notiops-config";
  let ExclusiveStartKey;
  do {
    const r = await ddb.send(new QueryCommand({
      TableName: cfg, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": "accounts" }, ExclusiveStartKey,
    }));
    for (const it of r.Items || []) {
      const id = String(it.account_id || it.GSI1SK || "");
      if (id && it.enabled === true && String(it.role_arn || "").trim()) {
        out.set(id, String(it.account_name || it.name || ""));
      }
    }
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  if (deployAccount && !out.has(deployAccount)) out.set(deployAccount, "");
  return out;
}

const rowLevelRank = (g) => LEVEL_RANK[g.level] ?? 9;
const CLASS_RANK = { new: 0, changed: 1, backlog: 2 };

function toRow(g, names, onboarded) {
  const acct = String(g.account_id);
  return {
    key: String(g.key), groupKey: String(g.group_key || ""), accountId: acct,
    accountName: names[acct] || onboarded.get(acct) || "", onboarded: onboarded.has(acct),
    service: g.service, level: g.level, score: g.score ?? null, title: g.title || "", type: g.type || "",
    vulnerabilityId: g.vulnerability_id || "", packageName: g.package_name || "", fixedIn: g.fixed_in || "",
    regions: g.regions || [], resourceCount: Number(g.resource_count || 0), resources: g.resources || [],
    findingCount: Number(g.finding_count || 0),
    createdAt: g.created_at || "", updatedAt: g.updated_at || "", lastSeenAt: g.last_seen_at || "",
    exploitAvailable: g.exploit_available || "", fixAvailable: g.fix_available || "",
    cvss: g.cvss ?? null, epss: g.epss ?? null,
    publicReachable: g.public_reachable || "unknown", runtimeReachable: g.runtime_reachable || "unknown",
    isAttackSequence: !!g.is_attack_sequence, signalCount: Number(g.signal_count || 0),
    sample: !!g.sample, cls: g.cls || "backlog", reasons: g.reasons || [],
    ips: g.ips || [], consoleUrl: g.console_url || "", description: g.description || "",
  };
}

/**
 * GET /security/findings
 * 返回最近一次**成功**采集的快照（过滤后），以及最近一次尝试的状态（可能失败了）。
 */
export async function apiListSecurityFindings(visible, { deployAccount = "" } = {}) {
  if (!configured()) return notConfigured();
  const [latestR, settingsR] = await Promise.all([
    ddb.send(new GetCommand({ TableName: TABLE(), Key: { PK: KEYS.RUN_PK, SK: KEYS.RUN_LATEST_SK } })),
    ddb.send(new GetCommand({ TableName: TABLE(), Key: { PK: KEYS.SETTINGS_PK, SK: KEYS.SETTINGS_SK } })),
  ]);
  const settings = normalizeSettings(settingsR.Item);
  const latest = latestR.Item || null;
  const configuredAdmins = !!(settings.guardduty_admin || settings.inspector_admin);
  const base = {
    configured: configuredAdmins,
    lastAttempt: latest?.last_attempt || null,
    thresholds: { guardduty: settings.guardduty_threshold, inspector: settings.inspector_threshold },
  };
  if (!latest || !latest.run_id) return { status: 200, body: { ...base, run: null, rows: [] } };

  const [runR, groups, onboarded, ruleItems] = await Promise.all([
    ddb.send(new GetCommand({ TableName: TABLE(), Key: { PK: KEYS.RUN_PK, SK: String(latest.run_sk || "") } })),
    queryAll(`${KEYS.GROUP_PK_PREFIX}${latest.run_id}`),
    onboardedAccounts(deployAccount),
    // 忽略清单读不出来不能让列表挂掉：照常给，标 ignoreError（前端说明「没排除已忽略的」）。
    queryAll(KEYS.IGNORE_RULES_PK).catch((e) => { console.error("security_ignores.read_failed", e?.name || "Error"); return null; }),
  ]);
  const run = runR.Item || {};
  const names = run.account_names || {};
  const nowIso = isoSec();
  const rules = (ruleItems || []).filter((r) => ruleActive(r, nowIso));
  // 已忽略的行照样回（前端默认收起、点「已忽略 N」展开），排在最后；计数只算没忽略的。
  const rows = groups
    .filter((g) => rowVisible(g.account_id, visible, onboarded, deployAccount))
    .map((g) => ({ ...toRow(g, names, onboarded), ignored: ignoredBy(g, rules, nowIso) }))
    .sort((a, b) => Number(!!a.ignored) - Number(!!b.ignored)
      || rowLevelRank(a) - rowLevelRank(b) || (CLASS_RANK[a.cls] ?? 9) - (CLASS_RANK[b.cls] ?? 9)
      || Number(b.isAttackSequence) - Number(a.isAttackSequence) || b.resourceCount - a.resourceCount
      || a.key.localeCompare(b.key));
  const truncated = rows.length > MAX_ROWS;

  const live = rows.filter((r) => !r.ignored);
  const counts = { groups: live.length, findings: 0, byClass: { new: 0, changed: 0, backlog: 0 },
    byLevel: {}, byService: {}, ignored: rows.length - live.length };
  for (const r of live) {
    counts.findings += r.findingCount;
    counts.byClass[r.cls] = (counts.byClass[r.cls] || 0) + 1;
    counts.byLevel[r.level] = (counts.byLevel[r.level] || 0) + 1;
    counts.byService[r.service] = (counts.byService[r.service] || 0) + 1;
  }
  // 「另有 High N 条未达门槛」：只加可见账号的。
  let belowThreshold = null;
  const bt = run.below_threshold || {};
  if (bt.by_account) {
    let n = 0;
    for (const [acct, c] of Object.entries(bt.by_account)) {
      if (rowVisible(acct, visible, onboarded, deployAccount)) n += Number(c || 0);
    }
    belowThreshold = { service: bt.service || "guardduty", level: bt.level || "HIGH", count: n };
  }
  const cov = run.coverage || {};
  const full = visible === "*";
  const coverage = {
    orgId: cov.org_id || "", orgError: cov.org_error || "",
    // 组织账号数、组织外账号只给全量可见的人 —— 受限用户看到的是「这些是你能看的」，不是全组织的形状。
    orgAccounts: full ? Number(cov.org_accounts || 0) : null,
    outsideOrg: full ? (cov.outside_org || []) : (cov.outside_org || []).filter((a) => rowVisible(a, visible, onboarded, deployAccount)),
    unonboardedWithFindings: full ? (cov.unonboarded_with_findings || []) : [],
    excludedUnonboardedFindings: full ? Number(cov.excluded_unonboarded_findings || 0) : 0,
    restricted: !full,
  };
  return {
    status: 200,
    body: {
      ...base,
      run: {
        runId: run.run_id, startedAt: run.started_at, finishedAt: run.finished_at, trigger: run.trigger,
        status: run.status, windowStart: run.window_start, baseline: !!run.baseline,
        ...publicRunScope(run, full),
        normalize: run.normalize || {},
      },
      coverage, counts, belowThreshold, ignoreError: ruleItems === null,
      rows: truncated ? rows.slice(0, MAX_ROWS) : rows, truncated,
      accountNames: Object.fromEntries(
        Object.entries(names).filter(([a]) => rowVisible(a, visible, onboarded, deployAccount))),
    },
  };
}

/**
 * run 里的服务 / 区域元数据。全量可见的人原样给；受限的人只给状态：
 * 不给委派管理员账号、各区域成员数（组织规模）、区域级 finding 数和 below_threshold 原值
 * （带隐藏 / 未接入账号的 ID）—— 需要的计数已经在上面经 rowVisible 重算过了。
 */
export function publicRunScope(run, full) {
  if (full) return { services: run.services || [], regions: run.regions || [] };
  const services = (run.services || []).map((x) => ({
    service: x.service, account_state: x.account_state, threshold: x.threshold }));
  const regions = (run.regions || []).map((x) => {
    const o = { service: x.service, region: x.region, status: x.status };
    if (x.error_code) o.error_code = x.error_code;
    if (x.truncated) o.truncated = true;
    return o;
  });
  return { services, regions };
}

// ── 忽略清单（M3b）──────────────────────────────────────────────────
//
// 规则由 IM（security_digest/im.py）和这里写，日报（security_digest/jobs.py）和这里读。
// 「盖不盖得住」与 Python 的 security_digest/domain/ignore.py::covers 逐条一致：
// bff/web-chat/tests/fixtures/security_ignore_cases.json 两边各跑一遍。
//
// ```
// 谁能看 / 撤销一条规则   规则涉及的账号**全部**对调用者可见（rowVisible）；"*" 范围的只给 "*"
// 谁能看一行审计          "*" 全给；受限的只给「涉及的规则都看得见」或「涉及的账号都看得见」的行
// Web 新建                单条 = 抽屉里那一组；按漏洞编号 = 调用者能看到的账号（与 IM 的群范围同口径）
//                         不用二次确认：抽屉里先给数量再提交（IM 要确认，是因为聊天记录能被转发）
// ```

/** 与 security_digest/domain/commands.py 的 `_VULN` 同一个写法（这里整串匹配）。 */
export const VULN_RE = /^(CVE-\d{4}-\d{4,7}|GHSA(?:-[0-9a-z]{4}){3})$/i;
const RULE_ID_RE = /^[0-9a-f]{12}$/;
const GROUP_KEY_RE = /^[0-9]{12}#.{1,300}$/;
export const IGNORE_MAX_REASON = 200;
export const IGNORE_DEFAULT_DAYS = 90;
export const IGNORE_MAX_DAYS = 180;
/** 到期后再留多少天（Web 上显示「已到期」），与 keys.py 的 IGNORE_RULE_GRACE_DAYS 一致。 */
const IGNORE_RULE_GRACE_DAYS = 90;
const AUDIT_LIMIT = 200;

/** `2026-12-01T02:00:00Z`（秒级，与 Python 的 `_iso` 同形，字符串比较就是时间比较）。 */
const isoSec = (d = new Date()) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
const levelRank = (l) => LEVEL_RANK[l] ?? 99;
const groupResources = (g) => new Set((g.resources || []).map((r) => String(r?.id || "")).filter(Boolean));
/** 与 security_digest/domain/ignore.py 同名常量一致。 */
const BASIS_KEYS = "keys";
const MAX_BASELINE_KEYS = 500;
/** 这一组的 finding key 是不是全的（组里只存前 200 个）。 */
const keysComplete = (g) => (g.finding_keys || []).length >= Number(g.finding_count || 0);

/** 忽略那一刻的基线（ignore.py::baseline）：每组资源数 + 全部 finding key（不全或太多时为空）。 */
export function ignoreBaseline(groups) {
  const keys = [...new Set(groups.flatMap((g) => (g.finding_keys || []).map(String)))].sort();
  const full = groups.every(keysComplete) && keys.length <= MAX_BASELINE_KEYS;
  return {
    counts_at: Object.fromEntries(groups.map((g) => [String(g.key), Number(g.resource_count || 0)])),
    finding_keys_at: full ? keys : [], basis: BASIS_KEYS,
  };
}

/** CVE 大写；GHSA 保持「GHSA-」+ 小写正文（commands.py::norm_vuln）。 */
export function normVuln(v) {
  const s = String(v || "").trim();
  return s.slice(0, 5).toUpperCase() === "GHSA-" ? `GHSA-${s.slice(5).toLowerCase()}` : s.toUpperCase();
}

/**
 * 原因等用户输入 → 纯文本（与 security_digest/render.py::plain 同一套）：去掉飞书 / Slack 的 @ 标签，
 * 去掉 http(s)://，剩下的 < > @ 换成全角，空白合并，截到 limit 个字。IM 的「是什么」会原样带出原因。
 */
const PLAIN_DROP = /<at\b[^>]*>[\s\S]*?<\/at>|<at\b[^>]*>|<\/at>|<![^>]*>|<@[^>]*>/gi;
export function plainText(s, limit = IGNORE_MAX_REASON) {
  let v = String(s ?? "").replace(PLAIN_DROP, "").replace(/https?:\/\//gi, "");
  v = v.replace(/</g, "＜").replace(/>/g, "＞").replace(/@/g, "＠").replace(/\s+/g, " ").trim();
  return [...v].slice(0, limit).join("");
}

export function ruleActive(rule, nowIso) {
  return !rule.revoked && !!rule.expires_at && String(rule.expires_at) > nowIso;
}

/** → [是否盖住, 原因码]。原因码：ok / expired / severity_up / new_resource / no_match。 */
export function ruleCovers(rule, g, nowIso) {
  if (!ruleActive(rule, nowIso)) return [false, "expired"];
  if (rule.kind === "finding") {
    if (!(rule.group_keys || []).map(String).includes(String(g.key))) return [false, "no_match"];
    if (rule.level_at && levelRank(g.level) < levelRank(rule.level_at)) return [false, "severity_up"];
    if (rule.basis === BASIS_KEYS) {
      // 资源数变大或出现忽略时没有的 finding key = 新资源；资源变少不算（修好一台不会让规则失效）
      const c0 = (rule.counts_at || {})[String(g.key)];
      if (c0 !== undefined && c0 !== null && Number(g.resource_count || 0) > Number(c0)) return [false, "new_resource"];
      const keys = new Set((rule.finding_keys_at || []).map(String));
      if (keys.size && keysComplete(g) && (g.finding_keys || []).some((k) => !keys.has(String(k)))) {
        return [false, "new_resource"];
      }
      return [true, "ok"];
    }
    const at = new Set((rule.resources_at || []).map(String));
    if (at.size && [...groupResources(g)].some((r) => !at.has(r))) return [false, "new_resource"];
    return [true, "ok"];
  }
  if (rule.kind === "vuln") {
    const v = String(g.vulnerability_id || "");
    if (!v || v.toUpperCase() !== String(rule.vulnerability_id || "").toUpperCase()) return [false, "no_match"];
    const acc = rule.accounts == null ? "*" : rule.accounts;
    if (acc !== "*" && !(Array.isArray(acc) ? acc.map(String) : []).includes(String(g.account_id))) {
      return [false, "no_match"];
    }
    if (rule.level_at && levelRank(g.level) < levelRank(rule.level_at)) return [false, "severity_up"];
    return [true, "ok"];
  }
  return [false, "no_match"];
}

const who = (v) => (v && typeof v === "object" && (v.user_id || v.name)
  ? { platform: String(v.platform || ""), userId: String(v.user_id || ""), name: String(v.name || "") } : null);

/** 列表行上的忽略状态：第一条盖住它的规则（只给展示要的字段，不给对方的用户 ID）。 */
function ignoredBy(g, rules, nowIso) {
  const r = rules.find((x) => ruleCovers(x, g, nowIso)[0]);
  if (!r) return null;
  const by = who(r.created_by);
  return {
    ruleId: String(r.rule_id || r.SK || ""), kind: r.kind === "vuln" ? "vuln" : "finding",
    reason: String(r.reason || ""), expiresAt: String(r.expires_at || ""),
    createdBy: by ? { platform: by.platform, name: by.name } : null,
  };
}

/** 规则涉及的账号：vuln = 作用范围（"*" 或列表）；finding = 组键里的账号（并上 accounts 字段）。 */
export function ruleAccounts(rule) {
  if (rule.kind === "vuln") {
    return rule.accounts == null || rule.accounts === "*" ? "*"
      : [...new Set((Array.isArray(rule.accounts) ? rule.accounts : []).map(String))].sort();
  }
  const s = new Set((rule.group_keys || []).map((k) => String(k).split("#", 1)[0]));
  if (Array.isArray(rule.accounts)) for (const a of rule.accounts) s.add(String(a));
  return [...s].sort();
}

export function ruleVisible(rule, visible, onboarded, deployAccount) {
  const accts = ruleAccounts(rule);
  if (accts === "*" || !accts.length) return visible === "*";
  return accts.every((a) => rowVisible(a, visible, onboarded, deployAccount));
}

function ruleStatus(rule, nowIso) {
  if (rule.revoked) return "revoked";
  return ruleActive(rule, nowIso) ? "active" : "expired";
}

/** 每条规则在抽屉里最多列多少组「现在盖住的」（总数另给）。 */
const RULE_HITS_MAX = 50;

function hitRow(g, names, onboarded) {
  const acct = String(g.account_id);
  return {
    key: String(g.key), accountId: acct, accountName: names[acct] || onboarded.get(acct) || "",
    service: g.service, level: g.level, headline: String(g.vulnerability_id || g.type || g.title || ""),
    regions: g.regions || [], resourceCount: Number(g.resource_count || 0), findingCount: Number(g.finding_count || 0),
  };
}

function publicRule(r, nowIso) {
  return {
    ruleId: String(r.rule_id || r.SK || ""), kind: r.kind === "vuln" ? "vuln" : "finding",
    status: ruleStatus(r, nowIso),
    vulnerabilityId: String(r.vulnerability_id || ""), groupKeys: (r.group_keys || []).map(String),
    accounts: ruleAccounts(r), levelAt: String(r.level_at || ""),
    // 忽略时的资源数：新规则按每组资源数加总（resources_at 只是每组前 5 个的样本）
    resourcesAt: r.basis === BASIS_KEYS
      ? Object.values(r.counts_at || {}).reduce((n, c) => n + Number(c || 0), 0) : (r.resources_at || []).length,
    reason: String(r.reason || ""), createdAt: String(r.created_at || ""), expiresAt: String(r.expires_at || ""),
    createdBy: who(r.created_by), confirmedBy: who(r.confirmed_by),
    revokedBy: who(r.revoked_by), revokedAt: String(r.revoked_at || ""),
    ref: String(r.ref || ""), headline: String(r.headline || ""),
  };
}

function publicAudit(a) {
  const list = (v) => (Array.isArray(v) ? v.map(String) : []);
  return {
    id: String(a.SK || ""), at: String(a.at || ""), action: String(a.action || ""),
    platform: String(a.platform || ""), chatId: String(a.chat_id || ""),
    userId: String(a.user_id || ""), userName: String(a.user_name || ""),
    ruleIds: list(a.rule_ids), refs: list(a.refs), vulns: list(a.vulns),
    reason: String(a.reason || ""), expiresAt: String(a.expires_at || ""), code: String(a.code || ""),
    findings: a.findings === undefined || a.findings === null ? null : Number(a.findings),
  };
}

function auditVisible(a, visibleRuleIds, visible, onboarded, deployAccount) {
  if (visible === "*") return true;
  const ids = Array.isArray(a.rule_ids) ? a.rule_ids.map(String) : [];
  if (ids.length) return ids.every((id) => visibleRuleIds.has(id));
  if (Array.isArray(a.accounts) && a.accounts.length) {
    return a.accounts.every((x) => rowVisible(x, visible, onboarded, deployAccount));
  }
  return false;   // 追问 / 拒绝这类不带账号的行：受限的人不给（不知道涉及哪些账号）
}

const STATUS_RANK = { active: 0, expired: 1, revoked: 2 };

/**
 * GET /admin/security-services/ignores → { rules, audit, now }。
 * 每条规则另带「现在盖住的」组（最近一次快照里、调用者看得见的）：`hits`（最多 50 组）/ `hitCount` /
 * `hitFindings`，以及 `broken` —— 规则还在、但它针对的那一组因严重级别上升或出现新资源而不再被盖住
 * （日报照常报），这种例外要在列表上标出来。
 */
export async function apiListSecurityIgnores(visible, { deployAccount = "" } = {}) {
  if (!configured()) return notConfigured();
  const [items, auditR, onboarded, latestR] = await Promise.all([
    queryAll(KEYS.IGNORE_RULES_PK),
    ddb.send(new QueryCommand({
      TableName: TABLE(), KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": KEYS.AUDIT_PK },
      ScanIndexForward: false, Limit: AUDIT_LIMIT,
    })),
    onboardedAccounts(deployAccount),
    ddb.send(new GetCommand({ TableName: TABLE(), Key: { PK: KEYS.RUN_PK, SK: KEYS.RUN_LATEST_SK } })),
  ]);
  const latest = latestR.Item || {};
  const [groups, runR] = latest.run_id ? await Promise.all([
    queryAll(`${KEYS.GROUP_PK_PREFIX}${latest.run_id}`),
    ddb.send(new GetCommand({ TableName: TABLE(), Key: { PK: KEYS.RUN_PK, SK: String(latest.run_sk || "") } })),
  ]) : [[], {}];
  const names = runR?.Item?.account_names || {};
  const seen = groups.filter((g) => rowVisible(g.account_id, visible, onboarded, deployAccount));
  const nowIso = isoSec();
  const mine = items.filter((r) => ruleVisible(r, visible, onboarded, deployAccount));
  const ids = new Set(mine.map((r) => String(r.rule_id || r.SK || "")));
  const withHits = (r) => {
    const hits = [];
    let broken = "";
    for (const g of seen) {
      const [hit, why] = ruleCovers(r, g, nowIso);
      if (hit) hits.push(g);
      else if (!broken && (why === "severity_up" || why === "new_resource")) broken = why;
    }
    return {
      ...publicRule(r, nowIso), hitCount: hits.length,
      hitFindings: hits.reduce((n, g) => n + Number(g.finding_count || 0), 0),
      hits: hits.slice(0, RULE_HITS_MAX).map((g) => hitRow(g, names, onboarded)),
      // 按编号的规则盖住了一部分、另一部分因级别上升没盖住，也算失效（那一部分照常报）。
      broken,
    };
  };
  const rules = mine.map(withHits)
    .sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || b.createdAt.localeCompare(a.createdAt));
  const audit = (auditR.Items || []).filter((a) => auditVisible(a, ids, visible, onboarded, deployAccount))
    .map(publicAudit);
  return { status: 200, body: { rules, audit, now: nowIso } };
}

const webActor = (actor) => ({ platform: "web", user_id: String(actor?.sub || ""),
  name: String(actor?.username || "") });

function auditItem(entry, now) {
  return { PK: KEYS.AUDIT_PK, SK: `${now.toISOString()}#${randomBytes(4).toString("hex")}`, at: isoSec(now), ...entry };
}

/** 事务被条件检查拒了（规则已存在 / 已撤销）？ */
function txConditionFailed(e) {
  if (e?.name === "ConditionalCheckFailedException") return true;
  if (e?.name !== "TransactionCanceledException") return false;
  const reasons = e.CancellationReasons || [];
  return reasons.length ? reasons[0]?.Code === "ConditionalCheckFailed" : true;
}

function headlineOf(g) {
  return plainText(g.vulnerability_id || g.type || g.title || g.group_key || "", 120);
}

/**
 * POST /admin/security-services/ignores
 * body: { kind: "finding", key: "<账号>#<组键>", reason, days } 或 { kind: "vuln", vulnerabilityId, reason, days }
 */
export async function apiCreateSecurityIgnore(body, actor, visible, { deployAccount = "" } = {}) {
  if (!configured()) return notConfigured();
  const b = body && typeof body === "object" ? body : {};
  const errs = [];
  const kind = b.kind;
  if (kind !== "finding" && kind !== "vuln") errs.push("kind: must be finding or vuln");
  const key = String(b.key || "");
  const vuln = normVuln(b.vulnerabilityId);
  if (kind === "finding" && !GROUP_KEY_RE.test(key)) errs.push("key: must be <account id>#<group key>");
  if (kind === "vuln" && !VULN_RE.test(vuln)) errs.push("vulnerabilityId: must be CVE-… or GHSA-…");
  const rawReason = String(b.reason ?? "").trim();
  const reason = plainText(rawReason, IGNORE_MAX_REASON);
  if (!reason) errs.push("reason: required");
  else if ([...rawReason].length > IGNORE_MAX_REASON) errs.push(`reason: at most ${IGNORE_MAX_REASON} characters`);
  // 只收数字或纯数字串（true / "1e2" / 1.5 都不算）。
  const days = b.days === undefined || b.days === null || b.days === "" ? IGNORE_DEFAULT_DAYS
    : (typeof b.days === "number" || /^\d{1,3}$/.test(String(b.days))) ? Number(b.days) : NaN;
  if (!Number.isInteger(days) || days < 1 || days > IGNORE_MAX_DAYS) errs.push(`days: integer 1-${IGNORE_MAX_DAYS}`);
  if (errs.length) return { status: 400, body: { error: "invalid_ignore", details: errs } };

  const [latestR, onboarded] = await Promise.all([
    ddb.send(new GetCommand({ TableName: TABLE(), Key: { PK: KEYS.RUN_PK, SK: KEYS.RUN_LATEST_SK } })),
    onboardedAccounts(deployAccount),
  ]);
  const runId = String(latestR.Item?.run_id || "");
  if (!runId) return { status: 409, body: { error: "no_snapshot" } };

  const now = new Date();
  const nowIso = isoSec(now);
  const expires = isoSec(new Date(now.getTime() + days * 86400000));
  let rule;
  let findings = 0;
  if (kind === "finding") {
    const acct = key.split("#", 1)[0];
    if (!rowVisible(acct, visible, onboarded, deployAccount)) return { status: 403, body: { error: "not_visible" } };
    const gR = await ddb.send(new GetCommand({
      TableName: TABLE(), Key: { PK: `${KEYS.GROUP_PK_PREFIX}${runId}`, SK: key } }));
    const g = gR.Item;
    if (!g) return { status: 404, body: { error: "not_found" } };
    findings = Number(g.finding_count || 0);
    rule = { kind: "finding", group_keys: [key], vulnerability_id: String(g.vulnerability_id || ""),
      accounts: [acct], level_at: String(g.level || ""), resources_at: [...groupResources(g)].sort(),
      ref: "", headline: headlineOf(g), ...ignoreBaseline([g]) };
  } else {
    // 作用范围 = 调用者能看到的账号：与 IM 里「这个群能看到的账号」同口径（visibility.visible / rowVisible）。
    const scope = visible === "*" ? "*"
      : [...onboarded.keys()].filter((a) => rowVisible(a, visible, onboarded, deployAccount)).sort();
    if (scope !== "*" && !scope.length) return { status: 403, body: { error: "not_visible" } };
    const groups = await queryAll(`${KEYS.GROUP_PK_PREFIX}${runId}`);
    const hit = groups.filter((g) => String(g.vulnerability_id || "").toUpperCase() === vuln.toUpperCase()
      && rowVisible(g.account_id, visible, onboarded, deployAccount));
    let level = "";
    const res = new Set();
    for (const g of hit) {
      findings += Number(g.finding_count || 0);
      if (!level || levelRank(g.level) < levelRank(level)) level = String(g.level || "");
      for (const r of groupResources(g)) res.add(r);
    }
    rule = { kind: "vuln", group_keys: [], vulnerability_id: vuln, accounts: scope, level_at: level,
      resources_at: [...res].sort().slice(0, 50), ref: "", headline: vuln, ...ignoreBaseline(hit) };
  }
  const by = webActor(actor);
  const item = {
    PK: KEYS.IGNORE_RULES_PK, SK: randomBytes(6).toString("hex"), ...rule,
    reason, created_at: nowIso, expires_at: expires, created_by: by, confirmed_by: {}, revoked: false,
    ttl: Math.floor(Date.parse(expires) / 1000) + IGNORE_RULE_GRACE_DAYS * 86400,
  };
  item.rule_id = item.SK;
  // 规则和审计同一个事务：审计写不进去，规则也不生效（brief：每次忽略 / 撤销都要有审计）。
  await ddb.send(new TransactWriteCommand({ TransactItems: [
    { Put: { TableName: TABLE(), Item: item, ConditionExpression: "attribute_not_exists(PK)" } },
    { Put: { TableName: TABLE(), Item: auditItem({
      action: kind === "finding" ? "ignore_finding" : "ignore_vuln", platform: "web", chat_id: "",
      user_id: by.user_id, user_name: by.name, rule_ids: [item.rule_id], reason, expires_at: expires, days,
      accounts: rule.accounts === "*" ? ["*"] : rule.accounts,
      ...(kind === "finding" ? { keys: [key] } : { vulns: [vuln] }), findings,
    }, now) } },
  ] }));
  console.log("security_ignore.create", JSON.stringify({ by: by.name, kind, rule: item.rule_id, findings }));
  return { status: 200, body: { rule: publicRule(item, nowIso), findings } };
}

/** POST /admin/security-services/ignores/<id>/revoke */
export async function apiRevokeSecurityIgnore(ruleId, actor, visible, { deployAccount = "" } = {}) {
  if (!configured()) return notConfigured();
  const id = String(ruleId || "");
  if (!RULE_ID_RE.test(id)) return { status: 400, body: { error: "invalid_rule_id" } };
  const [cur, onboarded] = await Promise.all([
    ddb.send(new GetCommand({ TableName: TABLE(), Key: { PK: KEYS.IGNORE_RULES_PK, SK: id } })),
    onboardedAccounts(deployAccount),
  ]);
  const r = cur.Item;
  // 看不见的规则与不存在的同一个回答：不让受限的人拿规则 ID 试探。
  if (!r || !ruleVisible(r, visible, onboarded, deployAccount)) return { status: 404, body: { error: "not_found" } };
  if (r.revoked) return { status: 409, body: { error: "already_revoked" } };
  const now = new Date();
  const nowIso = isoSec(now);
  const by = webActor(actor);
  const accts = ruleAccounts(r);
  // 撤销和审计同一个事务：两个人同时点只有一个生效，审计写不进去就不撤。
  try {
    await ddb.send(new TransactWriteCommand({ TransactItems: [
      { Update: {
        TableName: TABLE(), Key: { PK: KEYS.IGNORE_RULES_PK, SK: id },
        UpdateExpression: "SET revoked = :t, revoked_by = :by, revoked_at = :at",
        ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(revoked) OR revoked = :f)",
        ExpressionAttributeValues: { ":t": true, ":f": false, ":by": by, ":at": nowIso },
      } },
      { Put: { TableName: TABLE(), Item: auditItem({
        action: "revoke", platform: "web", chat_id: "", user_id: by.user_id, user_name: by.name, rule_ids: [id],
        reason: String(r.reason || ""), accounts: accts === "*" ? ["*"] : accts,
      }, now) } },
    ] }));
  } catch (e) {
    if (txConditionFailed(e)) return { status: 409, body: { error: "already_revoked" } };
    throw e;
  }
  console.log("security_ignore.revoke", JSON.stringify({ by: by.name, rule: id }));
  return { status: 200, body: { rule: publicRule({ ...r, revoked: true, revoked_by: by, revoked_at: nowIso }, nowIso) } };
}
