"""调 AWS 的公共件：client 配置、错误码、限流退避。

日志只记**异常类型 + 错误码**，不记原始 message（docs/LOGGING_STANDARD.md）：
AWS 的报错正文里常带 ARN 和账号号。
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from typing import Any

from botocore.config import Config

logger = logging.getLogger(__name__)

#: 一次调用的超时。全组织 × 全区域并行采集，单个区域卡住不能拖垮整轮。
CLIENT_CONFIG = Config(
    connect_timeout=10,
    read_timeout=30,
    retries={"mode": "standard", "max_attempts": 4},
    user_agent_extra="notiops-security-digest",
)

#: 限流后自己再退避几次（botocore 的重试用完之后）。
THROTTLE_RETRIES = 4
THROTTLE_MAX_SLEEP = 20.0

_THROTTLE_CODES = {"ThrottlingException", "TooManyRequestsException", "Throttling", "RequestLimitExceeded"}
_DENIED_CODES = {"AccessDeniedException", "AccessDenied", "UnauthorizedOperation", "UnrecognizedClientException"}


def error_code(e: BaseException) -> str:
    resp = getattr(e, "response", None)
    if isinstance(resp, dict):
        return str((resp.get("Error") or {}).get("Code") or "")
    return ""


def error_message(e: BaseException) -> str:
    """只给分支判断用（例如 Inspector 的「Invoking account is the delegated admin」），**不许打日志**。"""
    resp = getattr(e, "response", None)
    if isinstance(resp, dict):
        return str((resp.get("Error") or {}).get("Message") or "")
    return ""


def safe_err(e: BaseException) -> str:
    code = error_code(e)
    return f"{type(e).__name__}/{code}" if code else type(e).__name__


def is_throttle(e: BaseException) -> bool:
    return error_code(e) in _THROTTLE_CODES


def is_denied(e: BaseException) -> bool:
    return error_code(e) in _DENIED_CODES


def _retry_after(e: BaseException) -> float:
    """Inspector 的 ThrottlingException 带 `retryAfterSeconds`（HTTP 头 Retry-After）。"""
    resp = getattr(e, "response", None) or {}
    raw = resp.get("retryAfterSeconds")
    if raw is None:
        headers = (resp.get("ResponseMetadata") or {}).get("HTTPHeaders") or {}
        raw = headers.get("retry-after")
    try:
        return float(raw)
    except (TypeError, ValueError):
        return 0.0


def call(fn: Callable[..., Any], /, *, sleep: Callable[[float], None] | None = None, **kwargs: Any) -> Any:
    """调一次 AWS API；被限流时按 `retryAfterSeconds` 退避，最多 `THROTTLE_RETRIES` 次。

    其余异常原样抛出，由调用方翻成区域状态码。`sleep` 只给测试注入（默认 `time.sleep`，
    运行时现取，所以 monkeypatch `aws.time.sleep` 也生效）。
    """
    sleep = sleep or time.sleep
    attempt = 0
    while True:
        try:
            return fn(**kwargs)
        except Exception as e:  # noqa: BLE001
            if not is_throttle(e) or attempt >= THROTTLE_RETRIES:
                raise
            wait = _retry_after(e) or min(2.0 ** attempt, THROTTLE_MAX_SLEEP)
            wait = max(0.5, min(wait, THROTTLE_MAX_SLEEP))
            attempt += 1
            logger.info("限流退避 %.1fs（第 %d 次）: %s", wait, attempt, safe_err(e))
            sleep(wait)
