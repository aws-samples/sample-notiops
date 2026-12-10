"""`notiops-security` 表的键（单表多前缀，与 `inspection/adapters/keys.py` 同一种写法）。

```
PK                     SK                       内容                         谁写 / 谁读
secset                 meta                     设置                         BFF 写，Lambda 读
secdetect              latest                   委派管理员识别结果           Lambda 写，BFF 读
secrun                 latest                   最近一次成功采集的指针       Lambda 写，BFF 读
secrun                 lease                    采集租约（防并发）           Lambda
secrun                 run#<ISO>#<run_id>       每次采集的摘要（区域状态等） Lambda 写，BFF 读
secgrp#<run_id>        <账号>#<group_key>       合并后的行（Web 列表）       Lambda 写，BFF 读
secfind#<run_id>       <finding key>            规范化后的单条 finding       Lambda 写，BFF 读（详情）
secwm#<scope>          meta                     日报水位 + 基线快照指针      日报成功投递后写
secdigest#<scope>      <日期>#<run>#<目标>       每期发给每个目标的记录       日报写
secnum#<平台>#<chat>   <MMDD>-<n>               编号 → FindingGroup          日报写，IM 命令读
secnum#<平台>#<chat>   latest                   这个群最近一期的指针         日报写，IM 命令读（`#3` 补日期）
secnum#<平台>#<chat>   msg#<message_id>         日报消息 → 那一期的指针      日报写，IM 命令读（话题里的 `#3`）
secnum#<平台>#<chat>   msg#<id>#<MMDD>-<n>      这条日报消息上的编号         日报写，IM 命令读（话题 / 卡片按钮）
secledger              <本地日期>               定时发送认领账本             tick 写
secign#rules           <rule_id>                忽略规则                     IM / Web 写，日报 / Web 读
secign#pending         <平台>#<chat>#<token>    按漏洞编号忽略的待确认（10 分钟）IM 写、读
secaudit#log           <ISO UTC 毫秒>#<uuid8>   每一次安全命令的审计         IM / Web 写，Web 读（不过期）
```

⚠️ BFF 侧的键名在 `bff/web-chat/security_findings.mjs` 里**按字面量**再写了一遍
（跨语言没法 import）。改这里要同步改那边；`bff/web-chat/tests/security_findings.test.mjs` 会把
两边的前缀对一遍。
"""

from __future__ import annotations

SETTINGS_PK = "secset"
SETTINGS_SK = "meta"
DETECT_PK = "secdetect"
DETECT_SK = "latest"
RUN_PK = "secrun"
RUN_LATEST_SK = "latest"
RUN_LEASE_SK = "lease"
RUN_SK_PREFIX = "run#"
GROUP_PK_PREFIX = "secgrp#"
FINDING_PK_PREFIX = "secfind#"
WATERMARK_PK_PREFIX = "secwm#"
WATERMARK_SK = "meta"

DIGEST_PK_PREFIX = "secdigest#"
"""`secdigest#<scope>` / `<本地日期>#<run_id>#<目标>`：每期日报发给每个目标的记录（M2）。"""
NUMBER_PK_PREFIX = "secnum#"
"""`secnum#<平台>#<chat_id>` / `<MMDD>-<n>`：日报编号 → FindingGroup（IM 追问 / 忽略用）。"""

LEDGER_PK = "secledger"
"""`secledger` / `<本地日期>`：定时发送的认领账本（一天一行，防重复发送）。"""

NUMBER_LATEST_SK = "latest"
"""`secnum#<平台>#<chat>` / `latest`：这个群最近一期日报（`#3` 不带日期时补哪一天）。"""
NUMBER_MSG_SK_PREFIX = "msg#"
"""`secnum#<平台>#<chat>` / `msg#<message_id>`：日报消息 → 那一期（话题里的 `#3`）。

同一前缀下还有 `msg#<message_id>#<MMDD>-<n>`：这条消息自己的编号行（见 `number_msg_sk`）。"""

IGNORE_PK_PREFIX = "secign#"
IGNORE_RULES_PK = "secign#rules"
"""`secign#rules` / `<rule_id>`：忽略规则（单条 / 按漏洞编号）。"""
IGNORE_PENDING_PK = "secign#pending"
"""`secign#pending` / `<平台>#<chat_id>#<token>`：按漏洞编号忽略、等确认的那一张汇总卡。"""
AUDIT_PK_PREFIX = "secaudit#"
AUDIT_PK = "secaudit#log"
"""`secaudit#log` / `<ISO UTC 到毫秒>#<uuid8>`：每一次安全命令（追问、忽略、确认、取消、拒绝）。"""
DIVE_PK_PREFIX = "secdive#"
"""`secdive#<本地日期>` / `<账号>`：当天给这个账号发起的深挖（一天一个账号一行，M3c）。"""

#: 按漏洞编号忽略的汇总卡多久内能确认（10 分钟内有效）。
PENDING_TTL_SECONDS = 600
#: 规则到期后再留多少天（Web 上显示「已到期」），然后由 TTL 删掉。
IGNORE_RULE_GRACE_DAYS = 90

ALL_PK_PREFIXES = (
    SETTINGS_PK, DETECT_PK, RUN_PK, GROUP_PK_PREFIX, FINDING_PK_PREFIX, WATERMARK_PK_PREFIX,
    DIGEST_PK_PREFIX, NUMBER_PK_PREFIX, LEDGER_PK, IGNORE_PK_PREFIX, AUDIT_PK_PREFIX, DIVE_PK_PREFIX,
)

#: 日报记录和编号映射保留 90 天。
DIGEST_TTL_DAYS = 90

#: 采集产物保留多久。基线快照（M2 水位指向的那一期）也靠它活着，所以要长于「两期日报的最大间隔」。
RUN_TTL_DAYS = 30
SNAPSHOT_TTL_DAYS = 30
DETECT_TTL_DAYS = 90


def run_sk(started_at_iso: str, run_id: str) -> str:
    return f"{RUN_SK_PREFIX}{started_at_iso}#{run_id}"


def group_pk(run_id: str) -> str:
    return f"{GROUP_PK_PREFIX}{run_id}"


def finding_pk(run_id: str) -> str:
    return f"{FINDING_PK_PREFIX}{run_id}"


def watermark_pk(scope: str = "default") -> str:
    return f"{WATERMARK_PK_PREFIX}{scope}"


def digest_pk(scope: str = "default") -> str:
    return f"{DIGEST_PK_PREFIX}{scope}"


def number_pk(platform: str, chat_id: str) -> str:
    return f"{NUMBER_PK_PREFIX}{platform}#{chat_id}"


def dive_pk(date: str) -> str:
    return f"{DIVE_PK_PREFIX}{date}"


def number_msg_sk(message_id: str, no: str) -> str:
    """某一条日报消息上的编号（`msg#<message_id>#<MMDD>-<n>`）。

    按天的那一行（`<MMDD>-<n>`）在同一天第二次发给同一个群时会被覆盖；这一行不会，所以
    旧卡片上的按钮、旧卡片话题里的 `#n` 仍然指向旧卡片自己的条目。
    """
    return f"{NUMBER_MSG_SK_PREFIX}{message_id}#{str(no).lstrip('#')}"


def assert_prefixes_disjoint() -> None:
    """任意两个 PK 前缀不能一个是另一个的前缀（否则 begins_with 查询会串数据）。"""
    ps = list(ALL_PK_PREFIXES)
    for i, a in enumerate(ps):
        for b in ps[i + 1:]:
            if a.startswith(b) or b.startswith(a):
                raise AssertionError(f"PK 前缀冲突: {a!r} / {b!r}")
