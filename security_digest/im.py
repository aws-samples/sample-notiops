"""安全日报的 IM 命令 —— 平台无关的那一层。

平台层（`platforms/common/security_hook.py`）把规范化后的一条消息交给 `handle`，卡片按钮交给
`handle_action`，再按返回的 `ImResult` 回话。**返回 None = 不是我们的**，消息照原来的链路走。

```
消息 ─▶ commands.parse（纯正则；认不出 → None）
     ─▶ 是不是日报群：投递目标里有这个群；或 24 小时内收到过**测试日报**（secnum#…/latest，只给追问）
                     不是 → None。被移出投递目标的群不再有命令权（不按旧指针放行）
     ─▶ 账号范围：投递目标的 accounts；只收过测试日报的群，用那一期测试日报记下的 accounts
     ─▶ 编号只在本群的映射里找：日报卡上的按钮、日报话题里的 #3 / #1201-3 → 那张卡自己的编号；
        话题外的 #3（最近一期）/ #1201-3（那一天最后发的一期）
     ─▶ explain   读最近一次快照（不实时调 AWS：IM 角色进不了委派管理员账号，运行时也只读）
        ignore    单条：规则 + 审计（同一个事务）+ 群里公示（公示结果补写进审计行）
                  按漏洞编号（或「#n 同类」）：存待确认 + 回汇总卡（10 分钟内有效）
        confirm   关掉待确认（条件写）+ 每个漏洞编号一条规则 + 审计，同一个事务，只生效一次 → 公示
        ignore / confirm 只给**当前投递目标里**的群
        cancel    关掉待确认
     ─▶ 飞书汇总卡处理完就改成终态（已确认 / 已取消 / 已过期，没有按钮）：点按钮 → 改被点的那张；
        文字「确认」「取消」→ 改发卡时记下的那张；过期没人管 → 定时 tick 改（`expire_cards`）
```

- 「确认」「取消」在本群没有待确认的汇总卡时返回 None：这两个词在别的流程里也用（钉钉开案例的
  二次确认），不能被这里吃掉（见 `core/nl_router.py`「确认语只在有待确认动作时才有含义」）。
- 编号解析不到、或解析到的账号不在本群范围里，回的是**同一句**「没找到」—— 不泄露别的群有什么。
- 所有来自 finding 的文本：卡片里过 `render.esc`，纯文本里过 `render.plain`。用户填的原因也是数据，
  存之前先过 `render.plain`。
- 只影响 NotiOps：忽略规则只写 `notiops-security` 表，不调任何 AWS 安全服务的写接口。
"""

from __future__ import annotations

import logging
import re
import uuid
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from security_digest import render
from security_digest.domain import commands, ignore
from security_digest.domain import merge as mg
from security_digest.domain.commands import Command, Ref
from security_digest.domain.model import LEVEL_RANK
from security_digest.domain.visibility import visible

logger = logging.getLogger(__name__)

#: 一张汇总卡最多几个漏洞编号（超出的提示去 Web 操作）。
MAX_VULNS = 10
#: 一次最多追问几条。
MAX_EXPLAIN = 3
#: 一次最多单条忽略几条（同一句话里写多个编号）。
MAX_IGNORE_REFS = 10
#: 文字「确认」时，过期多久以内的汇总卡还回一句「已过期」；再久就当没有，交回原来的链路。
EXPIRED_GRACE_SECONDS = 30 * 60

_NO = re.compile(r"^#?(\d{4})-(\d{1,3})$")
_TOKEN = re.compile(r"^[0-9a-f]{16}$")
_FEISHU_USER = re.compile(r"^ou_[0-9A-Za-z_-]{6,64}$")
_SLACK_USER = re.compile(r"^[UW][0-9A-Z]{6,20}$")

ACTIONS = ("sec_explain", "sec_ignore_hint", "sec_confirm", "sec_cancel")

TEXT: dict[str, dict[str, str]] = {
    "not_found": {"zh": "没找到 {refs}（只认本群收到的日报编号）。",
                  "en": "Couldn't find {refs} (only numbers from digests sent to this chat count)."},
    "inactive": {"zh": "在最近一次采集中已不再活跃（可能已修复，或已在 AWS 里归档）。",
                 "en": "No longer active in the latest collection (fixed, or archived in AWS)."},
    "explain_title": {"zh": "安全日报 · 详情", "en": "Security digest · details"},
    "resources": {"zh": "受影响资源 {n} 个（{f} 条 finding）", "en": "{n} affected resource(s) ({f} finding(s))"},
    "attack_seq": {"zh": "攻击序列", "en": "attack sequence"},
    "signals": {"zh": "{n} 个攻击信号", "en": "{n} signal(s)"},
    "exploit_yes": {"zh": "有公开利用代码", "en": "exploit available"},
    "exploit_no": {"zh": "没有已知利用代码", "en": "no known exploit"},
    "fixed_in": {"zh": "修复版本 {v}", "en": "fixed in {v}"},
    "fix_yes": {"zh": "有补丁", "en": "fix available"},
    "fix_no": {"zh": "暂无补丁", "en": "no fix yet"},
    "public": {"zh": "公网可达 {v}", "en": "internet-reachable: {v}"},
    "runtime": {"zh": "进程在运行 {v}", "en": "in use: {v}"},
    "epss": {"zh": "EPSS {v}", "en": "EPSS {v}"},
    "seen": {"zh": "首次发现 {first} · 最近 {last}（UTC）", "en": "first seen {first} · last {last} (UTC)"},
    "res_list": {"zh": "资源：{v}", "en": "Resources: {v}"},
    "ips": {"zh": "相关 IP：{v}", "en": "IPs: {v}"},
    "st_none": {"zh": "忽略状态：未忽略", "en": "Ignore status: not ignored"},
    "st_ignored": {"zh": "忽略状态：已忽略（原因：{reason}，到期 {date}）",
                   "en": "Ignore status: ignored (reason: {reason}, until {date})"},
    "st_reopened": {"zh": "忽略状态：忽略已失效（{why}），照常报", "en": "Ignore status: no longer ignored ({why})"},
    "why_severity_up": {"zh": "严重级别上升", "en": "severity went up"},
    "why_new_resource": {"zh": "出现了忽略时没有的资源", "en": "new resources appeared"},
    # {how} / {How} / {at}：怎么跟机器人说话（`_Ctx.say`）。机器人在每个群里的显示名不一样，
    # 所以不写死「@NotiOps」，一律写「@机器人」。话题里也要 @：飞书、Slack 默认只把 @ 机器人的群消息
    # 推给机器人，不 @ 的话题回复机器人收不到（2026-12-03 在飞书真人验证过）。
    "how_at": {"zh": "回复", "en": "reply"},
    "at_bot": {"zh": "@机器人 ", "en": "@the bot "},
    "usage_reason": {"zh": "忽略要写原因，例如{how}：{at}忽略 {target} 原因：测试环境，下周下线"
                           "（可加「60天」，默认 90 天，最长 180 天）",
                     "en": "A reason is required, e.g. {how}: {at}ignore {target} reason: test env, retired next week "
                           "(add \"60 days\"; default 90, max 180)"},
    "usage_mixed": {"zh": "编号和漏洞编号不能写在同一句里，请分两句{how}。单条：{at}忽略 {no} 原因：…；"
                          "整类：{at}忽略 {vuln} 原因：…",
                    "en": "Use either digest numbers or vulnerability IDs, not both; {how} with two messages. "
                          "One item: {at}ignore {no} reason: …; a whole ID: {at}ignore {vuln} reason: …"},
    "gd_single": {"zh": "{no} 是 GuardDuty 的 finding，一期只能单条忽略，{how}：{at}忽略 {no} 原因：…",
                  "en": "{no} is a GuardDuty finding; those can only be ignored one at a time. "
                        "{How}: {at}ignore {no} reason: …"},
    "too_many": {"zh": "一次最多按 {n} 个漏洞编号忽略，更多的请到 NotiOps 网页上操作。",
                 "en": "At most {n} vulnerability IDs at a time; use the NotiOps web console for more."},
    "too_many_refs": {"zh": "一次最多忽略 {n} 条，更多的请到 NotiOps 网页上操作。",
                      "en": "At most {n} items at a time; use the NotiOps web console for more."},
    "notice_item": {"zh": "{no}（{what}）", "en": "{no} ({what})"},
    "notice_ignored": {"zh": "{actor} 忽略了 {items}，共 {f} 条 finding，原因：{reason}，到期 {date}。"
                             "之后新出现的同类不在其中，照常报。只影响 NotiOps 的日报和看板，不改 AWS 里的 finding 状态。"
                             "撤销：NotiOps 网页 → 管理 → 安全服务 → 忽略清单。",
                       "en": "{actor} ignored {items}, {f} finding(s), reason: {reason}, until {date}. "
                             "New findings of the same kind are still reported. This only affects NotiOps; nothing "
                             "changes in AWS. To undo: NotiOps web → Admin → Security services → Ignore list."},
    "vuln_title": {"zh": "将忽略以下 {n} 类漏洞（只算本群可见的账号）",
                   "en": "About to ignore {n} vulnerability ID(s) (accounts visible to this chat only)"},
    "vuln_line": {"zh": "{vuln}{pkg}　{level} · {f} 条 · {a} 个账号 · {r} 个区域",
                  "en": "{vuln}{pkg}  {level} · {f} finding(s) · {a} account(s) · {r} region(s)"},
    "vuln_none": {"zh": "{vuln}　本群可见范围内目前 0 条（之后出现的也算已忽略）",
                  "en": "{vuln}  0 findings visible to this chat now (future ones count as ignored)"},
    "vuln_total": {"zh": "合计 {f} 条 · 到期 {date} · 原因：{reason}", "en": "Total {f} · until {date} · reason: {reason}"},
    "vuln_scope": {"zh": "只影响 NotiOps，不改 AWS 里的状态。之后出现的同编号资源也算已忽略{up}。",
                   "en": "Only NotiOps is affected; nothing changes in AWS. New resources with the same ID count as "
                         "ignored{up}."},
    "vuln_scope_up": {"zh": "；严重级别上升会照常报", "en": "; a severity increase is reported again"},
    "vuln_hint_card": {"zh": "10 分钟内有效。点 [确认忽略]，或{how}「{at}确认」/「{at}取消」。",
                       "en": "Valid for 10 minutes. Click [Confirm], or {how} \"{at}confirm\" / \"{at}cancel\"."},
    "vuln_hint_text": {"zh": "10 分钟内有效。{how}「{at}确认」忽略，或「{at}取消」。",
                       "en": "Valid for 10 minutes. {How} \"{at}confirm\" to ignore, or \"{at}cancel\"."},
    "btn_confirm": {"zh": "确认忽略", "en": "Confirm"},
    "btn_cancel": {"zh": "取消", "en": "Cancel"},
    "card_confirmed": {"zh": "✅ 已确认忽略", "en": "✅ Ignored"},
    "card_canceled": {"zh": "已取消，没有忽略任何东西", "en": "Canceled; nothing was ignored"},
    "card_expired": {"zh": "已过期，没有忽略任何东西。要忽略请重新发起。",
                     "en": "Expired; nothing was ignored. Start again to ignore."},
    "notice_confirmed": {"zh": "{actor} 确认忽略 {n} 类漏洞共 {f} 条（{initiator} 发起），原因：{reason}，到期 {date}。"
                               "只影响 NotiOps，不改 AWS 里的状态。撤销：NotiOps 网页 → 管理 → 安全服务 → 忽略清单。",
                         "en": "{actor} confirmed ignoring {n} vulnerability ID(s), {f} finding(s) (requested by "
                               "{initiator}), reason: {reason}, until {date}. Nothing changes in AWS. "
                               "To undo: NotiOps web → Admin → Security services → Ignore list."},
    "canceled": {"zh": "已取消，没有忽略任何东西。", "en": "Canceled; nothing was ignored."},
    "expired": {"zh": "这张汇总卡已过期或已处理，请重新发起。", "en": "This request has expired or was already handled; "
                                                              "please start again."},
    "hint": {"zh": "要忽略 {no}，{how}：{at}忽略 {no} 原因：…（可加「60天」，默认 90 天，最长 180 天）。",
             "en": "To ignore {no}, {how}: {at}ignore {no} reason: … (add \"60 days\"; default 90, max 180)."},
    # 只给 Inspector 的条目：GuardDuty 的只能单条忽略，写了「同类」会被拒（gd_single）。
    "hint_same_kind": {"zh": "按漏洞编号整类忽略：{at}忽略 {no} 同类 原因：…",
                       "en": " To ignore its whole vulnerability ID: {at}ignore {no} same kind reason: …"},
    "not_target": {"zh": "这个群不在日报的投递目标里，只能追问（#编号 是什么），不能忽略。",
                   "en": "This chat is not a digest target; you can ask about items (#n what is) but not ignore."},
    "inactive_ignore": {"zh": "{refs} 在最近一次采集中已不再活跃，不用忽略。",
                        "en": "{refs} is no longer active in the latest collection; nothing to ignore."},
    "error": {"zh": "安全日报命令没有执行成功（{code}），请稍后再试。",
              "en": "The security digest command failed ({code}); please try again later."},
    "someone": {"zh": "有人", "en": "Someone"},
    "join": {"zh": "、", "en": ", "},
}


def tx(key: str, lc: str, **kw: Any) -> str:
    return TEXT[key]["en" if lc == "en" else "zh"].format(**kw)


# ── 结果 ────────────────────────────────────────────────────────────────


@dataclass
class Reply:
    kind: str
    """text（纯文本）/ markdown（Slack、钉钉）/ card（飞书卡片）"""
    text: str = ""
    card: dict | None = None


@dataclass
class ImResult:
    action: str
    """审计里的动作名：explain / ignore_finding / ignore_vuln_request / ignore_vuln_confirm /
    ignore_vuln_cancel / ignore_hint / refused / error。"""
    replies: list[Reply] = field(default_factory=list)
    notice: str = ""
    """群里的公示（纯文本，发到群的主时间线，不进话题）。空 = 不公示。"""
    card_update: dict | None = None
    """飞书：汇总卡处理完（确认 / 取消 / 已过期）之后，把那张卡改成的终态（没有按钮）。"""
    card_update_mid: str = ""
    """要改的那张汇总卡的 message_id：点的按钮在哪张卡上；文字「确认」「取消」时取发卡时记下的那个。"""
    audit_sk: str = ""
    """有公示时：那一行审计的 SK。平台层发完公示把结果（notice_status / message_id）补写进去。"""
    pending_token: str = ""
    """回的是一张待确认的汇总卡时：它的 token。平台层发出去之后把卡片的 message_id 记进待确认那一行，
    之后文字「确认」「取消」和过期时才找得到这张卡去改。"""


@dataclass
class _Ctx:
    platform: str
    chat_id: str
    user_id: str
    user_name: str
    thread_root: str
    now: datetime
    locale: str
    scope: str | frozenset[str]
    thread_ptr: dict[str, Any] | None
    latest_ptr: dict[str, Any] | None
    anchor_mid: str = ""
    """命令落在哪一条日报消息上（日报话题的话题根 / 被点的日报卡）。空 = 不在日报卡上。"""
    anchor_mmdd: str = ""
    """那条日报消息的日期（MMDD）。"""
    can_write: bool = True
    """这个群在**当前**投递目标里。False（只收过测试日报）= 只给追问，不给忽略 / 确认。"""
    clicked_mid: str = ""
    """点的是汇总卡上的按钮时：那张卡的 message_id（处理完就改这张）。"""

    @property
    def lc(self) -> str:
        return "en" if str(self.locale).lower().startswith("en") else "zh"

    @property
    def card(self) -> bool:
        return self.platform == "feishu"

    def x(self, s: Any, limit: int = 200) -> str:
        """finding 文本 → 这个平台能安全显示的一段：飞书卡片过 esc，其余（纯文本 / Slack / 钉钉）过 plain。"""
        return render.esc(s)[:limit] if self.card else render.plain(s, limit)

    def actor(self) -> dict[str, str]:
        return {"platform": self.platform, "user_id": self.user_id, "name": render.plain(self.user_name, 60)}

    @property
    def say(self) -> dict[str, str]:
        """怎么跟机器人说话（填 TEXT 里的 {how} / {How} / {at}）。

        所有平台都写「回复：@机器人 …」。飞书、Slack 默认只把 @ 机器人的群消息推给机器人，
        话题里不 @ 机器人收不到；钉钉本来就要 @。机器人在每个群里的显示名不一样，所以不写死名字。"""
        how, at = tx("how_at", self.lc), tx("at_bot", self.lc)
        return {"how": how, "How": how[:1].upper() + how[1:], "at": at}

    def text(self, key: str, **kw: Any) -> Reply:
        return Reply("text", tx(key, self.lc, **{**self.say, **kw}))


def _iso(now: datetime) -> str:
    return now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _mention(platform: str, who: Mapping[str, Any] | None, lc: str) -> str:
    """公示里点名的那个人：平台 @ 语法只用校验过形状的 ID 拼（不会变成 @所有人）；钉钉用昵称。"""
    who = who or {}
    uid, name = str(who.get("user_id") or ""), str(who.get("name") or "")
    if platform == "feishu" and _FEISHU_USER.match(uid):
        return f'<at user_id="{uid}"></at>'
    if platform == "slack" and _SLACK_USER.match(uid):
        return f"<@{uid}>"
    return render.plain(name, 40) or tx("someone", lc)


# ── 入口 ────────────────────────────────────────────────────────────────


def handle(store: Any, registry: Any, settings: Any, *, platform: str, chat_id: str, user_id: str,
           user_name: str = "", thread_root: str = "", text: str, locale: str = "zh",
           now: datetime | None = None) -> ImResult | None:
    """一条消息。None = 不是安全日报命令，或不在日报群里 → 调用方照常走对话链路。

    判断「是不是日报群」那一步读 DDB 失败时**抛给调用方**（由它放行到原链路）；判断之后的
    任何失败都在这里接住，回一句错误 —— 那时已经确定这是一条安全命令，不能再漏给对话链路。
    """
    cmd = commands.parse(text)
    if cmd is None:
        return None
    now = now or datetime.now(timezone.utc)
    ctx = _chat(store, settings, platform=platform, chat_id=chat_id, user_id=user_id, user_name=user_name,
                thread_root=thread_root, locale=locale, now=now)
    if ctx is None:
        return None
    try:
        return _dispatch(store, registry, settings, ctx, cmd)
    except Exception as e:  # noqa: BLE001
        logger.error("安全日报命令失败 kind=%s: %s", cmd.kind, type(e).__name__)
        return ImResult("error", [ctx.text("error", code=type(e).__name__)])


def handle_action(store: Any, registry: Any, settings: Any, *, platform: str, chat_id: str, user_id: str,
                  user_name: str = "", message_id: str = "", action: str, value: Mapping[str, Any] | None,
                  locale: str = "zh", now: datetime | None = None) -> ImResult | None:
    """飞书卡片按钮（`sec_*`）。`message_id` = 被点的那张卡（日报卡 → 它就是话题根）。"""
    if action not in ACTIONS:
        return None
    v = value if isinstance(value, Mapping) else {}
    now = now or datetime.now(timezone.utc)
    ctx = _chat(store, settings, platform=platform, chat_id=chat_id, user_id=user_id, user_name=user_name,
                thread_root=message_id, locale=locale, now=now)
    if ctx is None:
        return None
    try:
        if action in ("sec_explain", "sec_ignore_hint"):
            m = _NO.match(str(v.get("no") or ""))
            if not m:
                return ImResult("refused", [ctx.text("not_found", refs="#?")])
            ref = Ref(date=m.group(1), n=int(m.group(2)))
            # 按钮长在哪张日报卡上，编号就只认那张卡自己的（同一天发了两期，旧卡的按钮不会指到新一期）。
            ctx.anchor_mid, ctx.anchor_mmdd = message_id, ref.date
            if action == "sec_explain":
                return _explain(store, registry, settings, ctx, [ref])
            return _ignore_hint(store, registry, ctx, ref)
        token = str(v.get("token") or "")
        if not _TOKEN.match(token):
            return ImResult("refused", [ctx.text("expired")])
        ctx.clicked_mid = message_id
        if action == "sec_confirm":
            return _confirm(store, ctx, token=token)
        return _cancel(store, ctx, token=token)
    except Exception as e:  # noqa: BLE001
        logger.error("安全日报按钮失败 action=%s: %s", action, type(e).__name__)
        return ImResult("error", [ctx.text("error", code=type(e).__name__)])


# ── 这个群是不是日报群、范围是什么 ───────────────────────────────────────


def _chat(store: Any, settings: Any, *, platform: str, chat_id: str, user_id: str, user_name: str,
          thread_root: str, locale: str, now: datetime) -> _Ctx | None:
    if not platform or not chat_id:
        return None
    from security_digest.jobs import parse_target

    targets = []
    for raw in settings.digest_targets:
        tg, _ = parse_target(raw)
        if tg and tg.platform == platform and tg.chat_id == chat_id:
            targets.append(tg)
    thread_ptr = store.load_number_pointer(platform, chat_id, thread_root) if thread_root else None
    latest_ptr = store.load_number_pointer(platform, chat_id)
    if not targets and not thread_ptr and not latest_ptr:
        return None
    scope: str | frozenset[str]
    if targets:
        scope, loc = targets[0].scope, targets[0].locale
    else:
        # 不在当前投递目标里：只认 24 小时内的**测试日报**指针，而且只给追问。
        # 被移出目标的群（指针来自正式日报，或测试日报已超过 24 小时）不再有命令权 —— 不按旧范围放行。
        ptr = thread_ptr or latest_ptr or {}
        if not _recent_test_pointer(ptr, now):
            return None
        acc = ptr.get("accounts", "*")
        scope = "*" if acc == "*" else frozenset(str(a) for a in (acc or []))
        loc = str(ptr.get("locale") or locale)
    return _Ctx(platform=platform, chat_id=chat_id, user_id=user_id, user_name=user_name, thread_root=thread_root,
                now=now, locale=loc or locale or "zh", scope=scope, thread_ptr=thread_ptr, latest_ptr=latest_ptr,
                anchor_mid=thread_root if thread_ptr else "",
                anchor_mmdd=str((thread_ptr or {}).get("mmdd") or ""), can_write=bool(targets))


#: 只收过测试日报的群，多久之内还能追问。
TEST_POINTER_SECONDS = 24 * 3600


def _recent_test_pointer(ptr: Mapping[str, Any], now: datetime) -> bool:
    if not ptr or not ptr.get("test"):
        return False
    try:
        at = datetime.fromisoformat(str(ptr.get("saved_at") or "").replace("Z", "+00:00"))
    except ValueError:
        return False
    return 0 <= (now - at).total_seconds() <= TEST_POINTER_SECONDS


def _visible_keys(ctx: _Ctx, registry: Any, group_keys: Iterable[Any] | None) -> list[str]:
    out = []
    for k in group_keys or ():
        acct = str(k).split("#", 1)[0]
        if visible(acct, ctx.scope, onboarded=registry.onboarded, deploy_account=registry.deploy_account):
            out.append(str(k))
    return out


def _resolve(store: Any, ctx: _Ctx, ref: Ref) -> tuple[str, dict[str, Any] | None]:
    """`#1201-3` / `#3` → (显示用编号, 本群映射里的那一条)。

    - 落在某张日报卡上（日报话题里的回复、日报卡上的按钮），且没写日期或写的就是那张卡的日期：
      只读**那条消息自己的**编号行，读不到就是没有，不退回按天的那一行。同一天给同一个群发了
      两期时，按天的那一行已经是后一期的，退回去就会把旧卡上的 #1 解释成（或忽略成）新一期的 #1。
    - 其余（话题外、或在话题里写了别的日期）：按天的那一行；`#3` 补最近一期的日期。
    """
    if ctx.anchor_mid and ctx.anchor_mmdd and (not ref.date or ref.date == ctx.anchor_mmdd):
        no = f"{ctx.anchor_mmdd}-{ref.n}"
        entry = store.load_number(ctx.platform, ctx.chat_id, no, message_id=ctx.anchor_mid)
        return f"#{no}", entry if entry and entry.get("message_id") == ctx.anchor_mid else None
    mmdd = ref.date or str((ctx.latest_ptr or {}).get("mmdd") or "")
    if not mmdd:
        return ref.text, None
    no = f"{mmdd}-{ref.n}"
    return f"#{no}", store.load_number(ctx.platform, ctx.chat_id, no)


def _resolve_all(store: Any, registry: Any, ctx: _Ctx, refs: Iterable[Ref]
                 ) -> tuple[list[tuple[str, dict[str, Any], list[str]]], list[str]]:
    """→ ([(编号, 映射, 本群可见的组键)], [没找到的编号])。账号不在范围里与不存在同样算没找到。"""
    found, missing = [], []
    for ref in refs:
        no, entry = _resolve(store, ctx, ref)
        if any(no == f[0] for f in found):
            continue  # 「#3」和「#1202-3」是同一条：只算一次，不建两条规则
        keys_ = _visible_keys(ctx, registry, (entry or {}).get("group_keys"))
        if entry and keys_:
            found.append((no, entry, keys_))
        elif no not in missing:
            missing.append(no)
    return found, missing


def _latest_run(store: Any) -> tuple[str, dict[str, Any]]:
    latest = store.load_latest() or {}
    run_sk = str(latest.get("run_sk") or "")
    return str(latest.get("run_id") or ""), (store.load_run(run_sk) or {}) if run_sk else {}


def _groups(store: Any, run_id: str, keys_: Iterable[str]) -> list[mg.FindingGroup]:
    return [mg.group_from_item(g) for g in store.load_groups_by_keys(run_id, keys_)] if run_id else []


def _worst(levels: Iterable[str]) -> str:
    return min((lv for lv in levels if lv), key=lambda lv: LEVEL_RANK.get(lv, 99), default="")


def _audit_entry(ctx: _Ctx, action: str, **extra: Any) -> dict[str, Any]:
    return {"action": action, "platform": ctx.platform, "chat_id": ctx.chat_id,
            "user_id": ctx.user_id, "user_name": render.plain(ctx.user_name, 60), **extra}


def _audit(store: Any, ctx: _Ctx, action: str, **extra: Any) -> None:
    store.append_audit(_audit_entry(ctx, action, **extra), now=ctx.now)


def _refuse(store: Any, ctx: _Ctx, code: str, reply: Reply, **extra: Any) -> ImResult:
    try:
        _audit(store, ctx, "refused", code=code, **extra)
    except Exception as e:  # noqa: BLE001 —— 拒绝本身不改任何东西，审计写失败不挡回话
        logger.warning("安全日报审计写入失败（refused）: %s", type(e).__name__)
    return ImResult("refused", [reply])


def _dispatch(store: Any, registry: Any, settings: Any, ctx: _Ctx, cmd: Command) -> ImResult | None:
    if cmd.kind == "explain":
        return _explain(store, registry, settings, ctx, cmd.refs[:MAX_EXPLAIN])
    if cmd.kind == "confirm":
        return _confirm(store, ctx)
    if cmd.kind == "cancel":
        return _cancel(store, ctx)
    if not ctx.can_write:
        # 只收过测试日报的群：只给追问（「确认」「取消」在上面已交回原链路）
        return _refuse(store, ctx, "not_target", ctx.text("not_target"))
    if cmd.error == "reason_required":
        target = cmd.refs[0].text if cmd.refs else (cmd.vulns[0] if cmd.vulns else "#MMDD-n")
        if cmd.same_kind:
            target += " 同类" if ctx.lc == "zh" else " same kind"
        return _refuse(store, ctx, "reason_required", ctx.text("usage_reason", target=target))
    if cmd.error == "mixed_targets":
        return _refuse(store, ctx, "mixed_targets", ctx.text(
            "usage_mixed", no=cmd.refs[0].text if cmd.refs else "#MMDD-n",
            vuln=cmd.vulns[0] if cmd.vulns else "CVE-2026-1234"))
    if cmd.vulns or cmd.same_kind:
        return _ignore_vulns(store, registry, ctx, cmd)
    return _ignore_refs(store, registry, ctx, cmd)


# ── [忽略] 按钮 ─────────────────────────────────────────────────────────


def _ignore_hint(store: Any, registry: Any, ctx: _Ctx, ref: Ref) -> ImResult:
    """[忽略] 不直接忽略（原因必填，卡片上没有输入框），只回一句该怎么写。

    「同类」（按漏洞编号整类忽略）只给 Inspector 的条目：GuardDuty 的只能单条忽略。
    编号对不上本群的映射时只给单条的写法 —— 真去忽略时会回「没找到」。"""
    found, _ = _resolve_all(store, registry, ctx, [ref])
    no = found[0][0] if found else ref.text
    text = tx("hint", ctx.lc, no=no, **ctx.say)
    if found and found[0][1].get("service") == "inspector":
        text += tx("hint_same_kind", ctx.lc, no=no, **ctx.say)
    return ImResult("ignore_hint", [Reply("text", text)])


# ── 是什么 ──────────────────────────────────────────────────────────────


def _date(v: str) -> str:
    return str(v or "")[:10] or "-"


def _explain_block(ctx: _Ctx, settings: Any, registry: Any, names: Mapping[str, str], no: str,
                   entry: Mapping[str, Any], groups: list[mg.FindingGroup], rules: list[ignore.IgnoreRule]) -> list[str]:
    lc, x = ctx.lc, ctx.x
    headline = str(entry.get("headline") or "")
    if not groups:
        return [f"**{no} · {x(headline)}**", tx("inactive", lc)]
    g0 = sorted(groups, key=mg.sort_key)[0]
    service = "Inspector" if g0.service == "inspector" else "GuardDuty"
    worst = _worst(g.level for g in groups)
    level = render.LEVEL[worst][lc] if worst in render.LEVEL else x(worst, 20)
    head = f"**{no} · {x(headline or g0.vulnerability_id or g0.type)}**"
    if g0.package_name:
        head += f"（{x(g0.package_name)}）" if lc == "zh" else f" ({x(g0.package_name)})"
    accts = []
    for acct in sorted({g.account_id for g in groups}):
        label = (names.get(acct) or acct) if settings.show_account_names else acct
        accts.append(x(label, 60) + ("" if registry.is_onboarded(acct) else render.t("not_onboarded", ctx.locale)))
    regions = sorted({r for g in groups for r in g.regions})
    lines = [head, " · ".join(p for p in (level, service, tx("join", lc).join(accts),
                                            x(", ".join(regions[:6]) + (" …" if len(regions) > 6 else ""))) if p)]
    facts: list[str] = []
    if any(g.is_attack_sequence for g in groups):
        facts.append(tx("attack_seq", lc))
        sig = max(g.signal_count for g in groups)
        if sig:
            facts.append(tx("signals", lc, n=sig))
    else:
        facts.append(tx("resources", lc, n=sum(g.resource_count for g in groups),
                        f=sum(g.finding_count for g in groups)))
    if g0.service == "inspector":
        exp = {g.exploit_available for g in groups}
        if "YES" in exp:
            facts.append(tx("exploit_yes", lc))
        elif "NO" in exp:
            facts.append(tx("exploit_no", lc))
        fixed = next((g.fixed_in for g in groups if g.fixed_in), "")
        fix = {g.fix_available for g in groups}
        if fixed:
            facts.append(tx("fixed_in", lc, v=x(fixed, 60)))
        elif "YES" in fix or "PARTIAL" in fix:
            facts.append(tx("fix_yes", lc))
        elif "NO" in fix:
            facts.append(tx("fix_no", lc))
        reach = mg._worst_reach(g.public_reachable for g in groups)
        facts.append(tx("public", lc, v=render.REACH.get(reach, render.REACH["unknown"])[lc]))
        run = mg._worst_reach(g.runtime_reachable for g in groups)
        if run != "unknown":
            facts.append(tx("runtime", lc, v=render.REACH[run][lc]))
        epss = max((g.epss for g in groups if g.epss is not None), default=None)
        if epss is not None:
            facts.append(tx("epss", lc, v=f"{epss * 100:.1f}%"))
    lines.append(" · ".join(facts))
    # GuardDuty 标题可能带 IP / 实例号 / IAM 主体名：隐私开关关着时不写（类型已在第一行）。
    # Inspector 的默认标题「编号 - 包名」与第一行重复，也不写。
    dup = {headline, g0.vulnerability_id, f"{g0.vulnerability_id} - {g0.package_name}"}
    if g0.title and g0.title not in dup and (g0.service == "inspector" or settings.show_ips_arns):
        lines.append(x(g0.title))
    lines.append(tx("seen", lc, first=x(_date(min((g.created_at for g in groups if g.created_at), default="")), 20),
                    last=x(_date(max((g.last_seen_at or g.updated_at for g in groups), default="")), 20)))
    applied = ignore.apply(groups, rules, ctx.now)
    if applied.ignored:
        r = applied.ignored[0][1]
        lines.append(tx("st_ignored", lc, reason=x(r.reason, 120), date=_date(r.expires_at)))
    elif applied.reopened:
        why = applied.reopened[0][2]
        lines.append(tx("st_reopened", lc, why=tx(f"why_{why}", lc)))
    else:
        lines.append(tx("st_none", lc))
    if settings.show_ips_arns:
        res = [r.name or r.id for g in groups for r in g.resources][:5]
        if res:
            lines.append(tx("res_list", lc, v=x(", ".join(res), 300)))
        ips = list(dict.fromkeys(ip for g in groups for ip in g.ips))[:5]
        if ips:
            lines.append(tx("ips", lc, v=x(", ".join(ips))))
    return lines


def _explain(store: Any, registry: Any, settings: Any, ctx: _Ctx, refs: list[Ref]) -> ImResult:
    found, missing = _resolve_all(store, registry, ctx, refs)
    if not found:
        return _refuse(store, ctx, "not_found", ctx.text("not_found", refs=tx("join", ctx.lc).join(missing)),
                       refs=missing)
    run_id, run = _latest_run(store)
    names = {**{str(k): str(v) for k, v in (run.get("account_names") or {}).items()},
             **{a: n for a, n in registry.onboarded.items() if n}}
    rules = store.load_ignore_rules()
    blocks = [_explain_block(ctx, settings, registry, names, no, entry, _groups(store, run_id, keys_), rules)
              for no, entry, keys_ in found]
    if missing:
        blocks.append([tx("not_found", ctx.lc, refs=tx("join", ctx.lc).join(missing))])
    _audit(store, ctx, "explain", refs=[no for no, _, _ in found], run_id=run_id)
    if ctx.card:
        els: list[dict] = []
        for i, b in enumerate(blocks):
            if i:
                els.append({"tag": "hr"})
            els.append({"tag": "markdown", "content": "\n".join(b)})
        card = {"schema": "2.0", "config": {"width_mode": "fill"},
                "header": {"title": {"tag": "plain_text", "content": tx("explain_title", ctx.lc)}, "template": "blue"},
                "body": {"elements": els}}
        return ImResult("explain", [Reply("card", "\n\n".join("\n".join(b) for b in blocks), card=card)])
    return ImResult("explain", [Reply("markdown", "\n\n".join("\n".join(b) for b in blocks))])


# ── 单条忽略 ────────────────────────────────────────────────────────────


def _new_rule_id() -> str:
    return uuid.uuid4().hex[:12]


def _ignore_refs(store: Any, registry: Any, ctx: _Ctx, cmd: Command) -> ImResult:
    if len(cmd.refs) > MAX_IGNORE_REFS:
        return _refuse(store, ctx, "too_many", ctx.text("too_many_refs", n=MAX_IGNORE_REFS))
    found, missing = _resolve_all(store, registry, ctx, cmd.refs)
    if missing or not found:
        return _refuse(store, ctx, "not_found", ctx.text("not_found", refs=tx("join", ctx.lc).join(missing)),
                       refs=missing)
    run_id, _ = _latest_run(store)
    reason = render.plain(cmd.reason, commands.MAX_REASON)
    expires = ignore.expiry(ctx.now, cmd.days)
    made: list[ignore.IgnoreRule] = []
    gone: list[str] = []
    findings = 0
    for no, entry, keys_ in found:
        # 只对最近一次快照里还在的组建规则：一组都读不到（已修复 / 已归档 / 该区域本轮读失败）就不建 ——
        # 空基线的规则级别和资源两项检查都会被跳过，等于永久盖住。
        groups = _groups(store, run_id, keys_)
        if not groups:
            gone.append(no)
            continue
        findings += sum(g.finding_count for g in groups)
        made.append(ignore.IgnoreRule(
            rule_id=_new_rule_id(), kind="finding", group_keys=tuple(sorted(g.key for g in groups)),
            vulnerability_id=next((g.vulnerability_id for g in groups if g.vulnerability_id), ""),
            accounts=tuple(sorted({g.account_id for g in groups})),
            level_at=_worst(g.level for g in groups),
            resources_at=tuple(sorted({r.id for g in groups for r in g.resources if r.id})),
            reason=reason, created_at=_iso(ctx.now), expires_at=expires, created_by=ctx.actor(),
            ref=no, headline=render.plain(entry.get("headline"), 120), **ignore.baseline(groups)))
    if not made:
        return _refuse(store, ctx, "inactive", ctx.text("inactive_ignore", refs=tx("join", ctx.lc).join(gone)),
                       refs=gone)
    # 规则 + 审计同一个事务：审计写不进去，规则也不生效。公示结果由平台层补写进这一行。
    audit_sk = store.commit_ignore(made, _audit_entry(
        ctx, "ignore_finding", refs=[r.ref for r in made], rule_ids=[r.rule_id for r in made],
        reason=reason, expires_at=expires, days=cmd.days, findings=findings, inactive=gone,
        notice_status="pending"), now=ctx.now)
    items = tx("join", ctx.lc).join(tx("notice_item", ctx.lc, no=r.ref, what=render.plain(r.headline, 80))
                                    for r in made)
    notice = tx("notice_ignored", ctx.lc, actor=_mention(ctx.platform, ctx.actor(), ctx.lc), items=items,
                f=findings, reason=reason, date=_date(expires))
    replies = [ctx.text("inactive_ignore", refs=tx("join", ctx.lc).join(gone))] if gone else []
    return ImResult("ignore_finding", replies, notice=notice, audit_sk=str(audit_sk or ""))


# ── 按漏洞编号忽略：汇总卡 → 确认 ─────────────────────────────────────────


def _vuln_of(entry: Mapping[str, Any], groups: list[mg.FindingGroup]) -> str:
    v = next((g.vulnerability_id for g in groups if g.vulnerability_id), "")
    if v:
        return commands.norm_vuln(v)
    key = str(entry.get("key") or "")
    return commands.norm_vuln(key[len("insp#vuln#"):]) if key.startswith("insp#vuln#") else ""


def _scope_accounts(ctx: _Ctx, registry: Any) -> str | list[str]:
    """按漏洞编号忽略的作用范围 = 这个群**实际能看到**的账号（与 visibility.visible 同口径）：
    `"*"` 原样；指定列表 = 列表里已接入的 + 部署账号（部署账号恒可见）。"""
    if ctx.scope == "*":
        return "*"
    accts = {a for a in ctx.scope if registry.is_onboarded(a)}
    if registry.deploy_account:
        accts.add(registry.deploy_account)
    return sorted(accts)


def _ignore_vulns(store: Any, registry: Any, ctx: _Ctx, cmd: Command) -> ImResult:
    vulns: set[str] = {commands.norm_vuln(v) for v in cmd.vulns}
    run_id, _ = _latest_run(store)
    refs_used: list[str] = []
    if cmd.refs:
        if len(cmd.refs) > MAX_VULNS:
            return _refuse(store, ctx, "too_many", ctx.text("too_many", n=MAX_VULNS))
        found, missing = _resolve_all(store, registry, ctx, cmd.refs)
        if missing or not found:
            return _refuse(store, ctx, "not_found", ctx.text("not_found", refs=tx("join", ctx.lc).join(missing)),
                           refs=missing)
        for no, entry, keys_ in found:
            vid = "" if entry.get("service") == "guardduty" else _vuln_of(entry, _groups(store, run_id, keys_))
            if not vid:
                return _refuse(store, ctx, "guardduty_single_only", ctx.text("gd_single", no=no), refs=[no])
            vulns.add(vid)
            refs_used.append(no)
    if len(vulns) > MAX_VULNS:
        return _refuse(store, ctx, "too_many", ctx.text("too_many", n=MAX_VULNS))
    mine = []
    if run_id:
        for it in store.load_groups(run_id):
            g = mg.group_from_item(it)
            if visible(g.account_id, ctx.scope, onboarded=registry.onboarded, deploy_account=registry.deploy_account):
                mine.append(g)
    pv = ignore.preview_vuln(mine, vulns)
    def _pv(v: str) -> dict[str, Any]:
        if v not in pv:
            return {"findings": 0, "accounts": 0, "regions": 0, "level": "", "package": "", "resources": [],
                    **_baseline_rec(ignore.baseline([]))}
        p = pv[v]
        return {"findings": int(p["findings"]), "accounts": len(p["accounts"]), "regions": len(p["regions"]),
                "level": str(p["level"] or ""), "package": render.plain(p["package"], 60),
                "resources": sorted(p["resources"])[:50], **_baseline_rec(ignore.baseline(p["groups"]))}

    preview = {v: _pv(v) for v in sorted(vulns)}
    reason = render.plain(cmd.reason, commands.MAX_REASON)
    token = uuid.uuid4().hex[:16]
    rec = store.put_pending(ctx.platform, ctx.chat_id, token, {
        "vulns": sorted(vulns), "reason": reason, "days": int(cmd.days), "accounts": _scope_accounts(ctx, registry),
        "preview": preview, "created_by": ctx.actor(), "refs": refs_used, "locale": ctx.lc,
        "expiry_preview": ignore.expiry(ctx.now, cmd.days),
    }, now=ctx.now)
    _audit(store, ctx, "ignore_vuln_request", vulns=sorted(vulns), refs=refs_used, token=token, reason=reason,
           days=cmd.days, findings=sum(p["findings"] for p in preview.values()))
    return ImResult("ignore_vuln_request", [_vuln_reply(ctx, rec)], pending_token=token if ctx.card else "")


def _vuln_lines(ctx: _Ctx, rec: Mapping[str, Any]) -> list[str]:
    lc = ctx.lc
    preview = rec.get("preview") or {}
    lines = []
    for v in rec.get("vulns") or []:
        p = preview.get(v) or {}
        if not int(p.get("findings") or 0):
            lines.append(tx("vuln_none", lc, vuln=ctx.x(v, 80)))
            continue
        pkg = p.get("package") or ""
        pkg_s = (f"（{ctx.x(pkg, 60)}）" if lc == "zh" else f" ({ctx.x(pkg, 60)})") if pkg else ""
        level = render.LEVEL.get(str(p.get("level") or ""), {"zh": "-", "en": "-"})[lc]
        lines.append(tx("vuln_line", lc, vuln=ctx.x(v, 80), pkg=pkg_s, level=level, f=p.get("findings", 0),
                        a=p.get("accounts", 0), r=p.get("regions", 0)))
    total = sum(int((preview.get(v) or {}).get("findings") or 0) for v in rec.get("vulns") or [])
    lines.append(tx("vuln_total", lc, f=total, date=_date(str(rec.get("expiry_preview") or "")),
                    reason=ctx.x(rec.get("reason"), 200)))
    return lines


def _scope_note(ctx: _Ctx, rec: Mapping[str, Any]) -> str:
    """「严重级别上升会照常报」只在还能升的时候写：确认时已经是「严重」就升不了；目前 0 条的编号
    规则里没有级别基线（`level_at` 为空），也不按级别重新报（`ignore.covers`）。"""
    preview = rec.get("preview") or {}
    top = LEVEL_RANK["CRITICAL"]
    up = any(LEVEL_RANK.get(str((preview.get(v) or {}).get("level") or ""), top) > top for v in rec.get("vulns") or [])
    return tx("vuln_scope", ctx.lc, up=tx("vuln_scope_up", ctx.lc) if up else "")


_FINAL_TEXT = {"confirmed": "card_confirmed", "canceled": "card_canceled", "expired": "card_expired"}


def _vuln_card(ctx: _Ctx, rec: Mapping[str, Any], *, state: str = "") -> dict:
    """汇总卡。`state`（confirmed / canceled / expired）= 处理完的终态：灰色、没有按钮。"""
    lc, token = ctx.lc, str(rec.get("token") or "")
    els: list[dict] = [{"tag": "markdown", "content": "\n".join(_vuln_lines(ctx, rec))},
                       {"tag": "markdown", "content": f"<font color='grey'>{_scope_note(ctx, rec)}</font>",
                        "text_size": "notation"}]
    if state:
        els.append({"tag": "markdown", "content": tx(_FINAL_TEXT.get(state, "card_expired"), lc)})
    else:
        def btn(label: str, action: str, kind: str) -> dict:
            return {"tag": "column", "width": "auto", "elements": [{
                "tag": "button", "text": {"tag": "plain_text", "content": tx(label, lc)}, "type": kind,
                "behaviors": [{"type": "callback", "value": {"action": action, "token": token}}]}]}

        els.append({"tag": "column_set", "flex_mode": "none", "horizontal_spacing": "small",
                    "columns": [btn("btn_confirm", "sec_confirm", "danger"), btn("btn_cancel", "sec_cancel", "default")]})
        els.append({"tag": "markdown", "content": f"<font color='grey'>{tx('vuln_hint_card', lc, **ctx.say)}</font>",
                    "text_size": "notation"})
    return {"schema": "2.0", "config": {"width_mode": "fill", "update_multi": True},
            "header": {"title": {"tag": "plain_text", "content": tx("vuln_title", lc, n=len(rec.get("vulns") or []))},
                       "template": "grey" if state else "orange"},
            "body": {"elements": els}}


def _vuln_reply(ctx: _Ctx, rec: Mapping[str, Any]) -> Reply:
    if ctx.card:
        return Reply("card", "\n".join(_vuln_lines(ctx, rec)), card=_vuln_card(ctx, rec))
    lines = [f"**{tx('vuln_title', ctx.lc, n=len(rec.get('vulns') or []))}**", *_vuln_lines(ctx, rec),
             _scope_note(ctx, rec), tx("vuln_hint_text", ctx.lc, **ctx.say)]
    return Reply("markdown", "\n".join(lines))


def _final_card(ctx: _Ctx, rec: Mapping[str, Any] | None, state: str) -> dict[str, Any]:
    """汇总卡处理完之后改成终态（没有按钮）要的两个 ImResult 字段。点的按钮在哪张卡上就改哪张；
    文字「确认」「取消」改发卡时记下的那张（`card_message_id`）。不是飞书、或找不到卡 → {}（不改）。"""
    mid = ctx.clicked_mid or str((rec or {}).get("card_message_id") or "")
    if not ctx.card or not rec or not mid:
        return {}
    if state == "expired" and not ctx.clicked_mid and rec.get("card_state") == "expired":
        return {}  # 定时 tick 已经改过了
    return {"card_update": _vuln_card(ctx, rec, state=state), "card_update_mid": mid}


def _expired(store: Any, ctx: _Ctx, token: str, rec: Mapping[str, Any] | None = None) -> ImResult:
    """回「已过期或已处理」，顺手把还挂着按钮的那张汇总卡改成它真正的终态。

    过了 10 分钟、还没人处理的那一行在这里关成 expired（之后再说「确认」就交回原链路）；
    还在有效期里的（事务因为别的原因没成）不动。"""
    res = _refuse(store, ctx, "expired", ctx.text("expired"), token=token)
    if rec is None and token and ctx.card:
        rec = store.get_pending(ctx.platform, ctx.chat_id, token)
    if not rec:
        return res
    status = str(rec.get("status") or "")
    if status == "pending":
        if int(rec.get("expires_at") or 0) > int(ctx.now.timestamp()):
            return res
        rec = store.close_pending(ctx.platform, ctx.chat_id, token, "expired", ctx.now, require_live=False) or rec
    for k, v in _final_card(ctx, rec, status if status in ("confirmed", "canceled") else "expired").items():
        setattr(res, k, v)
    return res


def _open_pending(store: Any, ctx: _Ctx, token: str, status: str) -> tuple[dict[str, Any] | None, ImResult | None]:
    """→ (关成功的那一行, None) / (None, 拒绝) / (None, None = 本群没有待确认，交回原链路)。"""
    if token:
        rec = store.close_pending(ctx.platform, ctx.chat_id, token, status, ctx.now)
        if rec is None:
            return None, _expired(store, ctx, token)
        return rec, None
    cur = store.latest_pending(ctx.platform, ctx.chat_id, ctx.now, grace_seconds=EXPIRED_GRACE_SECONDS)
    if cur is None:
        return None, None
    tok = str(cur.get("token") or "")
    if int(cur.get("expires_at") or 0) <= int(ctx.now.timestamp()):
        return None, _expired(store, ctx, tok, cur)
    rec = store.close_pending(ctx.platform, ctx.chat_id, tok, status, ctx.now)
    if rec is None:
        return None, _expired(store, ctx, tok)
    return rec, None


def _baseline_rec(b: Mapping[str, Any]) -> dict[str, Any]:
    """ignore.baseline → 待确认行里存的形状（确认时原样带进规则）。"""
    return {"counts_at": dict(b["counts_at"]), "finding_keys_at": list(b["finding_keys_at"]), "basis": b["basis"]}


def _peek_pending(store: Any, ctx: _Ctx, token: str) -> tuple[dict[str, Any] | None, ImResult | None]:
    """确认用：找到还能确认的那一张汇总卡，**先不关** —— 关它和写规则、审计放在同一个事务里。
    → (那一行, None) / (None, 拒绝) / (None, None = 本群没有待确认，交回原链路)。"""
    now_ts = int(ctx.now.timestamp())
    if token:
        rec = store.get_pending(ctx.platform, ctx.chat_id, token)
        if not rec or rec.get("status") != "pending" or int(rec.get("expires_at") or 0) <= now_ts:
            return None, _expired(store, ctx, token, rec or {})
        return rec, None
    cur = store.latest_pending(ctx.platform, ctx.chat_id, ctx.now, grace_seconds=EXPIRED_GRACE_SECONDS)
    if cur is None:
        return None, None
    tok = str(cur.get("token") or "")
    if int(cur.get("expires_at") or 0) <= now_ts:
        return None, _expired(store, ctx, tok, cur)
    return cur, None


def _confirm(store: Any, ctx: _Ctx, *, token: str = "") -> ImResult | None:
    if not ctx.can_write:
        return _refuse(store, ctx, "not_target", ctx.text("not_target")) if token else None
    rec, out = _peek_pending(store, ctx, token)
    if rec is None:
        return out
    days = int(rec.get("days") or ignore.DEFAULT_DAYS)
    expires = ignore.expiry(ctx.now, days)
    acc = rec.get("accounts", "*")
    accounts: str | tuple[str, ...] = "*" if acc == "*" else tuple(sorted(str(a) for a in acc or []))
    preview = rec.get("preview") or {}
    created_by = {k: str((rec.get("created_by") or {}).get(k) or "") for k in ("platform", "user_id", "name")}
    refs = ", ".join(rec.get("refs") or [])
    def _base(p: Mapping[str, Any]) -> dict[str, Any]:
        # 旧版待确认行没有基线字段：按「确认时一条都没有」处理（之后出现的都算新命中）
        return {"counts_at": {str(k): int(n or 0) for k, n in dict(p.get("counts_at") or {}).items()},
                "finding_keys_at": tuple(str(k) for k in p.get("finding_keys_at") or ()),
                "basis": str(p.get("basis") or ignore.BASIS_KEYS)}

    made = [ignore.IgnoreRule(
        rule_id=_new_rule_id(), kind="vuln", vulnerability_id=str(v), accounts=accounts,
        level_at=str((preview.get(v) or {}).get("level") or ""),
        resources_at=tuple(str(r) for r in (preview.get(v) or {}).get("resources") or ()),
        reason=str(rec.get("reason") or ""), created_at=_iso(ctx.now), expires_at=expires,
        created_by=created_by, confirmed_by=ctx.actor(), ref=refs, headline=str(v), **_base(preview.get(v) or {}))
        for v in rec.get("vulns") or []]
    total = sum(int((preview.get(v) or {}).get("findings") or 0) for v in rec.get("vulns") or [])
    tok = str(rec.get("token") or "")
    # 关掉待确认 + 全部规则 + 审计：同一个事务。别人先点了 / 刚好过期 → 什么都没写，回「已过期」。
    audit_sk = store.commit_ignore(made, _audit_entry(
        ctx, "ignore_vuln_confirm", vulns=list(rec.get("vulns") or []), token=tok,
        rule_ids=[r.rule_id for r in made], reason=str(rec.get("reason") or ""), expires_at=expires,
        initiator=created_by, findings=total, notice_status="pending"),
        pending=(ctx.platform, ctx.chat_id, tok), now=ctx.now)
    if audit_sk is None:
        return _expired(store, ctx, tok)
    notice = tx("notice_confirmed", ctx.lc, actor=_mention(ctx.platform, ctx.actor(), ctx.lc), n=len(made), f=total,
                initiator=_mention(ctx.platform, created_by, ctx.lc), reason=render.plain(rec.get("reason"), 200),
                date=_date(expires))
    return ImResult("ignore_vuln_confirm", notice=notice, audit_sk=str(audit_sk),
                    **_final_card(ctx, rec, "confirmed"))


def _cancel(store: Any, ctx: _Ctx, *, token: str = "") -> ImResult | None:
    if not ctx.can_write:
        return _refuse(store, ctx, "not_target", ctx.text("not_target")) if token else None
    rec, out = _open_pending(store, ctx, token, "canceled")
    if rec is None:
        return out
    _audit(store, ctx, "ignore_vuln_cancel", vulns=list(rec.get("vulns") or []), token=str(rec.get("token") or ""))
    return ImResult("ignore_vuln_cancel", [ctx.text("canceled")], **_final_card(ctx, rec, "canceled"))


# ── 定时 tick 顺带：过期没人处理的汇总卡 ─────────────────────────────────


def expire_cards(store: Any, update: Any, *, now: datetime | None = None, limit: int = 20) -> int:
    """过期了还没人处理的飞书汇总卡改成「已过期」、去掉按钮（不然一直点得动）。→ 改成功了几张。

    只改发卡时记了 message_id 的。待确认那一行**不关**，只记 `card_state`（条件写，两次 tick 只改一次）：
    过期 30 分钟内文字「确认」还要回一句「已过期」（`_peek_pending`），关了就交回原链路了。
    `update(message_id, card) -> bool` 由调用方给（日报 Lambda 用 `feishu_sender.update_card`）。"""
    now = now or datetime.now(timezone.utc)
    done = 0
    for rec in store.stale_pending_cards(now)[:limit]:
        if rec.get("platform") != "feishu":
            continue
        chat, tok = str(rec.get("chat_id") or ""), str(rec.get("token") or "")
        if not store.mark_pending_card("feishu", chat, tok, "expired", now=now):
            continue
        ctx = _Ctx(platform="feishu", chat_id=chat, user_id="", user_name="", thread_root="", now=now,
                   locale=str(rec.get("locale") or "zh"), scope="*", thread_ptr=None, latest_ptr=None)
        try:
            ok = bool(update(str(rec.get("card_message_id") or ""), _vuln_card(ctx, rec, state="expired")))
        except Exception as e:  # noqa: BLE001 —— 一张改不了不影响别的
            logger.warning("过期汇总卡改不了: %s", type(e).__name__)
            ok = False
        done += ok
    return done
