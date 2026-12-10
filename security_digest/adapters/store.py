"""`notiops-security` 表的读写。键见 `keys.py`。

## 一次采集怎么落库（读侧永远看不到半份数据）

```
① 抢租约 secrun/lease（条件写，15 分钟过期）       抢不到 → already_running
② 写 secfind#<run_id>/* 和 secgrp#<run_id>/*        批量写，带 TTL
③ 写 secrun/run#<ISO>#<run_id>                      本次摘要（区域状态、覆盖、计数）
④ 改 secrun/latest → run_id                         ← 读侧只认这个指针，所以②③失败也不会读到半份
⑤ 删租约
```

失败时只更新 `secrun/latest.last_attempt`，指针不动 —— Web 继续显示上一份完整数据，
同时如实显示「最近一次刷新失败（原因）」。
"""

from __future__ import annotations

import logging
import time
import uuid
from collections.abc import Iterable, Mapping
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

from security_digest.adapters import keys
from security_digest.domain.classify import Baseline, snap_from_item
from security_digest.domain.ignore import IgnoreRule, rule_from_item, rule_to_item

logger = logging.getLogger(__name__)

LEASE_SECONDS = 15 * 60

datetime_like = Any  # datetime | None；只用 .timestamp()


def to_ddb(v: Any) -> Any:
    """float → Decimal（DDB 不收 float），递归；None 值的键去掉。"""
    if isinstance(v, float):
        return Decimal(str(v))
    if isinstance(v, Mapping):
        return {k: to_ddb(x) for k, x in v.items() if x is not None}
    if isinstance(v, (list, tuple)):
        return [to_ddb(x) for x in v]
    return v


def from_ddb(v: Any) -> Any:
    if isinstance(v, Decimal):
        return int(v) if v == v.to_integral_value() else float(v)
    if isinstance(v, Mapping):
        return {k: from_ddb(x) for k, x in v.items()}
    if isinstance(v, (list, set, tuple)):
        return [from_ddb(x) for x in v]
    return v


def _ttl(days: int, now: float | None = None) -> int:
    return int((now or time.time()) + days * 86400)


def _iso(now: datetime | None) -> str:
    return (now or datetime.now(timezone.utc)).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_iso(v: str) -> float | None:
    try:
        return datetime.fromisoformat(str(v).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


class SecurityStore:
    def __init__(self, table: Any) -> None:
        self.t = table

    # ── 设置 ─────────────────────────────────────────────────────────
    def load_settings(self) -> dict[str, Any] | None:
        it = self.t.get_item(Key={"PK": keys.SETTINGS_PK, "SK": keys.SETTINGS_SK}).get("Item")
        return from_ddb(it) if it else None

    # ── 识别结果 ─────────────────────────────────────────────────────
    def save_detect(self, result: Mapping[str, Any]) -> None:
        self.t.put_item(Item=to_ddb({
            "PK": keys.DETECT_PK, "SK": keys.DETECT_SK, **result,
            "ttl": _ttl(keys.DETECT_TTL_DAYS),
        }))

    def load_detect(self) -> dict[str, Any] | None:
        it = self.t.get_item(Key={"PK": keys.DETECT_PK, "SK": keys.DETECT_SK}).get("Item")
        return from_ddb(it) if it else None

    # ── 租约 ─────────────────────────────────────────────────────────
    def acquire_lease(self, run_id: str, *, trigger: str, started_at: str, now: float | None = None) -> bool:
        from botocore.exceptions import ClientError

        now = now or time.time()
        try:
            self.t.put_item(
                Item={"PK": keys.RUN_PK, "SK": keys.RUN_LEASE_SK, "run_id": run_id, "trigger": trigger,
                      "started_at": started_at, "expires": int(now + LEASE_SECONDS),
                      "ttl": int(now + LEASE_SECONDS + 3600)},
                ConditionExpression="attribute_not_exists(PK) OR expires < :now",
                ExpressionAttributeValues={":now": int(now)},
            )
            return True
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return False
            raise

    def release_lease(self, run_id: str) -> None:
        from botocore.exceptions import ClientError

        try:
            self.t.delete_item(
                Key={"PK": keys.RUN_PK, "SK": keys.RUN_LEASE_SK},
                ConditionExpression="run_id = :r", ExpressionAttributeValues={":r": run_id},
            )
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") != "ConditionalCheckFailedException":
                logger.warning("释放采集租约失败（15 分钟后自动过期）: %s", type(e).__name__)

    # ── 采集产物 ─────────────────────────────────────────────────────
    def write_snapshot(self, run_id: str, *, findings: Iterable[Mapping[str, Any]],
                       groups: Iterable[Mapping[str, Any]]) -> tuple[int, int]:
        ttl = _ttl(keys.SNAPSHOT_TTL_DAYS)
        nf = ng = 0
        with self.t.batch_writer(overwrite_by_pkeys=["PK", "SK"]) as bw:
            for f in findings:
                bw.put_item(Item=to_ddb({"PK": keys.finding_pk(run_id), "SK": f["key"], **f, "ttl": ttl}))
                nf += 1
            for g in groups:
                bw.put_item(Item=to_ddb({"PK": keys.group_pk(run_id), "SK": g["key"], **g, "ttl": ttl}))
                ng += 1
        return nf, ng

    def write_run(self, run: Mapping[str, Any]) -> None:
        self.t.put_item(Item=to_ddb({
            "PK": keys.RUN_PK, "SK": keys.run_sk(run["started_at"], run["run_id"]), **run,
            "ttl": _ttl(keys.RUN_TTL_DAYS),
        }))

    def point_latest(self, run: Mapping[str, Any]) -> None:
        """成功的一次：指针切过去，并把 last_attempt 也记成这一次。"""
        summary = {k: run.get(k) for k in ("run_id", "started_at", "finished_at", "trigger", "status")}
        self.t.put_item(Item=to_ddb({
            "PK": keys.RUN_PK, "SK": keys.RUN_LATEST_SK,
            **summary, "run_sk": keys.run_sk(run["started_at"], run["run_id"]),
            "last_attempt": summary,
        }))

    def record_attempt(self, attempt: Mapping[str, Any]) -> None:
        """失败 / 跳过的一次：只更新 last_attempt，指针不动。"""
        self.t.update_item(
            Key={"PK": keys.RUN_PK, "SK": keys.RUN_LATEST_SK},
            UpdateExpression="SET last_attempt = :a",
            ExpressionAttributeValues={":a": to_ddb(dict(attempt))},
        )

    def load_latest(self) -> dict[str, Any] | None:
        it = self.t.get_item(Key={"PK": keys.RUN_PK, "SK": keys.RUN_LATEST_SK}).get("Item")
        return from_ddb(it) if it else None

    def load_run(self, run_sk: str) -> dict[str, Any] | None:
        it = self.t.get_item(Key={"PK": keys.RUN_PK, "SK": run_sk}).get("Item")
        return from_ddb(it) if it else None

    def _query_all(self, pk: str, **extra: Any) -> list[dict[str, Any]]:
        from boto3.dynamodb.conditions import Key

        out: list[dict[str, Any]] = []
        kwargs: dict[str, Any] = {"KeyConditionExpression": Key("PK").eq(pk), **extra}
        while True:
            resp = self.t.query(**kwargs)
            out.extend(from_ddb(i) for i in resp.get("Items") or [])
            nxt = resp.get("LastEvaluatedKey")
            if not nxt:
                return out
            kwargs["ExclusiveStartKey"] = nxt

    def load_groups(self, run_id: str) -> list[dict[str, Any]]:
        return self._query_all(keys.group_pk(run_id))

    def load_findings(self, run_id: str) -> list[dict[str, Any]]:
        return self._query_all(keys.finding_pk(run_id))

    # ── 日报记录 / 编号映射（M2）────────────────────────────────────
    def save_digest(self, scope: str, sk: str, record: Mapping[str, Any]) -> None:
        self.t.put_item(Item=to_ddb({"PK": keys.digest_pk(scope), "SK": sk, **record,
                                     "ttl": _ttl(keys.DIGEST_TTL_DAYS)}))

    def load_digests(self, scope: str = "default", limit: int = 20) -> list[dict[str, Any]]:
        from boto3.dynamodb.conditions import Key

        resp = self.t.query(KeyConditionExpression=Key("PK").eq(keys.digest_pk(scope)),
                            ScanIndexForward=False, Limit=limit)
        return [from_ddb(i) for i in resp.get("Items") or []]

    def save_numbers(self, platform: str, chat_id: str, entries: Iterable[Mapping[str, Any]]) -> int:
        """`#1201-3` → 这一条对应的 FindingGroup 们。M3 的「@机器人 #1201-3 是什么 / 忽略」按它回查。

        每条写两行：按天的 `<MMDD>-<n>`（同一天再发一期会被覆盖，话题外的 `#1201-3` 读它），
        和带了 `message_id` 时这条消息自己的 `msg#<message_id>#<MMDD>-<n>`（不会被覆盖，
        话题里和卡片按钮读它）。
        """
        ttl = _ttl(keys.DIGEST_TTL_DAYS)
        pk = keys.number_pk(platform, chat_id)
        n = 0
        with self.t.batch_writer(overwrite_by_pkeys=["PK", "SK"]) as bw:
            for e in entries:
                no = e["no"].lstrip("#")
                bw.put_item(Item=to_ddb({"PK": pk, "SK": no, **e, "ttl": ttl}))
                if e.get("message_id"):
                    bw.put_item(Item=to_ddb({"PK": pk, "SK": keys.number_msg_sk(str(e["message_id"]), no),
                                             **e, "ttl": ttl}))
                n += 1
        return n

    def save_number_pointers(self, platform: str, chat_id: str, *, mmdd: str, digest_date: str, message_id: str,
                             accounts: str | Iterable[str], locale: str, test: bool = False,
                             now: datetime | None = None) -> None:
        """这个群最近一期（`latest`）和这条日报消息（`msg#<id>`）→ 那一期的日期、账号范围、语言。

        IM 里 `#3` 不带日期时靠它补：话题里按话题根那条日报，话题外按最近一期。
        `accounts` 记的是**发这一期时**的投递范围：群不在投递目标里、24 小时内收过测试日报（`test`）时，
        追问的账号范围用它（只给追问，不给忽略）。
        """
        rec = {"mmdd": mmdd, "digest_date": digest_date, "message_id": message_id,
               "accounts": "*" if accounts == "*" else sorted({str(a) for a in accounts}),
               "locale": locale, "test": bool(test), "saved_at": _iso(now), "ttl": _ttl(keys.DIGEST_TTL_DAYS)}
        pk = keys.number_pk(platform, chat_id)
        self.t.put_item(Item=to_ddb({"PK": pk, "SK": keys.NUMBER_LATEST_SK, **rec}))
        if message_id:
            self.t.put_item(Item=to_ddb({"PK": pk, "SK": f"{keys.NUMBER_MSG_SK_PREFIX}{message_id}", **rec}))

    def load_number(self, platform: str, chat_id: str, no: str, message_id: str = "") -> dict[str, Any] | None:
        """`#1201-3` → 那一条。**只在这个群自己的映射里找**：别的群的编号永远解析不到。

        给了 `message_id` 就只读那条日报消息自己的编号行；不给读按天的那一行（同一天最后发的那期）。
        """
        no = str(no).lstrip("#")
        sk = keys.number_msg_sk(message_id, no) if message_id else no
        it = self.t.get_item(Key={"PK": keys.number_pk(platform, chat_id), "SK": sk}).get("Item")
        return from_ddb(it) if it else None

    def load_number_pointer(self, platform: str, chat_id: str, message_id: str = "") -> dict[str, Any] | None:
        sk = f"{keys.NUMBER_MSG_SK_PREFIX}{message_id}" if message_id else keys.NUMBER_LATEST_SK
        it = self.t.get_item(Key={"PK": keys.number_pk(platform, chat_id), "SK": sk}).get("Item")
        return from_ddb(it) if it else None

    def load_groups_by_keys(self, run_id: str, group_keys: Iterable[str]) -> list[dict[str, Any]]:
        """按 `<账号>#<group_key>` 批量读一期快照里的行（BatchGetItem，每批 100 个）。读不到的键直接没有。

        `Table.meta.client` 是资源层的 client：入参和返回都已经是 Python 类型（boto3 在它上面挂了
        序列化钩子），所以这里**不要**自己再拼 `{"S": …}`。
        """
        wanted = list(dict.fromkeys(str(k) for k in group_keys if k))
        client, name = self.t.meta.client, self.t.name
        out: list[dict[str, Any]] = []
        for i in range(0, len(wanted), 100):
            req: dict[str, Any] = {name: {"Keys": [{"PK": keys.group_pk(run_id), "SK": k}
                                                   for k in wanted[i:i + 100]]}}
            for _ in range(5):
                resp = client.batch_get_item(RequestItems=req)
                out.extend(from_ddb(it) for it in (resp.get("Responses") or {}).get(name, []))
                req = resp.get("UnprocessedKeys") or {}
                if not req:
                    break
                time.sleep(0.2)
        return out

    # ── 忽略清单（M3）────────────────────────────────────
    @staticmethod
    def _rule_item(rule: IgnoreRule) -> dict[str, Any]:
        exp = _parse_iso(rule.expires_at)
        ttl = int((exp or time.time()) + keys.IGNORE_RULE_GRACE_DAYS * 86400)
        return to_ddb({"PK": keys.IGNORE_RULES_PK, "SK": rule.rule_id, **rule_to_item(rule), "ttl": ttl})

    def put_ignore_rule(self, rule: IgnoreRule) -> None:
        """新规则。`ttl` = 到期 + 90 天：到期之后 Web 上还能看到「已到期」，然后才被删。"""
        self.t.put_item(Item=self._rule_item(rule), ConditionExpression="attribute_not_exists(PK)")

    def _transact(self, items: list[dict[str, Any]]) -> None:
        """TransactWriteItems：要么全写进去，要么一行都不写。

        `self.t` 是 boto3 的 Table 资源，它的 `meta.client` 挂了 boto3 的 DynamoDB 转换钩子，
        所以这里和 put_item 一样传原生值（Decimal / str / list / dict），不用自己加类型标注。
        """
        out = []
        for it in items:
            (op, body), = it.items()
            body = dict(body, TableName=self.t.name)
            for k in ("Item", "Key", "ExpressionAttributeValues"):
                if k in body:
                    body[k] = to_ddb(dict(body[k]))
            out.append({op: body})
        self.t.meta.client.transact_write_items(TransactItems=out)

    def commit_ignore(self, rules: Iterable[IgnoreRule], audit: Mapping[str, Any], *,
                      pending: tuple[str, str, str] | None = None, now: datetime | None = None) -> str | None:
        """新规则 + 审计行（+ 关掉待确认行）放进**同一个事务**：审计写不进去，规则也不生效；
        按编号确认时不会只盖住一部分、也不会「待确认已关、规则没写」。

        `pending=(平台, 群, token)`：条件是那一行还在 pending 且没过期。不满足（过期了、
        别人先点了确认 / 取消）→ None，什么都没写。成功 → 审计行的 SK。
        """
        from botocore.exceptions import ClientError

        items: list[dict[str, Any]] = []
        ts = int((now or datetime.now(timezone.utc)).timestamp())
        if pending:
            platform, chat_id, token = pending
            items.append({"Update": {
                "Key": {"PK": keys.IGNORE_PENDING_PK, "SK": self._pending_sk(platform, chat_id, token)},
                "UpdateExpression": "SET #s = :to, closed_ts = :ts",
                "ConditionExpression": "attribute_exists(PK) AND #s = :pending AND expires_at > :now",
                "ExpressionAttributeNames": {"#s": "status"},
                "ExpressionAttributeValues": {":to": "confirmed", ":ts": ts, ":pending": "pending", ":now": ts},
            }})
        for r in rules:
            items.append({"Put": {"Item": self._rule_item(r), "ConditionExpression": "attribute_not_exists(PK)"}})
        audit_item = self._audit_item(audit, now)
        items.append({"Put": {"Item": audit_item}})
        try:
            self._transact(items)
        except ClientError as e:
            err = e.response.get("Error", {})
            if pending and err.get("Code") == "TransactionCanceledException":
                reasons = e.response.get("CancellationReasons") or []
                if (reasons and reasons[0].get("Code") == "ConditionalCheckFailed") or (
                        not reasons and "ConditionalCheckFailed" in str(err.get("Message") or "").split(",")[0]):
                    return None
            raise
        return str(audit_item["SK"])

    def get_pending(self, platform: str, chat_id: str, token: str) -> dict[str, Any] | None:
        it = self.t.get_item(Key={"PK": keys.IGNORE_PENDING_PK, "SK": self._pending_sk(platform, chat_id, token)}
                             ).get("Item")
        return from_ddb(it) if it else None

    def load_ignore_rules(self) -> list[IgnoreRule]:
        return [rule_from_item(i) for i in self._query_all(keys.IGNORE_RULES_PK)]

    def revoke_ignore_rule(self, rule_id: str, actor: Mapping[str, str], now: datetime | None = None, *,
                           audit: Mapping[str, Any] | None = None) -> bool:
        """撤销。规则不存在或已经撤销过 → False（条件写，两个人同时点也只算一次）。
        带 `audit` 时撤销和审计行在同一个事务里：审计写不进去，规则也不撤。"""
        from botocore.exceptions import ClientError

        upd = {
            "Key": {"PK": keys.IGNORE_RULES_PK, "SK": str(rule_id)},
            "UpdateExpression": "SET revoked = :t, revoked_by = :by, revoked_at = :at",
            "ConditionExpression": "attribute_exists(PK) AND (attribute_not_exists(revoked) OR revoked = :f)",
            "ExpressionAttributeValues": {":t": True, ":f": False, ":by": to_ddb(dict(actor)), ":at": _iso(now)},
        }
        try:
            if audit is None:
                self.t.update_item(**upd)
            else:
                self._transact([{"Update": upd}, {"Put": {"Item": self._audit_item(audit, now)}}])
            return True
        except ClientError as e:
            code = e.response.get("Error", {}).get("Code")
            if code == "ConditionalCheckFailedException":
                return False
            if code == "TransactionCanceledException":
                reasons = e.response.get("CancellationReasons") or []
                if not reasons or reasons[0].get("Code") == "ConditionalCheckFailed":
                    return False
            raise

    # ── 按漏洞编号忽略的待确认（10 分钟）──────────────────────────
    @staticmethod
    def _pending_sk(platform: str, chat_id: str, token: str = "") -> str:
        return f"{platform}#{chat_id}#{token}"

    def put_pending(self, platform: str, chat_id: str, token: str, record: Mapping[str, Any],
                    now: datetime | None = None) -> dict[str, Any]:
        """存一张待确认的汇总卡。`expires_at`（epoch 秒）= 现在 + 10 分钟；行本身 1 天后由 TTL 删。"""
        ts = int((now or datetime.now(timezone.utc)).timestamp())
        item = {**record, "PK": keys.IGNORE_PENDING_PK, "SK": self._pending_sk(platform, chat_id, token),
                "token": token, "platform": platform, "chat_id": chat_id, "status": "pending",
                "created_ts": ts, "expires_at": ts + keys.PENDING_TTL_SECONDS, "ttl": ts + 86400}
        self.t.put_item(Item=to_ddb(item), ConditionExpression="attribute_not_exists(PK)")
        return from_ddb(to_ddb(item))

    def latest_pending(self, platform: str, chat_id: str, now: datetime | None = None, *,
                       grace_seconds: int = 0) -> dict[str, Any] | None:
        """这个群最新的一张**还没关**的汇总卡；过期超过 `grace_seconds` 的不算。"""
        from boto3.dynamodb.conditions import Key

        ts = int((now or datetime.now(timezone.utc)).timestamp())
        items = self._query_all(
            keys.IGNORE_PENDING_PK,
            KeyConditionExpression=Key("PK").eq(keys.IGNORE_PENDING_PK)
            & Key("SK").begins_with(self._pending_sk(platform, chat_id)),
        )
        live = [i for i in items if i.get("status") == "pending" and int(i.get("expires_at") or 0) > ts - grace_seconds]
        return max(live, key=lambda i: int(i.get("created_ts") or 0)) if live else None

    def set_pending_card(self, platform: str, chat_id: str, token: str, message_id: str) -> None:
        """汇总卡发出去之后记下它的 message_id（飞书）：文字「确认」「取消」和过期时靠它找到这张卡去改。"""
        self.t.update_item(
            Key={"PK": keys.IGNORE_PENDING_PK, "SK": self._pending_sk(platform, chat_id, token)},
            UpdateExpression="SET card_message_id = :m",
            ConditionExpression="attribute_exists(PK)",
            ExpressionAttributeValues={":m": str(message_id)},
        )

    def stale_pending_cards(self, now: datetime | None = None) -> list[dict[str, Any]]:
        """全部群里：过期了、没人处理（还是 pending）、记了卡片 message_id、卡片还没改成「已过期」的汇总卡。
        这个分区很小（10 分钟有效，行 1 天后由 TTL 删）。"""
        ts = int((now or datetime.now(timezone.utc)).timestamp())
        return [i for i in self._query_all(keys.IGNORE_PENDING_PK)
                if i.get("status") == "pending" and int(i.get("expires_at") or 0) <= ts
                and i.get("card_message_id") and not i.get("card_state")]

    def mark_pending_card(self, platform: str, chat_id: str, token: str, state: str,
                          now: datetime | None = None) -> bool:
        """记下「这张过期的汇总卡已经改成终态」。条件写：还是 pending、确实过期、没记过 —— 两次 tick 只改一次。
        不改 status：过期 30 分钟内文字「确认」还要回「已过期」（见 im._peek_pending）。"""
        from botocore.exceptions import ClientError

        ts = int((now or datetime.now(timezone.utc)).timestamp())
        try:
            self.t.update_item(
                Key={"PK": keys.IGNORE_PENDING_PK, "SK": self._pending_sk(platform, chat_id, token)},
                UpdateExpression="SET card_state = :st",
                ConditionExpression=("attribute_exists(PK) AND #s = :pending AND expires_at <= :now "
                                     "AND attribute_not_exists(card_state)"),
                ExpressionAttributeNames={"#s": "status"},
                ExpressionAttributeValues={":st": state, ":pending": "pending", ":now": ts},
            )
            return True
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return False
            raise

    def close_pending(self, platform: str, chat_id: str, token: str, status: str, now: datetime | None = None, *,
                      require_live: bool = True) -> dict[str, Any] | None:
        """关掉一张汇总卡（confirmed / canceled / expired）。条件写：只有还在 pending（且没过期）的才关得掉，
        关成功返回那一行（确认要用里面的漏洞编号和原因），否则 None —— 两个人同时点确认只有一个生效。"""
        from botocore.exceptions import ClientError

        ts = int((now or datetime.now(timezone.utc)).timestamp())
        cond = "#s = :pending" + (" AND expires_at > :now" if require_live else "")
        values: dict[str, Any] = {":pending": "pending", ":to": status, ":ts": ts}
        if require_live:
            values[":now"] = ts
        try:
            resp = self.t.update_item(
                Key={"PK": keys.IGNORE_PENDING_PK, "SK": self._pending_sk(platform, chat_id, token)},
                UpdateExpression="SET #s = :to, closed_ts = :ts",
                ConditionExpression=f"attribute_exists(PK) AND {cond}",
                ExpressionAttributeNames={"#s": "status"},
                ExpressionAttributeValues=values,
                ReturnValues="ALL_NEW",
            )
            return from_ddb(resp.get("Attributes") or {})
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return None
            raise

    # ── 审计（不过期）───────────────────────────────────────────────
    @staticmethod
    def _audit_item(entry: Mapping[str, Any], now: datetime | None = None) -> dict[str, Any]:
        """SK = `<ISO UTC 到毫秒>#<uuid8>`：按时间排序，同一毫秒的两行也不会互相覆盖。"""
        ts = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
        sk = f"{ts.strftime('%Y-%m-%dT%H:%M:%S')}.{ts.microsecond // 1000:03d}Z#{uuid.uuid4().hex[:8]}"
        return to_ddb({"PK": keys.AUDIT_PK, "SK": sk, "at": _iso(ts), **entry})

    def append_audit(self, entry: Mapping[str, Any], now: datetime | None = None) -> str:
        item = self._audit_item(entry, now)
        self.t.put_item(Item=item)
        return str(item["SK"])

    def update_audit(self, sk: str, fields: Mapping[str, Any]) -> None:
        """补写审计行（公示结果 notice_status / notice_message_id）。行不存在不建。"""
        vals = to_ddb(dict(fields))
        if not vals or not sk:
            return
        names = {f"#f{i}": k for i, k in enumerate(vals)}
        values = {f":v{i}": v for i, v in enumerate(vals.values())}
        self.t.update_item(
            Key={"PK": keys.AUDIT_PK, "SK": str(sk)},
            UpdateExpression="SET " + ", ".join(f"#f{i} = :v{i}" for i in range(len(vals))),
            ConditionExpression="attribute_exists(PK)",
            ExpressionAttributeNames=names, ExpressionAttributeValues=values,
        )

    def load_audit(self, limit: int = 200) -> list[dict[str, Any]]:
        from boto3.dynamodb.conditions import Key

        resp = self.t.query(KeyConditionExpression=Key("PK").eq(keys.AUDIT_PK), ScanIndexForward=False,
                            Limit=max(1, min(int(limit), 1000)))
        return [from_ddb(i) for i in resp.get("Items") or []]

    # ── 定时发送账本（一天一行，行里按目标记结果）──────────────────────
    #: 认领后停在 `sending` 超过这么久（Lambda 超时 10 分钟）= 上一次被杀了，允许重新认领。
    LEDGER_STALE_SECONDS = 15 * 60

    def claim_digest_day(self, date: str, *, now: datetime_like = None, max_attempts: int = 3,
                         want: Iterable[str] = ()) -> dict[str, Any] | None:
        """认领「今天这一期」。→ 认领前的那一行（第一次认领为 `{}`）；认领不到 → None。

        能认领的情况（都受 `attempts < max_attempts` 限制，第一次除外）：
        - 这一天还没有行
        - 上次 `failed` / `partial`：只补发没完成的目标（调用方按返回行里的 `done` 跳过）
        - 上次 `ok`，但 `want` 里有今天还没发过的目标（窗口内新加的群）
        - 停在 `sending` 超过 15 分钟（上一次运行被杀，没写回结果）
        条件写带上一次的 `claimed_at`：两个并发 tick 只有一个能认领。
        """
        from botocore.exceptions import ClientError

        ts = int((now.timestamp() if now else time.time()))
        cur = self.load_digest_day(date)
        try:
            if cur is None:
                self.t.put_item(
                    Item={"PK": keys.LEDGER_PK, "SK": date, "status": "sending", "claimed_at": ts, "attempts": 1,
                          "done": [], "ttl": _ttl(keys.DIGEST_TTL_DAYS)},
                    ConditionExpression="attribute_not_exists(PK)",
                )
                return {}
            status, attempts = str(cur.get("status") or ""), int(cur.get("attempts") or 0)
            done = {str(k) for k in cur.get("done") or []}
            if status == "sending":
                if ts - int(cur.get("claimed_at") or 0) < self.LEDGER_STALE_SECONDS:
                    return None
            elif status == "ok":
                if not ({str(k) for k in want} - done):
                    return None
            elif status not in ("failed", "partial"):
                return None
            if attempts >= max_attempts:
                return None
            self.t.update_item(
                Key={"PK": keys.LEDGER_PK, "SK": date},
                UpdateExpression="SET #s = :sending, claimed_at = :t, attempts = attempts + :one",
                ConditionExpression="#s = :prev AND claimed_at = :prev_t",
                ExpressionAttributeNames={"#s": "status"},
                ExpressionAttributeValues={":sending": "sending", ":t": ts, ":one": 1, ":prev": status,
                                           ":prev_t": cur.get("claimed_at")},
            )
            return cur
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return None
            raise

    def finish_digest_day(self, date: str, *, status: str, detail: str = "",
                          targets: list[dict[str, Any]] | None = None, done: Iterable[str] | None = None) -> None:
        values: dict[str, Any] = {":s": status, ":d": detail, ":tg": to_ddb(targets or []), ":f": int(time.time())}
        expr = "SET #s = :s, detail = :d, targets = :tg, finished_at = :f"
        if done is not None:
            expr += ", done = :done"
            values[":done"] = sorted({str(k) for k in done})
        self.t.update_item(
            Key={"PK": keys.LEDGER_PK, "SK": date},
            UpdateExpression=expr,
            ExpressionAttributeNames={"#s": "status"},
            ExpressionAttributeValues=values,
        )

    def load_digest_day(self, date: str) -> dict[str, Any] | None:
        it = self.t.get_item(Key={"PK": keys.LEDGER_PK, "SK": date}).get("Item")
        return from_ddb(it) if it else None

    # ── 深挖（M3c）：一天一个账号一行 ────────────────────────────────
    def claim_dive(self, date: str, account: str, record: Mapping[str, Any]) -> bool:
        """条件写 `secdive#<date>/<account>`。这一行已经有了 → False（当天不再给这个账号发起第二次）。"""
        from botocore.exceptions import ClientError

        item = {**to_ddb(dict(record)), "PK": keys.dive_pk(date), "SK": account,
                "ttl": _ttl(keys.DIGEST_TTL_DAYS)}
        try:
            self.t.put_item(Item=item, ConditionExpression="attribute_not_exists(PK)")
            return True
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return False
            raise

    def update_dive(self, date: str, account: str, fields: Mapping[str, Any]) -> None:
        """改已认领的那一行（不会凭空建行）。值为 None 的字段不写。"""
        vals = to_ddb(dict(fields))
        if not vals:
            return
        names = {f"#f{i}": k for i, k in enumerate(vals)}
        values = {f":v{i}": v for i, v in enumerate(vals.values())}
        self.t.update_item(
            Key={"PK": keys.dive_pk(date), "SK": account},
            UpdateExpression="SET " + ", ".join(f"#f{i} = :v{i}" for i in range(len(vals))),
            ConditionExpression="attribute_exists(PK)",
            ExpressionAttributeNames=names, ExpressionAttributeValues=values,
        )

    def load_dives(self, date: str) -> list[dict[str, Any]]:
        return self._query_all(keys.dive_pk(date))

    # ── 水位 / 基线（M2 推进；M1 只读）──────────────────────────────
    def load_watermark(self, scope: str = "default") -> dict[str, Any] | None:
        it = self.t.get_item(Key={"PK": keys.watermark_pk(scope), "SK": keys.WATERMARK_SK}).get("Item")
        return from_ddb(it) if it else None

    def save_watermark(self, scope: str, *, delivered_at: str, run_id: str, run_sk: str) -> None:
        """M2：**只在成功投递之后**调。跳过或失败的那一期不推进。"""
        self.t.put_item(Item={"PK": keys.watermark_pk(scope), "SK": keys.WATERMARK_SK,
                              "delivered_at": delivered_at, "run_id": run_id, "run_sk": run_sk})

    def load_baseline(self, scope: str = "default") -> tuple[str | None, Baseline]:
        """→ (水位时间, 基线快照)。没有水位 = 第一期（`Baseline.exists=False`）。

        基线快照过期被 TTL 删了（两期间隔超过 30 天）→ 当成没有基线，「变化」退化成只看窗口。
        """
        wm = self.load_watermark(scope)
        if not wm or not wm.get("run_id"):
            return None, Baseline()
        items = self._query_all(
            keys.finding_pk(str(wm["run_id"])),
            ProjectionExpression="SK, #l, account_id, #r, service, resource_id, vulnerability_id, #c",
            ExpressionAttributeNames={"#l": "level", "#r": "region", "#c": "count"},
        )
        base = Baseline(entries={str(i["SK"]): snap_from_item(i) for i in items}, exists=bool(items))
        run = self.load_run(str(wm.get("run_sk") or "")) if wm.get("run_sk") else None
        for r in (run or {}).get("regions") or []:
            if r.get("status") != "ok":
                base.failed_regions.add((str(r.get("service")), str(r.get("region"))))
        return str(wm.get("delivered_at") or "") or None, base
