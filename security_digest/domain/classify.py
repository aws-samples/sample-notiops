"""新增 / 变化 / 存量。

API 只给**当前状态**，「变化」只能和 NotiOps 自己存的上一期快照比。

```
窗口 = 上一次成功投递（水位）→ 本次。没有水位 = 往回看 24 小时。

新增   created_at ≥ 窗口起点，且上期快照里没有它
变化   上期快照里有它，且：严重级别上升 → severity_up
                         上期不是活跃的 → reactivated
       同一漏洞编号出现在上期没有的资源上（该账号该编号上期有资源） → new_resource
       上期快照里没有它，也不是新建的，且它所在区域上期读成功了 → entered
存量   其余
```

- GuardDuty 同一个 finding 重复发生：ID 不变，`Count` 和最近时间变了 —— 只算「仍在持续」，
  不算变化（`count_delta` 记下来，不改类别）。
- 上期某个区域读失败了，那个区域里「上期没有」的 finding 不能算 entered：
  上期没有是因为没读到，不是因为它不存在。
- 时间全是 ISO8601 UTC 字符串（`normalize.iso_utc`），可以直接字符串比较。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from security_digest.domain.model import (
    LEVEL_RANK,
    ChangeReason,
    ClassifiedFinding,
    Finding,
    FindingClass,
    Service,
)

#: 没有水位时往回看多久。
FIRST_LOOKBACK = timedelta(hours=24)


@dataclass(frozen=True)
class SnapEntry:
    """快照里一条 finding 的最小信息。"""

    level: str
    active: bool = True
    resource_id: str = ""
    vulnerability_id: str = ""
    account_id: str = ""
    region: str = ""
    service: str = ""
    count: int = 1


@dataclass
class Baseline:
    """上一期（上次成功投递时）的快照。空 = 第一期。"""

    entries: dict[str, SnapEntry] = field(default_factory=dict)
    failed_regions: set[tuple[str, str]] = field(default_factory=set)
    """上期读失败的 `(服务, 区域)`。"""
    exists: bool = False

    def vuln_resources(self) -> dict[tuple[str, str], set[str]]:
        out: dict[tuple[str, str], set[str]] = {}
        for e in self.entries.values():
            if e.vulnerability_id and e.resource_id and e.active:
                out.setdefault((e.account_id, e.vulnerability_id), set()).add(e.resource_id)
        return out


def window_start(watermark_iso: str | None, now: datetime) -> str:
    """窗口起点（ISO UTC）。水位缺失或解析不了 → now - 24h。水位在未来 → 也按 24h。"""
    fallback = (now - FIRST_LOOKBACK).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    if not watermark_iso:
        return fallback
    try:
        wm = datetime.fromisoformat(str(watermark_iso).replace("Z", "+00:00"))
    except ValueError:
        return fallback
    if wm.tzinfo is None:
        wm = wm.replace(tzinfo=timezone.utc)
    if wm > now:
        return fallback
    return wm.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def classify(findings: Iterable[Finding], *, start: str, baseline: Baseline) -> list[ClassifiedFinding]:
    vres = baseline.vuln_resources()
    out: list[ClassifiedFinding] = []
    for f in findings:
        prev = baseline.entries.get(f.key)
        reasons: list[str] = []
        prev_level = prev.level if prev else ""
        count_delta = 0
        if prev is None:
            if f.created_at and f.created_at >= start:
                cls = FindingClass.NEW.value
            elif baseline.exists and (f.service, f.region) not in baseline.failed_regions:
                cls = FindingClass.CHANGED.value
                reasons.append(ChangeReason.ENTERED.value)
            else:
                cls = FindingClass.BACKLOG.value
        else:
            if LEVEL_RANK.get(f.level, 99) < LEVEL_RANK.get(prev.level, 99):
                reasons.append(ChangeReason.SEVERITY_UP.value)
            if not prev.active:
                reasons.append(ChangeReason.REACTIVATED.value)
            if f.service == Service.GUARDDUTY.value and f.count > prev.count:
                count_delta = f.count - prev.count
            cls = FindingClass.CHANGED.value if reasons else FindingClass.BACKLOG.value
        # 同一漏洞编号出现在新资源上：只在该账号该编号上期**有**资源时才算（上期没有这个编号 = 新增或 entered，已在上面处理）。
        if f.vulnerability_id and f.resource_id and cls != FindingClass.NEW.value:
            known = vres.get((f.account_id, f.vulnerability_id))
            if known and f.resource_id not in known:
                cls = FindingClass.CHANGED.value
                if ChangeReason.NEW_RESOURCE.value not in reasons:
                    reasons.append(ChangeReason.NEW_RESOURCE.value)
                if ChangeReason.ENTERED.value in reasons:
                    reasons.remove(ChangeReason.ENTERED.value)
        out.append(ClassifiedFinding(finding=f, cls=cls, reasons=tuple(reasons),
                                     prev_level=prev_level, count_delta=count_delta))
    return out


def snap_entry(f: Finding) -> SnapEntry:
    return SnapEntry(level=f.level, active=True, resource_id=f.resource_id,
                     vulnerability_id=f.vulnerability_id, account_id=f.account_id,
                     region=f.region, service=f.service, count=f.count)


def snap_from_item(it: Mapping) -> SnapEntry:
    return SnapEntry(
        level=str(it.get("level") or ""), active=bool(it.get("active", True)),
        resource_id=str(it.get("resource_id") or ""), vulnerability_id=str(it.get("vulnerability_id") or ""),
        account_id=str(it.get("account_id") or ""), region=str(it.get("region") or ""),
        service=str(it.get("service") or ""), count=int(it.get("count") or 1),
    )
