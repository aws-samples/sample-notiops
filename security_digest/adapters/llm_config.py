"""安全日报总结用哪个模型。与 `shared/phd_config.py` 同一套三级降级，换一个命名空间。

```
1. DDB notiops-config  PK=appconfig#security_digest  SK=bedrock_model_id
   —— BFF 在 Admin 保存模型目录时把 llmcfg.backend_tasks.security_digest_summarize 投影过来
   （bff/web-chat/llm_config.mjs::TASK_PROJECTION）。网关排第一且没单独绑定时，投影的是网关默认模型
2. env SECURITY_DIGEST_MODEL_ID（CDK 注入的兜底）
3. 硬编码默认（与模型目录 default_model 一致）
```

`kind` / `region` 两行带 `for_model_id`，和 model_id 不是同一代时当作没有路由信息（= Converse），
理由见 `shared/phd_config.phd_model_route` 的长注释（torn read）。
"""

from __future__ import annotations

import logging
import os

logger = logging.getLogger(__name__)

PK = "appconfig#security_digest"
_DEFAULT_MODEL_ID = "global.moonshotai.kimi-k3"
_ENV = "SECURITY_DIGEST_MODEL_ID"


def _row(sk: str) -> dict:
    if not os.environ.get("CONFIG_TABLE"):
        return {}
    try:
        from shared.queries._client import config_table

        return config_table().get_item(Key={"PK": PK, "SK": sk}).get("Item") or {}
    except Exception as e:  # noqa: BLE001 —— 读配置失败不能挡住日报
        logger.warning("读 %s/%s 失败，走兜底: %s", PK, sk, type(e).__name__)
        return {}


def model() -> tuple[str, str, str, str]:
    """→ (model_id, kind, region, source)。source ∈ ddb / env / default，进日志和日报记录。"""
    mid = str(_row("bedrock_model_id").get("config_value") or "").strip()
    source = "ddb"
    if not mid:
        mid, source = os.environ.get(_ENV, "").strip(), "env"
    if not mid:
        mid, source = _DEFAULT_MODEL_ID, "default"
    kind_row, region_row = _row("bedrock_model_kind"), _row("bedrock_model_region")
    kind = str(kind_row.get("config_value") or "").strip()
    region = str(region_row.get("config_value") or "").strip()
    for row in (kind_row, region_row):
        owner = row.get("for_model_id")
        if isinstance(owner, str) and owner.strip() and owner.strip() != mid:
            logger.warning("总结模型路由行属于 %s，与 model_id %s 不是同一代，按 Converse", owner, mid)
            return mid, "", "", source
    return mid, (kind if kind else ""), (region if kind else ""), source
