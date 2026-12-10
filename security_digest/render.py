"""日报卡片渲染。模型不产出任何链接和 @ 语法，卡片由这里按字段拼出来。

- 飞书：卡片 JSON 2.0（`render_feishu`）。
- Slack / 钉钉：markdown（`render_markdown`），走现有 `send_markdown`。

所有来自 finding 的文本都过 `esc()`：资源标签、函数名、User-Agent 可能被攻击方控制，
不能让它们变成链接、@所有人或改版式。
"""

from __future__ import annotations

import re
from typing import Any

from security_digest.domain.digest import Digest, DigestItem
from security_digest.summarize import Summary

T: dict[str, dict[str, str]] = {
    "title": {"zh": "🛡 安全日报 · {date}", "en": "🛡 Security digest · {date}"},
    "subtitle": {"zh": "{when} · GuardDuty ≥ {gd} · Inspector ≥ {insp}",
                 "en": "{when} · GuardDuty ≥ {gd} · Inspector ≥ {insp}"},
    "counts": {"zh": "**今日新增 {new} · 变化 {changed} · 仍未处理 {backlog}**",
               "en": "**New {new} · Changed {changed} · Still open {backlog}**"},
    "below": {"zh": "GuardDuty 另有「{level}」级 {n} 条未达门槛（挖矿、凭证外泄多在这一档）",
              "en": "GuardDuty has {n} more {level} finding(s) below the threshold"},
    "samples": {"zh": "其中 {n} 条是 GuardDuty 样例（测试数据，不是真实事件）",
                "en": "{n} of them are GuardDuty sample findings (test data)"},
    "ignored_new_hits": {"zh": "忽略规则新命中 {n} 条（按漏洞编号忽略之后新出现的资源，已归入忽略，不逐条报）",
                         "en": "{n} new resource(s) matched an ignored vulnerability ID (counted as ignored, not listed)"},
    "ignore_error": {"zh": "忽略清单没读出来，本期没有排除已忽略的条目",
                     "en": "The ignore list could not be read; ignored items are not excluded this time"},
    "coverage": {"zh": "覆盖：{parts}", "en": "Coverage: {parts}"},
    "cov_org": {"zh": "组织 {org}", "en": "org {org}"},
    "cov_accounts": {"zh": "{n} 个账号", "en": "{n} accounts"},
    "cov_regions": {"zh": "{svc} {n} 个区域", "en": "{svc} {n} regions"},
    "outside": {"zh": "未覆盖：{n} 个已接入账号不在这个组织（跨 payer，一期不支持）",
                "en": "Not covered: {n} onboarded account(s) outside this organization"},
    "problem_account": {"zh": "⚠ {svc}：没读到任何数据 —— {why}", "en": "⚠ {svc}: no data was read — {why}"},
    "problem_regions": {"zh": "⚠ {svc}：{regions} 读取失败（{why}），这些区域的情况未知",
                        "en": "⚠ {svc}: {regions} failed ({why}); those regions are unknown"},
    "problem_regions_one": {"zh": "⚠ {svc}：{regions} 读取失败（{why}），这个区域的情况未知",
                            "en": "⚠ {svc}: {regions} failed ({why}); that region is unknown"},
    "problem_no_admin": {"zh": "⚠ {svc}：{regions} 没有委派管理员，这些区域的 finding 没汇总过来，情况未知",
                         "en": "⚠ {svc}: {regions} have no delegated administrator; findings there are unknown"},
    "problem_no_admin_one": {"zh": "⚠ {svc}：{regions} 没有委派管理员，这个区域的 finding 没汇总过来，情况未知",
                             "en": "⚠ {svc}: {regions} has no delegated administrator; findings there are unknown"},
    "problem_no_region": {"zh": "⚠ {svc}：所有区域都没开这个服务，本期没有它的数据",
                          "en": "⚠ {svc}: not enabled in any region, so there is no data from it"},
    "no_data": {"zh": "**本期没读到任何数据**，所以不能说「没有高危发现」。原因见上。",
                "en": "**No data was read this time**, so this is not an all-clear. See above."},
    "ai": {"zh": "**AI 总结**：{text}", "en": "**AI summary**: {text}"},
    "no_ai": {"zh": "本期无 AI 总结（{why}），下面是按字段整理的列表。",
              "en": "No AI summary this time ({why}); the list below is built from the fields."},
    "sec_fresh": {"zh": "**需优先处理**", "en": "**Needs attention**"},
    "sec_backlog_first": {"zh": "**此前就存在、仍未处理**（首期列出，之后每期只给数字）",
                          "en": "**Already open before** (listed in the first issue only)"},
    "none": {"zh": "今日没有新增或变化。", "en": "Nothing new or changed today."},
    "more": {"zh": "其余 {n} 条 → 在 NotiOps 查看全部", "en": "{n} more → see all in NotiOps"},
    "button": {"zh": "在 NotiOps 查看全部", "en": "Open in NotiOps"},
    "btn_explain": {"zh": "详情", "en": "Details"},
    "btn_ignore": {"zh": "忽略", "en": "Ignore"},
    "advice": {"zh": "建议：{text}", "en": "Advice: {text}"},
    "footer": {"zh": "NotiOps 只读，不改 AWS 里的 finding 状态。结论只是建议，请以控制台为准。",
               "en": "NotiOps is read-only and never changes findings in AWS. Verdicts are suggestions."},
    "sample_tag": {"zh": "（样例）", "en": " (sample)"},
    "signals": {"zh": "{n} 个攻击信号", "en": "{n} signals"},
    "exploit": {"zh": "有公开利用代码", "en": "exploit available"},
    "fixed_in": {"zh": "修复版本 {v}", "en": "fixed in {v}"},
    "fix_yes": {"zh": "有补丁", "en": "fix available"},
    "public": {"zh": "公网可达 {v}", "en": "internet-reachable: {v}"},
    "runtime": {"zh": "进程在运行 {v}", "en": "in use: {v}"},
    "epss": {"zh": "EPSS {v}", "en": "EPSS {v}"},
    "ips": {"zh": "相关 IP：{v}", "en": "IPs: {v}"},
    "not_onboarded": {"zh": "（未接入）", "en": " (not onboarded)"},
    "and_more_accounts": {"zh": " 等 {n} 个账号", "en": " and {n} more accounts"},
}
LEVEL = {"CRITICAL": {"zh": "严重", "en": "Critical"}, "HIGH": {"zh": "高", "en": "High"},
         "MEDIUM": {"zh": "中", "en": "Medium"}, "LOW": {"zh": "低", "en": "Low"},
         "INFORMATIONAL": {"zh": "提示", "en": "Informational"}}
VERDICT = {"impact": ({"zh": "有影响", "en": "Impact"}, "red"),
           "no_impact": ({"zh": "无影响", "en": "No impact"}, "green"),
           "uncertain": ({"zh": "不确定", "en": "Uncertain"}, "orange")}
REACH = {"yes": {"zh": "是", "en": "yes"}, "no": {"zh": "否", "en": "no"}, "unknown": {"zh": "未知", "en": "unknown"}}
RESOURCE = {"AWS_LAMBDA_FUNCTION": ("个", "Lambda"), "AWS_EC2_INSTANCE": ("台", "EC2"),
            "AWS_ECR_CONTAINER_IMAGE": ("个", "ECR 镜像"), "Instance": ("台", "EC2"),
            "AccessKey": ("个", "访问密钥"), "S3Bucket": ("个", "S3 桶"), "EKSCluster": ("个", "EKS 集群"),
            "ECSCluster": ("个", "ECS 集群"), "Lambda": ("个", "Lambda"), "RDSDBInstance": ("个", "RDS"),
            "mixed": ("个", "资源")}
RESOURCE_EN = {"AWS_LAMBDA_FUNCTION": "Lambda", "AWS_EC2_INSTANCE": "EC2", "AWS_ECR_CONTAINER_IMAGE": "ECR image",
               "Instance": "EC2", "AccessKey": "access key", "S3Bucket": "S3 bucket", "mixed": "resources"}
ACCOUNT_STATE = {
    "not_onboarded": {"zh": "委派管理员账号未接入 NotiOps", "en": "the delegated admin is not onboarded"},
    "disabled": {"zh": "委派管理员账号被停用", "en": "the delegated admin is disabled"},
    "cross_account_locked": {"zh": "单账号部署，跨账号已关闭", "en": "cross-account access is off"},
    "assume_failed": {"zh": "进不去委派管理员账号", "en": "cannot assume the read-only role"},
    "regions_failed": {"zh": "列不出区域", "en": "cannot list regions"},
}
REGION_STATUS = {"access_denied": {"zh": "权限不足", "en": "access denied"},
                 "throttled": {"zh": "被限流", "en": "throttled"}, "error": {"zh": "读取失败", "en": "read error"}}
NO_AI = {"no_items": {"zh": "没有需要总结的条目", "en": "nothing to summarise"}}


def no_ai_reason(reason: str) -> dict[str, str]:
    """Summary.reason（异常类名 / not_json / empty …）→ 卡片上给人看的话。"""
    r = str(reason or "")
    if r in NO_AI:
        return NO_AI[r]
    if "Throttl" in r or "Quota" in r or "TooManyRequests" in r:
        return {"zh": "模型被限流或没有配额", "en": "the model was throttled or has no quota"}
    if "AccessDenied" in r or "Unauthorized" in r or "Forbidden" in r:
        return {"zh": "没有模型调用权限", "en": "no permission to call the model"}
    if r in ("not_json", "empty", "bad_json", "invalid"):
        return {"zh": "模型没有返回可用结果", "en": "the model returned nothing usable"}
    return {"zh": "模型调用失败", "en": "the model call failed"}


def _l(locale: str) -> str:
    return "zh" if str(locale).lower().startswith("zh") else "en"


def t(key: str, locale: str, **kw: Any) -> str:
    return T[key][_l(locale)].format(**kw)


_MD_SPECIAL = re.compile(r"([\\`*_~\[\]<>|#])")


def esc(s: Any) -> str:
    """finding 里的文本 → 安全的飞书 / Slack markdown 片段（不能变成链接、@、格式）。"""
    v = str(s or "")
    v = re.sub(r"(?i)https?://", "", v)
    v = v.replace("@", "＠")
    v = _MD_SPECIAL.sub(r"\\\1", v)
    return re.sub(r"\s+", " ", v).strip()


#: 纯文本消息（飞书 text、Slack text、钉钉）里能变成 @ 或控制序列的写法。
_PLAIN_DROP = re.compile(r"<at\b[^>]*>.*?</at>|<at\b[^>]*>|</at>|<![^>]*>|<@[^>]*>", re.I | re.S)


def plain(s: Any, limit: int = 200) -> str:
    """finding 文本 / 用户填的原因 → 能放进纯文本消息的一段（不能 @ 人、不能 @所有人、不能变链接）。

    飞书 text 认 `<at user_id="…">`，Slack 认 `<!channel>` `<@U…>`，钉钉认 `@all` / `@所有人`：
    先整段去掉这些标签，再把剩下的 `<` `>` `@` 换成全角，最后截到 `limit` 个字。
    """
    v = _PLAIN_DROP.sub("", str(s or ""))
    v = re.sub(r"(?i)https?://", "", v)
    v = v.replace("<", "＜").replace(">", "＞").replace("@", "＠")
    v = re.sub(r"\s+", " ", v).strip()
    return v[:limit]


def _when(d: Digest, locale: str) -> str:
    if d.tz == "Asia/Shanghai":
        return f"北京时间 {d.local_time}" if _l(locale) == "zh" else f"{d.local_time} Beijing time"
    return f"{d.local_time} {d.tz}"


def _accounts(i: DigestItem, locale: str, show_names: bool) -> str:
    names = []
    for a in i.accounts[:2]:
        label = (a.name if show_names and a.name else a.account_id)
        names.append(esc(label) + ("" if a.onboarded else t("not_onboarded", locale)))
    s = "、".join(names) if _l(locale) == "zh" else ", ".join(names)
    if len(i.accounts) > 2:
        s += t("and_more_accounts", locale, n=len(i.accounts))
    return s


def _resources(i: DigestItem, locale: str) -> str:
    if i.is_attack_sequence:
        return "攻击序列" if _l(locale) == "zh" else "attack sequence"
    n = i.resource_count or i.finding_count
    if _l(locale) == "zh":
        unit, name = RESOURCE.get(i.resource_type, ("个", i.resource_type or "资源"))
        return f"{n} {unit} {name}"
    return f"{n} {RESOURCE_EN.get(i.resource_type, i.resource_type or 'resources')}"


def item_lines(i: DigestItem, s: Summary, locale: str, *, show_names: bool, show_ips: bool,
               color: bool = True) -> list[str]:
    lc = _l(locale)
    v = s.items.get(i.no) if s.ok else None
    tag = ""
    if v:
        label, c = VERDICT[v.verdict]
        tag = f"<font color='{c}'>[{label[lc]}]</font> " if color else f"[{label[lc]}] "
    head = f"**{i.no}** {tag}**{esc(i.headline)}**"
    if i.package_name:
        head += f"（{esc(i.package_name)}）" if lc == "zh" else f" ({esc(i.package_name)})"
    if i.finding_count > 1 and i.is_attack_sequence:
        head += f" × {i.finding_count}"
    if i.sample:
        head += t("sample_tag", locale)
    where = " · ".join(x for x in (_accounts(i, locale, show_names), _resources(i, locale),
                                    esc(", ".join(i.regions[:3]) + (" …" if len(i.regions) > 3 else ""))) if x)
    facts: list[str] = []
    if i.service == "inspector":
        if i.exploit_available == "YES":
            facts.append(t("exploit", locale))
        if i.fixed_in:
            facts.append(t("fixed_in", locale, v=esc(i.fixed_in)))
        elif i.fix_available == "YES":
            facts.append(t("fix_yes", locale))
        facts.append(t("public", locale, v=REACH.get(i.public_reachable, REACH["unknown"])[lc]))
        if i.runtime_reachable != "unknown":
            facts.append(t("runtime", locale, v=REACH[i.runtime_reachable][lc]))
        if i.epss is not None:
            facts.append(t("epss", locale, v=f"{i.epss * 100:.1f}%"))
    elif i.signal_count:
        facts.append(t("signals", locale, n=i.signal_count))
    lines = [head, where]
    if facts:
        lines.append(" · ".join(facts))
    if show_ips and i.ips:
        lines.append(t("ips", locale, v=esc(", ".join(i.ips))))
    if v and v.advice:
        lines.append(t("advice", locale, text=esc(v.advice)))
    return lines


def _header_lines(d: Digest, s: Summary, locale: str, color: bool) -> list[list[str]]:
    lc = _l(locale)
    grey = (lambda x: f"<font color='grey'>{x}</font>") if color else (lambda x: x)
    red = (lambda x: f"<font color='red'>{x}</font>") if color else (lambda x: x)
    blocks: list[list[str]] = []
    first = [t("counts", locale, **d.counts)]
    if d.below_threshold:
        first.append(t("below", locale, n=d.below_threshold, level=LEVEL["HIGH"][lc]))
    if d.samples:
        first.append(grey(t("samples", locale, n=d.samples)))
    if d.ignored_new_hits:
        first.append(grey(t("ignored_new_hits", locale, n=d.ignored_new_hits)))
    if d.ignore_error:
        first.append(red(t("ignore_error", locale)))
    blocks.append(first)
    parts = []
    if d.coverage.get("org_id"):
        parts.append(t("cov_org", locale, org=esc(d.coverage["org_id"])))
    if d.coverage.get("org_accounts") is not None:
        parts.append(t("cov_accounts", locale, n=d.coverage["org_accounts"]))
    for svc, name in (("guardduty", "GuardDuty"), ("inspector", "Inspector")):
        if svc in d.coverage.get("ok_services", []):
            parts.append(t("cov_regions", locale, svc=name, n=d.coverage["regions_ok"].get(svc, 0)))
    cov = [grey(t("coverage", locale, parts=" · ".join(parts)))] if parts else []
    if d.coverage.get("outside_org"):
        cov.append(grey(t("outside", locale, n=d.coverage["outside_org"])))
    for p in d.problems:
        svc = "GuardDuty" if p["service"] == "guardduty" else "Inspector"
        # 只有一个区域时说「这个区域」（detail 是逗号分隔的区域列表）
        one = "_one" if len([r for r in str(p.get("detail") or "").split(",") if r]) == 1 else ""
        if p["kind"] == "account":
            why = ACCOUNT_STATE.get(p["code"], {"zh": p["code"], "en": p["code"]})[lc]
            cov.append(red(t("problem_account", locale, svc=svc, why=why)))
        elif p["kind"] == "no_admin":
            cov.append(red(t("problem_no_admin" + one, locale, svc=svc, regions=esc(p["detail"]))))
        elif p["kind"] == "no_region":
            cov.append(red(t("problem_no_region", locale, svc=svc)))
        else:
            why = "、".join(REGION_STATUS.get(c, {"zh": c, "en": c})[lc] for c in p["code"].split(","))
            cov.append(red(t("problem_regions" + one, locale, svc=svc, regions=esc(p["detail"]), why=why)))
    if cov:
        blocks.append(cov)
    if not d.has_data:
        blocks.append([red(t("no_data", locale))])
    elif d.items:
        if s.ok and s.overview:
            blocks.append([t("ai", locale, text=esc(s.overview))])
        elif not s.ok:
            why = no_ai_reason(s.reason)[lc]
            blocks.append([grey(t("no_ai", locale, why=esc(why)))])
    return blocks


def _sections(d: Digest) -> list[tuple[str, list[DigestItem]]]:
    fresh = [i for i in d.items if i.cls != "backlog"]
    old = [i for i in d.items if i.cls == "backlog"]
    out = []
    if fresh:
        out.append(("sec_fresh", fresh))
    if old:
        out.append(("sec_backlog_first", old))
    return out


def card_template(d: Digest, s: Summary) -> str:
    if not d.has_data or d.problems:
        return "grey" if not d.has_data else "orange"
    if any(s.ok and (s.items.get(i.no) and s.items[i.no].verdict == "impact") for i in d.items):
        return "red"
    if d.items:
        return "orange"
    return "green"


def _item_buttons(i: DigestItem, locale: str) -> dict:
    """每一条下面的 [详情] [忽略]。回调值只带编号，处理在 IM worker 的 `sec_*` 分支。

    [忽略] 不直接忽略：原因必填，而卡片上没有输入框，所以它只在话题里回一句该怎么写。
    """
    no = i.no if re.fullmatch(r"#\d{4}-\d{1,3}", i.no or "") else ""

    def btn(label: str, action: str) -> dict:
        return {"tag": "column", "width": "auto", "elements": [{
            "tag": "button", "text": {"tag": "plain_text", "content": t(label, locale)},
            "type": "default", "size": "small",
            "behaviors": [{"type": "callback", "value": {"action": action, "no": no}}]}]}

    return {"tag": "column_set", "flex_mode": "none", "horizontal_spacing": "small",
            "columns": [btn("btn_explain", "sec_explain"), btn("btn_ignore", "sec_ignore_hint")]}


def render_feishu(d: Digest, s: Summary, *, locale: str = "zh", show_names: bool = True,
                  show_ips: bool = False, web_url: str = "") -> dict:
    lc = _l(locale)
    els: list[dict] = []
    for block in _header_lines(d, s, locale, color=True):
        els.append({"tag": "markdown", "content": "\n".join(block)})
    if d.has_data:
        els.append({"tag": "hr"})
        if d.items:
            for heading, part in _sections(d):
                els.append({"tag": "markdown", "content": t(heading, locale)})
                for i in part:
                    els.append({"tag": "markdown", "content": "\n".join(
                        item_lines(i, s, locale, show_names=show_names, show_ips=show_ips))})
                    els.append(_item_buttons(i, locale))
            if d.more:
                els.append({"tag": "markdown", "content": f"<font color='grey'>{t('more', locale, n=d.more)}</font>"})
        else:
            els.append({"tag": "markdown", "content": t("none", locale)})
    if web_url:
        els.append({"tag": "button", "text": {"tag": "plain_text", "content": t("button", locale)},
                    "type": "primary_filled",
                    "behaviors": [{"type": "open_url", "default_url": web_url, "pc_url": web_url,
                                   "android_url": web_url, "ios_url": web_url}]})
    els.append({"tag": "markdown", "content": f"<font color='grey'>{t('footer', locale)}</font>",
                "text_size": "notation"})
    th = d.thresholds
    return {
        "schema": "2.0",
        "config": {"update_multi": True, "width_mode": "fill"},
        "header": {
            "title": {"tag": "plain_text", "content": t("title", locale, date=d.date)},
            "subtitle": {"tag": "plain_text", "content": t(
                "subtitle", locale, when=_when(d, locale),
                gd=LEVEL.get(str(th.get("guardduty") or "CRITICAL"), LEVEL["CRITICAL"])[lc],
                insp=LEVEL.get(str(th.get("inspector") or "CRITICAL"), LEVEL["CRITICAL"])[lc])},
            "template": card_template(d, s),
        },
        "body": {"elements": els},
    }


def render_markdown(d: Digest, s: Summary, *, locale: str = "zh", show_names: bool = True,
                    show_ips: bool = False, web_url: str = "") -> str:
    """Slack / 钉钉用的同一份内容（没有颜色和按钮）。"""
    out = [f"### {t('title', locale, date=d.date)}", t("subtitle", locale, when=_when(d, locale),
           gd=LEVEL.get(str(d.thresholds.get("guardduty") or "CRITICAL"), LEVEL["CRITICAL"])[_l(locale)],
           insp=LEVEL.get(str(d.thresholds.get("inspector") or "CRITICAL"), LEVEL["CRITICAL"])[_l(locale)]), ""]
    for block in _header_lines(d, s, locale, color=False):
        out += block + [""]
    if d.has_data:
        if d.items:
            for heading, part in _sections(d):
                out += ["", t(heading, locale)]
                for i in part:
                    out += ["", *item_lines(i, s, locale, show_names=show_names, show_ips=show_ips, color=False)]
            if d.more:
                out += ["", t("more", locale, n=d.more)]
        else:
            out.append(t("none", locale))
    if web_url:
        out += ["", f"[{t('button', locale)}]({web_url})"]
    out += ["", t("footer", locale)]
    return "\n".join(out)
