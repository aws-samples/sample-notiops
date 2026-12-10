"""严重级别、规范化后的 finding 模型、状态码。

## 严重级别

```
等级           GuardDuty（数值 1.0–10.0）   Inspector（字符串枚举）
CRITICAL       9.0–10.0                     CRITICAL
HIGH           7.0–8.9                      HIGH
MEDIUM         4.0–6.9                      MEDIUM
LOW            1.0–3.9                      LOW
INFORMATIONAL  —                            INFORMATIONAL（分数 0）
UNTRIAGED      —                            UNTRIAGED（一期不纳入）
```

⚠ GuardDuty 的门槛按**数值** `Gte` 过滤；Inspector 的门槛是字符串枚举，
「≥ HIGH」要写成多个 EQUALS（`inspector_levels_at_or_above`）。
⚠ 这里的 9.0 与 `core/push_event.py` 的 8.0 **刻意不同**：那边的输入是 EventBridge
事件、把 ≥8.0 当 critical，是推送路径的旧口径；本功能按官方分档。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from enum import Enum

ACCOUNT_ID_RE = re.compile(r"^[0-9]{12}$")
REGION_RE = re.compile(r"^[a-z]{2}(-[a-z]+)+-\d$")


class Service(str, Enum):
    GUARDDUTY = "guardduty"
    INSPECTOR = "inspector"


#: 从高到低。`LEVEL_RANK` 越小越严重。
LEVELS: tuple[str, ...] = ("CRITICAL", "HIGH", "MEDIUM", "LOW", "INFORMATIONAL")
LEVEL_RANK: dict[str, int] = {lv: i for i, lv in enumerate(LEVELS)}

#: 每个服务可选的门槛。GuardDuty 没有 INFORMATIONAL 档。
THRESHOLD_CHOICES: dict[Service, tuple[str, ...]] = {
    Service.GUARDDUTY: ("CRITICAL", "HIGH", "MEDIUM", "LOW"),
    Service.INSPECTOR: ("CRITICAL", "HIGH", "MEDIUM", "LOW", "INFORMATIONAL"),
}

DEFAULT_THRESHOLD = "CRITICAL"
"""两个服务默认都是 Critical（Boyang 2026-12-01 确认）。"""

#: GuardDuty 每档的下限分数。
GD_LEVEL_FLOOR: dict[str, float] = {
    "CRITICAL": 9.0, "HIGH": 7.0, "MEDIUM": 4.0, "LOW": 1.0,
}


def gd_level(score: float | int | None) -> str:
    """GuardDuty 数值 → 等级。缺分数按 LOW（GuardDuty 的最低档）。"""
    try:
        s = float(score or 0)
    except (TypeError, ValueError):
        s = 0.0
    if s >= 9.0:
        return "CRITICAL"
    if s >= 7.0:
        return "HIGH"
    if s >= 4.0:
        return "MEDIUM"
    return "LOW"


def gd_threshold_score(level: str) -> float:
    """GuardDuty 门槛 → `severity Gte` 的数值。未知值按默认 Critical。"""
    return GD_LEVEL_FLOOR.get(str(level).upper(), GD_LEVEL_FLOOR[DEFAULT_THRESHOLD])


def inspector_levels_at_or_above(level: str) -> list[str]:
    """Inspector 门槛 → 要 EQUALS 的枚举值列表（高 → 低）。

    ⚠ UNTRIAGED 不在里面：它表示厂商还没给分，一期默认不纳入。
    """
    lv = str(level).upper()
    if lv not in LEVEL_RANK:
        lv = DEFAULT_THRESHOLD
    return [x for x in LEVELS if LEVEL_RANK[x] <= LEVEL_RANK[lv]]


def level_at_or_above(level: str, threshold: str) -> bool:
    lv, th = str(level).upper(), str(threshold).upper()
    if lv not in LEVEL_RANK or th not in LEVEL_RANK:
        return False
    return LEVEL_RANK[lv] <= LEVEL_RANK[th]


class Reach(str, Enum):
    """「公网可达」「进程在运行」的三态。没有依据时一律是 UNKNOWN，不猜。"""

    YES = "yes"
    NO = "no"
    UNKNOWN = "unknown"


class FindingClass(str, Enum):
    """新增 / 变化 / 存量。"""

    NEW = "new"
    CHANGED = "changed"
    BACKLOG = "backlog"


CLASS_RANK: dict[str, int] = {"new": 0, "changed": 1, "backlog": 2}


class ChangeReason(str, Enum):
    SEVERITY_UP = "severity_up"
    """上期就在，这期严重级别更高了。"""
    REACTIVATED = "reactivated"
    """上期快照里它不是活跃的（Inspector 关闭 7 天内复发会重开原 finding）。"""
    NEW_RESOURCE = "new_resource"
    """同一漏洞编号出现在上期没有的资源上。"""
    ENTERED = "entered"
    """上期快照里没有它，但它不是新建的：重新活跃，或者严重级别刚升到门槛之内。
    API 只给当前状态，两种情况分不开，所以合成一个原因（不猜）。"""


@dataclass(frozen=True)
class Finding:
    """GuardDuty 和 Inspector 规范化后的同一个模型。

    🔴 `account_id` 恒为 12 位账号号。规范化时取不到账号的 finding 直接丢弃并计数
    （`normalize.NormalizeStats.dropped_no_account`），绝不填空串，也不填委派管理员
    账号：空账号的行会绕过 Web 的可见性过滤（`index.mjs` 对空账号字段不做过滤），
    填成委派管理员账号则会把别的账号的 finding 记到它头上。
    """

    key: str
    """finding 的唯一键：GuardDuty / Inspector 的 finding ARN。"""
    service: str
    account_id: str
    region: str
    level: str
    """CRITICAL / HIGH / MEDIUM / LOW / INFORMATIONAL。"""
    score: float | None
    """GuardDuty 的严重级别数值；Inspector 的 inspectorScore（可能没有）。"""
    title: str
    type: str
    created_at: str
    """ISO8601 UTC。GuardDuty `CreatedAt`；Inspector `firstObservedAt`。"""
    updated_at: str
    last_seen_at: str
    resource_type: str
    resource_id: str
    resource_name: str = ""
    group_key: str = ""
    """合并键。Inspector 软件包漏洞：`insp#vuln#<漏洞编号>`；GuardDuty：攻击序列 ARN 或自身 ARN。"""
    vulnerability_id: str = ""
    """Inspector 的 `packageVulnerabilityDetails.vulnerabilityId`。**不一定是 CVE**（也可能是 GHSA-*）。"""
    package_name: str = ""
    package_version: str = ""
    fixed_in: str = ""
    cvss: float | None = None
    epss: float | None = None
    exploit_available: str = ""
    fix_available: str = ""
    public_reachable: str = Reach.UNKNOWN.value
    public_reach_source: str = ""
    """`network_reachability` / `adjusted_cvss` / 空（未知）。"""
    runtime_reachable: str = Reach.UNKNOWN.value
    """`vulnerablePackages[].runtimeReachability`：扫描时**进程在运行**，不是公网可达。"""
    count: int = 1
    """GuardDuty `Service.Count`：同一个 finding 重复发生的次数。"""
    attack_sequence_arn: str = ""
    is_attack_sequence: bool = False
    signal_count: int = 0
    sample: bool = False
    """GuardDuty `CreateSampleFindings` 造的样例（`AdditionalInfo.sample=true`）。"""
    ips: tuple[str, ...] = ()
    resource_arn: str = ""
    console_url: str = ""
    description: str = ""


@dataclass(frozen=True)
class ClassifiedFinding:
    finding: Finding
    cls: str
    reasons: tuple[str, ...] = ()
    prev_level: str = ""
    count_delta: int = 0
    """GuardDuty 同一 ID 次数增加：只算「仍在持续」，不算变化。"""


# ─────────────────────────────────────────────────────────────────────────
# 区域 / 账号状态码
# ─────────────────────────────────────────────────────────────────────────


class RegionStatus(str, Enum):
    """逐区域状态。**读不到数据绝不能显示成「没有 finding」**，所以每种失败各有一个码。

    前端和 IM 卡片按码翻译（i18n），Python 侧不产出任何界面文案。
    """

    OK = "ok"
    SERVICE_NOT_ENABLED = "service_not_enabled"
    """该区域没开通服务（GuardDuty 没有 detector；Inspector 账号状态 DISABLED）。"""
    NO_DELEGATED_ADMIN = "no_delegated_admin"
    """该区域没登记委派管理员（服务开着，但这个账号在这里不是委派管理员）。"""
    ACCESS_DENIED = "access_denied"
    """权限不足。"""
    THROTTLED = "throttled"
    """退避重试之后仍被限流。"""
    ERROR = "error"
    """其他读取失败（超时、5xx 等）。"""


class AccountState(str, Enum):
    """委派管理员账号本身能不能进去。账号级失败时它的全部区域都没有数据。"""

    OK = "ok"
    NOT_CONFIGURED = "not_configured"
    """设置页还没填这个服务的委派管理员。"""
    NOT_ONBOARDED = "not_onboarded"
    """委派管理员账号没接入 NotiOps（注册表里没有 role_arn）。"""
    DISABLED = "disabled"
    """在管理页被停用了。"""
    CROSS_ACCOUNT_LOCKED = "cross_account_locked"
    """单账号部署（LOCKED_ACCOUNT_ID），跨账号已关闭。"""
    ASSUME_FAILED = "assume_failed"
    """AssumeRole 失败（角色不存在 / 信任策略不对）。"""
    REGIONS_FAILED = "regions_failed"
    """枚举区域失败（缺 ec2:DescribeRegions）。"""


@dataclass
class RegionResult:
    service: str
    region: str
    status: str = RegionStatus.OK.value
    error_code: str = ""
    findings: int = 0
    truncated: bool = False
    network_reachability: int = 0
    below_threshold: dict[str, int] = field(default_factory=dict)
    """GuardDuty：低于门槛的 High 条数，按账号。`{账号: 条数}`。"""

    def to_item(self) -> dict:
        out = {
            "service": self.service, "region": self.region, "status": self.status,
            "findings": self.findings,
        }
        if self.error_code:
            out["error_code"] = self.error_code
        if self.truncated:
            out["truncated"] = True
        if self.network_reachability:
            out["network_reachability"] = self.network_reachability
        if self.below_threshold:
            out["below_threshold"] = dict(self.below_threshold)
        return out
