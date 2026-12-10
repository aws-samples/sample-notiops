"""采集编排：拉取 → 规范化 → 过滤 → 分类 → 合并 → 落快照。

```
设置（secset）
  │  GuardDuty / Inspector 各自的委派管理员 + 门槛
  ▼
session_for(委派管理员)            账号级失败 → 该服务全部区域标 account_state，不读
  ▼
区域清单                           设置里指定的 / 委派管理员账号启用的全部区域（ec2:DescribeRegions）
  ▼
逐区域并行读（线程池）             每个区域各自一个状态码，一个区域失败不影响别的区域
  ▼
规范化 + 公网可达关联
  ▼
账号范围                           不纳入没接入的账号时，在这里丢掉并计数
  ▼
分类（对比基线快照）→ 合并（账号 + 组）
  ▼
落库（keys.py 的五步）
```

返回的 `RunSummary` 就是 `secrun/run#…` 那一行，也是 Lambda 的返回值。
M2 的日报在 prep 阶段调同一个 `collect()`，拿到的 `groups` 直接用于选深挖和渲染。
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Callable, Iterable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from security_digest.adapters import aws, guardduty, inspector, organizations
from security_digest.adapters.registry import Registry
from security_digest.adapters.session import session_for
from security_digest.domain import classify as cl
from security_digest.domain import merge as mg
from security_digest.domain import normalize as nz
from security_digest.domain.model import AccountState, Finding, RegionResult, RegionStatus, Service
from security_digest.domain.settings import Settings

logger = logging.getLogger(__name__)

#: 同时读多少个区域。两个服务 × 17 个区域，8 个并发在 Lambda 上 1–2 分钟内跑完。
MAX_WORKERS = 8


@dataclass
class ServiceSummary:
    service: str
    admin_account: str
    account_state: str
    threshold: str
    regions: list[RegionResult] = field(default_factory=list)
    member_counts: dict[str, int] = field(default_factory=dict)

    def to_item(self) -> dict[str, Any]:
        return {
            "service": self.service, "admin_account": self.admin_account,
            "account_state": self.account_state, "threshold": self.threshold,
            "member_counts": dict(self.member_counts),
        }


@dataclass
class CollectResult:
    run: dict[str, Any]
    findings: list[Finding]
    groups: list[mg.FindingGroup]


def _now_iso(now: datetime) -> str:
    return now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _regions_for(session: Any, settings: Settings) -> tuple[list[str], str]:
    """→ (区域列表, 错误码)。设置里指定了就用指定的。"""
    if settings.regions:
        return list(settings.regions), ""
    try:
        ec2 = session.client("ec2", region_name="us-east-1", config=aws.CLIENT_CONFIG)
        out = aws.call(ec2.describe_regions, AllRegions=False)
        return sorted(str(r["RegionName"]) for r in out.get("Regions") or []), ""
    except Exception as e:  # noqa: BLE001
        logger.warning("枚举区域失败: %s", aws.safe_err(e))
        return [], aws.error_code(e) or type(e).__name__


def collect(
    settings: Settings,
    registry: Registry,
    *,
    watermark: str | None,
    baseline: cl.Baseline,
    trigger: str = "manual",
    now: datetime | None = None,
    run_id: str | None = None,
    session_factory: Callable[[str], tuple[Any | None, str]] | None = None,
) -> CollectResult:
    """跑一次采集。不写库（落库由 handler 调 store 完成），方便测试和 M2 复用。"""
    now = now or datetime.now(timezone.utc)
    run_id = run_id or uuid.uuid4().hex[:12]
    started = _now_iso(now)
    start = cl.window_start(watermark, now)
    sf = session_factory or (lambda acct: session_for(acct, registry))

    stats = nz.NormalizeStats()
    services: list[ServiceSummary] = []
    raw_gd: list[dict[str, Any]] = []
    raw_insp: list[dict[str, Any]] = []
    raw_net: list[dict[str, Any]] = []
    org: organizations.OrgInfo | None = None
    admin_sessions: dict[str, Any] = {}

    for svc in (Service.GUARDDUTY, Service.INSPECTOR):
        admin = settings.admin_for(svc.value)
        summ = ServiceSummary(service=svc.value, admin_account=admin, account_state=AccountState.OK.value,
                              threshold=settings.threshold_for(svc.value))
        services.append(summ)
        if not admin:
            summ.account_state = AccountState.NOT_CONFIGURED.value
            continue
        if admin in admin_sessions:
            sess = admin_sessions[admin]
        else:
            sess, state = sf(admin)
            if sess is None:
                summ.account_state = state
                continue
            admin_sessions[admin] = sess
        regions, rerr = _regions_for(sess, settings)
        if not regions:
            summ.account_state = AccountState.REGIONS_FAILED.value
            summ.regions.append(RegionResult(service=svc.value, region="*", status=RegionStatus.ERROR.value,
                                             error_code=rerr or "no_regions"))
            continue

        def _one(region: str, _svc: Service = svc, _sess: Any = sess, _admin: str = admin,
                 _th: str = summ.threshold) -> Any:
            try:
                if _svc is Service.GUARDDUTY:
                    return guardduty.collect_region(_sess, region, threshold=_th)
                return inspector.collect_region(_sess, region, threshold=_th, self_account=_admin)
            except Exception as e:  # noqa: BLE001  —— 兜底：任何意外都落成这个区域的 error，不让整轮失败
                logger.exception("区域采集意外失败 %s/%s: %s", _svc.value, region, aws.safe_err(e))
                return None

        with ThreadPoolExecutor(max_workers=MAX_WORKERS) as ex:
            for region, data in zip(regions, ex.map(_one, regions)):
                if data is None:
                    summ.regions.append(RegionResult(service=svc.value, region=region,
                                                     status=RegionStatus.ERROR.value, error_code="unexpected"))
                    continue
                summ.regions.append(data.result)
                if data.member_count is not None:
                    summ.member_counts[region] = data.member_count
                if svc is Service.GUARDDUTY:
                    raw_gd.extend(data.raw)
                else:
                    raw_insp.extend(data.raw)
                    raw_net.extend(data.network)

        if org is None:
            org = organizations.org_info(sess)

    # ── 规范化 ──
    findings: list[Finding] = []
    for raw in raw_gd:
        f = nz.normalize_guardduty(raw, stats)
        if f:
            findings.append(f)
    insp: list[Finding] = []
    for raw in raw_insp:
        f = nz.normalize_inspector(raw, stats)
        if f and f.level != "UNTRIAGED":
            insp.append(f)
    findings += nz.apply_reachability(insp, nz.reachable_instances(raw_net))
    # 同一条 finding 在两个区域都被读到（不会发生，但 ARN 是唯一键，去重不花钱）。
    findings = list({f.key: f for f in findings}.values())

    # ── 账号范围 + 名称 ──
    org_accounts = (org.accounts if org else {}) or {}
    excluded_unonboarded = 0
    if not settings.include_unonboarded:
        kept = [f for f in findings if registry.is_onboarded(f.account_id)]
        excluded_unonboarded = len(findings) - len(kept)
        findings = kept

    classified = cl.classify(findings, start=start, baseline=baseline)
    groups = mg.merge(classified)
    counts = mg.count(groups)

    accounts_seen = sorted({f.account_id for f in findings})
    names = {a: (registry.name(a) or (org_accounts.get(a) or {}).get("name", "")) for a in accounts_seen}
    unonboarded = sorted(a for a in accounts_seen if not registry.is_onboarded(a))
    # 已接入 NotiOps、但不在委派管理员所在组织里的账号 —— 安全服务管不到它们（跨 payer 等），日报要写「未覆盖」。
    outside = sorted(a for a in registry.onboarded if org_accounts and a not in org_accounts)
    below: dict[str, int] = {}
    for s in services:
        if s.service != Service.GUARDDUTY.value:
            continue
        for r in s.regions:
            for a, n in r.below_threshold.items():
                if settings.include_unonboarded or registry.is_onboarded(a):
                    below[a] = below.get(a, 0) + n

    finished = _now_iso(datetime.now(timezone.utc))
    ok_any = any(r.status == RegionStatus.OK.value for s in services for r in s.regions)
    run = {
        "run_id": run_id,
        "trigger": trigger,
        "started_at": started,
        "finished_at": finished,
        "status": "ok" if ok_any else "no_data",
        "window_start": start,
        "baseline": bool(baseline.exists),
        "services": [s.to_item() for s in services],
        "regions": [r.to_item() for s in services for r in s.regions],
        "coverage": {
            "org_id": org.org_id if org else "",
            "org_error": org.error_code if org else "",
            "org_accounts": sum(1 for a in org_accounts.values() if a.get("status", "ACTIVE") == "ACTIVE"),
            "outside_org": outside,
            "unonboarded_with_findings": unonboarded,
            "excluded_unonboarded_findings": excluded_unonboarded,
        },
        "account_names": {a: n for a, n in names.items() if n},
        "below_threshold": {"service": Service.GUARDDUTY.value, "level": "HIGH", "by_account": below}
        if below else {},
        "counts": counts.to_item(),
        "normalize": {"dropped_no_account": stats.dropped_no_account,
                      "dropped_malformed": stats.dropped_malformed, "samples": stats.samples},
        "settings": {
            "guardduty_threshold": settings.guardduty_threshold,
            "inspector_threshold": settings.inspector_threshold,
            "include_unonboarded": settings.include_unonboarded,
        },
    }
    return CollectResult(run=run, findings=findings, groups=groups)


def finding_items(findings: Iterable[Finding]) -> list[dict[str, Any]]:
    """单条 finding 落库的形状。快照比对（`classify.snap_from_item`）和 Web 详情都读它。"""
    out: list[dict[str, Any]] = []
    for f in findings:
        it: dict[str, Any] = {
            "key": f.key, "service": f.service, "account_id": f.account_id, "region": f.region,
            "level": f.level, "title": f.title, "type": f.type, "created_at": f.created_at,
            "updated_at": f.updated_at, "last_seen_at": f.last_seen_at, "resource_type": f.resource_type,
            "resource_id": f.resource_id, "resource_name": f.resource_name, "group_key": f.group_key,
            "public_reachable": f.public_reachable, "runtime_reachable": f.runtime_reachable,
            "count": f.count, "is_attack_sequence": f.is_attack_sequence, "sample": f.sample,
            "console_url": f.console_url,
        }
        for k in ("vulnerability_id", "package_name", "package_version", "fixed_in", "exploit_available",
                  "fix_available", "public_reach_source", "attack_sequence_arn", "resource_arn", "description"):
            v = getattr(f, k)
            if v:
                it[k] = v
        for k in ("score", "cvss", "epss"):
            v = getattr(f, k)
            if v is not None:
                it[k] = v
        if f.ips:
            it["ips"] = list(f.ips)
        if f.signal_count:
            it["signal_count"] = f.signal_count
        out.append(it)
    return out
