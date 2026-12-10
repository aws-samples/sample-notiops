"""忽略清单。只影响 NotiOps 的日报和看板，**不改 AWS 里的任何状态**。

```
两种粒度
  finding   一条日报条目（#1201-3）对应的那几个 FindingGroup（账号 + 组键）
  vuln      一个漏洞编号（CVE-* / GHSA-*），作用于发起忽略的那个群能看到的账号

到期      默认 90 天，最长 180 天；到期后照常进日报
自动失效  finding：严重级别上升，或同一漏洞出现在忽略时没有的资源上 → 照常报
          vuln：严重级别上升 → 照常报；新资源**算已忽略**（Boyang 2026-12-01 选 A），
          日报里另给一行「忽略规则新命中 N 条」
GuardDuty 一期只能单条忽略
```

纯函数：给一条规则和一个 FindingGroup，回答「它现在被这条规则盖住了吗」。
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any

from security_digest.domain.commands import norm_vuln
from security_digest.domain.merge import FindingGroup
from security_digest.domain.model import LEVEL_RANK

DEFAULT_DAYS = 90
MAX_DAYS = 180
#: 忽略时记下的 finding key 最多几个；超了（或某一组的 key 本身被截断）就只按资源数判新资源。
MAX_BASELINE_KEYS = 500
#: `basis` 的取值：按忽略时的资源数 + finding key 判新资源（不再用每组只存前 5 个的资源样本）。
BASIS_KEYS = "keys"


@dataclass(frozen=True)
class IgnoreRule:
    rule_id: str
    kind: str
    """finding / vuln"""
    group_keys: tuple[str, ...] = ()
    """kind=finding：`<账号>#<group_key>`。"""
    vulnerability_id: str = ""
    """kind=vuln。"""
    accounts: str | tuple[str, ...] = "*"
    """kind=vuln 的作用范围 = 发起群当时能看到的账号。"""
    level_at: str = ""
    resources_at: tuple[str, ...] = ()
    """忽略时的资源样本（每组最多 5 个，只用于展示；`basis` 为空的旧规则仍按它判新资源）。"""
    counts_at: Mapping[str, int] = field(default_factory=dict)
    """忽略时每一组（`<账号>#<group_key>`）的资源数。资源数变大 = 出现了新资源；变小不算。"""
    finding_keys_at: tuple[str, ...] = ()
    """忽略时这些组的全部 finding key（某一组被截断、或超过 MAX_BASELINE_KEYS 时为空）。"""
    basis: str = ""
    """`keys` = 按 counts_at / finding_keys_at 判新资源；空 = 旧规则（按 resources_at）。"""
    reason: str = ""
    created_at: str = ""
    expires_at: str = ""
    created_by: Mapping[str, str] = field(default_factory=dict)
    """`{platform, user_id, name}`（name 取不到时为空）。"""
    confirmed_by: Mapping[str, str] = field(default_factory=dict)
    """kind=vuln：点「确认忽略」的那个人（可以不是发起人）。"""
    revoked: bool = False
    ref: str = ""
    """发起时引用的日报编号（`#1201-3`），只用于展示。"""
    headline: str = ""
    """发起时那一条的标题（漏洞编号或 finding 类型），只用于展示。"""


def rule_to_item(rule: IgnoreRule) -> dict[str, Any]:
    """规则 → DDB 行（不含 PK / SK / ttl）。元组变列表；`accounts` 是 `"*"` 或排好序的列表。"""
    return {
        "rule_id": rule.rule_id, "kind": rule.kind, "group_keys": list(rule.group_keys),
        "vulnerability_id": rule.vulnerability_id,
        "accounts": "*" if rule.accounts == "*" else sorted({str(a) for a in rule.accounts}),
        "level_at": rule.level_at, "resources_at": sorted(set(rule.resources_at)), "reason": rule.reason,
        "created_at": rule.created_at, "expires_at": rule.expires_at,
        "created_by": dict(rule.created_by), "confirmed_by": dict(rule.confirmed_by),
        "revoked": bool(rule.revoked), "ref": rule.ref, "headline": rule.headline,
        "counts_at": {str(k): int(v) for k, v in dict(rule.counts_at).items()},
        "finding_keys_at": sorted(set(rule.finding_keys_at)), "basis": rule.basis,
    }


def rule_from_item(it: Mapping[str, Any]) -> IgnoreRule:
    """DDB 行 → 规则。撤销时另写的 `revoked_by` / `revoked_at` 只给 Web 看，这里不读。"""
    acc = it.get("accounts", "*")
    accounts: str | tuple[str, ...] = "*" if acc == "*" or acc is None else tuple(sorted(str(a) for a in acc))

    def _who(v: Any) -> dict[str, str]:
        return {k: str(v.get(k) or "") for k in ("platform", "user_id", "name")} if isinstance(v, Mapping) and v else {}

    return IgnoreRule(
        rule_id=str(it.get("rule_id") or ""), kind=str(it.get("kind") or ""),
        group_keys=tuple(str(k) for k in it.get("group_keys") or ()),
        vulnerability_id=str(it.get("vulnerability_id") or ""), accounts=accounts,
        level_at=str(it.get("level_at") or ""),
        resources_at=tuple(str(r) for r in it.get("resources_at") or ()),
        reason=str(it.get("reason") or ""), created_at=str(it.get("created_at") or ""),
        expires_at=str(it.get("expires_at") or ""), created_by=_who(it.get("created_by")),
        confirmed_by=_who(it.get("confirmed_by")), revoked=bool(it.get("revoked")),
        ref=str(it.get("ref") or ""), headline=str(it.get("headline") or ""),
        counts_at={str(k): int(v or 0) for k, v in dict(it.get("counts_at") or {}).items()},
        finding_keys_at=tuple(str(k) for k in it.get("finding_keys_at") or ()),
        basis=str(it.get("basis") or ""),
    )


def _complete(g: FindingGroup) -> bool:
    """这一组的 finding key 是不是全的（组里只存前 200 个）。"""
    return len(g.finding_keys) >= g.finding_count


def baseline(groups: Iterable[FindingGroup]) -> dict[str, Any]:
    """忽略那一刻的基线 → IgnoreRule 的 counts_at / finding_keys_at / basis。"""
    gs = list(groups)
    keys = sorted({k for g in gs for k in g.finding_keys})
    if not all(_complete(g) for g in gs) or len(keys) > MAX_BASELINE_KEYS:
        keys = []
    return {"counts_at": {g.key: int(g.resource_count) for g in gs}, "finding_keys_at": tuple(keys),
            "basis": BASIS_KEYS}


def expiry(now: datetime, days: int) -> str:
    d = max(1, min(int(days or DEFAULT_DAYS), MAX_DAYS))
    return (now.astimezone(timezone.utc) + timedelta(days=d)).strftime("%Y-%m-%dT%H:%M:%SZ")


def _iso_now(now: datetime | None) -> str:
    return (now or datetime.now(timezone.utc)).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def active(rule: IgnoreRule, now: datetime | None = None) -> bool:
    return not rule.revoked and bool(rule.expires_at) and rule.expires_at > _iso_now(now)


def _resources(g: FindingGroup) -> set[str]:
    return {r.id for r in g.resources if r.id}


def covers(rule: IgnoreRule, g: FindingGroup, now: datetime | None = None) -> tuple[bool, str]:
    """→ (是否被盖住, 原因码)。原因码：ok / expired / severity_up / new_resource / no_match。"""
    if not active(rule, now):
        return False, "expired"
    if rule.kind == "finding":
        if g.key not in rule.group_keys:
            return False, "no_match"
        if rule.level_at and LEVEL_RANK.get(g.level, 99) < LEVEL_RANK.get(rule.level_at, 99):
            return False, "severity_up"
        if rule.basis == BASIS_KEYS:
            c0 = rule.counts_at.get(g.key)
            if c0 is not None and g.resource_count > int(c0):
                return False, "new_resource"
            at = set(rule.finding_keys_at)
            if at and _complete(g) and not set(g.finding_keys) <= at:
                return False, "new_resource"
        elif rule.resources_at and not _resources(g) <= set(rule.resources_at):
            return False, "new_resource"
        return True, "ok"
    if rule.kind == "vuln":
        if not g.vulnerability_id or g.vulnerability_id.upper() != rule.vulnerability_id.upper():
            return False, "no_match"
        if rule.accounts != "*" and g.account_id not in rule.accounts:
            return False, "no_match"
        if rule.level_at and LEVEL_RANK.get(g.level, 99) < LEVEL_RANK.get(rule.level_at, 99):
            return False, "severity_up"
        return True, "ok"
    return False, "no_match"


def new_hits(g: FindingGroup, rule: IgnoreRule) -> int:
    """vuln 规则盖住的这一组里，忽略时还没有的资源数（选 A：算已忽略，日报另给一行计数）。

    确认时一条都没有的编号（`resources_at` 为空，先占住以后出现的）：之后出现的资源全算新命中。
    finding 规则恒为 0：它遇到新资源就失效（`covers` 返回 new_resource），轮不到这里。
    """
    if rule.kind != "vuln":
        return 0
    if rule.basis == BASIS_KEYS:
        # 有完整的 key 基线（或确认时一条都没有）→ 数新出现的 finding key；否则按资源数的增量
        if (rule.finding_keys_at or not rule.counts_at) and _complete(g):
            return len(set(g.finding_keys) - set(rule.finding_keys_at))
        return max(0, g.resource_count - int(rule.counts_at.get(g.key, 0)))
    return len(_resources(g) - set(rule.resources_at))


@dataclass
class Applied:
    kept: list[FindingGroup]
    ignored: list[tuple[FindingGroup, IgnoreRule]]
    reopened: list[tuple[FindingGroup, IgnoreRule, str]]
    """被忽略过、但现在失效（严重级别上升 / 新资源）的 —— 照常报，并标出原因。"""
    new_hits: int = 0
    """vuln 规则在忽略之后新命中的资源数（日报里「忽略规则新命中 N 条」）。"""


def apply(groups: Iterable[FindingGroup], rules: Iterable[IgnoreRule], now: datetime | None = None) -> Applied:
    rules = [r for r in rules if active(r, now)]
    out = Applied(kept=[], ignored=[], reopened=[])
    for g in groups:
        hit: IgnoreRule | None = None
        broken: tuple[IgnoreRule, str] | None = None
        for r in rules:
            ok, why = covers(r, g, now)
            if ok:
                hit = r
                break
            if why in ("severity_up", "new_resource"):
                broken = (r, why)
        if hit:
            out.ignored.append((g, hit))
            out.new_hits += new_hits(g, hit)
        else:
            out.kept.append(g)
            if broken:
                out.reopened.append((g, broken[0], broken[1]))
    return out


def preview_vuln(groups: Iterable[FindingGroup], vulns: Collection[str]) -> dict[str, dict[str, Any]]:
    """按漏洞编号汇总（IM 里的汇总卡用）：{编号: {findings, accounts, regions, level}}。只算传进来的 groups。"""
    want = {norm_vuln(v) for v in vulns}
    out: dict[str, dict[str, Any]] = {}
    for g in groups:
        v = norm_vuln(g.vulnerability_id or "")
        if v not in want:
            continue
        s = out.setdefault(v, {"findings": 0, "accounts": set(), "regions": set(), "level": g.level,
                               "package": g.package_name, "resources": set(), "groups": []})
        s["groups"].append(g)
        s["findings"] += g.finding_count
        s["accounts"].add(g.account_id)
        s["regions"].update(g.regions)
        s["resources"].update(_resources(g))
        if LEVEL_RANK.get(g.level, 99) < LEVEL_RANK.get(s["level"], 99):
            s["level"] = g.level
    return out
