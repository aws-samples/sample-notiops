"""合并：同一账号里同一个「组」的 finding 合成一行。

```
Inspector 软件包漏洞   group_key = insp#vuln#<漏洞编号>   同一 CVE / GHSA 落在 N 个资源上 = N 条 → 1 行
GuardDuty 攻击序列     group_key = gd#seq#<序列 ARN>       序列本身 + 带 AssociatedAttackSequenceArn 的成员 → 1 行
其余                   group_key = <服务>#one#<ARN>        各自 1 行
```

## 为什么按「账号 + 组」而不是只按组

同一个 CVE 常常出现在很多账号里。跨账号合成一行的话，这一行属于哪个账号就说不清了 ——
而可见性（MR !381）是**按账号**过滤的：受限用户只能看到部分账号，
一行混着几个账号的资源，要么整行给他（越权），要么整行不给（漏报）。
所以存储和 Web 列表都按 `(账号, 组)`；日报（M2）要「全组织一行」时，在渲染阶段对
**本群可见的**那些行再合一次，那一步不会越权。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field

from security_digest.domain.model import (
    CLASS_RANK,
    LEVEL_RANK,
    ClassifiedFinding,
    FindingClass,
    Reach,
)

#: 每组最多带几个资源样例（列表和卡片只展示前几个，总数另记）。
TOP_RESOURCES = 5
#: 每组最多存多少个 finding key（详情页按 group_key 再查全量，这里只是索引）。
MAX_KEYS = 200


@dataclass(frozen=True)
class GroupResource:
    type: str
    id: str
    name: str
    region: str


@dataclass(frozen=True)
class FindingGroup:
    key: str
    """`<账号>#<group_key>`。DDB 的 SK、Web 的行 ID、M2 的编号映射都用它。"""
    group_key: str
    account_id: str
    service: str
    level: str
    score: float | None
    title: str
    type: str
    vulnerability_id: str
    package_name: str
    fixed_in: str
    regions: tuple[str, ...]
    resource_count: int
    resources: tuple[GroupResource, ...]
    finding_count: int
    finding_keys: tuple[str, ...]
    created_at: str
    updated_at: str
    last_seen_at: str
    exploit_available: str
    fix_available: str
    cvss: float | None
    epss: float | None
    public_reachable: str
    runtime_reachable: str
    is_attack_sequence: bool
    signal_count: int
    sample: bool
    cls: str
    reasons: tuple[str, ...] = ()
    ips: tuple[str, ...] = ()
    console_url: str = ""
    description: str = ""


def _worst_reach(vals: Iterable[str]) -> str:
    vals = list(vals)
    if any(v == Reach.YES.value for v in vals):
        return Reach.YES.value
    if vals and all(v == Reach.NO.value for v in vals):
        return Reach.NO.value
    return Reach.UNKNOWN.value


def _fix(vals: Iterable[str]) -> str:
    vals = [str(v).upper() for v in vals if v]
    if not vals:
        return ""
    if all(v == "YES" for v in vals):
        return "YES"
    if any(v in ("YES", "PARTIAL") for v in vals):
        return "PARTIAL"
    return "NO"


def _max(vals: Iterable[float | None]) -> float | None:
    xs = [v for v in vals if v is not None]
    return max(xs) if xs else None


def merge(classified: Iterable[ClassifiedFinding]) -> list[FindingGroup]:
    """按 `(账号, group_key)` 合并。输出按严重级别 → 类别 → 资源数排序（稳定）。"""
    buckets: dict[tuple[str, str], list[ClassifiedFinding]] = {}
    for cf in classified:
        f = cf.finding
        buckets.setdefault((f.account_id, f.group_key), []).append(cf)

    groups: list[FindingGroup] = []
    for (acct, gk), members in buckets.items():
        fs = [m.finding for m in members]
        # 代表：攻击序列本身优先，其余取最严重、最近更新的那条。
        rep = sorted(
            fs,
            key=lambda f: (not f.is_attack_sequence, LEVEL_RANK.get(f.level, 99),
                           -(f.score or 0), -_ts(f.updated_at) if f.updated_at else 0.0, f.key),
        )[0]
        best_cls = min((m.cls for m in members), key=lambda c: CLASS_RANK.get(c, 9))
        reasons: list[str] = []
        for m in members:
            if m.cls == best_cls:
                for r in m.reasons:
                    if r not in reasons:
                        reasons.append(r)
        res_seen: dict[tuple[str, str], GroupResource] = {}
        for f in sorted(fs, key=lambda f: (LEVEL_RANK.get(f.level, 99), f.resource_id)):
            k = (f.resource_type, f.resource_id)
            if f.resource_id and k not in res_seen:
                res_seen[k] = GroupResource(f.resource_type, f.resource_id, f.resource_name, f.region)
        ips: list[str] = []
        for f in fs:
            for ip in f.ips:
                if ip not in ips:
                    ips.append(ip)
        level = min((f.level for f in fs), key=lambda lv: LEVEL_RANK.get(lv, 99))
        groups.append(FindingGroup(
            key=f"{acct}#{gk}",
            group_key=gk,
            account_id=acct,
            service=rep.service,
            level=level,
            score=_max(f.score for f in fs),
            title=rep.title,
            type=rep.type,
            vulnerability_id=rep.vulnerability_id,
            package_name=rep.package_name,
            fixed_in=rep.fixed_in,
            regions=tuple(sorted({f.region for f in fs if f.region})),
            resource_count=len(res_seen) or len(fs),
            resources=tuple(list(res_seen.values())[:TOP_RESOURCES]),
            finding_count=len(fs),
            finding_keys=tuple(sorted(f.key for f in fs)[:MAX_KEYS]),
            created_at=min((f.created_at for f in fs if f.created_at), default=""),
            updated_at=max((f.updated_at for f in fs if f.updated_at), default=""),
            last_seen_at=max((f.last_seen_at for f in fs if f.last_seen_at), default=""),
            exploit_available="YES" if any(str(f.exploit_available).upper() == "YES" for f in fs)
            else ("NO" if any(f.exploit_available for f in fs) else ""),
            fix_available=_fix(f.fix_available for f in fs),
            cvss=_max(f.cvss for f in fs),
            epss=_max(f.epss for f in fs),
            public_reachable=_worst_reach(f.public_reachable for f in fs),
            runtime_reachable=_worst_reach(f.runtime_reachable for f in fs),
            is_attack_sequence=any(f.is_attack_sequence for f in fs),
            signal_count=max((f.signal_count for f in fs), default=0),
            sample=all(f.sample for f in fs),
            cls=best_cls,
            reasons=tuple(reasons),
            ips=tuple(ips[:5]),
            console_url=rep.console_url,
            description=rep.description,
        ))
    groups.sort(key=sort_key)
    return groups


def _ts(iso: str) -> float:
    from datetime import datetime

    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def sort_key(g: FindingGroup) -> tuple:
    """严重级别 → 新增/变化/存量 → 攻击序列优先 → 有利用代码 → 公网可达 → 资源多 → 稳定键。"""
    return (
        LEVEL_RANK.get(g.level, 99),
        CLASS_RANK.get(g.cls, 9),
        not g.is_attack_sequence,
        g.exploit_available != "YES",
        g.public_reachable != Reach.YES.value,
        -g.resource_count,
        g.key,
    )


@dataclass
class Counts:
    """日报头部那一行（「新增 4 · 变化 1 · 仍未处理 312」）和 Web 顶部的计数。"""

    groups: int = 0
    findings: int = 0
    by_class: dict[str, int] = field(default_factory=dict)
    by_level: dict[str, int] = field(default_factory=dict)
    by_service: dict[str, int] = field(default_factory=dict)

    def to_item(self) -> dict:
        return {
            "groups": self.groups, "findings": self.findings,
            "by_class": dict(self.by_class), "by_level": dict(self.by_level),
            "by_service": dict(self.by_service),
        }


def count(groups: Iterable[FindingGroup]) -> Counts:
    c = Counts()
    for g in groups:
        c.groups += 1
        c.findings += g.finding_count
        c.by_class[g.cls] = c.by_class.get(g.cls, 0) + 1
        c.by_level[g.level] = c.by_level.get(g.level, 0) + 1
        c.by_service[g.service] = c.by_service.get(g.service, 0) + 1
    for k in (FindingClass.NEW.value, FindingClass.CHANGED.value, FindingClass.BACKLOG.value):
        c.by_class.setdefault(k, 0)
    return c


def group_to_item(g: FindingGroup) -> dict:
    """存 DDB / 回给 BFF 的形状（键名就是 BFF 和前端读的键名，改名要三处一起改）。"""
    out: dict = {
        "key": g.key, "group_key": g.group_key, "account_id": g.account_id,
        "service": g.service, "level": g.level, "title": g.title, "type": g.type,
        "regions": list(g.regions), "resource_count": g.resource_count,
        "resources": [{"type": r.type, "id": r.id, "name": r.name, "region": r.region} for r in g.resources],
        "finding_count": g.finding_count, "finding_keys": list(g.finding_keys),
        "created_at": g.created_at, "updated_at": g.updated_at, "last_seen_at": g.last_seen_at,
        "public_reachable": g.public_reachable, "runtime_reachable": g.runtime_reachable,
        "is_attack_sequence": g.is_attack_sequence, "signal_count": g.signal_count,
        "sample": g.sample, "cls": g.cls, "reasons": list(g.reasons),
        "ips": list(g.ips), "console_url": g.console_url, "description": g.description,
    }
    for k in ("vulnerability_id", "package_name", "fixed_in", "exploit_available", "fix_available"):
        v = getattr(g, k)
        if v:
            out[k] = v
    for k in ("score", "cvss", "epss"):
        v = getattr(g, k)
        if v is not None:
            out[k] = v
    return out


def group_from_item(it: Mapping) -> FindingGroup:
    def _f(v):
        try:
            return None if v is None else float(v)
        except (TypeError, ValueError):
            return None

    return FindingGroup(
        key=str(it.get("key") or ""), group_key=str(it.get("group_key") or ""),
        account_id=str(it.get("account_id") or ""), service=str(it.get("service") or ""),
        level=str(it.get("level") or ""), score=_f(it.get("score")), title=str(it.get("title") or ""),
        type=str(it.get("type") or ""), vulnerability_id=str(it.get("vulnerability_id") or ""),
        package_name=str(it.get("package_name") or ""), fixed_in=str(it.get("fixed_in") or ""),
        regions=tuple(it.get("regions") or ()), resource_count=int(it.get("resource_count") or 0),
        resources=tuple(GroupResource(str(r.get("type") or ""), str(r.get("id") or ""),
                                      str(r.get("name") or ""), str(r.get("region") or ""))
                        for r in it.get("resources") or ()),
        finding_count=int(it.get("finding_count") or 0), finding_keys=tuple(it.get("finding_keys") or ()),
        created_at=str(it.get("created_at") or ""), updated_at=str(it.get("updated_at") or ""),
        last_seen_at=str(it.get("last_seen_at") or ""),
        exploit_available=str(it.get("exploit_available") or ""), fix_available=str(it.get("fix_available") or ""),
        cvss=_f(it.get("cvss")), epss=_f(it.get("epss")),
        public_reachable=str(it.get("public_reachable") or Reach.UNKNOWN.value),
        runtime_reachable=str(it.get("runtime_reachable") or Reach.UNKNOWN.value),
        is_attack_sequence=bool(it.get("is_attack_sequence")), signal_count=int(it.get("signal_count") or 0),
        sample=bool(it.get("sample")), cls=str(it.get("cls") or FindingClass.BACKLOG.value),
        reasons=tuple(it.get("reasons") or ()), ips=tuple(it.get("ips") or ()),
        console_url=str(it.get("console_url") or ""), description=str(it.get("description") or ""),
    )
