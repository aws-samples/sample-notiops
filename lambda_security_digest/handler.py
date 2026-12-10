"""安全日报 Lambda `notiops-security-digest`（形状照 `lambda_inspection_push`）。

```
入口                                      动作
EventBridge（每小时）                      collect（trigger=schedule；设置里关了定时就跳过）
BFF「立即刷新」（异步 invoke）             collect（trigger=manual）
BFF「自动识别」（异步 invoke）             detect
EventBridge（每 15 分钟，整点 0/15/30/45） tick（到了设置页配的发送时间才发，同一天只发一次；
                                          顺带把过期没人处理的飞书汇总卡改成「已过期」）
手工 / 测试                                send（生成并投递日报）/ preview（只生成，返回卡片 JSON）
```

运行时对 GuardDuty / Inspector / Organizations **只读**。唯一写入的是 NotiOps 自己的
`notiops-security` 表（`SECURITY_TABLE`）。

返回值就是给 BFF / 日志看的摘要；失败也返回（不抛），由 `secrun/latest.last_attempt`
如实记下原因 —— 异步调用的异常没人接，抛出去只会进 Lambda 的错误计数。
"""

from __future__ import annotations

import logging
import os
import uuid
from collections.abc import Mapping
from datetime import datetime, timezone
from typing import Any

logger = logging.getLogger()
logger.setLevel(logging.INFO)

SUPPORTED_ACTIONS = ("collect", "detect", "send", "preview", "tick")


def _env(name: str) -> str:
    return os.environ.get(name, "")


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def handler(event: Mapping[str, Any], context: Any = None) -> dict[str, Any]:
    event = dict(event or {})
    scheduled = event.get("source") == "aws.events" or event.get("detail-type") == "Scheduled Event"
    action = str(event.get("action") or ("collect" if scheduled else ""))
    trigger = "schedule" if scheduled else str(event.get("trigger") or "manual")
    if action not in SUPPORTED_ACTIONS:
        logger.warning("不支持的 action: %r", action)
        return {"ok": False, "error": "unsupported_action", "action": action}

    table_name, config_name = _env("SECURITY_TABLE"), _env("CONFIG_TABLE")
    if not table_name or not config_name:
        # 直接抛：env 漏配是部署缺陷，返回一个「成功的空结果」会让它永远不被发现。
        raise RuntimeError("缺环境变量: SECURITY_TABLE / CONFIG_TABLE")

    import boto3

    from security_digest.adapters import registry as reg_mod
    from security_digest.adapters.store import SecurityStore

    region = _env("AWS_REGION") or "ap-northeast-1"
    ddb = boto3.resource("dynamodb", region_name=region)
    store = SecurityStore(ddb.Table(table_name))
    deploy = _deploy_account()
    registry = reg_mod.load(ddb.Table(config_name), deploy)

    if action == "detect":
        return _detect(store, registry)
    if action in ("send", "preview"):
        return _digest(store, registry, event, dry_run=(action == "preview"))
    if action == "tick":
        return _tick(store, registry)
    return _collect(store, registry, trigger=trigger, requested_by=str(event.get("requested_by") or ""))


def _deploy_account() -> str:
    # CDK 恒注入 DEPLOY_ACCOUNT_ID（与 LOCKED_ACCOUNT_ID 不同，orgMode 下也有值）。
    acct = _env("DEPLOY_ACCOUNT_ID").strip()
    if acct:
        return acct
    from core import aws_session

    acct = aws_session.deploy_account_id() or ""
    if not acct:
        import boto3

        acct = boto3.client("sts").get_caller_identity()["Account"]
    return str(acct)


def _detect(store: Any, registry: Any) -> dict[str, Any]:
    from security_digest import detect as det

    try:
        result = det.detect(registry)
    except Exception as e:  # noqa: BLE001
        from security_digest.adapters.aws import safe_err

        logger.exception("识别失败: %s", safe_err(e))
        result = {"status": "error", "error_code": type(e).__name__, "finished_at": _now_iso()}
    store.save_detect(result)
    logger.info("识别完成: status=%s services=%s", result.get("status"),
                {k: v.get("suggested") for k, v in (result.get("services") or {}).items()})
    return {"ok": result.get("status") == "ok", "action": "detect", "status": result.get("status")}


def _collect(store: Any, registry: Any, *, trigger: str, requested_by: str) -> dict[str, Any]:
    from security_digest import jobs
    from security_digest.adapters.aws import safe_err
    from security_digest.domain.settings import parse_settings

    settings = parse_settings(store.load_settings())
    if not settings.configured:
        logger.info("安全服务未配置委派管理员，跳过采集")
        _attempt(store, {"run_id": uuid.uuid4().hex[:12], "started_at": _now_iso(), "trigger": trigger,
                         "status": "not_configured", "finished_at": _now_iso()})
        return {"ok": True, "skipped": "not_configured"}
    if trigger == "schedule" and not settings.collect_enabled:
        logger.info("定时刷新已关闭，跳过")
        return {"ok": True, "skipped": "schedule_disabled"}
    try:
        run, _groups = jobs.collect_and_store(store, registry, settings, trigger=trigger, requested_by=requested_by)
    except jobs.AlreadyRunning:
        logger.info("已有一轮采集在进行，跳过")
        return {"ok": True, "skipped": "already_running"}
    except Exception as e:  # noqa: BLE001 —— 失败已由 collect_and_store 记进 last_attempt
        logger.exception("采集失败: %s", safe_err(e))
        return {"ok": False, "action": "collect", "error": type(e).__name__}
    stored = run.get("stored") or {}
    logger.info("采集完成 run=%s status=%s groups=%s findings=%s counts=%s", run["run_id"], run["status"],
                stored.get("groups"), stored.get("findings"), run.get("counts"))
    return {"ok": True, "action": "collect", "run_id": run["run_id"], "status": run["status"],
            "groups": stored.get("groups", 0), "findings": stored.get("findings", 0)}


def _digest(store: Any, registry: Any, event: Mapping[str, Any], *, dry_run: bool) -> dict[str, Any]:
    """`send` / `preview`。一期（M2 第一段）由调用方给出投递目标；routines 接入后由定时任务给。

    event:
      targets: [{platform, chat_id, locale, accounts: "*"|[...], tz}]
      test:    true = 测试发送，不推进水位（默认 true，防止手工调一次就吞掉下一期的新增）
      refresh: true = 先采集一次再发
      max_items
    """
    from security_digest import jobs
    from security_digest.domain.settings import parse_settings

    settings = parse_settings(store.load_settings())
    raw_targets = event.get("targets") or ([event["target"]] if event.get("target") else [])
    targets, rejected = [], []
    for raw in raw_targets:
        tg, why = jobs.parse_target(raw if isinstance(raw, Mapping) else {})
        if tg:
            targets.append(tg)
        else:
            rejected.append(why)
    if not targets:
        return {"ok": False, "error": "no_valid_target", "rejected": rejected}
    try:
        max_items = max(1, min(int(event.get("max_items") or 10), 20))
    except (TypeError, ValueError):
        max_items = 10
    res = jobs.send_digest(
        store, registry, settings, targets,
        test=bool(event.get("test", True)), refresh=bool(event.get("refresh", False)), dry_run=dry_run,
        max_items=max_items, web_base_url=_env("WEB_BASE_URL"), requested_by=str(event.get("requested_by") or ""),
    )
    out: dict[str, Any] = {
        "ok": res.ok, "action": "preview" if dry_run else "send", "run_id": res.run_id, "error": res.error,
        "watermark_advanced": res.watermark_advanced, "rejected": rejected,
        "targets": [{"target": t.target, "ok": t.ok, "message_id": t.message_id, "error": t.error,
                     "items": t.items, "summary": t.summary,
                     **({"card": t.card, "markdown": t.markdown} if dry_run else {})} for t in res.targets],
    }
    logger.info("日报%s完成: ok=%s run=%s targets=%s", "预览" if dry_run else "投递", res.ok, res.run_id,
                [(t.target, t.ok, t.items, t.summary, t.error) for t in res.targets])
    return out


def _tick(store: Any, registry: Any) -> dict[str, Any]:
    """EventBridge 每 15 分钟一次：到点就发一期日报（设置页配的时间 / 时区 / 星期 / 投递目标）。"""
    from security_digest import jobs
    from security_digest.domain.settings import parse_settings

    settings = parse_settings(store.load_settings())
    out = jobs.tick(store, registry, settings, web_base_url=_env("WEB_BASE_URL"))
    if out.get("skipped") not in ("disabled", "not_yet", "weekday", "window_passed", "no_targets"):
        logger.info("日报 tick: %s", out)
    expired = _expire_cards(store)
    if expired:
        logger.info("过期汇总卡改成终态: %d 张", expired)
    return {**out, "expired_cards": expired} if expired else out


def _expire_cards(store: Any) -> int:
    """顺带：过期没人处理的飞书汇总卡（按漏洞编号忽略的二次确认）改成「已过期」、去掉按钮。失败不影响 tick。"""
    from security_digest import im as sec_im

    try:
        from shared.report_delivery import feishu_sender

        if not feishu_sender.is_configured():
            return 0
        return sec_im.expire_cards(store, feishu_sender.update_card)
    except Exception as e:  # noqa: BLE001
        from security_digest.adapters.aws import safe_err

        logger.warning("过期汇总卡没改成: %s", safe_err(e))
        return 0


def _attempt(store: Any, attempt: Mapping[str, Any]) -> None:
    try:
        store.record_attempt(attempt)
    except Exception as e:  # noqa: BLE001
        from security_digest.adapters.aws import safe_err

        logger.error("记录采集结果失败: %s", safe_err(e))
