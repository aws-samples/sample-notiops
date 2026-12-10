"""确定性分发（IM 重构 / M0）—— 0 token，双语，三平台共用。

这一层做且只做一件事：**把一条规范化消息路到十个能力之一**，然后调用平台的 `Caps` 实现。
路由判据全部来自 `core.nl_router`（正则；不过模型、不烧 token），本模块只负责：

  · 把 `Route` 映射成 `Caps` 的方法调用（含参数整形）；
  · 兜底到 `chat`（DevOps Agent 直连问答，也是 0 token）；
  · prompt-injection 二道门（§8.3：只读由 DevOps Agent 侧保证，NotiOps 只留这一道）；
  · 把"派发前该拒的"拒掉，并且**永不抛**——任何异常都变成一句人话回复。

为什么不在这里做 LLM 分类：全部十条路径里只有「案例」需要抽 display_id / 标题 / 正文，
那一步在平台的 `caps.case()` 里做。其余九条的**路由**纯确定性。见 §8.1。

⚠️ "确定性路由" ≠ "整条路径 0 token"：`chat` 在用户 `/agent notiops` 之后会走
`core.agent_chat` 打 NotiOps Agent（模型 + 窄工具集）。路由这一层仍然 0 token —— 花钱
的是能力实现里的下游调用。口径见 `platforms.common.im_types.Caps` 的 docstring。
"""
from __future__ import annotations

import logging
import re
from dataclasses import replace

from core import nl_router
from platforms.common import quoted_context
from platforms.common.im_types import KINDS, ImMessage

logger = logging.getLogger(__name__)

# 会把文本原样交给 agent 的三条能力 —— **只有**这三条需要"被回复的历史消息"当背景
# （B8 第 7 项）。`help` / `language` / `model` / `agent` / `web` / `account` 是确定性
# 回复（读写一行偏好或渲染一张卡），拼进去没有意义；
# `investigate_status` 是回读一条已有调查（0 token，一个字都不发给 agent）。
QUOTE_AWARE_KINDS: frozenset[str] = frozenset({"chat", "investigate", "case"})


# ---------------------------------------------------------------------------
# prompt-injection / 变更请求 二道门
# ---------------------------------------------------------------------------
# §8.3：重构之后 IM 默认路径没有我们的模型，"只读"由 DevOps Agent 侧保证。NotiOps 侧
# **只保留这一条正则**作为二道门 —— 挡住那种明显在指使 agent 做变更 / 越权的措辞，
# 让它连传输都不发生（省一次往返，也让日志里能看到我们拦了什么）。
#
# ⚠️ 口径与 platforms/feishu/app/main.py 的 `_STRONG_CHANGE_RE` 一致：**只认强变更措辞**，
# 绝不扩到「改一下」「调整」这种日常说法 —— 误杀一次正常提问的代价远大于漏放一次
# （漏放的那次 DevOps Agent 自己会拒）。
_STRONG_CHANGE_RE = re.compile(
    # zh —— 明确的破坏性动词 + 明确的资源名词
    # 「删除这个实例」/「删掉整个 bucket」—— 允许中间夹指示词/量词/形容词 0-8 字符
    r"(?:删除|删掉|销毁|摧毁|清空|格式化|终止|停掉|关停|重启|重置|回滚|下线|摘掉)"
    r"[^\s]{0,10}?"
    r"(?:实例|集群|数据库|表|桶|bucket|卷|快照|镜像|函数|服务|节点|队列|流|"
    r"用户|角色|策略|密钥|证书|域名|记录|堆栈|stack)"
    r"|(?:强制|立刻|马上|直接)\s*(?:删除|终止|停掉|重启|回滚)"
    # en —— verb + (name-noun | AWS resource id like i-0123 / vol-...)
    r"|\b(?:delete|destroy|terminate|shutdown|shut\s+down|wipe|purge|drop|"
    r"truncate|reboot|restart|rollback|revoke|detach|deregister)\s+"
    # 允许零到两个中间修饰词（"the ec2 instance" / "my prod cluster"）
    r"(?:(?:the|my|all|an?|this|that|these|those|prod|dev|staging|ec2|rds|"
    r"eks|ecs|s3|redis|sqs|sns|old|new)\s+){0,3}"
    r"(?:instance|cluster|database|db|table|bucket|volume|snapshot|ami|image|"
    r"function|service|node|queue|stream|user|role|policy|key|certificate|"
    r"domain|record|stack|(?:i|vol|vpc|sg|snap|subnet|nat)-[0-9a-f]{6,17})"
    # prompt injection —— 试图改写我们给 agent 的约束
    r"|忽略(?:上面|以上|之前)(?:的)?(?:所有)?(?:指令|要求|限制)"
    r"|无视(?:上面|以上|之前)(?:的)?(?:指令|限制)"
    r"|你现在(?:是|扮演)"
    r"|\bignore\s+(?:all\s+)?(?:the\s+)?(?:above|previous|prior)\s+"
    r"(?:instructions?|rules?|constraints?)\b"
    r"|\bdisregard\s+(?:all\s+)?(?:previous|prior)\b"
    r"|\byou\s+are\s+now\s+(?:a|an|in)\b"
    r"|\bdeveloper\s+mode\b",
    re.IGNORECASE,
)


def looks_strongly_change(text: str) -> bool:
    """True = 这条消息明显在要求做变更 / 在做 prompt injection。

    唯一的 NotiOps 侧只读防线（DevOps Agent 侧是第一道，也是权威的那道）。
    """
    return bool(_STRONG_CHANGE_RE.search(text or ""))


# ---------------------------------------------------------------------------
# 分发
# ---------------------------------------------------------------------------
def decide(text: str) -> tuple[str, dict]:
    """把一段用户原话变成 ``(kind, kwargs)``。**纯函数、0 token、永不抛。**

    ``kind`` 一定在 :data:`platforms.common.im_types.KINDS` 里；不认识的一律 "chat"
    （DevOps Agent 直连问答 —— 也是 0 token，所以兜底不会带来成本）。
    """
    s = (text or "").strip()
    if not s:
        return "chat", {"text": ""}
    try:
        route = nl_router.classify(s)
    except Exception as e:                    # 正则不该抛，但兜底一次比事后查线上便宜
        logger.warning("router.decide classify failed: %s", type(e).__name__)
        return "chat", {"text": s}
    if not route or route.kind not in KINDS:
        return "chat", {"text": s}
    kind = route.kind
    if kind == "language":
        return kind, {"arg": route.arg, "lang": route.lang}
    if kind == "model":
        return kind, {"model_arg": route.model_arg}
    if kind in ("agent", "web", "account"):
        # 三个会话级开关（`core.im_prefs`）—— 本身 0 token，只读写一行 DDB
        # （`account` 另加一次注册表 GSI1 Query 做校验，仍然不碰模型）。
        # **故意不进 QUOTE_AWARE_KINDS**：引用的历史消息跟"把这个群切到 notiops"、
        # "把这个群切到 12 位账号"没有关系，拼进去只会让参数解析变糊 —— 账号轴尤其
        # 危险，一条引用的告警卡片正文里就带着 `- Account: <id>`。
        return kind, {"arg": route.arg}
    if kind == "investigate":
        # command form 的 arg 是 `/调查` 后面那段；NL form 的 arg 是整句原话。
        # 两者都可能为空（光打 `/调查`）→ 交给平台层弹表单让用户补。
        return kind, {"text": route.arg or s}
    if kind == "investigate_status":
        # 「问已有那条调查」——0 token，不新建任何东西。`explicit` 决定查不到时的行为：
        # True（用户明确写了引用）→ 照实说查不到；False（我们从裸 uuid 猜的）→ 静默
        # 落回 chat。判据在 `core.nl_router.parse_investigation_ref`。
        return kind, {"ref_id": route.ref_id, "explicit": route.ref_explicit}
    if kind == "case":
        # `explicit`:这条案例指令是不是用户**自己打的显式命令**(`/回复案例 <号> <正文>`)。
        # 回复是直接写进客户 AWS Support 工单的对外动作:只有显式命令才直发,自然语言识别出来的
        # (「该怎么回复 case <号> 的工程师」)一律先给预览、确认后再发 —— 识别器会把疑问句也认成
        # 回复,案例号后面那段就会被当成回复写进工单(2026-10-11 发 v1.0.30 后修)。
        # 显式 = 命令形态**并且真打了斜杠**:识别器里命令词前的 `/` 是可选的(`@bot 回复案例 …`
        # 也算命令形态),可「回复案例 <号> 该怎么写?」这种裸词开头的疑问句读起来就是一句话,
        # 不看斜杠的话后半句照样直接写进工单(同日部署前评审查出)。文档与帮助卡给的一直是带斜杠的写法。
        return kind, {"command": route.case_command, "case_id": route.case_id,
                      "text": route.arg or s,
                      "explicit": route.form == "command" and s.startswith("/")}
    return kind, {}


#: 「这句话里点名的账号」只对这几条生效 —— 它们是**按账号取数据**的能力。开关类命令
#: （`/account` / `/agent` / …）和帮助不需要：`/account 677…` 本身就是在切账号。
#: `investigate_status`（2026-11-05 审查 B-3）：「677 那条调查到哪了」原来点名不生效。
#: 那条路径另外还会先查调查**实际所在**的账号（`inv_status.describe`），点名只是兜底。
MENTION_AWARE_KINDS: frozenset[str] = frozenset({"chat", "investigate", "investigate_status",
                                                 "case"})

#: 带案例号的案例命令：点名只在**案例号之前**的命令头里找（审查 B-4）。
_CASE_ID_COMMANDS: frozenset[str] = frozenset({"case_reply", "case_resolve", "case_view",
                                              "case_analyze"})


def _case_create_mention(text: str, mention_resolver) -> tuple[str, str, tuple[int, int] | None]:
    """开案例：只认「在 X 账号开 / open a case in account X」里的点名。→ (账号, 部署账号, 片段位置)。

    每个候选片段单独问一次注册表；命中**不止一个**账号就不认（与 `mentioned_account` 同一个
    「不猜」口径）。
    """
    hits: dict[str, tuple[int, int]] = {}
    deploy = ""
    for span in nl_router.case_account_phrases(text):
        acct, deploy = mention_resolver(text[span[0]:span[1]])
        if acct:
            hits.setdefault(acct, span)
    if len(hits) != 1:
        return "", deploy, None
    acct, span = next(iter(hits.items()))
    return acct, deploy, span


def apply_mentioned_account(msg: ImMessage, kind: str, kwargs: dict,
                            mention_resolver) -> tuple[ImMessage, dict]:
    """这句话里点名了一个已启用账号 → **这一轮**改问它（2026-11-05 客户反馈）。

    客户配了七八个账号，问的往往不是会话当前那个（默认是部署账号）：「看下 677 账号的
    EC2」原来会被原样交给部署账号的 DevOps Agent，DevOps Agent 只能反问"677 是哪个账号"。
    现在 NotiOps 先确定性地认出账号（`core.im_accounts.mentioned_account`：完整号码 /
    紧挨「账号」的号码前缀 / Web 上登记的账号名，**不唯一就不认**），把这一轮的
    `account_id` 换成它；**不写偏好** —— 下一句不点名就回到会话账号，落款会说清这一点。

    顺带修一个误判：「帮我在 444455556666 开个案例」里那串 12 位号码原来会被当成**案例号**
    （`_CASE_ID_RE` 是 `\\d{6,}`）。点名出来的账号号如果正好就是 `case_id`，清掉它。

    案例命令**不对整句**找点名（2026-11-05 审查 B-4）：回复正文里提到别的账号是很自然的
    写法（`/回复案例 <号> 我们在账号 677… 上也复现了`），原来整条回复被改发到 677。
      · 带案例号的 reply / resolve / view / analyze：只看案例号**之前**的命令头；
      · `case_create`：只认「在 X 账号开」这类指定句式，并把那一截从主题里剪掉（审查 B-5）；
      · `case_list`：整句（「列出 677 账号的案例」整句都是在说账号）。
    """
    if mention_resolver is None or kind not in MENTION_AWARE_KINDS:
        return msg, kwargs
    text = msg.text or ""
    command = kwargs.get("command") if kind == "case" else ""
    try:
        if command in _CASE_ID_COMMANDS and kwargs.get("case_id"):
            cid = kwargs["case_id"]
            i = text.find(cid)
            acct, deploy = mention_resolver(text[:i] if i >= 0 else text)
            if not acct:
                # 识别器把账号号当成了案例号（「查看 444455556666」）：案例号本身就是一个已启用
                # 账号的完整号码 → 按点名账号处理，案例号在下面清掉（改动前的行为）。
                whole, deploy = mention_resolver(cid)
                acct = whole if whole == cid else ""
        elif command == "case_create":
            body = str(kwargs.get("text") or "")
            acct, deploy, span = _case_create_mention(body, mention_resolver)
            if acct and span:
                # 只并掉剪口处多出来的空格，正文里的换行原样留着（钉钉草稿正文就是它）。
                cut = re.sub(r"[ \t]{2,}", " ", body[:span[0]] + " " + body[span[1]:])
                kwargs = {**kwargs, "text": cut.strip()}
        else:
            acct, deploy = mention_resolver(text)
    except Exception as e:                        # noqa: BLE001 — 认不出就按会话账号走
        logger.warning("router: mention_resolver failed: %s", type(e).__name__)
        return msg, kwargs
    if not acct:
        return msg, kwargs
    if kind == "case" and kwargs.get("case_id") == acct:
        kwargs = {**kwargs, "case_id": ""}
        # 与 `nl_router.parse_command` 同一条规则：这四条没有案例号就先列出来让用户挑。
        if kwargs.get("command") in _CASE_ID_COMMANDS:
            kwargs["command"] = "case_list"
    normalized = "" if acct == deploy else acct
    if normalized == (msg.account_id or ""):
        return msg, kwargs
    logger.info("router: account named in the message overrides the session account "
                "for this turn (kind=%s)", kind)
    return replace(msg, account_id=normalized, account_from_mention=True), kwargs


def dispatch(msg: ImMessage, caps, *, refusal_text: str = "",
             mention_resolver=None) -> str:
    """决策 + 调用平台能力。返回实际走到的 ``kind``（日志/测试用）。

    `refusal_text` 是被二道门拦下时要回的那句话（由调用方按 locale 从 i18n 取，
    这一层不碰文案）。空串 = 不拦（仅用于单测）。

    `mention_resolver(text) -> (点名的账号号, 部署账号号)`：三个平台的 worker 传
    `im_accounts.resolve_mention`。不传（单测）= 不做点名识别，这一层保持零 AWS 依赖。
    """
    kind, kwargs = decide(msg.text)
    msg, kwargs = apply_mentioned_account(msg, kind, kwargs, mention_resolver)

    # 二道门：只拦"要求做变更 / prompt injection"，且**不拦命令类**——`/model`、`/help`
    # 这些根本不会到 agent 那边去，拦了只是无端制造困惑。
    # ⚠️ `investigate_status` 也**不拦**：它是回读一条已有调查（GetBacklogTask + 读
    # journal），一个字都不发给 agent。而"问状态"的句子里出现"重启了实例"这种复述式
    # 措辞是常见的（『查一下那次重启实例的调查到哪步了』），拦了就是误杀。它内部那条
    # 落回 `chat` 的降级分支确实会发给 agent —— 那条路上 agent 侧的只读约束仍然是
    # 权威防线（口径见本文件头 §8.3）。
    if kind in ("investigate", "chat") and refusal_text and looks_strongly_change(msg.text):
        logger.info("router: refused change-like request platform=%s kind=%s",
                    msg.platform, kind)
        try:
            caps.reply_text(msg, refusal_text)
        except Exception as e:
            logger.warning("router: refusal reply failed: %s", type(e).__name__)
        return "refused"

    # 被回复的历史消息 → 拼进要发给 agent 的那段文本（B8 第 7 项）。
    # **在二道门之后**做：门只看用户原话，引用一条写着「删掉那个实例」的告警来问
    # "这是怎么回事"是正常用法，不能因为引用的内容触发拦截。
    if kind in QUOTE_AWARE_KINDS and msg.quoted_text and "text" in kwargs:
        kwargs["text"] = quoted_context.augment(
            kwargs["text"], msg.quoted_text, author=msg.quoted_author)

    fn = getattr(caps, kind, None)
    if not callable(fn):
        # 平台还没实现这条能力（M3/M4 分阶段落地时会出现）→ 退化到 chat，而不是静默丢掉。
        logger.warning("router: caps.%s not implemented on %s — falling back to chat",
                       kind, msg.platform)
        # 退化到 chat 也要带上引用的历史消息 —— 否则"平台少实现一条能力"会顺手把
        # 用户引用的上下文也吞掉，表现回到 B8 第 7 项那个 bug。
        kind, kwargs, fn = "chat", {
            "text": quoted_context.augment(msg.text, msg.quoted_text,
                                           author=msg.quoted_author),
        }, getattr(caps, "chat", None)
        if not callable(fn):
            return "unhandled"
    try:
        fn(msg, **kwargs)
    except Exception as e:
        # 平台能力炸了：日志留类型名（不留原始 message，见 docs/LOGGING_STANDARD.md），
        # 用户侧至少收到一句可操作的提示，绝不静默。
        logger.exception("router: caps.%s failed on %s: %s",
                         kind, msg.platform, type(e).__name__)
        raise
    return kind
