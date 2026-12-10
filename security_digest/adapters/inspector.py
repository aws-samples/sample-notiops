"""Inspector：在委派管理员账号里逐区域读。只调 List / Get。

## 区域状态怎么判（2026-12-01 在测试委派管理员 088 上实测）

```
GetDelegatedAdminAccount（在委派管理员账号自己里调）
  ValidationException「Invoking account is the delegated admin」 → 这个区域它就是 → 读 finding
  ResourceNotFoundException「No delegated admin found…」          → 再看 BatchGetAccountStatus：
        本账号 DISABLED                                            → service_not_enabled
        其他                                                       → no_delegated_admin
  返回了一个委派管理员（说明调用方只是成员）                      → no_delegated_admin
  AccessDenied                                                     → access_denied
```

🔴 **不能拿 ListFindings 成功当「这个区域没问题」。** 非委派管理员区域里 ListFindings
照样成功，只是只返回调用账号**自己的** finding（实测 ap-northeast-1 返回 0 条）——
直接用它会把「这个区域没登记委派管理员」显示成「全组织都没事」。
也不用 DescribeOrganizationConfiguration：非委派管理员区域它返回的 AccessDenied
和 IAM 拒绝长得一样。

Inspector 的委派管理员**逐区域登记**（测试组织只登记了 us-east-1）。
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any

from botocore.exceptions import ParamValidationError

from security_digest.adapters import aws
from security_digest.domain.model import RegionResult, RegionStatus, Service, inspector_levels_at_or_above

logger = logging.getLogger(__name__)

MAX_PER_REGION = 5000
MAX_NETWORK_PER_REGION = 2000
_PAGE = 100


@dataclass
class InspRegionData:
    result: RegionResult
    raw: list[dict[str, Any]] = field(default_factory=list)
    network: list[dict[str, Any]] = field(default_factory=list)
    member_count: int | None = None


def _client(session: Any, region: str) -> Any:
    return session.client("inspector2", region_name=region, config=aws.CLIENT_CONFIG)


def _fail(res: RegionResult, e: BaseException) -> None:
    if aws.is_denied(e):
        res.status = RegionStatus.ACCESS_DENIED.value
    elif aws.is_throttle(e):
        res.status = RegionStatus.THROTTLED.value
    else:
        res.status = RegionStatus.ERROR.value
    res.error_code = aws.error_code(e) or type(e).__name__


def _is_self_admin(e: BaseException) -> bool:
    return aws.error_code(e) == "ValidationException" and "delegated admin" in aws.error_message(e).lower()


def probe_admin(session: Any, region: str) -> tuple[str, str]:
    """识别用：`("admin","")` / `("member", 委派管理员)` / `("none","")` / `("denied","")` / `("error", 码)`。"""
    ins = _client(session, region)
    try:
        out = aws.call(ins.get_delegated_admin_account)
    except Exception as e:  # noqa: BLE001
        if _is_self_admin(e):
            return ("admin", "")
        if aws.error_code(e) == "ResourceNotFoundException":
            return ("none", "")
        if aws.is_denied(e):
            return ("denied", "")
        return ("error", aws.error_code(e) or type(e).__name__)
    acct = str((out.get("delegatedAdmin") or {}).get("accountId") or "")
    return ("member", acct) if acct else ("none", "")


def _status_in_region(ins: Any, self_account: str) -> tuple[str, str]:
    """→ (RegionStatus 值, 错误码)。OK 表示本账号在这个区域就是委派管理员。"""
    try:
        out = aws.call(ins.get_delegated_admin_account)
    except Exception as e:  # noqa: BLE001
        if _is_self_admin(e):
            return RegionStatus.OK.value, ""
        if aws.error_code(e) == "ResourceNotFoundException":
            return _disabled_or_no_admin(ins, self_account), "ResourceNotFoundException"
        if aws.is_denied(e):
            return RegionStatus.ACCESS_DENIED.value, aws.error_code(e)
        if aws.is_throttle(e):
            return RegionStatus.THROTTLED.value, aws.error_code(e)
        return RegionStatus.ERROR.value, aws.error_code(e) or type(e).__name__
    acct = str((out.get("delegatedAdmin") or {}).get("accountId") or "")
    if acct and acct == self_account:
        return RegionStatus.OK.value, ""
    # 返回了别的账号 = 我们配的这个账号在这个区域只是成员（设置页填错了，或者委派管理员换过）。
    return RegionStatus.NO_DELEGATED_ADMIN.value, "member_of_other_admin"


def _disabled_or_no_admin(ins: Any, self_account: str) -> str:
    try:
        out = aws.call(ins.batch_get_account_status, accountIds=[self_account])
        st = (((out.get("accounts") or [{}])[0].get("state")) or {}).get("status") or ""
    except Exception as e:  # noqa: BLE001
        logger.info("Inspector batch_get_account_status 失败（按没登记委派管理员处理）: %s", aws.safe_err(e))
        return RegionStatus.NO_DELEGATED_ADMIN.value
    if str(st).upper() in ("DISABLED", "DISABLING"):
        return RegionStatus.SERVICE_NOT_ENABLED.value
    return RegionStatus.NO_DELEGATED_ADMIN.value


def _list(ins: Any, criteria: dict[str, Any], cap: int) -> tuple[list[dict[str, Any]], bool]:
    out: list[dict[str, Any]] = []
    kwargs: dict[str, Any] = {"filterCriteria": criteria, "maxResults": _PAGE}
    while True:
        try:
            page = aws.call(ins.list_findings, **kwargs)
        except ParamValidationError:
            # 老 botocore 不认 cloudProvider（2026 年起 Inspector 支持多云才加的）。去掉再试一次，
            # 下面 `_aws_only` 在本地再滤一遍。
            if "cloudProvider" not in kwargs["filterCriteria"]:
                raise
            kwargs["filterCriteria"] = {k: v for k, v in kwargs["filterCriteria"].items() if k != "cloudProvider"}
            continue
        out.extend(page.get("findings") or [])
        if len(out) >= cap:
            return out[:cap], True
        token = page.get("nextToken")
        if not token:
            return out, False
        kwargs["nextToken"] = token


def _aws_only(raw: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """只要 AWS 资源（`resources[].provider`，缺省视为 AWS）。"""
    return [f for f in raw if all(str(r.get("provider") or "AWS").upper() == "AWS" for r in f.get("resources") or [{}])]


def collect_region(session: Any, region: str, *, threshold: str, self_account: str,
                   cap: int = MAX_PER_REGION) -> InspRegionData:
    res = RegionResult(service=Service.INSPECTOR.value, region=region)
    out = InspRegionData(result=res)
    ins = _client(session, region)
    status, code = _status_in_region(ins, self_account)
    res.status, res.error_code = status, ("" if status == RegionStatus.OK.value else code)
    if status != RegionStatus.OK.value:
        return out

    out.member_count = _member_count(ins)
    active = [{"comparison": "EQUALS", "value": "ACTIVE"}]
    aws_only = [{"comparison": "EQUALS", "value": "AWS"}]
    try:
        raw, truncated = _list(ins, {
            "severity": [{"comparison": "EQUALS", "value": lv} for lv in inspector_levels_at_or_above(threshold)],
            "findingStatus": active,
            "cloudProvider": aws_only,
        }, cap)
        out.raw = _aws_only(raw)
        res.truncated = truncated
        # 「公网可达」的依据 ①：不受门槛限制（网络可达类最高只到 High）。
        net, net_trunc = _list(ins, {
            "findingType": [{"comparison": "EQUALS", "value": "NETWORK_REACHABILITY"}],
            "findingStatus": active,
            "cloudProvider": aws_only,
        }, MAX_NETWORK_PER_REGION)
        out.network = _aws_only(net)
        res.network_reachability = len(out.network)
        if net_trunc:
            logger.info("Inspector %s 网络可达 finding 超过 %d 条，只取前面这些做关联", region, MAX_NETWORK_PER_REGION)
    except Exception as e:  # noqa: BLE001
        _fail(res, e)
        out.raw, out.network = [], []
        return out
    res.findings = len(out.raw)
    return out


def _member_count(ins: Any) -> int | None:
    n = 0
    kwargs: dict[str, Any] = {"onlyAssociated": True, "maxResults": 50}
    try:
        while True:
            page = aws.call(ins.list_members, **kwargs)
            n += len(page.get("members") or [])
            token = page.get("nextToken")
            if not token:
                return n
            kwargs["nextToken"] = token
    except Exception as e:  # noqa: BLE001
        logger.info("Inspector list_members 失败（只影响覆盖数）: %s", aws.safe_err(e))
        return None
