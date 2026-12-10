"""进委派管理员账号的凭证。

```
委派管理员 == 部署账号      → Lambda 自己的执行角色（boto3 默认凭证），不需要接入
单账号部署（LOCKED）且不是部署账号 → cross_account_locked
注册表里没有 / 停用 / 没 role_arn   → not_onboarded / disabled
AssumeRole 失败                      → assume_failed
```

跨账号一律走 `core.aws_session.get_session`：只信注册表的 `role_arn`、assume 前校验账号段、
拿不到就返回 None、**绝不回落到部署账号凭证**（那个模块的四条不变量）。
"""

from __future__ import annotations

from typing import Any

from security_digest.adapters.registry import Registry
from security_digest.domain.model import AccountState


def session_for(account_id: str, registry: Registry, *, local_session: Any = None,
                remote: Any = None) -> tuple[Any | None, str]:
    """→ (boto3 Session 或 None, AccountState 值)。

    `local_session` / `remote` 只给测试注入；生产上分别是 `boto3.Session()` 和
    `core.aws_session.get_session`。
    """
    acct = str(account_id or "").strip()
    if not acct:
        return None, AccountState.NOT_CONFIGURED.value
    if registry.deploy_account and acct == registry.deploy_account:
        if local_session is None:
            import boto3

            local_session = boto3.Session()
        return local_session, AccountState.OK.value

    from shared import account_scope

    if not account_scope.is_account_allowed(acct):
        return None, AccountState.CROSS_ACCOUNT_LOCKED.value
    if acct in registry.disabled:
        return None, AccountState.DISABLED.value
    if not registry.is_onboarded(acct):
        return None, AccountState.NOT_ONBOARDED.value
    if remote is None:
        from core import aws_session

        remote = aws_session.get_session
    sess = remote(acct)
    if sess is None:
        return None, AccountState.ASSUME_FAILED.value
    return sess, AccountState.OK.value
