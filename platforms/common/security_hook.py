"""IM worker → 安全日报命令（`security_digest/im.py`）的接线。

三个平台的 worker 在**去重之后、路由之前**各调一次 `maybe_handle`；飞书的卡片按钮（`sec_*`）
调 `maybe_handle_action`。返回 False = 不是安全日报命令，消息照原来的链路走，**一个字节都不改**。

```
SECURITY_TABLE 没配（方式 A / 没部署安全日报）     → False，什么都不读
commands.parse(text) 认不出                         → False（纯正则，0 次 I/O；绝大多数消息停在这里）
读设置 / 判断「是不是日报群」失败                    → False（记一行日志）：宁可漏掉一条命令，也不能
                                                      把别的流程的「确认」吃掉
不是日报群 / 「确认」但没有待确认的汇总卡           → False
其余                                                → 回话（话题里）+ 公示（群主时间线）→ True
```

为什么在 worker 进程里做、不转给安全日报 Lambda：命令只读写 `notiops-security` 表（IM 角色
有一条只限这张表的授权），不碰 AWS 安全服务，也不需要进委派管理员账号。
"""
from __future__ import annotations

import logging
import os
from typing import Any

from platforms.common.im_types import ImMessage

logger = logging.getLogger(__name__)


def enabled() -> bool:
    return bool(os.environ.get("SECURITY_TABLE", "").strip())


def _deploy_account() -> str:
    acct = (os.environ.get("DEPLOY_ACCOUNT_ID") or os.environ.get("DEFAULT_INVESTIGATION_ACCOUNT_ID") or "").strip()
    if acct:
        return acct
    from core import aws_session

    return str(aws_session.deploy_account_id() or "")


def _load() -> tuple[Any, Any, Any]:
    """→ (store, registry, settings)。只在 parse 认出命令之后才调（boto3 资源在这里才建）。"""
    import boto3

    from security_digest.adapters import registry as reg_mod
    from security_digest.adapters.store import SecurityStore
    from security_digest.domain.settings import parse_settings

    ddb = boto3.resource("dynamodb")
    store = SecurityStore(ddb.Table(os.environ["SECURITY_TABLE"].strip()))
    settings = parse_settings(store.load_settings())
    registry = reg_mod.load(ddb.Table(os.environ.get("CONFIG_TABLE", "notiops-config")), _deploy_account())
    return store, registry, settings


def maybe_handle(im: ImMessage, caps: Any, *, platform: str) -> bool:
    """一条入站消息。True = 是安全日报命令且已经回过话，调用方到此为止。"""
    if not enabled():
        return False
    from security_digest.domain import commands

    if commands.parse(im.text) is None:
        return False
    from security_digest import im as sec_im

    # 话题根 ≠ 这条消息自己 = 在某个话题里（飞书 root_id / Slack thread_ts）。
    thread_root = im.root_message_id if im.root_message_id and im.root_message_id != im.message_id else ""
    try:
        store, registry, settings = _load()
        res = sec_im.handle(store, registry, settings, platform=platform, chat_id=im.chat_id, user_id=im.user_id,
                            user_name=im.user_name, thread_root=thread_root, text=im.text, locale=im.locale)
    except Exception as e:  # noqa: BLE001 —— 判断之前就失败：放行，不吃别的流程的消息
        logger.warning("security command lookup failed, falling through: %s", type(e).__name__)
        return False
    if res is None:
        return False
    logger.info("security command handled: platform=%s action=%s", platform, res.action)
    _deliver(im, caps, platform, res, store)
    return True


def maybe_handle_action(im: ImMessage, caps: Any, *, platform: str, action: str, value: dict) -> bool:
    """飞书卡片按钮 `sec_*`。`im.message_id` = 被点的那张卡。"""
    if not enabled() or not str(action or "").startswith("sec_"):
        return False
    from security_digest import im as sec_im

    try:
        store, registry, settings = _load()
        res = sec_im.handle_action(store, registry, settings, platform=platform, chat_id=im.chat_id,
                                   user_id=im.user_id, user_name=im.user_name, message_id=im.message_id,
                                   action=action, value=value, locale=im.locale)
    except Exception as e:  # noqa: BLE001
        logger.warning("security card action lookup failed: %s", type(e).__name__)
        return False
    if res is None:
        return False
    logger.info("security card action handled: action=%s result=%s", action, res.action)
    _deliver(im, caps, platform, res, store)
    return True


# ── 回话 ────────────────────────────────────────────────────────────────


def _mid(resp: Any) -> str:
    """各平台发送返回里的消息 ID：飞书 data.message_id、Slack ts；取不到为空。"""
    if not isinstance(resp, dict):
        return ""
    data = resp.get("data")
    return str((data.get("message_id") if isinstance(data, dict) else "") or resp.get("ts") or "")


def _deliver(im: ImMessage, caps: Any, platform: str, res: Any, store: Any = None) -> None:
    """回复进话题（飞书 / Slack），公示发到群主时间线；钉钉没有话题，两样都落在群里。

    每一步单独兜底。忽略规则和审计在同一个事务里已经生效；公示失败重试一次，结果
    （sent / failed + message_id）补写进那一行审计的 `notice_status`，没发出去在审计里查得到。
    飞书汇总卡：发出去就把 message_id 记进待确认那一行；处理完按 `card_update_mid` 把那张卡改成终态。
    """
    for r in res.replies:
        try:
            mid = _reply(im, caps, platform, r)
            logger.info("security reply sent: kind=%s message_id=%s", r.kind, mid or "-")
        except Exception as e:  # noqa: BLE001
            logger.error("security reply failed (%s): %s", r.kind, type(e).__name__)
            continue
        # 待确认的汇总卡：记下它的 message_id，文字「确认」「取消」和过期时才找得到这张卡去改成终态
        pending = str(res.pending_token or "")
        if pending and r.card and mid and store is not None:
            try:
                store.set_pending_card(platform, im.chat_id, pending, mid)
            except Exception as e:  # noqa: BLE001 —— 记不下只是之后改不了卡，按钮照样能用
                logger.warning("security pending card id not recorded: %s", type(e).__name__)
    target = str(res.card_update_mid or "")
    if res.card_update and platform == "feishu" and target:
        try:
            from platforms.feishu.app import feishu_utils

            resp = feishu_utils.update_card(target, res.card_update)
            if isinstance(resp, dict) and resp.get("code") not in (None, 0):
                logger.warning("security card update rejected: code=%s", resp.get("code"))
        except Exception as e:  # noqa: BLE001
            logger.warning("security card update failed: %s", type(e).__name__)
    if res.notice:
        outcome: dict[str, Any] = {}
        for attempt in (1, 2):
            try:
                mid = _notice(im, caps, platform, res.notice)
                outcome = {"notice_status": "sent", "notice_message_id": mid}
                logger.info("security notice sent: message_id=%s", mid or "-")
                break
            except Exception as e:  # noqa: BLE001
                outcome = {"notice_status": "failed", "notice_error": type(e).__name__}
                logger.error("security notice failed (attempt %d): %s", attempt, type(e).__name__)
        audit_sk = str(getattr(res, "audit_sk", "") or "")
        if store is not None and audit_sk:
            try:
                store.update_audit(audit_sk, outcome)
            except Exception as e:  # noqa: BLE001
                logger.warning("security notice status not recorded: %s", type(e).__name__)


def _reply(im: ImMessage, caps: Any, platform: str, r: Any) -> str:
    """→ 回复那条消息的 ID（取不到为空）。"""
    if platform == "feishu":
        if r.kind == "card" and r.card:
            from platforms.feishu import im_cards
            from platforms.feishu.app import feishu_utils

            resp = feishu_utils.send_card(im.chat_id, r.card, root_id=None if im.is_direct else (im.message_id or None))
            mid = im_cards.message_id_of(resp)
            if mid:
                return mid
            logger.error("security reply: send_card rejected code=%s", (resp or {}).get("code"))
        return _mid(caps.reply_text(im, r.text))
    if platform == "slack" and r.kind in ("markdown", "card") and hasattr(caps, "reply_markdown"):
        return _mid(caps.reply_markdown(im, r.text))
    return _mid(caps.reply_text(im, r.text))


def _notice(im: ImMessage, caps: Any, platform: str, text: str) -> str:
    """公示：不进话题，发到群的主时间线，群里所有人都看得到。→ 公示那条消息的 ID（取不到为空）。
    飞书返回非 0 的 code 也算失败（抛出，由调用方重试并记进审计）。"""
    if platform == "feishu":
        from platforms.feishu.app import feishu_utils

        resp = feishu_utils.send_text(im.chat_id, text)
        if isinstance(resp, dict) and resp.get("code") not in (None, 0):
            raise RuntimeError(f"feishu_code_{resp.get('code')}")
        return _mid(resp)
    if platform == "slack":
        from platforms.slack.caps import get_client

        resp = get_client().chat_postMessage(channel=im.chat_id, text=text)
        data = getattr(resp, "data", resp)
        return _mid(data if isinstance(data, dict) else {})
    return _mid(caps.reply_text(im, text))
