"""NotiOps 的账号注册表（config 表 `account#<id>` / `meta`，GSI1PK = `accounts`）。

「已接入」= 注册表里有这一行、`enabled is True`、有 `role_arn`。与 `core/aws_session.role_arn_for`
放行跨账号访问的判据一致 —— 两边不一致的话，会出现「列表说已接入、采集却拿不到凭证」。
部署账号自己恒算已接入。

⚠️ 自己分页查 GSI1，不用 `shared/queries/accounts.list_accounts`：那个函数不翻页，
账号一多就静默漏掉尾部账号（`inspection/adapters/accounts.py::_da_items` 记过同一个坑）。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

GSI1 = "GSI1"
ACCOUNTS_GSI1PK = "accounts"


@dataclass
class Registry:
    deploy_account: str = ""
    onboarded: dict[str, str] = field(default_factory=dict)
    """`{账号: 名称}`，含部署账号。"""
    disabled: set[str] = field(default_factory=set)
    """注册表里有、但在管理页被停用的账号。"""

    def is_onboarded(self, account_id: str) -> bool:
        return account_id in self.onboarded

    def name(self, account_id: str) -> str:
        return self.onboarded.get(account_id, "")


def load(config_table: Any, deploy_account: str) -> Registry:
    from boto3.dynamodb.conditions import Key

    reg = Registry(deploy_account=deploy_account)
    kwargs: dict[str, Any] = {"IndexName": GSI1, "KeyConditionExpression": Key("GSI1PK").eq(ACCOUNTS_GSI1PK)}
    while True:
        resp = config_table.query(**kwargs)
        for it in resp.get("Items") or []:
            acct = str(it.get("account_id") or "").strip()
            if not acct:
                continue
            name = str(it.get("account_name") or it.get("name") or "")
            if it.get("enabled") is True and str(it.get("role_arn") or "").strip():
                reg.onboarded[acct] = name
            elif it.get("enabled") is not True and acct != deploy_account:
                # enabled=True 但还没有 role_arn 的是「接入中」，按没接入处理，不算停用。
                reg.disabled.add(acct)
            if acct == deploy_account and name:
                reg.onboarded[acct] = name
        nxt = resp.get("LastEvaluatedKey")
        if not nxt:
            break
        kwargs["ExclusiveStartKey"] = nxt
    if deploy_account:
        reg.onboarded.setdefault(deploy_account, reg.onboarded.get(deploy_account, ""))
        reg.disabled.discard(deploy_account)
    return reg
