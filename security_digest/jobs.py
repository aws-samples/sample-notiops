"""Lambda 的几个作业：采集落库、生成并投递日报、预览。

```
collect_and_store   抢租约 → collector.collect → 写快照 → 切 latest 指针
send_digest         （可选先采集）→ 逐目标：可见性过滤 → 日报合并 → 模型总结 → 渲染 → 投递
                    → 记日报记录和编号 → 全部目标成功且不是测试 → 推进水位
preview             同 send_digest，但不投递、不写库，返回卡片 JSON 和 markdown
```
"""

from __future__ import annotations

import hashlib
import logging
import re
import time
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from security_digest import collector, deliver, render
from security_digest.adapters.registry import Registry
from security_digest.adapters.store import SecurityStore
from security_digest.domain import ignore
from security_digest.domain import merge as mg
from security_digest.domain.digest import DEFAULT_MAX_ITEMS, build_digest
from security_digest.domain.model import ACCOUNT_ID_RE
from security_digest.domain.settings import Settings
from security_digest.domain.visibility import visible
from security_digest.summarize import Summary, summarize

logger = logging.getLogger(__name__)

_FEISHU_CHAT = re.compile(r"^oc_[0-9a-zA-Z]{8,64}$")
_SLACK_CHAT = re.compile(r"^[CGD][0-9A-Z]{6,20}$")
#: 钉钉群的 openConversationId。可以不填（投递走自定义机器人 webhook，本来就只绑一个群）；
#: 填了之后 IM 命令才认得这个群（命令走企业应用机器人，回调里只有 conversationId）。
_DINGTALK_CHAT = re.compile(r"^cid[0-9A-Za-z+/=_-]{6,128}$")


class AlreadyRunning(RuntimeError):
    pass


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ── 投递目标 ────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Target:
    platform: str
    chat_id: str
    locale: str = "zh"
    accounts: str | tuple[str, ...] = "*"
    tz: str = "Asia/Shanghai"

    @property
    def key(self) -> str:
        return f"{self.platform}:{self.chat_id or 'webhook'}"

    @property
    def scope(self) -> str | frozenset[str]:
        return "*" if self.accounts == "*" else frozenset(self.accounts)


def parse_target(raw: Mapping[str, Any]) -> tuple[Target | None, str]:
    """→ (Target, "") 或 (None, 原因)。chat_id 形状不对一律拒（防把别的东西当群号发出去）。"""
    p = str(raw.get("platform") or "").lower()
    chat = str(raw.get("chat_id") or "").strip()
    if p not in deliver.PLATFORMS:
        return None, "unknown_platform"
    if p == "feishu" and not _FEISHU_CHAT.match(chat):
        return None, "bad_chat_id"
    if p == "slack" and not _SLACK_CHAT.match(chat):
        return None, "bad_chat_id"
    if p == "dingtalk" and chat and not _DINGTALK_CHAT.match(chat):
        return None, "bad_chat_id"
    acc = raw.get("accounts", "*")
    if acc != "*":
        if not isinstance(acc, (list, tuple)) or not all(ACCOUNT_ID_RE.match(str(a)) for a in acc):
            return None, "bad_accounts"
        acc = tuple(sorted({str(a) for a in acc}))
    locale = "en" if str(raw.get("locale") or "zh").lower().startswith("en") else "zh"
    return Target(platform=p, chat_id=chat, locale=locale, accounts=acc,
                  tz=str(raw.get("tz") or "Asia/Shanghai")), ""


# ── 采集 ────────────────────────────────────────────────────────────────


def collect_and_store(store: SecurityStore, registry: Registry, settings: Settings, *,
                      trigger: str, requested_by: str = "") -> tuple[dict[str, Any], list[mg.FindingGroup]]:
    run_id = uuid.uuid4().hex[:12]
    started = _now_iso()
    if not store.acquire_lease(run_id, trigger=trigger, started_at=started):
        raise AlreadyRunning(run_id)
    try:
        watermark, baseline = store.load_baseline()
        res = collector.collect(settings, registry, watermark=watermark, baseline=baseline,
                                trigger=trigger, run_id=run_id)
        run = {**res.run, "requested_by": requested_by} if requested_by else dict(res.run)
        nf, ng = store.write_snapshot(run_id, findings=collector.finding_items(res.findings),
                                      groups=[mg.group_to_item(g) for g in res.groups])
        run["stored"] = {"findings": nf, "groups": ng}
        store.write_run(run)
        store.point_latest(run)
        return run, res.groups
    except Exception as e:
        store.record_attempt({"run_id": run_id, "started_at": started, "trigger": trigger,
                              "status": "error", "error_code": type(e).__name__, "finished_at": _now_iso()})
        raise
    finally:
        store.release_lease(run_id)


def load_latest(store: SecurityStore) -> tuple[dict[str, Any] | None, list[mg.FindingGroup]]:
    latest = store.load_latest()
    if not latest or not latest.get("run_id"):
        return None, []
    run = store.load_run(str(latest.get("run_sk") or "")) or {}
    return run, [mg.group_from_item(g) for g in store.load_groups(str(latest["run_id"]))]


# ── 日报 ────────────────────────────────────────────────────────────────


@dataclass
class TargetResult:
    target: str
    ok: bool
    message_id: str = ""
    error: str = ""
    items: int = 0
    summary: str = ""
    card: dict | None = None
    markdown: str = ""
    registered: bool = True
    """投递之后的登记（编号映射、指针、机器人话题）都写进去了。False = 卡片已发出、但 IM 追问 / 忽略对不上
    这张卡；不重发（会重复），也不推进水位。"""


#: 投递之后的登记写几次（幂等写，失败多半是瞬时的限流 / 网络）。
REGISTER_ATTEMPTS = 3


def _retry(fn: Callable[[], Any], what: str) -> None:
    for i in range(REGISTER_ATTEMPTS):
        try:
            fn()
            return
        except Exception as e:  # noqa: BLE001
            if i == REGISTER_ATTEMPTS - 1:
                raise
            logger.warning("%s 失败，重试（%s）", what, type(e).__name__)
            time.sleep(0.2 * (i + 1))


@dataclass
class DigestResult:
    ok: bool
    run_id: str = ""
    targets: list[TargetResult] = field(default_factory=list)
    watermark_advanced: bool = False
    error: str = ""


def _scope_sig(t: Target) -> str:
    return "*" if t.accounts == "*" else hashlib.sha256(",".join(t.accounts).encode()).hexdigest()[:12]


def send_digest(
    store: SecurityStore,
    registry: Registry,
    settings: Settings,
    targets: list[Target],
    *,
    test: bool = False,
    refresh: bool = False,
    dry_run: bool = False,
    max_items: int = DEFAULT_MAX_ITEMS,
    web_base_url: str = "",
    now: datetime | None = None,
    summarizer: Callable[..., Summary] = summarize,
    sender: Callable[..., deliver.Delivery] = deliver.send,
    requested_by: str = "",
    send_when_empty: bool = True,
) -> DigestResult:
    now = now or datetime.now(timezone.utc)
    if refresh:
        try:
            run, groups = collect_and_store(store, registry, settings, trigger="digest", requested_by=requested_by)
        except AlreadyRunning:
            logger.info("已有一轮采集在进行，日报用最近一次成功的快照")
            run, groups = load_latest(store)
    else:
        run, groups = load_latest(store)
    if not run:
        return DigestResult(ok=False, error="no_snapshot")
    watermark = store.load_watermark()
    first_issue = not (watermark and watermark.get("run_id"))
    onboarded = set(registry.onboarded)
    # 忽略清单：先整体排除，再按目标做可见性过滤和合并 —— 新增 / 变化 / 存量的计数都不含被忽略的。
    # 读不出来也照发（日报不能因为忽略清单挂掉），卡片上说明本期没排除。
    ignore_error = False
    try:
        applied = ignore.apply(groups, store.load_ignore_rules(), now)
    except Exception as e:  # noqa: BLE001
        logger.error("读忽略清单失败: %s", type(e).__name__)
        applied, ignore_error = ignore.Applied(kept=list(groups), ignored=[], reopened=[]), True
    summaries: dict[tuple[str, str], Summary] = {}
    result = DigestResult(ok=True, run_id=str(run.get("run_id") or ""))
    web = (web_base_url.rstrip("/") + "/") if web_base_url else ""

    for tg in targets:
        try:
            tr = _send_one(store, registry, settings, tg, run, applied, ignore_error, onboarded, summaries,
                           test=test, dry_run=dry_run, max_items=max_items, web=web, now=now,
                           first_issue=first_issue, summarizer=summarizer, sender=sender,
                           requested_by=requested_by, send_when_empty=send_when_empty)
        except Exception as e:  # noqa: BLE001 —— 一个目标出错，不能让已经发出去的目标被当成失败重发
            logger.error("日报目标失败 %s: %s", tg.key, type(e).__name__)
            tr = TargetResult(target=tg.key, ok=False, error=type(e).__name__)
        result.targets.append(tr)
    result.ok = bool(result.targets) and all(t.ok or t.error == "skipped_empty" for t in result.targets)
    # 🔴 水位只在「全部目标都投成功、而且都登记上了」且不是测试 / 预览时推进：
    #    推进了却有群没收到（或收到的卡对不上编号），那个群下一期就看不到这一期的新增。
    #    投递之后的异常不再往外抛：抛出去会被当成「整期失败」重新认领，已经收到的群会再收一遍。
    if result.ok and all(t.registered for t in result.targets) and not test and not dry_run:
        try:
            latest = store.load_latest() or {}
            if latest.get("run_id") == result.run_id:
                store.save_watermark("default", delivered_at=_now_iso(), run_id=result.run_id,
                                     run_sk=str(latest.get("run_sk") or ""))
                result.watermark_advanced = True
        except Exception as e:  # noqa: BLE001
            logger.error("推进水位失败: %s", type(e).__name__)
            result.error = "watermark_failed"
    return result


def _send_one(store: SecurityStore, registry: Registry, settings: Settings, tg: Target, run: Mapping[str, Any],
              applied: ignore.Applied, ignore_error: bool, onboarded: set[str],
              summaries: dict[tuple[str, str], Summary], *, test: bool, dry_run: bool, max_items: int, web: str,
              now: datetime, first_issue: bool, summarizer: Callable[..., Summary],
              sender: Callable[..., deliver.Delivery], requested_by: str, send_when_empty: bool) -> TargetResult:
    d = build_digest(applied.kept, run, scope=tg.scope, onboarded=onboarded,
                     deploy_account=registry.deploy_account, now=now, tz=tg.tz, max_items=max_items,
                     first_issue=first_issue)
    mine = [(g, r) for g, r in applied.ignored
            if visible(g.account_id, tg.scope, onboarded=onboarded, deploy_account=registry.deploy_account)]
    d.ignored, d.ignore_error = len(mine), ignore_error
    d.ignored_new_hits = sum(ignore.new_hits(g, r) for g, r in mine)
    sig = (_scope_sig(tg), tg.locale)
    if sig not in summaries:
        summaries[sig] = summarizer(d, locale=tg.locale) if d.items and d.has_data else Summary(
            ok=False, reason="no_items")
    s = summaries[sig]
    show_names, show_ips = settings.show_account_names, settings.show_ips_arns
    card = render.render_feishu(d, s, locale=tg.locale, show_names=show_names, show_ips=show_ips, web_url=web)
    md = render.render_markdown(d, s, locale=tg.locale, show_names=show_names, show_ips=show_ips, web_url=web)
    tr = TargetResult(target=tg.key, ok=True, items=len(d.items),
                      summary="ok" if s.ok else f"none:{s.reason}")
    # 「今日无新增」要不要发（设置项）。⚠ 只在**读到了数据**时才允许不发：
    #    读不到数据时必须发出去说明原因，否则「没收到」会被理解成「没问题」。
    if not send_when_empty and not d.items and d.has_data and not d.problems and not dry_run:
        tr.error = "skipped_empty"
        return tr
    if dry_run:
        tr.card, tr.markdown = card, md
        return tr
    dl = sender(tg.platform, tg.chat_id, card=card, markdown=md, locale=tg.locale)
    tr.ok, tr.message_id, tr.error = dl.ok, dl.message_id, dl.error
    record = {
        "date": d.date, "run_id": d.run_id, "target": tg.key, "platform": tg.platform,
        "chat_id": tg.chat_id, "locale": tg.locale, "test": test, "sent_at": _now_iso(),
        "ok": dl.ok, "message_id": dl.message_id, "error": dl.error,
        "counts": {**d.counts, "ignored": d.ignored}, "ignored_new_hits": d.ignored_new_hits,
        "ignore_error": d.ignore_error,
        "first_issue": d.first_issue, "summary": {"ok": s.ok, "reason": s.reason, "model": s.model_id,
                                                  "source": s.source},
        "items": [{"no": i.no, "key": i.key, "headline": i.headline, "service": i.service, "level": i.level,
                   "group_keys": i.group_keys,
                   "verdict": s.items[i.no].verdict if s.ok and i.no in s.items else ""} for i in d.items],
        "requested_by": requested_by,
    }
    if dl.ok and tg.chat_id:
        # 卡片已经发出去了：编号映射、指针、机器人话题要能对上这张卡，写失败重试；
        # 还是失败就记「已投递未登记」—— 不重发（会重复），也不推进水位。
        try:
            _retry(lambda: store.save_numbers(tg.platform, tg.chat_id, [
                {"no": i.no, "digest_date": d.date, "key": i.key, "headline": i.headline,
                 "service": i.service, "group_keys": i.group_keys, "message_id": dl.message_id,
                 "run_id": d.run_id} for i in d.items]), "写编号映射")
            # IM 命令要知道「这个群最近一期是哪天、范围是什么」「这条消息是哪一期」（`#3` 补日期）。
            _retry(lambda: store.save_number_pointers(
                tg.platform, tg.chat_id, mmdd=d.number_prefix, digest_date=d.date, message_id=dl.message_id,
                accounts=tg.accounts, locale=tg.locale, test=test, now=now), "写编号指针")
            if dl.message_id:
                # 日报消息登记成机器人话题：话题里的回复不用再 @（飞书）。复用 IM 那套（`botthread#`，
                # 24 小时）；它自己吞异常，没配 CONVERSATIONS_TABLE 时只记一条警告。
                from core import ddb_state
                ddb_state.mark_bot_thread(tg.platform, dl.message_id)
        except Exception as e:  # noqa: BLE001
            logger.error("日报已投递但登记失败 %s: %s", tg.key, type(e).__name__)
            tr.registered, tr.error = False, "delivered_unregistered"
    record["registered"] = tr.registered
    try:
        _retry(lambda: store.save_digest("default", f"{d.date}#{d.run_id}#{tg.key}", record), "写日报记录")
    except Exception as e:  # noqa: BLE001 —— 已经发出去了，记录失败不能让这个目标算失败（会重发）
        logger.error("记日报记录失败 %s: %s", tg.key, type(e).__name__)
    return tr


# ── 定时发送（每 15 分钟一个 tick）──────────────────────────────────────

#: 到点之后多久之内还算「该发」。tick 是 15 分钟一次，留 60 分钟是为了 Lambda 偶尔漏一个 tick、
#: 或者上一个 tick 在采集（几分钟）时也能补上，而不是今天就不发了。
DUE_WINDOW_MIN = 60
MAX_ATTEMPTS = 3


def due(now: datetime, settings: Settings) -> tuple[bool, str, str]:
    """→ (该不该发, 本地日期, 原因)。原因：due / disabled / no_targets / weekday / not_yet / window_passed。"""
    from zoneinfo import ZoneInfo

    local = now.astimezone(ZoneInfo(settings.digest_tz))
    date = local.strftime("%Y-%m-%d")
    if not settings.digest_enabled:
        return False, date, "disabled"
    if not settings.digest_targets:
        return False, date, "no_targets"
    if local.weekday() not in settings.digest_weekdays:
        return False, date, "weekday"
    hh, mm = (int(x) for x in settings.digest_time.split(":"))
    at = local.replace(hour=hh, minute=mm, second=0, microsecond=0)
    if local < at:
        return False, date, "not_yet"
    if (local - at).total_seconds() > DUE_WINDOW_MIN * 60:
        return False, date, "window_passed"
    return True, date, "due"


def tick(store: SecurityStore, registry: Registry, settings: Settings, *, now: datetime | None = None,
         web_base_url: str = "", summarizer: Callable[..., Summary] = summarize,
         sender: Callable[..., deliver.Delivery] = deliver.send) -> dict[str, Any]:
    """定时发送一期。每个目标一天只发一次：先在账本上**条件写**认领这一天（EventBridge 至少投递一次，
    两个并发 tick 只有一个能认领），发完把每个目标的结果写回账本。没发成的目标、窗口内新加的目标、
    停在 sending 超过 15 分钟的那一次，都能在窗口内再认领（一天最多 3 次）。"""
    now = now or datetime.now(timezone.utc)
    ok, date, why = due(now, settings)
    if not ok:
        return {"ok": True, "skipped": why}
    targets, rejected = [], []
    for raw in settings.digest_targets:
        tg, bad = parse_target({**raw, "tz": settings.digest_tz})
        (targets.append(tg) if tg else rejected.append(bad))
    if not targets:
        return {"ok": False, "error": "no_valid_target", "rejected": rejected}
    want = [tg.key for tg in targets]
    prev = store.claim_digest_day(date, now=now, max_attempts=MAX_ATTEMPTS, want=want)
    if prev is None:
        return {"ok": True, "skipped": "already_sent_or_sending", "date": date}
    # 按目标记账：上次已经发出去的目标（成功或「已投递未登记」）不再发，只补没完成的和窗口内新加的。
    done = {str(k) for k in prev.get("done") or []}
    earlier = [t for t in prev.get("targets") or [] if str(t.get("target")) in done]
    todo = [tg for tg in targets if tg.key not in done]
    try:
        res = send_digest(store, registry, settings, todo, test=False, refresh=True,
                          max_items=settings.digest_max_items, web_base_url=web_base_url, now=now,
                          summarizer=summarizer, sender=sender, requested_by="schedule",
                          send_when_empty=settings.digest_send_when_empty)
    except Exception as e:
        # 只有投递之前的失败会走到这里（采集 / 读快照）：这一次一张卡都没发，记失败，窗口内可以重试
        store.finish_digest_day(date, status="failed", detail=type(e).__name__, targets=earlier, done=done)
        raise
    done |= {t.target for t in res.targets if t.ok}
    status = "ok" if set(want) <= done else ("partial" if done else "failed")
    store.finish_digest_day(date, status=status, detail=res.error, done=done, targets=earlier + [
        {"target": t.target, "ok": t.ok, "error": t.error, "message_id": t.message_id} for t in res.targets])
    return {"ok": status == "ok", "date": date, "status": status, "rejected": rejected,
            "watermark_advanced": res.watermark_advanced,
            "targets": [{"target": t.target, "ok": t.ok, "items": t.items, "error": t.error} for t in res.targets]}
