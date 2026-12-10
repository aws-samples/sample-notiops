"""日报内容：从一次采集的合并结果，算出**一个投递目标**要看的那份。

```
groups（按 账号 + 组 合并的行，见 merge.py）
   │ ① 可见性：只留这个目标 accounts 能看到的账号（visibility.py，没接入的只给 "*"）
   ▼
   │ ② 日报级合并：Inspector 按漏洞编号、GuardDuty 按 finding 类型，跨账号合成一条
   │    （渲染阶段才合，所以不会越权：参与合并的都是这个群能看到的）
   ▼
   │ ③ 排序：攻击序列 > 有公开利用代码 > 公网可达 > EPSS > 分数 > 资源数
   ▼
新增 + 变化 → 逐条列（最多 max_items 条，编号 #MMDD-n）
存量         → 一行数字；**首期**（还没有基线）没有「上次以来」，改列存量里最该处理的前几条
```

纯函数，不调 AWS、不调模型。总结和渲染在别的模块。
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

from security_digest.domain.merge import FindingGroup
from security_digest.domain.model import LEVEL_RANK, Reach
from security_digest.domain.visibility import visible

DEFAULT_MAX_ITEMS = 10


@dataclass(frozen=True)
class DigestAccount:
    account_id: str
    name: str
    onboarded: bool


@dataclass
class DigestItem:
    no: str = ""
    """`#1201-3`。build 时按排序分配。"""
    key: str = ""
    """日报级合并键：`insp#vuln#<编号>` / `gd#type#<类型>` / 单条的 group_key。"""
    service: str = ""
    level: str = ""
    score: float | None = None
    headline: str = ""
    """Inspector：漏洞编号；GuardDuty：finding 类型（攻击序列去掉前缀）。"""
    title: str = ""
    package_name: str = ""
    fixed_in: str = ""
    accounts: list[DigestAccount] = field(default_factory=list)
    regions: list[str] = field(default_factory=list)
    resource_type: str = ""
    resource_count: int = 0
    finding_count: int = 0
    exploit_available: str = ""
    fix_available: str = ""
    cvss: float | None = None
    epss: float | None = None
    public_reachable: str = Reach.UNKNOWN.value
    runtime_reachable: str = Reach.UNKNOWN.value
    is_attack_sequence: bool = False
    signal_count: int = 0
    sample: bool = False
    cls: str = "backlog"
    reasons: list[str] = field(default_factory=list)
    ips: list[str] = field(default_factory=list)
    group_keys: list[str] = field(default_factory=list)
    """参与合并的 FindingGroup.key（`<账号>#<group_key>`），M3 的追问 / 忽略按它回查。"""
    console_url: str = ""

    def facts(self) -> dict[str, Any]:
        """给模型看的字段（模型的输入只有代码整理好的这些字段）。键名就是 evidence 能引用的名字。"""
        return {
            "no": self.no, "service": self.service, "severity": self.level, "score": self.score,
            # GuardDuty 的标题可能带 IP、实例号、IAM 主体名（隐私开关关着也会进模型），只给 Inspector 的
            "finding": self.headline, "title": self.title if self.service == "inspector" else "",
            "package": self.package_name,
            "fixed_in": self.fixed_in, "accounts": len(self.accounts),
            "onboarded_accounts": sum(1 for a in self.accounts if a.onboarded),
            "regions": self.regions, "resource_type": self.resource_type,
            "resource_count": self.resource_count, "finding_count": self.finding_count,
            "exploit_available": self.exploit_available or "unknown",
            "fix_available": self.fix_available or "unknown", "cvss": self.cvss, "epss": self.epss,
            "public_reachable": self.public_reachable, "runtime_reachable": self.runtime_reachable,
            "attack_sequence": self.is_attack_sequence, "signals": self.signal_count,
            "sample": self.sample, "class": self.cls, "change_reasons": self.reasons,
        }


@dataclass
class Digest:
    date: str
    """本地日期 `2026-12-01`（按投递目标的时区）。"""
    number_prefix: str
    """`1201`。"""
    local_time: str
    """`09:30`。"""
    tz: str
    items: list[DigestItem] = field(default_factory=list)
    first_issue: bool = False
    """首期：还没有基线。items = 新增 / 变化在前，名额剩下的给存量里最该处理的（cls=backlog）。"""
    more: int = 0
    """新增 + 变化里没列出来的条数（去 Web 看）。"""
    counts: dict[str, int] = field(default_factory=dict)
    """{new, changed, backlog}，单位是日报级合并后的「条」。"""
    findings_total: int = 0
    below_threshold: int = 0
    samples: int = 0
    coverage: dict[str, Any] = field(default_factory=dict)
    problems: list[dict[str, str]] = field(default_factory=list)
    """读不到数据的地方：`{service, kind: account|regions, code, detail}`。"""
    thresholds: dict[str, str] = field(default_factory=dict)
    run_id: str = ""
    run_started_at: str = ""
    ignored: int = 0
    """被忽略清单盖住、没进本期的组数（本目标可见的）。只记进日报记录，不上卡片。"""
    ignored_new_hits: int = 0
    """按漏洞编号忽略之后新出现的资源数（本目标可见的）。> 0 时卡片上给一行「忽略规则新命中 N 条」。"""
    ignore_error: bool = False
    """忽略清单没读出来：照发，但卡片上要说明本期没排除已忽略的条目。"""

    @property
    def has_data(self) -> bool:
        """至少有一个服务读成功了。全失败时绝不能说「今日无新增」。"""
        return bool(self.coverage.get("ok_services"))


def _priority(i: DigestItem) -> tuple:
    return (
        LEVEL_RANK.get(i.level, 99),
        not i.is_attack_sequence,
        i.exploit_available != "YES",
        i.public_reachable != Reach.YES.value,
        -(i.epss or 0.0),
        -(i.score or 0.0),
        -i.resource_count,
        i.sample,          # 样例排在同档真实 finding 后面
        i.key,
    )


_CLS_RANK = {"new": 0, "changed": 1, "backlog": 2}


def _digest_key(g: FindingGroup) -> str:
    if g.service == "inspector" and g.vulnerability_id:
        return f"insp#vuln#{g.vulnerability_id}"
    if g.service == "guardduty" and g.type:
        return f"gd#type#{g.type}"
    return g.group_key


def _headline(g: FindingGroup) -> str:
    if g.service == "inspector" and g.vulnerability_id:
        return g.vulnerability_id
    t = g.type or g.title
    return t[len("AttackSequence:"):] if g.is_attack_sequence and t.startswith("AttackSequence:") else t


def merge_for_digest(groups: Iterable[FindingGroup], names: Mapping[str, str],
                     onboarded: Collection[str]) -> list[DigestItem]:
    by: dict[str, DigestItem] = {}
    res_type: dict[str, set[str]] = {}
    for g in groups:
        k = _digest_key(g)
        it = by.get(k)
        if it is None:
            it = by[k] = DigestItem(key=k, service=g.service, level=g.level, score=g.score, headline=_headline(g),
                                    title=g.title, package_name=g.package_name, fixed_in=g.fixed_in,
                                    is_attack_sequence=g.is_attack_sequence, sample=True, cls=g.cls,
                                    console_url=g.console_url)
        if LEVEL_RANK.get(g.level, 99) < LEVEL_RANK.get(it.level, 99):
            it.level = g.level
        scores = [x for x in (it.score, g.score) if x is not None]
        it.score = max(scores) if scores else None
        if not any(a.account_id == g.account_id for a in it.accounts):
            it.accounts.append(DigestAccount(g.account_id, names.get(g.account_id, ""), g.account_id in onboarded))
        it.regions = sorted(set(it.regions) | set(g.regions))
        it.resource_count += g.resource_count
        it.finding_count += g.finding_count
        it.exploit_available = "YES" if "YES" in (it.exploit_available, g.exploit_available) else (
            it.exploit_available or g.exploit_available)
        it.fix_available = g.fix_available if not it.fix_available else (
            it.fix_available if it.fix_available == g.fix_available else "PARTIAL")
        it.fixed_in = it.fixed_in or g.fixed_in
        for attr in ("cvss", "epss"):
            vals = [v for v in (getattr(it, attr), getattr(g, attr)) if v is not None]
            setattr(it, attr, max(vals) if vals else None)
        for attr in ("public_reachable", "runtime_reachable"):
            a, b = getattr(it, attr), getattr(g, attr)
            if Reach.YES.value in (a, b):
                setattr(it, attr, Reach.YES.value)
            elif not it.group_keys:
                setattr(it, attr, b)
            elif a != b:
                setattr(it, attr, Reach.UNKNOWN.value)
        it.signal_count = max(it.signal_count, g.signal_count)
        it.sample = it.sample and g.sample
        if _CLS_RANK.get(g.cls, 9) < _CLS_RANK.get(it.cls, 9):
            it.cls = g.cls
        for r in g.reasons:
            if r not in it.reasons:
                it.reasons.append(r)
        for ip in g.ips:
            if ip not in it.ips and len(it.ips) < 5:
                it.ips.append(ip)
        it.group_keys.append(g.key)
        for r in g.resources:
            res_type.setdefault(k, set()).add(r.type)
    for k, it in by.items():
        types = res_type.get(k) or set()
        it.resource_type = next(iter(types)) if len(types) == 1 else ("mixed" if types else "")
        it.accounts.sort(key=lambda a: (not a.onboarded, a.name or a.account_id))
    return list(by.values())


def build_digest(
    groups: Iterable[FindingGroup],
    run: Mapping[str, Any],
    *,
    scope: str | Collection[str],
    onboarded: Collection[str],
    deploy_account: str = "",
    now: datetime | None = None,
    tz: str = "Asia/Shanghai",
    max_items: int = DEFAULT_MAX_ITEMS,
    first_issue: bool = False,
) -> Digest:
    now = now or datetime.now(timezone.utc)
    try:
        zone = ZoneInfo(tz)
    except Exception:  # noqa: BLE001 —— 坏时区不能让日报发不出去
        zone, tz = ZoneInfo("UTC"), "UTC"
    local = now.astimezone(zone)
    names = dict(run.get("account_names") or {})
    mine = [g for g in groups if visible(g.account_id, scope, onboarded=onboarded, deploy_account=deploy_account)]
    items = merge_for_digest(mine, names, onboarded)
    items.sort(key=_priority)
    fresh = [i for i in items if i.cls in ("new", "changed")]
    backlog = [i for i in items if i.cls == "backlog"]
    # 首期没有「上次以来」：新增先列，剩下的名额给存量里最该处理的（否则一条有公开利用代码的
    # Critical CVE 会因为「不是 24 小时内出现的」而在第一期里只剩一个数字）。之后每期存量只给一行数字。
    pool = fresh + backlog if first_issue else fresh
    listed = pool[:max_items]
    prefix = local.strftime("%m%d")
    for n, it in enumerate(listed, 1):
        it.no = f"#{prefix}-{n}"

    # 读不到数据的地方（读不到数据要如实说）
    problems: list[dict[str, str]] = []
    ok_services: list[str] = []
    for s in run.get("services") or []:
        svc, state = str(s.get("service")), str(s.get("account_state"))
        if state == "not_configured":
            continue
        if state != "ok":
            problems.append({"service": svc, "kind": "account", "code": state,
                             "detail": str(s.get("admin_account") or "")})
            continue
        regs = [r for r in run.get("regions") or [] if r.get("service") == svc]
        no_admin = [r for r in regs if r.get("status") == "no_delegated_admin"]
        bad = [r for r in regs if r.get("status") not in ("ok", "service_not_enabled", "no_delegated_admin")]
        if any(r.get("status") == "ok" for r in regs):
            ok_services.append(svc)
        elif regs and not bad and not no_admin:
            # 一个区域都没开这个服务：不是读失败，但也一条数据都没有，要写明
            problems.append({"service": svc, "kind": "no_region", "code": "service_not_enabled", "detail": ""})
        if no_admin:
            problems.append({"service": svc, "kind": "no_admin", "code": "no_delegated_admin",
                             "detail": ",".join(sorted(r["region"] for r in no_admin))})
        if bad:
            problems.append({"service": svc, "kind": "regions", "code": ",".join(sorted({r["status"] for r in bad})),
                             "detail": ",".join(sorted(r["region"] for r in bad))})

    cov = dict(run.get("coverage") or {})
    full = scope == "*" or (not isinstance(scope, str) and "*" in scope)
    region_ok = {svc: sorted(r["region"] for r in run.get("regions") or []
                             if r.get("service") == svc and r.get("status") == "ok")
                 for svc in ("guardduty", "inspector")}
    below = 0
    for acct, n in ((run.get("below_threshold") or {}).get("by_account") or {}).items():
        if visible(acct, scope, onboarded=onboarded, deploy_account=deploy_account):
            below += int(n or 0)
    return Digest(
        date=local.strftime("%Y-%m-%d"), number_prefix=prefix, local_time=local.strftime("%H:%M"), tz=tz,
        items=listed, first_issue=bool(first_issue),
        more=max(0, len(pool) - len(listed)),
        counts={"new": sum(1 for i in items if i.cls == "new"), "changed": sum(1 for i in items if i.cls == "changed"),
                "backlog": len(backlog)},
        findings_total=sum(i.finding_count for i in items),
        below_threshold=below,
        samples=sum(1 for i in items if i.sample),
        coverage={
            "org_id": cov.get("org_id", ""),
            "org_accounts": cov.get("org_accounts") if full else None,
            "accounts_with_findings": len({a.account_id for i in items for a in i.accounts}),
            "outside_org": len(cov.get("outside_org") or []) if full else 0,
            "ok_services": ok_services,
            "regions_ok": {k: len(v) for k, v in region_ok.items()},
        },
        problems=problems,
        thresholds={s.get("service"): s.get("threshold") for s in run.get("services") or []},
        run_id=str(run.get("run_id") or ""),
        run_started_at=str(run.get("started_at") or ""),
    )
