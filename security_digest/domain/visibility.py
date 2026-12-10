"""谁能看到哪个账号的 finding（与 MR !381 的多账号规则一致）。

```
可见范围是 "*"            → 全部账号，包括没接入 NotiOps 的
部署账号                  → 恒可见（与 account_visibility.mjs::withDeploymentAccount 同口径）
没接入 NotiOps 的账号     → 视为不在任何指定列表里：只有 "*" 能看到
其余                      → 在指定列表里才可见
```

BFF 侧同一条规则在 `bff/web-chat/security_findings.mjs::rowVisible`。M2 的日报按投递目标
`accounts` 过滤时调这里。
"""

from __future__ import annotations

from collections.abc import Collection


def visible(account_id: str, scope: str | Collection[str], *, onboarded: Collection[str],
            deploy_account: str = "") -> bool:
    acct = str(account_id or "").strip()
    if not acct:
        # 没有账号的行一律不给（防的就是 index.mjs:922-934 那类「空账号原样给所有人」）。
        return False
    if scope == "*" or (not isinstance(scope, str) and "*" in scope):
        return True
    if deploy_account and acct == deploy_account:
        return True
    if acct not in onboarded:
        return False
    return not isinstance(scope, str) and acct in scope
