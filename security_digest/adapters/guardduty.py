"""GuardDuty：在委派管理员账号里逐区域读。只调 List / Get / Describe。

## 区域状态怎么判（2026-12-01 在测试委派管理员 088 上实测）

```
ListDetectors 为空                              → service_not_enabled
DescribeOrganizationConfiguration 成功          → 这个区域它是委派管理员 → 读 finding
DescribeOrganizationConfiguration BadRequest    → no_delegated_admin（不读：只能读到它自己的
                                                   finding，会被误读成「全组织都没事」）
AccessDenied                                    → access_denied
```

## 拉取口径

- 拉**全部**活跃且 ≥ 门槛的 finding，不按 `updatedAt` 截窗口。设计原写的是按 `updatedAt`
  拉窗口内的；但「存量」那一行的数字和 Web 列表都要全量，所以改成全量拉、在本地按窗口分类
  （`classify.py`）。GuardDuty 只保留 90 天，Critical 门槛下量很小；每区域另有上限兜底。
- `FindingCriteria` 用新键名 `GreaterThanOrEqual` / `Equals`（`Gte` / `Eq` 已标记弃用）。
- 「另有 High N 条未达门槛」：门槛是 Critical 时，用 `GetFindingsStatistics`
  `GroupBy=ACCOUNT` 按账号计 7.0–8.9 的条数。按账号是因为 M2 要按群的可见账号求和。
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any

from security_digest.adapters import aws
from security_digest.domain.model import GD_LEVEL_FLOOR, RegionResult, RegionStatus, Service, gd_threshold_score

logger = logging.getLogger(__name__)

#: 每区域最多拉多少条（保护 Lambda 时长）。超出时 `truncated=True`，界面上要写明。
MAX_PER_REGION = 5000
_PAGE = 50


@dataclass
class GdRegionData:
    result: RegionResult
    raw: list[dict[str, Any]] = field(default_factory=list)
    member_count: int | None = None
    detector_id: str = ""


def _client(session: Any, region: str) -> Any:
    return session.client("guardduty", region_name=region, config=aws.CLIENT_CONFIG)


def _fail(res: RegionResult, e: BaseException) -> None:
    if aws.is_denied(e):
        res.status = RegionStatus.ACCESS_DENIED.value
    elif aws.is_throttle(e):
        res.status = RegionStatus.THROTTLED.value
    else:
        res.status = RegionStatus.ERROR.value
    res.error_code = aws.error_code(e) or type(e).__name__


def probe_admin(session: Any, region: str) -> tuple[str, str]:
    """识别用（detect.py）：在**任意已接入账号**里问「这个区域的 GuardDuty 管理员是谁」。

    返回 `(状态, 管理员账号)`：
      `("admin", "")`     本账号就是管理员（GetAdministratorAccount 空 + DescribeOrganizationConfiguration 成功）
      `("member", acct)`  本账号是成员，管理员是 acct
      `("none", "")`      没有管理员（独立账号）
      `("no_detector", "")` / `("denied", "")` / `("error", 错误码)`
    """
    gd = _client(session, region)
    try:
        dets = aws.call(gd.list_detectors).get("DetectorIds") or []
    except Exception as e:  # noqa: BLE001
        return ("denied", "") if aws.is_denied(e) else ("error", aws.error_code(e) or type(e).__name__)
    if not dets:
        return ("no_detector", "")
    det = dets[0]
    try:
        adm = (aws.call(gd.get_administrator_account, DetectorId=det).get("Administrator")) or {}
    except Exception as e:  # noqa: BLE001
        return ("denied", "") if aws.is_denied(e) else ("error", aws.error_code(e) or type(e).__name__)
    if adm.get("AccountId"):
        return ("member", str(adm["AccountId"]))
    # 管理员自己调 GetAdministratorAccount 返回 200 + 空（API 参考）。再问一次组织配置确认。
    try:
        aws.call(gd.describe_organization_configuration, DetectorId=det)
        return ("admin", "")
    except Exception as e:  # noqa: BLE001
        if aws.is_denied(e):
            return ("denied", "")
        return ("none", "")


def collect_region(session: Any, region: str, *, threshold: str, cap: int = MAX_PER_REGION) -> GdRegionData:
    res = RegionResult(service=Service.GUARDDUTY.value, region=region)
    out = GdRegionData(result=res)
    gd = _client(session, region)
    try:
        dets = aws.call(gd.list_detectors).get("DetectorIds") or []
    except Exception as e:  # noqa: BLE001
        _fail(res, e)
        return out
    if not dets:
        res.status = RegionStatus.SERVICE_NOT_ENABLED.value
        return out
    det = dets[0]
    out.detector_id = det
    try:
        aws.call(gd.describe_organization_configuration, DetectorId=det)
    except Exception as e:  # noqa: BLE001
        if aws.error_code(e) == "BadRequestException":
            res.status = RegionStatus.NO_DELEGATED_ADMIN.value
            res.error_code = "BadRequestException"
            return out
        _fail(res, e)
        return out

    out.member_count = _member_count(gd, det)

    criteria = {"Criterion": {
        "severity": {"GreaterThanOrEqual": int(gd_threshold_score(threshold))},
        "service.archived": {"Equals": ["false"]},
    }}
    ids: list[str] = []
    kwargs: dict[str, Any] = {
        "DetectorId": det, "FindingCriteria": criteria, "MaxResults": _PAGE,
        "SortCriteria": {"AttributeName": "severity", "OrderBy": "DESC"},
    }
    try:
        while True:
            page = aws.call(gd.list_findings, **kwargs)
            ids.extend(page.get("FindingIds") or [])
            if len(ids) >= cap:
                ids = ids[:cap]
                res.truncated = True
                break
            token = page.get("NextToken")
            if not token:
                break
            kwargs["NextToken"] = token
        for i in range(0, len(ids), _PAGE):
            batch = ids[i:i + _PAGE]
            out.raw.extend(aws.call(gd.get_findings, DetectorId=det, FindingIds=batch).get("Findings") or [])
    except Exception as e:  # noqa: BLE001
        _fail(res, e)
        out.raw = []
        return out
    res.findings = len(out.raw)

    if str(threshold).upper() == "CRITICAL":
        res.below_threshold = _high_by_account(gd, det)
    return out


def _member_count(gd: Any, det: str) -> int | None:
    n = 0
    kwargs: dict[str, Any] = {"DetectorId": det, "OnlyAssociated": "true", "MaxResults": 50}
    try:
        while True:
            page = aws.call(gd.list_members, **kwargs)
            n += len(page.get("Members") or [])
            token = page.get("NextToken")
            if not token:
                return n
            kwargs["NextToken"] = token
    except Exception as e:  # noqa: BLE001
        logger.info("GuardDuty list_members 失败（只影响覆盖数）: %s", aws.safe_err(e))
        return None


def _high_by_account(gd: Any, det: str) -> dict[str, int]:
    """7.0 ≤ 分数 < 9.0 的活跃 finding，按账号计数。失败返回空（那一行就不显示，不报错）。"""
    try:
        st = aws.call(
            gd.get_findings_statistics, DetectorId=det, GroupBy="ACCOUNT", MaxResults=100,
            OrderBy="DESC",
            FindingCriteria={"Criterion": {
                "severity": {"GreaterThanOrEqual": int(GD_LEVEL_FLOOR["HIGH"]),
                             "LessThan": int(GD_LEVEL_FLOOR["CRITICAL"])},
                "service.archived": {"Equals": ["false"]},
            }},
        )
    except Exception as e:  # noqa: BLE001
        logger.info("GuardDuty 按账号计 High 失败（「另有 High」那一行不显示）: %s", aws.safe_err(e))
        return {}
    out: dict[str, int] = {}
    for row in (st.get("FindingStatistics") or {}).get("GroupedByAccount") or []:
        acct = str(row.get("AccountId") or "")
        if acct:
            out[acct] = out.get(acct, 0) + int(row.get("TotalFindings") or 0)
    return out
