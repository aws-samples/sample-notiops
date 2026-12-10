"""「安全服务」设置页的配置。

存在 `notiops-security` 表 `PK=secset / SK=meta`。BFF 写（写前校验），Lambda 读（读时兜底）。

⚠️ BFF 那份校验在 `bff/web-chat/security_findings.mjs::validateSettings`，两边的
取值范围必须一致：门槛选项 = `model.THRESHOLD_CHOICES`。`bff/web-chat/tests/security_findings.test.mjs`
里有一条断言把两边钉在一起。
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from zoneinfo import ZoneInfo

from security_digest.domain.model import (
    ACCOUNT_ID_RE,
    DEFAULT_THRESHOLD,
    REGION_RE,
    THRESHOLD_CHOICES,
    Service,
)

DEFAULT_DIGEST_TIME = "09:30"
DEFAULT_TZ = "Asia/Shanghai"
MAX_TARGETS = 10


@dataclass(frozen=True)
class Settings:
    guardduty_admin: str = ""
    """GuardDuty 委派管理员账号。空 = 还没配。"""
    inspector_admin: str = ""
    guardduty_threshold: str = DEFAULT_THRESHOLD
    inspector_threshold: str = DEFAULT_THRESHOLD
    include_unonboarded: bool = True
    """没接入 NotiOps 的账号要不要纳入（默认纳入，Boyang 2026-12-01 确认）。"""
    show_account_names: bool = True
    show_ips_arns: bool = False
    """IM 卡片里显示 IP 和资源 ARN（默认不显示）。Web 详情页不受它影响。"""
    regions: tuple[str, ...] = ()
    """只采这些区域。空 = 委派管理员账号启用的全部区域。"""
    collect_enabled: bool = True
    """定时刷新（每小时）。关掉后只能手动刷新。"""
    # ── 日报定时发送（M2；Lambda 每 15 分钟 tick 一次，到点才发，同巡检推送「cron 粗、判定细」）──
    digest_enabled: bool = False
    digest_time: str = DEFAULT_DIGEST_TIME
    """本地时间 HH:MM。"""
    digest_tz: str = DEFAULT_TZ
    digest_weekdays: tuple[int, ...] = (0, 1, 2, 3, 4, 5, 6)
    """0 = 周一。默认每天（安全事件不分周末）。"""
    digest_targets: tuple[Mapping[str, Any], ...] = ()
    """[{platform, chat_id, locale, accounts}]，形状校验在 jobs.parse_target。"""
    digest_max_items: int = 10
    digest_send_when_empty: bool = True
    """没有新增和变化时发不发「今日无新增」（默认发 —— 让人知道它还活着）。"""
    updated_at: str = ""
    updated_by: str = ""

    @property
    def configured(self) -> bool:
        return bool(self.guardduty_admin or self.inspector_admin)

    def admin_for(self, service: str) -> str:
        return self.guardduty_admin if service == Service.GUARDDUTY.value else self.inspector_admin

    def threshold_for(self, service: str) -> str:
        return self.guardduty_threshold if service == Service.GUARDDUTY.value else self.inspector_threshold


def _acct(v: Any) -> str:
    s = str(v or "").strip()
    return s if ACCOUNT_ID_RE.match(s) else ""


def _threshold(v: Any, service: Service) -> str:
    s = str(v or "").strip().upper()
    return s if s in THRESHOLD_CHOICES[service] else DEFAULT_THRESHOLD


def _bool(v: Any, default: bool) -> bool:
    if v is None:
        return default
    if isinstance(v, str):
        return v.strip().lower() in ("1", "true", "yes", "on")
    return bool(v)


def _hhmm(v: Any) -> str:
    s = str(v or "").strip()
    if re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", s):
        return s
    return DEFAULT_DIGEST_TIME


def _tz(v: Any) -> str:
    s = str(v or "").strip()
    if not s:
        return DEFAULT_TZ
    try:
        ZoneInfo(s)
        return s
    except Exception:  # noqa: BLE001
        return DEFAULT_TZ


def _weekdays(v: Any) -> tuple[int, ...]:
    if not isinstance(v, (list, tuple)):
        return (0, 1, 2, 3, 4, 5, 6)
    out = sorted({int(x) for x in v if str(x).lstrip("-").isdigit() and 0 <= int(x) <= 6})
    return tuple(out) or (0, 1, 2, 3, 4, 5, 6)


def _int(v: Any, default: int, lo: int, hi: int) -> int:
    try:
        return max(lo, min(int(v), hi))
    except (TypeError, ValueError):
        return default


def parse_settings(item: Mapping[str, Any] | None) -> Settings:
    """DDB 行 → Settings。非法值一律回默认，不抛（Lambda 读到坏配置也要能跑、能报状态）。"""
    it = dict(item or {})
    regions = tuple(sorted({str(r).strip() for r in (it.get("regions") or []) if REGION_RE.match(str(r).strip())}))
    return Settings(
        guardduty_admin=_acct(it.get("guardduty_admin")),
        inspector_admin=_acct(it.get("inspector_admin")),
        guardduty_threshold=_threshold(it.get("guardduty_threshold"), Service.GUARDDUTY),
        inspector_threshold=_threshold(it.get("inspector_threshold"), Service.INSPECTOR),
        include_unonboarded=_bool(it.get("include_unonboarded"), True),
        show_account_names=_bool(it.get("show_account_names"), True),
        show_ips_arns=_bool(it.get("show_ips_arns"), False),
        regions=regions,
        collect_enabled=_bool(it.get("collect_enabled"), True),
        digest_enabled=_bool(it.get("digest_enabled"), False),
        digest_time=_hhmm(it.get("digest_time")),
        digest_tz=_tz(it.get("digest_tz")),
        digest_weekdays=_weekdays(it.get("digest_weekdays")),
        digest_targets=tuple(t for t in (it.get("digest_targets") or []) if isinstance(t, Mapping))[:MAX_TARGETS],
        digest_max_items=_int(it.get("digest_max_items"), 10, 1, 20),
        digest_send_when_empty=_bool(it.get("digest_send_when_empty"), True),
        updated_at=str(it.get("updated_at") or ""),
        updated_by=str(it.get("updated_by") or ""),
    )
