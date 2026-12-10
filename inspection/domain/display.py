"""IM 推送里给人看的写法：指标显示名、数值格式、严重度、日期（2026-11）。

## 为什么推送侧要有这一份

推送正文原来直接打 CloudWatch 原名与英文严重度：

```
- 持续 **CRITICAL** · rds-mars-live-s-2 · us-west-2 · FreeableMemory · 已持续 9 天
```

客户读不出「有多严重」—— 没有实测值、没有阈值，`FreeableMemory` 要先在脑子里拆词。
看板早就有显示名与格式化（`frontend/.../inspectionMetricLabels.ts`、`format.ts`），
推送这一侧对齐成同一套写法，同一条发现在群里和看板上读到的是同一句话。

⚠️ `METRIC_LABEL` 与前端那张表**逐条一致**，由 `tests/test_inspection_display.py`
   解析前端源码钉住。改一边不改另一边的表现是群里写「Swap 使用」、看板写「交换区」。
⚠️ 本模块 SHALL NOT 出现方向 / 阈值 / 好坏判断（与前端那张表同一条边界）——
   「高于 / 低于」只读行上的 `direction`。
⚠️ 纯函数，零 IO。
"""

from __future__ import annotations

from datetime import date

METRIC_LABEL: dict[str, tuple[str, str]] = {
    "CPUUtilization": ("CPU 使用率", "CPU"),
    "EngineCPUUtilization": ("引擎 CPU", "Engine CPU"),
    "DatabaseConnections": ("连接数", "Connections"),
    "CurrConnections": ("当前连接数", "Connections"),
    "DatabaseMemoryUsagePercentage": ("内存使用率", "Memory used"),
    "FreeableMemory": ("可用内存", "Freeable memory"),
    "FreeStorageSpace": ("可用存储", "Free storage"),
    "FreeLocalStorage": ("可用本地存储", "Free local storage"),
    "SwapUsage": ("Swap 使用", "Swap used"),
    "ReadIOPS": ("读 IOPS", "Read IOPS"),
    "WriteIOPS": ("写 IOPS", "Write IOPS"),
    "ReadLatency": ("读延迟", "Read latency"),
    "WriteLatency": ("写延迟", "Write latency"),
    "DiskQueueDepth": ("磁盘队列深度", "Disk queue depth"),
    "BurstBalance": ("突发余额", "Burst balance"),
    "CPUCreditBalance": ("CPU 积分余额", "CPU credit balance"),
    "CPUSurplusCreditBalance": ("CPU 超额积分", "CPU surplus credits"),
    "EBSIOBalance%": ("EBS IO 余额", "EBS IO balance"),
    "EBSByteBalance%": ("EBS 吞吐余额", "EBS byte balance"),
    "ReplicaLag": ("副本延迟", "Replica lag"),
    "ReplicationLag": ("复制延迟", "Replication lag"),
    "AuroraReplicaLag": ("Aurora 副本延迟", "Aurora replica lag"),
    "AuroraReplicaLagMaximum": ("Aurora 副本延迟峰值", "Aurora replica lag (max)"),
    "Evictions": ("淘汰数", "Evictions"),
    "MemoryFragmentationRatio": ("内存碎片率", "Memory fragmentation"),
    "BufferCacheHitRatio": ("缓冲命中率", "Buffer cache hit ratio"),
    "MaximumUsedTransactionIDs": ("已用事务 ID", "Used transaction IDs"),
    "TransactionAgeMaximum": ("最老事务时长", "Oldest transaction age"),
    "RollbackSegmentHistoryListLength": ("回滚段历史长度", "Undo history length"),
    "NetworkBandwidthInAllowanceExceeded": ("入向带宽超限", "Inbound bandwidth exceeded"),
    "NetworkBandwidthOutAllowanceExceeded": ("出向带宽超限", "Outbound bandwidth exceeded"),
    "NetworkPacketsPerSecondAllowanceExceeded": ("PPS 超限", "PPS exceeded"),
    "AuroraVolumeBytesLeftTotal": ("Aurora 卷剩余", "Aurora volume left"),
}

SEVERITY_LABEL: dict[str, tuple[str, str, str]] = {
    # 档位 → (图标, 中文, 英文)。与看板 `insp.sev.*` 同一套词。
    "CRITICAL": ("🔴", "紧急", "Critical"),
    "HIGH": ("🟠", "高", "High"),
    "MEDIUM": ("🟡", "中", "Medium"),
    "INFO": ("🔵", "提示", "Info"),
}

_WEEKDAY_ZH = "一二三四五六日"
_WEEKDAY_EN = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


def is_en(locale: str) -> bool:
    return str(locale or "zh").lower().startswith("en")


def metric_label(metric: str, locale: str = "zh") -> str:
    """认不出的原样返回 —— 陌生的英文名至少能拿去搜。"""
    m = METRIC_LABEL.get(metric or "")
    if not m:
        return metric or ""
    return m[1] if is_en(locale) else m[0]


def severity_text(sev: str, locale: str = "zh") -> str:
    """`HIGH` → `🟠 高`。认不出的原样返回。"""
    s = str(sev or "").strip().upper()
    m = SEVERITY_LABEL.get(s)
    if not m:
        return s
    return f"{m[0]} {m[2] if is_en(locale) else m[1]}"


def _trim(n: float, digits: int) -> str:
    s = f"{n:.{digits}f}"
    return s.rstrip("0").rstrip(".") if "." in s else s


def fmt_value(n: float | None, unit: str, locale: str = "zh") -> str:
    """与前端 `format.ts::fmtValue` 同一套换算（字节按 1024、亚秒用 ms）。"""
    if n is None:
        return "—"
    try:
        v = float(n)
    except (TypeError, ValueError):
        return "—"
    if unit == "%":
        return f"{_trim(v, 2)}%"
    if unit == "B":
        a = abs(v)
        for name, scale in (("TB", 1024 ** 4), ("GB", 1024 ** 3), ("MB", 1024 ** 2),
                            ("KB", 1024)):
            if a >= scale:
                return f"{_trim(v / scale, 2)} {name}"
        return f"{_trim(v, 0)} B"
    if unit == "s":
        return f"{_trim(v * 1000, 2)} ms" if abs(v) < 1 else f"{_trim(v, 3)} s"
    if unit == "d":
        return f"{_trim(v, 0)}d" if is_en(locale) else f"{_trim(v, 0)} 天"
    whole, _, frac = _trim(v, 2).partition(".")
    sign = "-" if whole.startswith("-") else ""
    digits = whole.lstrip("-")
    grouped = f"{int(digits):,}" if digits.isdigit() else digits
    return f"{sign}{grouped}" + (f".{frac}" if frac else "")


RULE_LABEL: dict[str, tuple[str, str]] = {
    # 配置检查 / 容量超配的规则码 → 一句话。这类发现没有「实测值 vs 阈值」，
    # 群消息里只写规则码等于什么都没说。
    "gp2_volume": ("仍在用 gp2 卷", "gp2 volume"),
    "burstable_in_prod": ("生产环境用了突发型规格", "Burstable class in production"),
    "single_az_in_prod": ("生产环境单可用区", "Single-AZ in production"),
    "backup_disabled": ("自动备份没开", "Automated backups off"),
    "no_read_replica": ("没有只读副本", "No read replica"),
    "ca_cert_expiring": ("CA 证书快过期", "CA certificate expiring"),
    "engine_eol": ("引擎版本快停止支持", "Engine version reaching end of support"),
    "no_capacity_metadata": ("拿不到规格的容量数据", "No capacity metadata for this class"),
    "unsupported_engine": ("引擎不在巡检支持范围", "Engine not supported by inspection"),
    "oversized_storage": ("分配的存储远大于实际占用", "Storage far above usage"),
    "oversized_memory": ("节点内存远大于实际占用", "Memory far above usage"),
}


def rule_label(rule: str, locale: str = "zh") -> str:
    """认不出的原样返回。"""
    m = RULE_LABEL.get(rule or "")
    if not m:
        return rule or ""
    return m[1] if is_en(locale) else m[0]


def md(iso: str) -> str:
    """`2026-10-29` → `10/29`。认不出原样返回。"""
    s = str(iso or "")[:10]
    try:
        d = date.fromisoformat(s)
    except ValueError:
        return s
    return f"{d.month}/{d.day}"


def weekday(d: date, locale: str = "zh") -> str:
    return _WEEKDAY_EN[d.weekday()] if is_en(locale) else f"周{_WEEKDAY_ZH[d.weekday()]}"


def measure_text(metric: str, value: float | None, threshold: float | None,
                 unit: str, locale: str = "zh") -> str:
    """`Swap 使用 1.42 GB，阈值 1 GB`。缺实测值时只写指标名。

    ⚠️ 不写「高于 / 低于」：值和阈值并排已经说清了，而方向词只能读行上的
       `direction` —— 缺方向时猜，猜错的表现是 FreeableMemory 被写成「高于阈值」。
    """
    name = metric_label(metric, locale)
    if value is None:
        return name
    v = fmt_value(value, unit, locale)
    if threshold is None:
        return f"{name} {v}"
    t = fmt_value(threshold, unit, locale)
    return f"{name} {v}, threshold {t}" if is_en(locale) else f"{name} {v}，阈值 {t}"
