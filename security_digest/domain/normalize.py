"""GuardDuty / Inspector 原始 finding → `Finding`。

纯函数，不调任何 AWS。输入是 boto3 返回的 dict（GuardDuty `GetFindings.Findings[]`、
Inspector `ListFindings.findings[]`）。

## 三条规矩

1. **账号号取不到就丢弃并计数**（`NormalizeStats.dropped_no_account`），不填空串、
   不填委派管理员账号。理由见 `model.Finding` 的 docstring。
2. **时间统一成 ISO8601 UTC 字符串**（`2026-12-01T06:36:57Z`）。GuardDuty 给的是字符串，
   Inspector 给的是 datetime；混着存会让「新增」的字符串比较出错。
3. **「公网可达」「进程在运行」没有依据时一律是 unknown**，不猜。

## 「公网可达」的依据（依次兜底）

```
① 同一实例有 Inspector NETWORK_REACHABILITY finding      → yes（network_reachability）
② EC2 的 adjustedCvss.adjustments 里有 attackVector 调整   → no （adjusted_cvss）
   （Inspector 判定实例没有网络路径时会下调 AV）
③ 都没有                                                  → unknown（交给深挖）
```
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from typing import Any

from security_digest.domain.model import (
    ACCOUNT_ID_RE,
    Finding,
    Reach,
    Service,
    gd_level,
)

_ACCT_IN_ARN = re.compile(r"^arn:[a-z-]+:[a-z0-9-]+:[a-z0-9-]*:([0-9]{12}):")
_IPV4 = re.compile(r"^\d{1,3}(\.\d{1,3}){3}$")

#: Inspector 的 severity 枚举 → 本模块的等级。UNTRIAGED 单独保留（一期默认不纳入）。
_INSPECTOR_LEVELS = {"CRITICAL", "HIGH", "MEDIUM", "LOW", "INFORMATIONAL", "UNTRIAGED"}


@dataclass
class NormalizeStats:
    dropped_no_account: int = 0
    dropped_malformed: int = 0
    samples: int = 0


def iso_utc(v: Any) -> str:
    """datetime / ISO 字符串 → `YYYY-MM-DDTHH:MM:SSZ`。解析不了返回空串。"""
    if v is None or v == "":
        return ""
    if isinstance(v, datetime):
        dt = v if v.tzinfo else v.replace(tzinfo=timezone.utc)
    else:
        s = str(v).strip()
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(s)
        except ValueError:
            return ""
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _account(raw_account: Any, arn: str) -> str:
    acct = str(raw_account or "").strip()
    if ACCOUNT_ID_RE.match(acct):
        return acct
    m = _ACCT_IN_ARN.match(arn or "")
    return m.group(1) if m else ""


def _float(v: Any) -> float | None:
    try:
        return None if v is None or v == "" else float(v)
    except (TypeError, ValueError):
        return None


# ─────────────────────────────────────────────────────────────────────────
# GuardDuty
# ─────────────────────────────────────────────────────────────────────────


def _gd_is_sample(service: Mapping[str, Any]) -> bool:
    """`CreateSampleFindings` 造的样例：`Service.AdditionalInfo.Value` 是 `{"sample":true}`。"""
    raw = ((service.get("AdditionalInfo") or {}).get("Value")) or ""
    try:
        return bool(json.loads(raw).get("sample")) if raw else False
    except (ValueError, AttributeError):
        return '"sample":true' in raw.replace(" ", "")


def _gd_resource(res: Mapping[str, Any], seq: Mapping[str, Any] | None) -> tuple[str, str, str, str]:
    """→ (resource_type, resource_id, resource_name, resource_arn)。"""
    rtype = str(res.get("ResourceType") or "")
    inst = res.get("InstanceDetails") or {}
    if inst.get("InstanceId"):
        name = next((t.get("Value", "") for t in inst.get("Tags") or [] if t.get("Key") == "Name"), "")
        return rtype or "Instance", str(inst["InstanceId"]), str(name), ""
    ak = res.get("AccessKeyDetails") or {}
    if ak.get("AccessKeyId") or ak.get("UserName"):
        return rtype or "AccessKey", str(ak.get("AccessKeyId") or ""), str(ak.get("UserName") or ""), ""
    for b in res.get("S3BucketDetails") or []:
        if b.get("Name"):
            return rtype or "S3Bucket", str(b["Name"]), str(b["Name"]), str(b.get("Arn") or "")
    eks = res.get("EksClusterDetails") or {}
    if eks.get("Name"):
        return rtype or "EKSCluster", str(eks["Name"]), str(eks["Name"]), str(eks.get("Arn") or "")
    ecs = res.get("EcsClusterDetails") or {}
    if ecs.get("Name"):
        return rtype or "ECSCluster", str(ecs["Name"]), str(ecs["Name"]), str(ecs.get("Arn") or "")
    lam = res.get("LambdaDetails") or {}
    if lam.get("FunctionName"):
        return rtype or "Lambda", str(lam["FunctionName"]), str(lam["FunctionName"]), str(lam.get("FunctionArn") or "")
    rds = res.get("RdsDbInstanceDetails") or {}
    if rds.get("DbInstanceIdentifier") or rds.get("DbClusterIdentifier"):
        rid = str(rds.get("DbInstanceIdentifier") or rds.get("DbClusterIdentifier"))
        return rtype or "RDSDBInstance", rid, rid, str(rds.get("DbInstanceArn") or "")
    if seq:
        # 攻击序列：资源在 Sequence.Resources 里，取第一个当代表，数量另记。
        first = next(iter(seq.get("Resources") or []), {}) or {}
        return rtype or "AttackSequence", str(first.get("Uid") or ""), str(first.get("Uid") or ""), ""
    return rtype, "", "", ""


def _gd_ips(service: Mapping[str, Any], seq: Mapping[str, Any] | None) -> tuple[str, ...]:
    """攻击方 / 远端 IP（只收 IPv4 字面量，最多 5 个）。隐私开关决定 IM 里显示不显示。"""
    ips: list[str] = []
    action = service.get("Action") or {}
    for key in ("NetworkConnectionAction", "AwsApiCallAction", "KubernetesApiCallAction", "RdsLoginAttemptAction"):
        rip = ((action.get(key) or {}).get("RemoteIpDetails") or {}).get("IpAddressV4")
        if rip:
            ips.append(str(rip))
    for d in (action.get("PortProbeAction") or {}).get("PortProbeDetails") or []:
        rip = (d.get("RemoteIpDetails") or {}).get("IpAddressV4")
        if rip:
            ips.append(str(rip))
    for ep in (seq or {}).get("Endpoints") or []:
        if ep.get("Ip"):
            ips.append(str(ep["Ip"]))
    out: list[str] = []
    for ip in ips:
        if _IPV4.match(ip) and ip not in out:
            out.append(ip)
    return tuple(out[:5])


def normalize_guardduty(raw: Mapping[str, Any], stats: NormalizeStats | None = None) -> Finding | None:
    stats = stats or NormalizeStats()
    arn = str(raw.get("Arn") or "")
    if not arn:
        stats.dropped_malformed += 1
        return None
    acct = _account(raw.get("AccountId"), arn)
    if not acct:
        stats.dropped_no_account += 1
        return None
    service = raw.get("Service") or {}
    seq = ((service.get("Detection") or {}).get("Sequence")) or None
    ftype = str(raw.get("Type") or "")
    is_seq = ftype.startswith("AttackSequence:") or bool(seq)
    score = _float(raw.get("Severity"))
    rtype, rid, rname, rarn = _gd_resource(raw.get("Resource") or {}, seq)
    assoc = str(raw.get("AssociatedAttackSequenceArn") or "")
    sample = _gd_is_sample(service)
    if sample:
        stats.samples += 1
    region = str(raw.get("Region") or "")
    fid = str(raw.get("Id") or "")
    console = (
        f"https://{region}.console.aws.amazon.com/guardduty/home?region={region}"
        f"#/findings?macros=current&fId={fid}" if region and fid else ""
    )
    return Finding(
        key=arn,
        service=Service.GUARDDUTY.value,
        account_id=acct,
        region=region,
        level=gd_level(score),
        score=score,
        title=str(raw.get("Title") or ftype),
        type=ftype,
        created_at=iso_utc(raw.get("CreatedAt")),
        updated_at=iso_utc(raw.get("UpdatedAt")),
        last_seen_at=iso_utc(service.get("EventLastSeen") or raw.get("UpdatedAt")),
        resource_type=rtype,
        resource_id=rid,
        resource_name=rname,
        # 攻击序列：成员 finding 带 AssociatedAttackSequenceArn，序列自己的这个字段等于自己的 ARN（实测）。
        group_key=f"gd#seq#{assoc}" if assoc else f"gd#one#{arn}",
        count=int(service.get("Count") or 1),
        attack_sequence_arn=assoc,
        is_attack_sequence=is_seq,
        signal_count=len((seq or {}).get("Signals") or []),
        sample=sample,
        ips=_gd_ips(service, seq),
        resource_arn=rarn,
        console_url=console,
        description=str(raw.get("Description") or "")[:2000],
    )


# ─────────────────────────────────────────────────────────────────────────
# Inspector
# ─────────────────────────────────────────────────────────────────────────


def _insp_resource(res: Mapping[str, Any]) -> tuple[str, str, str]:
    """→ (resource_type, resource_id, resource_name)。id 用 Inspector 给的（EC2 是实例 ID，其余是 ARN）。"""
    rtype = str(res.get("type") or "")
    rid = str(res.get("id") or "")
    det = res.get("details") or {}
    name = ""
    if det.get("awsLambdaFunction"):
        name = str(det["awsLambdaFunction"].get("functionName") or "")
    elif det.get("awsEc2Instance"):
        name = str((res.get("tags") or {}).get("Name") or "")
    elif det.get("awsEcrContainerImage"):
        img = det["awsEcrContainerImage"]
        tags = img.get("imageTags") or []
        name = f"{img.get('repositoryName', '')}:{tags[0]}" if tags else str(img.get("repositoryName") or "")
    if not name and rid.startswith("arn:"):
        name = rid.rsplit(":", 1)[-1].rsplit("/", 1)[-1]
    return rtype, rid, name or rid


def _max_cvss(pvd: Mapping[str, Any]) -> float | None:
    scores = [_float(c.get("baseScore")) for c in pvd.get("cvss") or []]
    scores = [s for s in scores if s is not None]
    return max(scores) if scores else None


def _runtime(pvd: Mapping[str, Any]) -> str:
    """`vulnerablePackages[].runtimeReachability`：REACHABLE / NOT_REACHABLE / UNKNOWN（API 参考）。

    多个包取「最坏」：任一 REACHABLE → yes；全部 NOT_REACHABLE → no；其余 unknown。
    老 botocore 的模型里没有这个字段，解析器会把它丢掉 → 恒为 unknown（不是 no）。
    """
    vals = [str(p.get("runtimeReachability") or "").upper() for p in pvd.get("vulnerablePackages") or []]
    if any(v == "REACHABLE" for v in vals):
        return Reach.YES.value
    if vals and all(v == "NOT_REACHABLE" for v in vals):
        return Reach.NO.value
    return Reach.UNKNOWN.value


def _adjusted_av(raw: Mapping[str, Any]) -> bool:
    adj = (((raw.get("inspectorScoreDetails") or {}).get("adjustedCvss") or {}).get("adjustments")) or []
    return any(str(a.get("metric") or "").lower() == "attackvector" for a in adj)


def normalize_inspector(raw: Mapping[str, Any], stats: NormalizeStats | None = None) -> Finding | None:
    stats = stats or NormalizeStats()
    arn = str(raw.get("findingArn") or "")
    if not arn:
        stats.dropped_malformed += 1
        return None
    acct = _account(raw.get("awsAccountId"), arn)
    if not acct:
        stats.dropped_no_account += 1
        return None
    sev = str(raw.get("severity") or "").upper()
    if sev not in _INSPECTOR_LEVELS:
        stats.dropped_malformed += 1
        return None
    res = next(iter(raw.get("resources") or []), {}) or {}
    rtype, rid, rname = _insp_resource(res)
    pvd = raw.get("packageVulnerabilityDetails") or {}
    vuln = str(pvd.get("vulnerabilityId") or "").strip()
    pkgs = pvd.get("vulnerablePackages") or []
    pkg = next(iter(pkgs), {}) or {}
    ftype = str(raw.get("type") or "")
    region = str(res.get("region") or "") or (arn.split(":")[3] if arn.count(":") >= 4 else "")
    public = Reach.UNKNOWN.value
    public_src = ""
    if rtype == "AWS_EC2_INSTANCE" and _adjusted_av(raw):
        public, public_src = Reach.NO.value, "adjusted_cvss"
    epss = _float((raw.get("epss") or {}).get("score"))
    # 合并键：软件包漏洞按漏洞编号（CVE-* / GHSA-* …）；其余（网络可达、代码漏洞）各自一条。
    group = f"insp#vuln#{vuln}" if ftype == "PACKAGE_VULNERABILITY" and vuln else f"insp#one#{arn}"
    fid = arn.rsplit("/", 1)[-1]
    console = (
        f"https://{region}.console.aws.amazon.com/inspector/v2/home?region={region}"
        f"#/findings/all?findingArn={arn}" if region and fid else ""
    )
    return Finding(
        key=arn,
        service=Service.INSPECTOR.value,
        account_id=acct,
        region=region,
        level=sev,
        score=_float(raw.get("inspectorScore")),
        title=str(raw.get("title") or vuln or ftype),
        type=ftype,
        created_at=iso_utc(raw.get("firstObservedAt")),
        updated_at=iso_utc(raw.get("updatedAt")),
        last_seen_at=iso_utc(raw.get("lastObservedAt") or raw.get("updatedAt")),
        resource_type=rtype,
        resource_id=rid,
        resource_name=rname,
        group_key=group,
        vulnerability_id=vuln,
        package_name=str(pkg.get("name") or ""),
        package_version=str(pkg.get("version") or ""),
        fixed_in=str(pkg.get("fixedInVersion") or ""),
        cvss=_max_cvss(pvd),
        epss=epss,
        exploit_available=str(raw.get("exploitAvailable") or ""),
        fix_available=str(raw.get("fixAvailable") or ""),
        public_reachable=public,
        public_reach_source=public_src,
        runtime_reachable=_runtime(pvd),
        resource_arn=rid if rid.startswith("arn:") else "",
        console_url=console,
        description=str(raw.get("description") or "")[:2000],
    )


def reachable_instances(network_findings: Iterable[Mapping[str, Any]]) -> set[tuple[str, str]]:
    """NETWORK_REACHABILITY finding → `{(账号, 实例 ID)}`。只收 ACTIVE 的、资源是 EC2 的。"""
    out: set[tuple[str, str]] = set()
    for raw in network_findings:
        if str(raw.get("type") or "") != "NETWORK_REACHABILITY":
            continue
        if str(raw.get("status") or "ACTIVE").upper() != "ACTIVE":
            continue
        arn = str(raw.get("findingArn") or "")
        acct = _account(raw.get("awsAccountId"), arn)
        for res in raw.get("resources") or []:
            if str(res.get("type") or "") == "AWS_EC2_INSTANCE" and res.get("id") and acct:
                out.add((acct, str(res["id"])))
    return out


def apply_reachability(findings: Iterable[Finding], reachable: set[tuple[str, str]]) -> list[Finding]:
    """依据 ①：有网络可达 finding 的实例 → 公网可达 = yes。优先级高于 adjusted_cvss 的 no。"""
    out: list[Finding] = []
    for f in findings:
        if (
            f.service == Service.INSPECTOR.value
            and f.resource_type == "AWS_EC2_INSTANCE"
            and (f.account_id, f.resource_id) in reachable
        ):
            f = replace(f, public_reachable=Reach.YES.value, public_reach_source="network_reachability")
        out.append(f)
    return out
