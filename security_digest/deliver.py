"""日报投递：一个目标一条消息。

```
飞书    卡片 JSON 2.0  → feishu_sender.send_card → 返回 message_id（补发和追问要用）
Slack   markdown       → slack_sender.send_markdown（一期拿不到 ts，message_id 为空）
钉钉    markdown       → dingtalk_sender.send_markdown（自定义机器人 webhook，一套部署一个群）
```

返回 `Delivery`；失败不抛，由调用方记进日报记录。
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any

logger = logging.getLogger(__name__)

PLATFORMS = ("feishu", "slack", "dingtalk")


@dataclass
class Delivery:
    ok: bool
    platform: str
    chat_id: str
    message_id: str = ""
    error: str = ""


def send(platform: str, chat_id: str, *, card: dict, markdown: str, locale: str,
         senders: dict[str, Any] | None = None) -> Delivery:
    p = str(platform or "").lower()
    if p not in PLATFORMS:
        return Delivery(False, p, chat_id, error="unknown_platform")
    if p != "dingtalk" and not chat_id:
        return Delivery(False, p, chat_id, error="no_chat_id")
    try:
        if senders and p in senders:
            mod = senders[p]
        elif p == "feishu":
            from shared.report_delivery import feishu_sender as mod
        elif p == "slack":
            from shared.report_delivery import slack_sender as mod
        else:
            from shared.report_delivery import dingtalk_sender as mod
        if p == "feishu":
            mid = mod.send_card(chat_id, card)
            return Delivery(bool(mid), p, chat_id, message_id=mid, error="" if mid else "send_failed")
        title = "安全日报" if str(locale).startswith("zh") else "Security digest"
        kw = {"locale": locale, **({"title": title} if p == "dingtalk" else {})}
        ok = bool(mod.send_markdown(chat_id, markdown, **kw))
        return Delivery(ok, p, chat_id, error="" if ok else "send_failed")
    except Exception as e:  # noqa: BLE001 —— 一个群失败不影响别的群
        logger.warning("日报投递失败 %s: %s", p, type(e).__name__)
        return Delivery(False, p, chat_id, error=type(e).__name__)
