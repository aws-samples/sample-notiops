"""委派管理员的自动识别。

```
在部署账号 + 最多 5 个已接入成员账号里，逐区域问：
  GuardDuty：ListDetectors → GetAdministratorAccount
               空 + DescribeOrganizationConfiguration 成功 → 本账号就是管理员
  Inspector：GetDelegatedAdminAccount
               ValidationException「Invoking account is the delegated admin」→ 本账号就是
投票：每个服务按「被多少个 (账号, 区域) 指认」排序，第一名是建议值
全局校验：organizations ListDelegatedServicesForAccount(候选)
```

🔴 **不用 Security Hub 的 GetAdministratorAccount**：它返回的是 Security Hub CSPM 的管理员，
而 `setup.sh` 有一步可选操作会把部署账号设成 Security Hub 的委派管理员（R1-1 / R3-I6）。

结果只是「建议」，写进 `secdetect/latest`。设置页上由管理员确认后保存，识别本身不改设置。
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any

from security_digest.adapters import aws, guardduty, inspector, organizations
from security_digest.adapters.registry import Registry
from security_digest.adapters.session import session_for
from security_digest.domain.model import Service

logger = logging.getLogger(__name__)

MAX_PROBE_ACCOUNTS = 6
MAX_WORKERS = 12

_SERVICE_PRINCIPAL = {
    Service.GUARDDUTY.value: "guardduty.amazonaws.com",
    Service.INSPECTOR.value: "inspector2.amazonaws.com",
}


def _regions(session: Any) -> list[str]:
    ec2 = session.client("ec2", region_name="us-east-1", config=aws.CLIENT_CONFIG)
    out = aws.call(ec2.describe_regions, AllRegions=False)
    return sorted(str(r["RegionName"]) for r in out.get("Regions") or [])


def detect(registry: Registry, *, now: datetime | None = None,
           session_factory: Callable[[str], tuple[Any | None, str]] | None = None) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    sf = session_factory or (lambda acct: session_for(acct, registry))
    # 部署账号排第一；成员按账号号排序取前几个（足够投票，不必把每个账号都问一遍）。
    probe = [registry.deploy_account] if registry.deploy_account else []
    probe += sorted(a for a in registry.onboarded if a != registry.deploy_account)[:MAX_PROBE_ACCOUNTS - len(probe)]

    sessions: dict[str, Any] = {}
    skipped: list[dict[str, str]] = []
    for acct in probe:
        sess, state = sf(acct)
        if sess is None:
            skipped.append({"account_id": acct, "reason": state})
        else:
            sessions[acct] = sess

    regions: list[str] = []
    for sess in sessions.values():
        try:
            regions = _regions(sess)
            break
        except Exception as e:  # noqa: BLE001
            logger.info("识别时枚举区域失败: %s", aws.safe_err(e))
    if not regions:
        regions = ["us-east-1"]

    tasks = [(acct, svc, r) for acct in sessions for svc in (Service.GUARDDUTY, Service.INSPECTOR) for r in regions]

    def _one(t: tuple[str, Service, str]) -> tuple[str, str, str, str, str]:
        acct, svc, region = t
        mod = guardduty if svc is Service.GUARDDUTY else inspector
        try:
            state, admin = mod.probe_admin(sessions[acct], region)
        except Exception as e:  # noqa: BLE001
            state, admin = "error", aws.error_code(e) or type(e).__name__
        return acct, svc.value, region, state, admin

    with ThreadPoolExecutor(max_workers=MAX_WORKERS) as ex:
        results = list(ex.map(_one, tasks))

    out_services: dict[str, Any] = {}
    for svc in (Service.GUARDDUTY.value, Service.INSPECTOR.value):
        votes: dict[str, set[str]] = {}
        probes: list[dict[str, str]] = []
        for acct, s, region, state, admin in results:
            if s != svc:
                continue
            who = acct if state == "admin" else (admin if state == "member" else "")
            if who:
                votes.setdefault(who, set()).add(region)
            probes.append({"account_id": acct, "region": region, "state": state,
                           **({"admin": admin} if state == "member" else {}),
                           **({"error_code": admin} if state == "error" else {})})
        cands = sorted(votes.items(), key=lambda kv: (-len(kv[1]), kv[0]))
        out_services[svc] = {
            "suggested": cands[0][0] if cands else "",
            "candidates": [{"account_id": a, "regions": sorted(rs),
                            "onboarded": registry.is_onboarded(a)} for a, rs in cands],
            "probes": probes,
        }

    # 全局校验：用部署账号或候选账号自己的凭证问 Organizations（两者都可能有权限，先到先用）。
    for svc, info in out_services.items():
        for c in info["candidates"]:
            acct = c["account_id"]
            asker = sessions.get(acct) or sessions.get(registry.deploy_account)
            if asker is None:
                continue
            ds = organizations.delegated_services(asker, acct)
            c["delegated_services"] = ds
            c["delegated_for_service"] = None if ds is None else (_SERVICE_PRINCIPAL[svc] in ds)

    return {
        "status": "ok",
        "finished_at": now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "probed_accounts": sorted(sessions),
        "skipped_accounts": skipped,
        "regions": regions,
        "services": out_services,
    }
