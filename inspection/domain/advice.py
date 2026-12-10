"""从判读正文里取「AI 建议」那一句（2026-11，高负载页与 IM 推送改版）。

```
summary: 引擎 CPU 已达 92%（阈值 80%），瓶颈是突发额度耗尽。   ← 可续行
recommended_action:
- action: 换到非突发规格（cache.m7g.large 一档）              ← 只取第一条
  downtime: yes
```

## 为什么要这一步

看板表格与 IM 推送原来都只写 verdict 的译名（「确有劣化 / 预期行为」）。
客户原话：「你凭什么帮客户定义高位、预期行为，还是劣化？」—— AI 真正有用的是
**原因**和**建议**，分类词把两者压成了一个词。

## 与 BFF 的关系

`bff/web-chat/inspection.mjs::adviceOf` 是同一份算法（看板表格用），两边由
`tests/fixtures/judgment_advice_cases.json` 钉住同输入同输出。改一边不改另一边的表现是
同一条发现在看板上与群里写着两句不同的建议。

⚠️ 纯函数，零 IO（domain 层约定）。
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Mapping

ADVICE_MAX_CHARS = 120
"""一句的上限。与 BFF `ADVICE_MAX_CHARS` 一致。"""

_TOP = re.compile(r"^([a-z_]+):\s*(.*)$")
_ITEM = re.compile(r"^\s*-\s+(.*)$")
_SUB = re.compile(r"^\s+([a-z_]+):\s*(.*)$")
_HEADER = re.compile(r"^#{1,6}\s")
_CJK = re.compile(r"[\u3000-\u9fff\uff00-\uffef]")
_DOWNTIME = frozenset({"yes", "no", "unknown"})


@dataclass(frozen=True)
class Advice:
    summary: str = ""
    action: str = ""
    downtime: str = ""
    """`yes` / `no` / `unknown` / 空串（没写或写了认不出的值）。"""

    @property
    def is_empty(self) -> bool:
        return not (self.summary or self.action)


def _plain(s: str) -> str:
    s = re.sub(r"\*\*(.+?)\*\*", r"\1", s)
    s = re.sub(r"__(.+?)__", r"\1", s)
    s = re.sub(r"`([^`]+)`", r"\1", s)
    return s.strip()


def _join(a: str, b: str) -> str:
    if not a:
        return b
    if _CJK.search(a[-1]) or (b and _CJK.search(b[0])):
        return a + b
    return f"{a} {b}"


def _clip(s: str) -> str:
    return s[:ADVICE_MAX_CHARS] + "…" if len(s) > ADVICE_MAX_CHARS else s


def advice_from_body(body: str | None) -> Advice:
    """拆不出来返回空 `Advice`，**不**拿正文开头凑一句。

    老格式 / 散文正文的开头往往是「以下是对 3 条发现的分析」，放进表格或群消息
    比空着更糟。
    """
    summary = action = downtime = ""
    cur = ""
    in_action = False
    actions = 0
    for raw in (body or "").replace("\r\n", "\n").split("\n"):
        if not raw.strip() or _HEADER.match(raw):
            continue
        top = _TOP.match(raw)
        if top:
            cur = top.group(1)
            in_action = False
            if cur == "summary":
                summary = top.group(2).strip()
            continue
        if cur == "recommended_action":
            item = _ITEM.match(raw)
            if item:
                actions += 1
                in_action = actions == 1
                if not in_action:
                    continue
                kv = _TOP.match(item.group(1))
                if not kv:
                    action = item.group(1).strip()
                elif kv.group(1) == "action":
                    action = kv.group(2).strip()
                elif kv.group(1) == "downtime":
                    downtime = kv.group(2).strip().lower()
                continue
            if not in_action:
                continue
            sub = _SUB.match(raw)
            if sub:
                if sub.group(1) == "action":
                    action = sub.group(2).strip()
                elif sub.group(1) == "downtime":
                    downtime = sub.group(2).strip().lower()
                continue
            action = _join(action, raw.strip())
            continue
        if cur == "summary":
            summary = _join(summary, raw.strip())
    return Advice(
        summary=_clip(_plain(summary)),
        action=_clip(_plain(action)),
        downtime=downtime if downtime in _DOWNTIME else "",
    )


def advice_from_item(item: Mapping[str, Any]) -> Advice:
    """finding 原始行 → `Advice`。只在正文**是这一条自己的**时拆。

    🔴 `parse_failed` / `partial` / `missing_section` 时 `da_body` 是整份报告原文，
    里面可能是同批别的资源的分析 —— 拆出来推进群里等于把 db-B 的建议挂在 db-A 上。
    与 BFF `bodyIsOwn`、前端 `judgementState` 的 `partial` 同一条判据。
    """
    body = str(item.get("da_body") or "")
    status = str(item.get("da_parse_status") or "")
    if not body or status not in ("", "ok"):
        return Advice()
    return advice_from_body(body)
