"""IM 里的安全日报命令：**只用确定性解析**，不走 LLM 意图路由。

为什么不走模型：转发来的消息、finding 原文本身都可能写着「忽略 #3」，交给意图识别的话，
一条带这几个字的转发就能触发忽略（提示词注入）。所以这里只认固定写法，
认不出来就返回 None，消息照常交给原来的对话链路。

```
@NotiOps #1201-3 是什么          → explain   refs=[#1201-3]
@NotiOps 详情 #3                  → explain   refs=[#3]（简写，按话题 / 最近一期补日期）
@NotiOps 忽略 #1201-3 原因：xxx   → ignore    kind=finding
@NotiOps 忽略 #1201-1 同类 原因…  → ignore    kind=vuln（按那一条的漏洞编号）
@NotiOps 忽略 CVE-2026-1 GHSA-x 原因… 60天 → ignore kind=vuln，days=60
@NotiOps 确认 / 取消              → confirm / cancel（按 CVE 忽略的二次确认）
```

原因必填：没写原因的忽略返回 `ignore` + `error="reason_required"`，由调用方回一句怎么写。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

# 飞书 <at user_id="…">名字</at>、Slack <@U123>、钉钉 @名字 —— 都先去掉。
_MENTION = re.compile(r"<at[^>]*>.*?</at>|<@[A-Z0-9]+>|^\s*@\S+\s*")
_REF = re.compile(r"#\s?(?:(\d{4})-)?(\d{1,3})(?!\d)")
_VULN = re.compile(r"\b(CVE-\d{4}-\d{4,7}|GHSA(?:-[0-9a-z]{4}){3})\b", re.I)
_DAYS = re.compile(r"(?<![\d.])(\d{1,4})\s*(?:天|days?|d)(?![A-Za-z])", re.I)
# 原因必须带冒号：「原因是什么」「原因不明」这种问句 / 陈述不能当成原因
_REASON = re.compile(r"(?:原因|理由|reason)\s*[:：]\s*(.+)$", re.I | re.S)
# 忽略动词必须在句首（去掉 @ 之后）：「不要忽略 #3」「为什么 #3 被忽略了」都不算命令；mute 按整词，mutex 不算
_IGNORE_HEAD = re.compile(r"^(?:忽略|ignore\b|mute\b)", re.I)
# 结尾标点不影响「确认」「取消」：「确认！」「取消。」也认
_TAIL_PUNCT = " \t!！.。~～…"

_EXPLAIN_WORDS = ("是什么", "什么情况", "详情", "解释", "说说", "what is", "explain", "details", "detail")
_SAME_KIND = ("同类", "同一类", "这一类", "全部同类", "all of this", "same vuln", "same kind")
_CONFIRM = ("确认忽略", "确认", "confirm")
_CANCEL = ("取消", "cancel")

MAX_REASON = 200
DEFAULT_DAYS = 90
MAX_DAYS = 180


@dataclass(frozen=True)
class Ref:
    date: str
    """`1201`，简写 `#3` 时为空，由调用方按话题补。"""
    n: int

    @property
    def text(self) -> str:
        return f"#{self.date}-{self.n}" if self.date else f"#{self.n}"


@dataclass
class Command:
    kind: str
    """explain / ignore / confirm / cancel"""
    refs: list[Ref] = field(default_factory=list)
    vulns: list[str] = field(default_factory=list)
    same_kind: bool = False
    reason: str = ""
    days: int = DEFAULT_DAYS
    error: str = ""


def _strip(text: str) -> str:
    t = _MENTION.sub(" ", str(text or ""))
    return re.sub(r"\s+", " ", t).strip()


def norm_vuln(v: str) -> str:
    """CVE 转大写；GHSA 保持「GHSA-」+ 小写正文，和 AWS / 日报里的写法一致。匹配一律不分大小写。"""
    v = str(v or "").strip()
    if v[:5].upper() == "GHSA-":
        return "GHSA-" + v[5:].lower()
    return v.upper()


def _refs(text: str) -> list[Ref]:
    """按出现顺序取编号，同一编号写两次只算一次。"""
    return list(dict.fromkeys(
        Ref(date=m.group(1) or "", n=int(m.group(2))) for m in _REF.finditer(text) if int(m.group(2)) > 0))


def parse(text: str) -> Command | None:
    t = _strip(text)
    if not t or len(t) > 600:
        return None
    low = t.lower()
    refs = _refs(t)

    # 整句（去掉结尾标点）等于确认词才算确认，「确认 这个我来处理」不算（同 dingtalk/case_text 的口径）
    bare = low.rstrip(_TAIL_PUNCT)
    if bare in _CONFIRM:
        return Command(kind="confirm")
    if bare in _CANCEL:
        return Command(kind="cancel")

    if _IGNORE_HEAD.match(t):
        # 问句不认：「忽略 #3 了吗？」
        if t.rstrip().endswith(("?", "？")):
            return None
        # 忽略的目标（编号、漏洞编号、「同类」）只从第一个「原因：」前面取。原因里提到的不算：
        # 「忽略 #1202-2 原因：误报，真正要处理的是 #1202-1」只忽略 #1202-2
        m = _REASON.search(t)
        head = t[:m.start()] if m else t
        reason = m.group(1).strip() if m else ""
        refs = _refs(head)
        vulns = sorted({norm_vuln(v.group(1)) for v in _VULN.finditer(head)})
        if not refs and not vulns:
            return None
        # 原因里的天数不算原因的一部分（「原因：补丁排期 60天」→ 原因「补丁排期」，60 天）
        days = DEFAULT_DAYS
        dm = _DAYS.search(reason) or _DAYS.search(head)
        if dm:
            days = max(1, min(int(dm.group(1)), MAX_DAYS))
            reason = _DAYS.sub("", reason).strip(" ,，。.;；")
        reason = reason[:MAX_REASON]
        same = any(w in head.lower() for w in _SAME_KIND)
        cmd = Command(kind="ignore", refs=refs, vulns=vulns, same_kind=same, reason=reason, days=days)
        if not reason:
            cmd.error = "reason_required"
        elif refs and vulns:
            cmd.error = "mixed_targets"
        return cmd

    if refs and (any(w in low for w in _EXPLAIN_WORDS) or re.fullmatch(r"#\s?(?:\d{4}-)?\d{1,3}\s*[?？]?", t)):
        return Command(kind="explain", refs=refs[:3])
    return None
