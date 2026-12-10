"""Organizations：组织 ID、账号名称、委派了哪些服务。只读。

委派管理员不是管理账号也能调 `ListAccounts` / `DescribeOrganization` /
`ListDelegatedServicesForAccount`（API 参考：管理账号或「某个 AWS 服务的委派管理员」可调；
2026-12-01 在 088 上实测）。拿不到时一律降级（名称显示账号 ID），不让整轮采集失败。
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any

from security_digest.adapters import aws

logger = logging.getLogger(__name__)


@dataclass
class OrgInfo:
    org_id: str = ""
    accounts: dict[str, dict[str, str]] = field(default_factory=dict)
    """`{账号: {"name":…, "status":…}}`。读不到 = 空。"""
    error_code: str = ""


def _client(session: Any) -> Any:
    # Organizations 是全局服务，端点在 us-east-1。
    return session.client("organizations", region_name="us-east-1", config=aws.CLIENT_CONFIG)


def org_info(session: Any) -> OrgInfo:
    info = OrgInfo()
    org = _client(session)
    try:
        info.org_id = str(((aws.call(org.describe_organization).get("Organization")) or {}).get("Id") or "")
    except Exception as e:  # noqa: BLE001
        info.error_code = aws.error_code(e) or type(e).__name__
        logger.info("describe_organization 失败: %s", aws.safe_err(e))
        return info
    kwargs: dict[str, Any] = {}
    try:
        while True:
            page = aws.call(org.list_accounts, **kwargs)
            for a in page.get("Accounts") or []:
                aid = str(a.get("Id") or "")
                if aid:
                    info.accounts[aid] = {"name": str(a.get("Name") or ""), "status": str(a.get("Status") or "")}
            token = page.get("NextToken")
            if not token:
                break
            kwargs["NextToken"] = token
    except Exception as e:  # noqa: BLE001
        info.error_code = aws.error_code(e) or type(e).__name__
        logger.info("list_accounts 失败（没接入的账号只显示 ID）: %s", aws.safe_err(e))
    return info


def delegated_services(session: Any, account_id: str) -> list[str] | None:
    """这个账号被委派了哪些服务（例如 `guardduty.amazonaws.com`）。读不到返回 None（不是空列表）。"""
    try:
        out = aws.call(_client(session).list_delegated_services_for_account, AccountId=account_id)
    except Exception as e:  # noqa: BLE001
        logger.info("list_delegated_services_for_account 失败: %s", aws.safe_err(e))
        return None
    return sorted(str(s.get("ServicePrincipal") or "") for s in out.get("DelegatedServices") or [])
