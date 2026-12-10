"""一键部署（方式 A）与 `setup.sh`（方式 B）的 web 功能必须**逐条一致**。

为什么需要这条断言
------------------
两条部署路径落地的是**同一个** agent：同一份 `agent-build/.../app` 代码、同一个前端。
它们的差别应该只在「谁把资源建出来」——方式 B 是 `agentcore deploy` + 多个 CDK 栈，
方式 A 是一个 CloudFormation 单栈。可客户看到的产品是什么样，取决于这几件事：

    ① runtime 执行角色有哪些授权
    ② runtime 拿到哪些环境变量
    ③ 部署时往 DynamoDB 写了哪些出厂数据（模型目录等）
    ④ runtime 的生命周期设置（保温多久 / 最长活多久）
    ⑤ 「通知」生产端（AWS 事件 → Web 收件箱）建没建、订了哪些事件源
    ⑥ 建 Agent Space 时有没有把 Operator App（web app）一并开好
    ⑦ AgentCore Memory（会话记忆）建没建、跨会话那几个开关是不是同时关着
    ⑧ 首次登录交付：部署者拿到临时密码时，是不是同时拿到了 Web Chat 地址
    ⑨ IM（飞书 / Slack）加装项：三件套是不是同一份定义，方式 A 的部署期开关全不全
    ⑩ 客户自有 CUR 数据源（cost-agent MCP）：可选加装项，但两条路径必须一样可选
    ⑪ DevOps Agent 调查结果回调：异步链路最后一跳的四处接线
    ⑫ 阿里云只读凭据：那**一个** secret 的名字五处一致 + BFF 的读写授权 + 卸载清理

⚠️ 这份圈码是**历史插入顺序**，与 `main()` 的调用顺序**并不一致**（⑥⑦⑧⑨ 在 main()
里的实际次序是 IM → Operator App → Memory → 首登交接），所以任何按 main() 顺序重排的
外部清单都会与它对不上。**不要**为了"对齐"去重编这些圈码：仓外的回归判据里已经写死了
一批按旧圈码引用的历史条目，重编会把它们一起改错。解引用时只认**函数名**。维度总数不写死在任何地方 —— `main()` 每次运行
自己算一遍并打印，且它会先自检「每个 `test_*` 都真的接进了 main()」（见
`_dimensions_called_in_main`：只 def 不调用的维度在 CI 里一次都不跑，却看不出来）。
（⑩⑪ 是 2026-09-12 补进这份枚举的 —— 它们的断言早就在跑，只是没人回来更新这段
文字；⑫ 与它们同一天新增。）

①②④ 是运行期行为，③ 是部署期数据 —— 三者在两条路径上各写了一份，没有任何一处能
import 另一处；⑤ 反过来：它现在**只有一份**，两个栈 import 同一个模块，本文件断言的
是「没有人把它抄回栈里」（见那一节的注释）。⑥ 比前五条还多一条路径：成员账号那份
StackSet payload（`infra/member-devops-agent.yaml`）也自己建 space，三处都得开。
⑦ 有第三方参与：写入端（strategy 的 namespace）和读取端（`memory/session.py` 的
retrieval_config）必须逐字对上，对不上时**不报错**，只是永远检索不到东西。
2026-09-01 起两边都是**空**的（产品决策：只保留会话内记忆），所以这一节除了「两条路径
形状一致」还多钉一条「跨会话确实关着」—— 否则"一致地打开"也能过。
⑧ 是唯一**机制天生不同**的一条（方式 B 有终端可打印，方式 A 只有一封邮件），所以断言的
是不变量「密码与地址同时到手」，不是"两边写法一样"。
⑨ 与 ⑤ 同构（只有一份定义，断言"没人抄回栈里"），但多一层：方式 A 的 IM 是**部署期
可选**的（参数页那个 InstallOption 下拉框），所以还要钉住「默认只装 web」「三个选项都
含 web」「共用资源挂 Or 条件」「代码来自 staging 桶的函数都等 StagerArtifacts」。

    ① 方式 B：agent-build/NotiOpsWebChat/agentcore/cdk/lib/cdk-stack.ts 的 NotiOps 段
       方式 A：infra/lib/notiops-webchat-standalone-stack.ts 的 AgentCore Runtime 段
    ② 方式 B：agent-build/NotiOpsWebChat/agentcore/agentcore.json 的 runtimes[].envVars
       方式 A：同上那个栈里 AgentRuntime 的 EnvironmentVariables
    ③ 方式 B：setup.sh 里的 `scripts/seed_*.py` 与 `dynamodb put-item`
       方式 A：infra/lambda/stager/index.py 的 Site 阶段
    ④ 方式 B：agentcore.json 的 runtimes[].lifecycleConfig（+ backfill_runtime_env.sh 的
       SET_IDLE 默认值，deploy_agent.sh 部署后靠它强制回填）
       方式 A：同上那个栈里 AgentRuntime 的 LifecycleConfiguration
    ⑤ 两条路径都 import infra/lib/constructs/web-notif-sources.ts
       方式 B：notiops-backend-stack.ts 建 Lambda（复用 IM push 的 asset）+ 10 条规则
       方式 A：notiops-webchat-standalone-stack.ts 建 Lambda（代码走 web-notif.zip 产物）
       + 10 条规则
    ⑥ 方式 B：notiops-backend-stack.ts 的 DevOpsAgentSpace 段
       方式 A：notiops-webchat-standalone-stack.ts 的 DevOpsAgentSpace 段
       成员账号：infra/member-devops-agent.yaml 的 AgentSpace 资源
    ⑦ 方式 B：agentcore.json 的 memories[]（AgentCore CLI 建资源 + 注入 memory id）
       方式 A：notiops-webchat-standalone-stack.ts 的 AgentCore Memory 段
       读取端（两条路径共用）：agent-build/…/memory/session.py（现在**不配**
       retrieval_config —— 只按 sessionId 存取事件）
    ⑧ 方式 B：setup.sh 建 admin（`--message-action SUPPRESS`）+ 部署总结那块打印
       方式 A：notiops-webchat-standalone-stack.ts 的 Cognito 邀请邮件模板
    ⑨ 两条路径都调 infra/lib/constructs/im-core.ts 的 createImCore()
       方式 B：infra/lib/im-stack.ts（`-c enabledPlatforms`，合成期决定装哪些平台）
       方式 A：notiops-webchat-standalone-stack.ts 的 IM 段（InstallOption 参数 +
       CfnCondition，部署期决定；代码/依赖层走 im-code.zip / im-layer.zip 产物）
       排除清单（两条路径共用）：infra/im-code-exclude.txt
    ⑩ 两条路径都 import infra/lib/constructs/web-chat-core.ts（预热规则 + 调用授权）
       方式 B：setup.sh 的前置校验 + notiops-backend-stack.ts 的桶生命周期
       方式 A：notiops-webchat-standalone-stack.ts 的两个参数 + CfnRule，桶生命周期在
       infra/lib/constructs/minimal-base-core.ts
    ⑪ 方式 B：notiops-backend-stack.ts + infra/lib/im-stack.ts 的回调链
       方式 A：notiops-webchat-standalone-stack.ts 的 DevOpsOnboard / 回调段
    ⑫ 两条路径都 import infra/lib/constructs/web-chat-core.ts 的 aliyunSecretNames
       （BFF 授权）；消费方是 bff/web-chat/aliyun_config.mjs 的 SECRET_ID
       方式 B：notiops-backend-stack.ts 预建那个 secret + teardown.sh 的 SECRETS
       方式 A：不预建（BFF 首次保存时 CreateSecret）+ notiops-webchat-standalone-stack.ts
       里那**两份**栈外 secret 清单（TeardownDeleteOwnSecrets 的 resources 与
       StagerSite 的 SecretNames）

漂移的后果**不是**「功能没做」，而是「界面上有开关、点了静默失败」——
UI 上那些开关（联网搜索 / FinOps / 深度调查）绝大多数是**无条件**渲染的
（frontend/chat-app/src/components/Composer.tsx），前端并不知道后端少了一条 IAM。
于是客户看到的是「这个产品时好时坏」，而排查要一路走到 CloudTrail 的 AccessDenied。

一条修好的漂移，留着当教训（判据已经是第 ⑦ 节的真断言）
------------------------------------------------------------------------
  · **AgentCore Memory 曾在方式 A 上整个不存在**（记忆静默失效），而本文件曾把它
    列成"有意的差异"，理由写的是「grep 过 core/ 与 agent/，没有任何代码读 MEMORY_*
    环境变量 —— 两条路径上都是死权限」。那次 grep **没覆盖 agent-build/**，而读它的代码
    (`memory/session.py`) 正好只在那里 —— 于是这个漂移躲过了本判据整整多个版本。
    教训一：判断"这个环境变量没人读"时，搜索范围必须包含 **agent-build/**（那才是真正
    跑在 AgentCore Runtime 里的那份源码），不能只搜 core/ 与 agent/。
    教训二：**别把"我查过了"写成"这是有意的"** —— 前者会过期，后者不会有人再查。

已知且**有意**的差异（不体现在 ①② 两个维度里，故不需要 allowlist；③ 的排除项
带理由记在 `SEED_CLASSIFICATION` 里）
------------------------------------------------------------------------
  · 跨账号 AssumeRole：方式 A 把它放进带 Condition 的独立 Policy（只有 MultiAccount 模式
    才存在），方式 B 无条件给。本断言比较的是**动作集合**而非条件，所以两者视作一致 ——
    方式 A 更紧，且单账号模式下本来就没有可 assume 的对象。
  · 联网搜索 Gateway：只有 us-east-1 有这个 API，方式 A 用 CfnCondition 整块跳过。
    `bedrock-agentcore:InvokeGateway` 那条授权两条路径都**无条件**给（授权本身无副作用），
    所以在这里对得上。

Run from repo root::

    python3 scripts/test_oneclick_parity.py

不触网、不读 AWS、不 synth。纯源码断言。
"""
from __future__ import annotations

import ast
import fnmatch
import json
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

PASS = "✅"
FAIL = "❌"
_failed = 0
# 失败明细（不只是计数）—— pytest 下要把它塞进 assert 消息里，否则只看到 "assert 0 == 1"。
_failures: list[str] = []

ONECLICK = "infra/lib/notiops-webchat-standalone-stack.ts"
SETUP_CDK = "agent-build/NotiOpsWebChat/agentcore/cdk/lib/cdk-stack.ts"
SETUP_AGENTCORE_JSON = "agent-build/NotiOpsWebChat/agentcore/agentcore.json"

# 两条路径给同一条授权起了不同的 Sid。不改源码去凑名字（两边的名字在各自上下文里都更贴切），
# 而是在这里显式记一笔：**别名表要带理由**，否则下一个人分不清「别名」和「真的少了一条」。
SID_ALIASES = {
    # 方式 B 的名字 → 方式 A 的名字
    # 都是「到成员账号的 DevOps Agent trigger 角色」，见 core/devops_agent.py `_assume_client`。
    "NotiOpsDevOpsAgentAssume": "AssumeMemberDevOpsAgentTriggerRole",
    # 都是「读 notiops-config」。方式 B 的名字带 ForCrossAccount 是历史包袱：这条授权同时
    # 服务模型目录 / RBAC 读取，并不只为跨账号，所以方式 A 的名字才是对的。
    "ReadNotiOpsConfigForCrossAccount": "ReadNotiOpsConfig",
}

# 方式 A 独有的 Sid，但**不是漂移**：方式 B 的同一批授权是 AgentCore CLI 在部署时生成的
# （不在仓库里，所以源码比对看不见它们），且生成的语句**没有 Sid**。
# 值 = 为什么它在这张表里。判据落在别处（见值里写的那一条），不是"就这么算了"。
CLI_GENERATED_SIDS = {
    "NotiOpsMemoryEvents":
        "方式 B 由 AgentCore CLI 按 agentcore.json 的 memories[] 生成同等授权（无 Sid）。"
        "两条路径的 Memory 形状本身由 test_agentcore_memory_parity 断言。"
        "（原先还有 NotiOpsMemoryRetrieve / …ByPath 两条，2026-09-01 去掉跨会话记忆时"
        "连同调用面一起删了 —— 恢复跨会话记忆要把这两条一起加回来。）",
}

# runtime 执行角色的授权段。两个 marker 都是文件里的章节注释 —— 挑它们而不是行号，
# 是因为行号会随任何编辑漂移，而章节注释改动时提取器会**失败**（见 main 的兜底）。
#
# ⚠️ 结束 marker 是「多账号资格前置检查」而不是「Web Chat 主体」（2026-09-08 改）：
# PreflightFn 的角色原本排在 `// ══ Web Chat 主体` **之后**，天然落在窗口外；委派管理员
# 那一版把这 ~100 行整块上移到 Runtime 之后（它的输出要喂给 web-chat 的环境变量与两个
# StackSet ARN），于是 `PreflightOwnLogs` / `PreflightReadOrganization` /
# `PreflightActivateStackSetsOrgAccess` 三条**混进了 runtime 角色的窗口**，被判成
# 「方式 B 少了三条授权」。它们是方式 A 独有的**另一个角色**（方式 B 的同一段资格探测
# 由 `setup.sh` 的 `detect_stackset_call_as()` 用本地凭证直接跑，没有 Lambda、也就没有
# 角色），不是漂移，也不该塞进 CLI_GENERATED_SIDS（那张表的语义是「CLI 生成的等价授权」）。
# 收窄窗口是正解：这两个 marker 之间除 PreflightFn 外没有别的角色（改动时自己核一遍
# `awk 'NR>=a&&NR<=b && /new iam.Role/'`）。
ONECLICK_IAM_SCOPE = ("// ══ AgentCore Runtime（同栈资源）", "// ══ 多账号资格前置检查")
SETUP_IAM_SCOPE = ("// ── NotiOps：给所有 runtime 执行角色授予", "// Create AgentCoreMcp")


def _check(label: str, cond: bool, detail: str = "") -> None:
    global _failed
    if cond:
        print(f"  {PASS} {label}")
    else:
        _failed += 1
        _failures.append(f"{label}{(' :: ' + detail) if detail else ''}")
        print(f"  {FAIL} {label}{(' :: ' + detail) if detail else ''}")


# ─── pytest 下也必须真的失败 ──────────────────────────────────────────────────
# `_check` 故意不抛异常（要一次跑完列出**所有**漂移，而不是第一条就中断），失败只记在
# `_failed` 里、由 `main()` 读。后果是：在 CI 的 pytest 里，本文件的漂移**全部静默通过**。
# 2026-09-03 实测同一份代码：
#     pytest scripts/test_oneclick_parity.py -q   → 9 passed
#     python3 scripts/test_oneclick_parity.py     → 1 项失败（方式 A 缺 COST_AGENT_MCP_URL）
# 静默通过的断言比没有断言更糟 —— 它让人以为这件事有人守着。所以补一个 autouse fixture：
# 每个 test 前后比对失败明细，涨了就让那个 test 真的挂，并把明细带进 assert 消息
# （pytest 默认吞掉 stdout，只有 -s 才能看见上面那些 ❌ 行）。
# 注意报告形态：断言发生在 fixture 的 teardown 阶段，所以 pytest 记的是那个 test id 的
# **ERROR**（不是 FAILED），汇总行会写成 "N passed, 1 error"。退出码仍是非 0 —— CI 会红，
# 别看到 "passed" 就以为过了；error 行后面跟的就是漂移明细。
try:
    import pytest as _pytest
except ImportError:  # 直接 `python3 scripts/test_oneclick_parity.py` 跑时不依赖 pytest
    pass
else:
    @_pytest.fixture(autouse=True)
    def _fail_on_parity_drift():
        before = len(_failures)
        yield
        new = _failures[before:]
        assert not new, "方式 A / 方式 B 漂移：\n  - " + "\n  - ".join(new)


def _read(rel: str) -> str:
    with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
        return fh.read()


def _scope(rel: str, start: str, end: str) -> str:
    src = _read(rel)
    i = src.find(start)
    if i < 0:
        raise AssertionError(f"{rel}: could not find scope start {start!r}")
    j = src.find(end, i)
    if j < 0:
        raise AssertionError(f"{rel}: could not find scope end {end!r} after the start marker")
    return src[i:j]


def _strip_comments(text: str) -> str:
    """剥掉注释。必须剥：注释里会引用动作名和 Sid（本文件自己就是例子），
    不剥就会把「解释得清楚」当成「多给了权限」。"""
    out = []
    for line in text.splitlines():
        stripped = line.lstrip()
        if stripped.startswith(("//", "*", "/*")):
            continue
        out.append(re.sub(r"//.*$", "", line))
    return "\n".join(out)


# 只认**带引号**的 `service:Action` —— 裸文本匹配会把注释里的动作名也捞进来。
_ACTION_RE = re.compile(r"""['"]([a-z0-9-]+:[A-Za-z*]+)['"]""")
_SID_RE = re.compile(r"""sid:\s*['"]([A-Za-z0-9]+)['"]""")


def statements(rel: str, scope: tuple[str, str]) -> dict[str, set[str]]:
    """Sid → 动作集合。按 `sid:` 切段：段内引号里的 `service:Action` 都算这条语句的动作。

    没有 Sid 的语句（两条路径各有几条基础授权，方式 B 那几条还根本不在这份源码里 ——
    它们由 agentcore CLI 生成）无法配对，直接忽略。这条断言守的是**我们自己写的**那些
    带 Sid 的语句，那也正是历史上漂移过的地方。
    """
    text = _strip_comments(_scope(rel, *scope))
    parts = _SID_RE.split(text)
    if len(parts) < 3:
        raise AssertionError(f"{rel}: no sid'd policy statements found in scope — did the shape change?")
    out: dict[str, set[str]] = {}
    for i in range(1, len(parts), 2):
        sid, body = parts[i], parts[i + 1]
        # 同名 Sid 出现两次就是 bug（IAM 里 Sid 必须唯一），合并而不是覆盖，让差异暴露出来。
        out.setdefault(sid, set()).update(_ACTION_RE.findall(body))
    return out


def _covers(granted: set[str], action: str) -> bool:
    """`granted` 是否覆盖 `action` —— 通配符感知。

    两条路径写法不完全一样：一边写 `ce:List*`，另一边把 `ce:ListCostAllocationTags` 单列。
    按字面比较会把这种**等价**写法报成差异，那种噪音一多，断言就会被人关掉。
    """
    return any(fnmatch.fnmatchcase(action, pattern) for pattern in granted)


def _env_keys_oneclick() -> set[str]:
    """AgentRuntime 的 `EnvironmentVariables` 里的键。按花括号深度取第一层，
    不依赖缩进（缩进会随重构变，而这条断言不该因为格式化而挂）。"""
    src = _read(ONECLICK)
    i = src.find("EnvironmentVariables: {")
    if i < 0:
        raise AssertionError(f"{ONECLICK}: no EnvironmentVariables block on the AgentRuntime resource")
    start = src.index("{", i)
    depth, end = 0, None
    for k in range(start, len(src)):
        if src[k] == "{":
            depth += 1
        elif src[k] == "}":
            depth -= 1
            if depth == 0:
                end = k
                break
    if end is None:
        raise AssertionError(f"{ONECLICK}: unterminated EnvironmentVariables block")

    keys: set[str] = set()
    depth = 0
    for line in _strip_comments(src[start:end]).splitlines():
        if depth == 1:
            m = re.match(r"\s*([A-Z][A-Z0-9_]*)\s*:", line)
            if m:
                keys.add(m.group(1))
        depth += line.count("{") - line.count("}")
    return keys


def _memory_env_key(memory_name: str) -> str:
    """AgentCore CLI 从 memory 名推导 runtime 环境变量名的规则。

    `MEMORY_` + 名字里的字母数字大写 + `_ID`。**这个函数是本文件存在的理由之一**：
    方式 B 的这个键在 `agentcore.json` 里**根本不出现**（CLI 在部署时才算出来注进去），
    所以只比对 `envVars[]` 的话，方式 A 加了这个键会被判成「只有方式 A 有」，
    而方式 A 忘了加又会被判成「两边都没有」—— 两种都是错的结论。
    """
    return "MEMORY_" + re.sub(r"[^A-Za-z0-9]", "", memory_name).upper() + "_ID"


# 方式 B 上真正**给这些键赋值**的脚本。判「某个键是不是被自动接线的」就看它在
# 这几份里出不出现（见 _env_keys_setup 的说明）。
SETUP_WIRING_SCRIPTS = (
    "scripts/deploy_agent.sh",       # 出厂占位符 → 真值的替换表 + 部署后 backfill
    "setup.sh",                      # 部署后回填（AgentSpaceId / ReportsCdnDomain）
    "scripts/backfill_runtime_env.sh",
)

# 明确声明为**人工接线**的键：在 `agentcore.json` 的 envVars 里，但没有任何脚本
# 给它赋值，按 DEPLOYMENT.md 是人工步骤。这些不参与两条路径的对等判据。
#
# 🔴 这是一张**双向**对账表，不是豁免清单：下面断言「实测出来的人工集合 ==
#    这张表」，两个方向都要相等。
#
#      多出来  某个原本自动接线的键脱离了脚本（改名 / 删了替换逻辑 / 判据路径
#              漂移）→ 报红。这是这张表存在的主要理由 —— 换成阈值式自检
#              （「命中率别塌太多」）挡不住，反向注入实测过：清空
#              deploy_agent.sh 之后命中数刚好卡在阈值边界上，自检全绿。
#      少一个  有人真的把它接线了 → 报红，提示把它从这张表里删掉，
#              于是它立刻回到对等判据里，方式 A 少了就会被抓。
#
# ⚠️ 往这张表里加东西**不等于**这个功能可以只做一半。它的含义严格是
#    「两条路径都要人工接」。只在方式 B 上自动接、方式 A 靠人工，
#    那是真漂移，不该写进这里。
# 目前**空表**：唯一曾经在表里的 COST_AGENT_MCP_URL 已经毕业 —— 两条路径都自动接线了
# （方式 B：scripts/deploy_agent.sh 注入 + setup.sh 前置校验；方式 A：CfnParameter
#  CostAgentMcpUrl / CostAgentFunctionArn + CfnRule CostAgentArnRequiredWithUrl）。
# 按上面「少一个 → 报红 → 从表里删掉」的规则删除，于是它回到了对等判据里。
# 空表不是判据失效：下面的双向对账仍然生效 —— 任何一个键脱离脚本接线都会让
# `manual` 非空而报红。
MANUAL_ENV_KEYS: set[str] = set()


def _env_keys_setup() -> set[str]:
    """方式 B **真正会被赋值**的 runtime 环境变量键。

    🔴 判据不是「在 `agentcore.json` 的 envVars 里出现」，而是「出现 **且**
       有脚本给它赋值」。两者不等价，差别不是理论上的：envVars 里的出厂值是
       `__FOO__` 形态的占位符，**占位符是 truthy** —— 漏注入时 consumer 不会
       把它当「未配置」，而是拿着字面量去访问，于是功能挂在那里但每次都失败
       （见 core/cost_agent_mcp.py::_env、bff/web-chat/cur_dashboard.mjs 里
       统一把 `__FOO__` 归一成未配置的那段）。所以「声明了」≠「接上了」。

    ⚠️ 这**不是**放宽判据。真正人工接线的键（如果有）在方式 A 上要求它出现是
       没有意义的：方式 A 是发给客户的模板，模板里塞一个必须人工替换的占位符
       只会让 AgentCore Runtime 拿着字面量上线 —— 正是上面那个形态。
       反过来，一个键一旦被脚本自动注入，就必须两条路径**同时**做，
       它会自动落进这个集合，方式 A 缺了就会被下面的对等断言抓住。
       COST_AGENT_MCP_URL 走完的正是这条路（详见 MANUAL_ENV_KEYS 上方）。
    """
    data = json.loads(_read(SETUP_AGENTCORE_JSON))
    declared = {
        ev["name"]
        for rt in data.get("runtimes", [])
        for ev in rt.get("envVars", [])
        if ev.get("name")
    }
    if not declared:
        raise AssertionError(f"{SETUP_AGENTCORE_JSON}: no runtimes[].envVars[].name found")

    wiring = "\n".join(_read(p) for p in SETUP_WIRING_SCRIPTS)
    keys = {k for k in declared if k in wiring}
    manual = declared - keys

    # 双向对账（见 MANUAL_ENV_KEYS 上方说明）。不用阈值 —— 阈值挡不住部分漂移。
    _check("人工接线的 envVars 键与 MANUAL_ENV_KEYS 完全一致",
           manual == MANUAL_ENV_KEYS,
           f"实测人工接线 = {sorted(manual)}，表里写的 = {sorted(MANUAL_ENV_KEYS)}。"
           f"\n     多出来的 {sorted(manual - MANUAL_ENV_KEYS)} —— 这些键原本有脚本"
           f" 赋值，现在没有了（改名/删逻辑/{SETUP_WIRING_SCRIPTS} 路径漂移），"
           f"那是真缺陷，别往表里加。"
           f"\n     少了的 {sorted(MANUAL_ENV_KEYS - manual)} —— 已经接线了，"
           f"把它从 MANUAL_ENV_KEYS 删掉，让它回到对等判据里。")

    # CLI 隐式注入的那批（见 _memory_env_key）。
    keys |= {_memory_env_key(m["name"]) for m in data.get("memories", []) if m.get("name")}
    return keys


def test_runtime_role_grants_match() -> None:
    """两条路径的 runtime 执行角色，带 Sid 的授权必须**互相覆盖**。"""
    print("test_runtime_role_grants_match")
    setup_raw = statements(SETUP_CDK, SETUP_IAM_SCOPE)
    oneclick = statements(ONECLICK, ONECLICK_IAM_SCOPE)
    # 别名归一到方式 A 的名字（方式 A 是新写的那份，命名也更贴切）。
    setup = {SID_ALIASES.get(sid, sid): actions for sid, actions in setup_raw.items()}

    _check("both paths declare a non-trivial set of sid'd statements",
           len(setup) >= 5 and len(oneclick) >= 5,
           f"setup.sh: {len(setup)}, one-click: {len(oneclick)}")

    missing_in_oneclick = sorted(set(setup) - set(oneclick))
    _check("one-click has every statement setup.sh has",
           not missing_in_oneclick,
           "the one-click deployment is missing these grants entirely "
           f"(UI shows the feature, clicking it fails silently): {missing_in_oneclick}")

    missing_in_setup = sorted(set(oneclick) - set(setup) - set(CLI_GENERATED_SIDS))
    _check("setup.sh has every statement one-click has",
           not missing_in_setup,
           f"only the one-click path grants these: {missing_in_setup}")
    # 别让 allowlist 变成垃圾桶：列进去的 Sid 必须真的在方式 A 里存在，
    # 否则删掉授权时这张表会替它掩护。
    stale = sorted(set(CLI_GENERATED_SIDS) - set(oneclick))
    _check("CLI_GENERATED_SIDS 里每条都还在方式 A 的角色上",
           not stale,
           f"这些 Sid 已经不在 {ONECLICK} 里了，要么改名了要么被删了：{stale}")

    for sid in sorted(set(setup) & set(oneclick)):
        gap_a = sorted(a for a in setup[sid] if not _covers(oneclick[sid], a))
        gap_b = sorted(a for a in oneclick[sid] if not _covers(setup[sid], a))
        _check(f"{sid}: same actions on both paths",
               not gap_a and not gap_b,
               f"only via setup.sh: {gap_a}; only via one-click: {gap_b}")


def test_runtime_env_keys_match() -> None:
    """两条路径注入 runtime 的环境变量**键集合**必须相同。

    只比键、不比值：值本来就该不同（一边是 shell 算出来的字面量，一边是 CFN 的 GetAtt）。
    少一个键的症状同样是静默的 —— agent 侧一律 `os.environ.get(..., "")`，
    于是那个能力就「无声地不存在」（联网搜索、报告 CDN、跨账号闸门都是这么坏过的）。
    """
    print("test_runtime_env_keys_match")
    setup, oneclick = _env_keys_setup(), _env_keys_oneclick()
    _check("env key sets are non-trivial", len(setup) >= 3 and len(oneclick) >= 3,
           f"setup.sh: {sorted(setup)}, one-click: {sorted(oneclick)}")
    _check("one-click injects every env key setup.sh injects",
           not (setup - oneclick),
           f"missing from the one-click runtime: {sorted(setup - oneclick)}")
    _check("setup.sh injects every env key one-click injects",
           not (oneclick - setup),
           f"only in the one-click runtime: {sorted(oneclick - setup)}")


# ─────────────────────────── 第三个维度：部署期数据种子 ───────────────────────────
#
# 前两条断言守的是 **runtime 的能力**（IAM + env）。它们结构上守不到第三类漂移：
# **部署时往 DynamoDB 写的出厂数据**。实测撞到过一次 —— 一键路径从来不写模型目录
# （`PK=llmcfg / SK=meta`），于是方式 A 部署出来的环境里，「管理 → 模型」是一张**空表**，
# 连打包进程序的默认模型都不显示；而聊天照常能用（前端有内置兜底目录），所以
# 这个缺陷不报错、不写日志，只能靠人打开那一页才发现（实测 2026-08-26）。
#
# 这一节的做法是**发现 + 分类**，而不是只写死一张对照表：
#   ① 从 `setup.sh` 里**发现**每一处写 DynamoDB 出厂数据的地方；
#   ② 每一处都必须在下面这张表里被显式分类 —— 要么"一键路径也做了（附机器判据）"，
#      要么"故意不做（附理由）"。新加一个 seed 而不分类 = 本断言直接挂。
# 少了 ② 的话，这张表就会随时间变成一份**看着完整、其实过期**的清单。
SETUP_SH = "setup.sh"
STAGER = "infra/lambda/stager/index.py"

# `aws dynamodb put-item --item "{\"PK\":{\"S\":\"...\"}"` 里的 PK 字面量。
_PUT_ITEM_PK_RE = re.compile(r'dynamodb put-item\b[^\n]*\n?[^\n]*?\\"PK\\":\s*\{\\"S\\":\\"([^\\$#]+)')
# `scripts/seed_*.py` 形式的种子脚本（回显文案里也会命中，无所谓 —— 取的是集合）。
_SEEDER_RE = re.compile(r"scripts/(seed_[a-z0-9_]+\.py)")


def _setup_seeds() -> set[str]:
    src = _read(SETUP_SH)
    found = set(_SEEDER_RE.findall(src)) | set(_PUT_ITEM_PK_RE.findall(src))
    if not found:
        raise AssertionError(
            f"{SETUP_SH}: found no DynamoDB seeds at all — the extractor stopped "
            "matching. Fix the regexes; do not delete the assertion.")
    return found


def _oneclick_seeds_llm_catalog() -> list[str]:
    """一键路径是否真的落地了模型目录种子。返回缺失项的说明列表（空 = 通过）。"""
    stack, stager = _read(ONECLICK), _read(STAGER)
    seeder = _read("scripts/seed_llm_catalog.py")
    gaps = []
    for label, cond in (
        # 模板里内联的必须是**同一份**目录文件 —— 方式 B 的 seeder 读的也是它。
        ("the stack inlines config/llm-model-catalog.json at synth time",
         "llm-model-catalog.json" in stack and "llm-model-catalog.json" in seeder),
        ("the catalogue is passed to the Site phase as LlmCatalog",
         re.search(r"LlmCatalog:\s*llmCatalogJson", stack) is not None),
        ("the Site phase is told which table to write to",
         re.search(r"ConfigTable:\s*base\.configTable\.tableName", stack) is not None),
        ("the stager role may PutItem on the config table",
         re.search(r'sid:\s*"SeedLlmCatalog"', stack) is not None
         and "dynamodb:PutItem" in stack),
        ("the stager defines the seeder", "def _seed_llm_catalog(" in stager),
        # 定义了但没调用 = 静默不生效，正是这一节要防的那类缺陷。
        ("the Site phase actually calls it",
         re.search(r"_seed_llm_catalog\(props\)", _strip_comments(stager)) is not None),
        ("it writes PK=llmcfg / SK=meta", '"PK": "llmcfg"' in stager and '"SK": "meta"' in stager),
        # 条件写：升级一次栈不能把管理员在控制台里改过的目录打回出厂值。
        # 两条路径必须口径一致，否则"升级"在一条路径上是无害的、在另一条是破坏性的。
        ("the write is conditional on both paths",
         "attribute_not_exists(PK)" in stager and "attribute_not_exists(PK)" in seeder),
        # 条件写让「已存在」成为每次升级的常态路径，所以两条路径都必须在那一支里把
        # **后来新增的模型**补上（只在 generation==0 时）。少了这一步，首次部署之后
        # 加进目录的模型永远到不了那个环境 —— 不报错，只是管理台「模型」页和模型选择器
        # 里少一个（2026-08-27 现网的 zai-glm-5 就是这么丢的）。
        # 一条路径补、另一条不补，等于同一个客户换种装法就少几个模型。
        ("both paths top up models added after the first deploy",
         "generation = :zero" in stager and "generation = :zero" in seeder
         and "reconcile_models" in stager and "reconcile_models" in seeder),
        # 光补不够：两边都有的条目也必须**整条对齐**目录。2026-09-04 现网：
        # claude-haiku-4-5 已 enabled:false、openai-gpt-5-6-luna 已收窄成只剩 im，
        # web 模型选择器里两个都还在 —— 因为老实现把库里已有的条目逐字段照抄。
        # "退休一个模型"是唯一一类本来就该让用户看见的目录修改，它不能只在首次部署生效；
        # 一条路径对齐、另一条不对齐，等于换种装法就多出两个本该下线的模型。
        ("both paths realign entries the catalogue already had",
         "realigned" in stager and "realigned" in seeder),
        # 同一支里还必须跟 **default_model**。2026-09-02 现网:目录默认从 claude-sonnet-5
        # 换成 xai-grok-4-6,grok 被补进了模型列表、默认却还停在 Sonnet 5 —— 因为那次
        # 只写了 `models`。难查的原因是其它槽位(SSM /notiops/agent/model_id、
        # health-checker 的 BEDROCK_MODEL_ID)都跟着改了,从 CLI 看整个环境是一致的,
        # 只有 web 聊天开在旧模型上。同样只在 generation==0 时跟。
        ("both paths follow default_model drift too",
         "default_model_drift" in stager and "default_model_drift" in seeder
         and '"default_model"' in stager and '"default_model"' in seeder),
        # 补的那一步要读+改，一键路径的 stager role 得有对应权限；只给 PutItem 的话
        # 这条分支会以 AccessDenied 让整栈升级失败（比静默少一个模型更响，但同样是缺陷）。
        ("the stager role may read and update the config item too",
         "dynamodb:GetItem" in stack and "dynamodb:UpdateItem" in stack),
    ):
        if not cond:
            gaps.append(label)
    return gaps


# setup.sh 的每个 seed → 它在方式 A 上的落点（带机器判据），或显式的排除理由。
SEED_CLASSIFICATION: dict[str, tuple[str, str]] = {
    "seed_llm_catalog.py": (
        "oneclick",
        "模型目录（PK=llmcfg / SK=meta）→ StagerSite 的 LlmCatalog 属性 + "
        "stager 的 _seed_llm_catalog()",
    ),
    "cur-athena-status": (
        "excluded",
        "CUR-Athena 成本明细**整块不在一键部署范围内**（它要建 CUR 报告、Athena "
        "workgroup、还要排一个 T+25h 的一次性 Scheduler，跨越计费与数据分析两个面）。"
        "这不是漏做：README 对客那句『不含 … CUR-Athena』就是在说它，"
        "所以缺这一条不构成两条路径的功能差异。",
    ),
}


def test_deploy_time_seeds_match() -> None:
    """`setup.sh` 写的每一条出厂数据，一键路径要么也写、要么有明说的理由不写。"""
    print("test_deploy_time_seeds_match")
    found = _setup_seeds()

    unclassified = sorted(found - set(SEED_CLASSIFICATION))
    _check("every seed in setup.sh is classified", not unclassified,
           "这些 seed 没在 SEED_CLASSIFICATION 里登记 —— 一键部署很可能压根没写它们，"
           f"而症状是静默的（页面上是空的，不报错）：{unclassified}")

    stale = sorted(set(SEED_CLASSIFICATION) - found)
    _check("the classification table has no stale entries", not stale,
           f"setup.sh 里已经找不到这些 seed 了，表该清理：{stale}")

    for key, (kind, note) in sorted(SEED_CLASSIFICATION.items()):
        if kind != "oneclick":
            print(f"  ➖ {key}: 故意不做 —— {note}")
            continue
        gaps = _oneclick_seeds_llm_catalog() if key == "seed_llm_catalog.py" else [
            f"no machine check written for {key}"]
        _check(f"{key}: the one-click path seeds it too", not gaps, "; ".join(gaps))


# ──────────────────── 第四个维度：runtime 生命周期（保温时长） ────────────────────
#
# 为什么它单独算一个维度：AgentCore 的 idle 默认值是 **900 秒**，而 NotiOps 要的是
# 1 小时。这个数字不属于 IAM、不属于 env、也不是 DynamoDB 里的数据 —— 前三条断言
# 结构上都看不见它。而它漂移的症状同样是「产品变差但不报错」：用户离开十几分钟回来
# 提问就吃一次冷启动（实测 ~10s），只能靠 BFF 那句「再发一次」兜。
#
# 两条路径各写了一份，谁也 import 不了谁：
#   · 方式 B：agentcore.json 的 runtimes[].lifecycleConfig（`agentcore deploy` 读它），
#     外加 scripts/backfill_runtime_env.sh 的 SET_IDLE 默认值（deploy_agent.sh 部署后
#     强制回填走的是这个默认值）。
#   · 方式 A：本栈 AgentRuntime 的 LifecycleConfiguration（原生 CFN 属性，非 createOnly，
#     可原地更新；这条路径部署后**不再**调 update-agent-runtime，模板即最终值）。
# 三处必须是同一个数。
LIFECYCLE_FIELDS = {  # 方式 B 的键（camelCase）→ 方式 A 的键（CFN 的 PascalCase）
    "idleRuntimeSessionTimeout": "IdleRuntimeSessionTimeout",
    "maxLifetime": "MaxLifetime",
}
BACKFILL = "scripts/backfill_runtime_env.sh"


def _lifecycle_oneclick() -> dict[str, int]:
    text = _strip_comments(_read(ONECLICK))
    i = text.find("LifecycleConfiguration: {")
    if i < 0:
        raise AssertionError(
            f"{ONECLICK}: the AgentRuntime has no LifecycleConfiguration — without it "
            "AgentCore falls back to a 900s idle timeout (see the block's comment).")
    body = text[text.index("{", i) : text.index("}", i)]
    out = {}
    for camel, pascal in LIFECYCLE_FIELDS.items():
        m = re.search(rf"\b{pascal}\s*:\s*(\d+)", body)
        if m:
            out[camel] = int(m.group(1))
    return out


def _lifecycle_setup() -> dict[str, int]:
    runtimes = json.loads(_read(SETUP_AGENTCORE_JSON)).get("runtimes") or []
    cfg = (runtimes[0] if runtimes else {}).get("lifecycleConfig")
    if not cfg:
        raise AssertionError(
            f"{SETUP_AGENTCORE_JSON}: runtimes[0].lifecycleConfig is missing — "
            "`agentcore deploy` would then take AgentCore's 900s default.")
    return {k: int(v) for k, v in cfg.items() if k in LIFECYCLE_FIELDS}


def _backfill_default_idle() -> int:
    m = re.search(r'^SET_IDLE="\$\{SET_IDLE-(\d+)\}"', _read(BACKFILL), re.M)
    if m is None:
        raise AssertionError(
            f"{BACKFILL}: could not read the SET_IDLE default — this script is what "
            "deploy_agent.sh relies on to force the idle timeout after deploy.")
    return int(m.group(1))


def test_runtime_lifecycle_matches() -> None:
    """两条路径给 runtime 声明的 idle / 最长寿命必须**逐字段相等**。"""
    print("test_runtime_lifecycle_matches")
    setup, oneclick = _lifecycle_setup(), _lifecycle_oneclick()

    for camel in LIFECYCLE_FIELDS:
        _check(f"both paths declare {camel}",
               camel in setup and camel in oneclick,
               f"setup.sh: {setup.get(camel)!r}, one-click: {oneclick.get(camel)!r}")

    _check("idle / max lifetime are identical on both paths", setup == oneclick,
           f"setup.sh: {setup}, one-click: {oneclick} —— 数字不一样意味着两条路径部署出来的"
           "产品「保温时长」不同：短的那条上，用户离开一会儿回来就多吃一次 ~10s 冷启动。")

    # 方式 B 有两处写这个数（agentcore.json 声明 + 部署后强制回填），它们自己也会漂。
    idle = setup.get("idleRuntimeSessionTimeout")
    _check("setup.sh's post-deploy backfill uses that same idle value",
           _backfill_default_idle() == idle,
           f"{BACKFILL} 的 SET_IDLE 默认值是 {_backfill_default_idle()}，"
           f"而 agentcore.json 声明的是 {idle} —— 回填会把声明值改掉。")

    # 出厂值本身也钉一下：这两条断言只保证「两边一样」，一起被改小也照样通过。
    _check("the shipped idle timeout is still one hour", idle == 3600,
           f"idleRuntimeSessionTimeout={idle}。产品承诺是 1 小时保温；"
           "AgentCore 不显式声明时的默认值是 900s。要改先改这句注释和文档。")


# ───────────────── 第五个维度：「通知」生产端（AWS 事件 → Web 收件箱）─────────────────
#
# 为什么它单独算一个维度：前四条断言全在看 **AgentCore runtime**。「通知」的生产端根本
# 不在 runtime 里 —— 它是一个独立 Lambda + 一堆 EventBridge 规则，前四条断言结构上
# 看不见它。而它曾经真的只有方式 B 有：读端（`notif#` 段、BFF 的 `/notifications*`、
# 侧栏红点）在 `web-chat-core.ts` 里，两条路径自动对等，于是方式 A 部署出来的环境
# 「通知」页面**永远是空的**：不报错、不写日志，客户只会以为这个功能是假的。
#
# 修法不是"两边各写一份再断言相等"，而是把事件源清单/函数名/handler/规则名/环境变量
# 全提到 `infra/lib/constructs/web-notif-sources.ts`，两个栈 import 同一份。所以这个
# 维度断言的是**"没有人把它抄回去"**：谁在某个栈里重新声明一份，这里就失败。
#
# 已知且**有意**的差异：**怎么关掉某一个事件源**。
#   · 方式 B：合成期 `-c webNotif<Id>=off`（模板由客户本地 synth，可以有 context）
#   · 方式 A：EventBridge 控制台上 Disable 那条规则（发布出去的静态模板没有 context，
#     而给 10 个源各开一个 CFN Parameter 会把参数页淹掉）
# 这是机制固有的差异，不是功能差异：默认开哪 5 个、规则叫什么名字，两边逐字相同。
NOTIF_SOURCES_TS = "infra/lib/constructs/web-notif-sources.ts"
SETUP_BACKEND = "infra/lib/notiops-backend-stack.ts"

#: 两个栈都必须从共享模块 import 的东西。少 import 一个 = 那一项在某条路径上被本地
#: 硬编码了（或者干脆没有），而症状是静默的。
NOTIF_SHARED_SYMBOLS = (
    "WEB_NOTIF_FUNCTION_NAME",   # Lambda 物理名：文档/日志排查按这个名字讲
    "WEB_NOTIF_HANDLER",         # handler 路径：写错 = 客户账号里 ImportError
    "WEB_NOTIF_SOURCES",         # 10 个事件源 + 默认开关
    "webNotifRuleName",          # 规则物理名：客户去控制台找的就是这个名字
    "webNotifRuleDescription",   # 控制台上那行说明（含 globalOnly 提示）
    "webNotifEnv",               # 三个环境变量（表名 / 收件箱粒度 / TTL）
)


def _notif_imports(rel: str) -> set[str]:
    """某个栈从 web-notif-sources 里 import 了哪些符号。"""
    src = _read(rel)
    m = re.search(r"import\s*\{([^}]*)\}\s*from\s*\"\./(?:constructs/)?web-notif-sources\";", src)
    if m is None:
        raise AssertionError(
            f"{rel}: no import from ./constructs/web-notif-sources —— 「通知」生产端的定义"
            "必须来自那份共享模块，不能在栈里自己写一份。")
    return {s.strip() for s in m.group(1).split(",") if s.strip()}


def test_web_notif_producer_parity() -> None:
    """两条路径的「通知」生产端必须来自同一份定义，且谁也不许自己再写一份。"""
    print("\ntest_web_notif_producer_parity")

    shared = _read(NOTIF_SOURCES_TS)
    # 事件源那张表**只能**有一份。判据取 `source: "aws.` 的出现次数：共享模块里
    # 10 个（每个源一行），任何一个栈里出现 = 有人抄了一份回去。
    # 判据形状：一条源的定义 = 一个 `{…}` 里既有 `source: "aws.…"` 又有 `on: true|false`
    # （出厂开关）。**不能**只看 `source: "aws.`：同一个后端栈里还有 IM push 的
    # `pushRuleSources`（5 条，同样是 `source: "aws.…"` 但没有 `on:`）—— 那是另一个功能
    # （每日报告 / 告警**主动推**到飞书群），它依赖方式 B 才有的报告流水线（报告生成
    # Lambda + 推送规则），方式 A 的单栈里没有那条流水线，所以它没有方式 A 的对应物，
    # 不算漂移。⚠️ 别把这句读成"方式 A 不含 IM" —— 方式 A 有 IM（InstallOption 那个
    # 下拉框，判据在 test_im_webhook_parity），只是没有**主动推送**这一路。
    def _source_entries(text: str) -> list[str]:
        return [b for b in re.findall(r"\{[^{}]*\}", text, re.S)
                if re.search(r'source:\s*"aws\.', b) and re.search(r"\bon:\s*(?:true|false)\b", b)]

    shared_sources = len(_source_entries(shared))
    _check("事件源清单只在共享模块里有一份", shared_sources == 10,
           f"共享模块里数到 {shared_sources} 个事件源 —— 加/删事件源时"
           "也要更新这条数字判据（和下面那条 5 开 5 关）。")
    for rel in (ONECLICK, SETUP_BACKEND):
        text = _strip_comments(_read(rel))
        _check(f"{os.path.basename(rel)} 没有自己的 web 通知事件源清单",
               not _source_entries(text),
               "栈里出现了带 `on:` 开关的 `source: \"aws.…\"` —— web 通知的事件源被抄回栈里了。"
               "抄一份的代价是：以后加一个源只在一条路径上生效，而症状同样是静默的。")

    for rel in (ONECLICK, SETUP_BACKEND):
        imported = _notif_imports(rel)
        for sym in NOTIF_SHARED_SYMBOLS:
            _check(f"{os.path.basename(rel)} 从共享模块取 {sym}", sym in imported,
                   f"实际 import 到的是 {sorted(imported)}")

    # 出厂默认：5 开 5 关。两条路径都读同一份 `on:`，所以这里钉的是**产品决定**本身 ——
    # 上面那些断言只保证"两边一样"，一起被改掉照样通过。
    on_count = len(re.findall(r"on:\s*true", shared))
    off_count = len(re.findall(r"on:\s*false", shared))
    _check("出厂默认仍是 5 开 5 关", (on_count, off_count) == (5, 5),
           f"数到 {on_count} 开 / {off_count} 关。改默认值要同步 "
           "WEB_NOTIF_FUNCTION_DESCRIPTION（客户在 Lambda 控制台上看到的那句）"
           "与 docs/DEPLOYMENT{,.en}.md 的 §12.5 两份清单。")

    # 方式 A 侧的三件必需品。缺任一件 = 规则建了但收不到 / 函数建了但写不进表。
    oneclick = _strip_comments(_read(ONECLICK))
    _check("方式 A 建了生产端 Lambda（WebNotifFn）", "new lambda.CfnFunction(this, \"WebNotifFn\"" in oneclick)
    _check("方式 A 给 EventBridge 开了 invoke 权限",
           "principal: \"events.amazonaws.com\"" in oneclick,
           "没有 AWS::Lambda::Permission，规则会静默地调不动函数（EventBridge 不报到客户眼前）。")
    _check("方式 A 按 WEB_NOTIF_SOURCES 循环建规则",
           "for (const src of WEB_NOTIF_SOURCES)" in oneclick and "events.CfnRule" in oneclick)
    # 「怎么关一个源」是两条路径唯一的差别，理由写在共享模块的文件头。方式 B 那个
    # context 键必须还在（它是方式 B 客户唯一的关法）。
    _check("方式 B 仍支持 `-c webNotif<Id>=on|off`",
           "webNotif${src.id}" in _read(SETUP_BACKEND) or "`webNotif${src.id}`" in _read(SETUP_BACKEND))


# ⑨ IM（飞书 / Slack）webhook 三件套。
#
# 两条路径都从 `infra/lib/constructs/im-core.ts` 生成，差异**只允许**通过 props 表达
# （那份文件的头部有完整的差异表）。所以这一节断言的不是"两边写法一样"，而是
# 「谁也没有绕过共享 construct 自己写一份」+「方式 A 那套部署期开关是完整的」。
#
# 为什么需要断言：IM 有 ~25 个"错一个只在生产暴露"的属性（worker 900s、ingress 的
# reservedConcurrentExecutions=10、Slack 那两个不能改名的环境变量、progress 的 1 分钟
# 节拍……）。一旦有人为了赶一键部署把它们抄一份进 standalone 栈，两条路径就会各自演化，
# 而症状是「飞书里某个能力在一种部署方式下不灵」——最难查的一类。
IM_CORE_TS = "infra/lib/constructs/im-core.ts"
IM_SETUP_STACK = "infra/lib/im-stack.ts"
IM_EXCLUDE_FILE = "infra/im-code-exclude.txt"
IM_BUILD_SCRIPT = "scripts/build_im_zips.py"
IM_PACKAGE_SCRIPT = "scripts/package_artifacts.sh"
IM_STAGER = "infra/lambda/stager/index.py"

#: 方式 A 的安装选项。`web` 必须是**默认值**（客户不动下拉框就只装 web），
#: 且每一项都含 web —— 用户的要求原话：「无论选择哪个，都必须安装 web」。
#: 2026-09-08 加入 `web+dingtalk`（钉钉切 Lambda Webhook 形态，两条路径同时上）。
IM_INSTALL_OPTIONS = ("web", "web+feishu", "web+slack", "web+dingtalk")

#: 现在有几个 IM 平台走 webhook 形态。改这个数字之前先想清楚：新平台的 ingress/worker、
#: 保活规则、部署期条件、`InstallOption` 取值是不是**四处都加了** —— 下面几条断言就是
#: 靠它换算出来的，漏一处会在这里红，而不是等客户报「机器人不回话」。
IM_WEBHOOK_PLATFORMS = ("feishu", "slack", "dingtalk")

#: 只允许出现在**一条**路径上的 props（其余必须两边都给，值可以不同）：
#:   · conditions        —— 部署期开关，只有方式 A 有（方式 B 是合成期 -c enabledPlatforms）
#:   · progressRuleName  —— 写死的 EventBridge 规则名，只有方式 B 有（方式 A 会撞名）
#:   · keepAliveRuleName —— 同上：ingress 保活规则的物理名。**只是名字缺席，不是功能缺席** ——
#:     im-core.ts 里 createIngressKeepAlive 是无条件调的，方式 A 不传名字就让 CFN 自动生成，
#:     免得与 setup.sh 写死的 notiops-im-keepalive-* 在同一账号里撞名。功能本身由下面
#:     「保活两条路径都有」那条断言守着 —— 这里放行名字，那里不许放行功能。
#:   · securityTableName —— 安全日报只在方式 B 上有（`notiops-security` 表建在
#:     NotiOpsBackendStack，一键部署的模板里没有这张表）。方式 A 不传，
#:     im-core.ts 就不给 IM 函数 SECURITY_TABLE 和对应 IAM，IM 安全命令不出现。
IM_ONECLICK_ONLY_PROPS = {"conditions"}
IM_SETUP_ONLY_PROPS = {"progressRuleName", "keepAliveRuleName", "securityTableName"}


def _im_core_props(rel: str) -> set[str]:
    """某条路径调 `createImCore` 时传了哪些 props（顶层键名）。"""
    src = _read(rel)
    if "createImCore" not in src:
        raise AssertionError(
            f"{rel}: 没有调用 createImCore —— IM 三件套的定义必须来自 {IM_CORE_TS}，"
            "不能在栈里自己写一份。")
    open_idx = src.index("{", src.index("createImCore("))
    body = _strip_comments(src[open_idx: _balanced_end(src, open_idx) + 1])
    # 只取**顶层**键：把嵌套的 `{…}`（platforms / conditions 的值）先掏空，
    # 否则 `feishu:` / `slack:` 会被当成顶层 prop。
    while True:
        m = re.search(r"\{[^{}]*\}", body[1:-1])
        if not m:
            break
        body = body[0] + body[1:-1][: m.start()] + "OBJ" + body[1:-1][m.end():] + body[-1]
    # 两种写法都要认：`key: value` 和 ES6 的简写 `key,`（im-stack.ts 里
    # lockedAccountId / allowedChatIds 就是简写 —— 只认冒号会把它们判成"方式 B 没传"）。
    return set(re.findall(r"^\s*([A-Za-z][A-Za-z0-9]*)\s*[:,]", body, re.M))


def test_im_webhook_parity() -> None:
    """IM 三件套：两条路径同一份定义，方式 A 的部署期开关完整。"""
    print("\ntest_im_webhook_parity")

    # 1) 谁也不许自己写一份。判据取 handler 字符串：三个 handler 的模块路径只能出现在
    #    共享 construct 里（栈里出现 = 有人抄了一份函数定义回去）。
    core = _read(IM_CORE_TS)
    handlers = re.findall(r'handler:\s*"(platforms\.[^"]+)"', core)
    want_handlers = 2 * len(IM_WEBHOOK_PLATFORMS) + 1
    _check("每个 IM handler 都在共享 construct 里", len(handlers) == want_handlers,
           f"在 {IM_CORE_TS} 里数到 {len(handlers)} 个 handler（应为 {want_handlers}："
           f"{' / '.join(IM_WEBHOOK_PLATFORMS)} 各 ingress+worker，加平台无关的 progress）")
    for rel in (ONECLICK, IM_SETUP_STACK):
        text = _strip_comments(_read(rel))
        _check(f"{os.path.basename(rel)} 没有自己的 IM handler 定义",
               not re.search(r'handler:\s*"platforms\.', text),
               "栈里出现了 `handler: \"platforms.…\"` —— IM 函数被抄回栈里了。"
               "超时/内存/环境变量/IAM 一律去 im-core.ts 改。")

    # 2) props 必须两边都给（差异只允许是那两个"天生只属于一条路径"的）。
    oneclick_props = _im_core_props(ONECLICK)
    setup_props = _im_core_props(IM_SETUP_STACK)
    _check("方式 A 独有的 props 就是那一个", oneclick_props - setup_props == IM_ONECLICK_ONLY_PROPS,
           f"实际多出来的是 {sorted(oneclick_props - setup_props)}")
    _check("方式 B 独有的 props 就是那一个", setup_props - oneclick_props == IM_SETUP_ONLY_PROPS,
           f"实际多出来的是 {sorted(setup_props - oneclick_props)}")

    # 2b) ingress 保活：**功能**必须两条路径都有。
    #
    # 上面放行了 keepAliveRuleName 只在方式 B 出现（物理名会撞名），这条就是那个放行的
    # 对价：功能本身不许只在一条路径上。判据落在共享 construct —— 保活规则必须由
    # createIngressKeepAlive 无条件建出来（不许写成 `if (props.keepAliveRuleName)`，
    # 那样方式 A 不传名字就等于没有保活，而症状是「一键部署的客户第一次在飞书点按钮
    # 就 3 秒超时」，与部署方式的关联极难想到）。
    _check("保活规则在共享 construct 里定义（不是某条路径自己写的）",
           "function createIngressKeepAlive(" in core,
           f"{IM_CORE_TS} 里找不到 createIngressKeepAlive")
    ka_calls = re.findall(r"createIngressKeepAlive\(", core)
    want_ka = 1 + len(IM_WEBHOOK_PLATFORMS)
    _check("每个平台的 ingress 各有一条保活规则", len(ka_calls) == want_ka,
           f"数到 {len(ka_calls)} 处（应为 {want_ka}：1 个定义 + "
           f"{' / '.join(IM_WEBHOOK_PLATFORMS)} 各 1 次调用）")
    _check("保活不以 keepAliveRuleName 是否传入为前提",
           not re.search(r"if\s*\(\s*props\.keepAliveRuleName", core),
           "写成条件建规则 = 方式 A（不传名字）静默没有保活")
    for rel in (ONECLICK, IM_SETUP_STACK):
        _check(f"{os.path.basename(rel)} 没有自己的保活规则",
               "notiops_warmup" not in _strip_comments(_read(rel)),
               "保活的哨兵 input 只能出现在 im-core.ts —— 栈里出现说明有人抄了一份")
    _check("保活节拍是 4 分钟（比 Lambda 回收空闲环境更勤）",
           re.search(r"Schedule\.rate\(cdk\.Duration\.minutes\(4\)\)", core) is not None,
           "放宽节拍就把「第一次点按钮失败」的概率放回来了")

    # 3) 方式 A 的安装选项：默认只装 web，三项都含 web。
    oneclick = _strip_comments(_read(ONECLICK))
    param_idx = oneclick.find('new cdk.CfnParameter(this, "InstallOption"')
    _check("方式 A 有 InstallOption 参数", param_idx >= 0)
    if param_idx >= 0:
        param = oneclick[param_idx: _balanced_end(oneclick, oneclick.index("{", param_idx)) + 1]
        allowed = re.search(r"allowedValues:\s*\[([^\]]*)\]", param)
        values = tuple(v.strip().strip("\"'") for v in allowed.group(1).split(",") if v.strip()) if allowed else ()
        _check("安装选项就是 " + " / ".join(IM_INSTALL_OPTIONS), values == IM_INSTALL_OPTIONS,
               f"实际是 {values}")
        _check("默认只装 web", re.search(r'default:\s*"web"', param) is not None)
        _check("每一项都包含 web", all(v == "web" or v.startswith("web+") for v in values),
               "「无论选择哪个都必须安装 web」是产品约束，不是巧合")

    # 4) 三个部署期条件都在，且共用资源挂的是 InstallIm（Or）而不是某一个平台。
    for cond in [f"Install{p.capitalize()}" for p in IM_WEBHOOK_PLATFORMS] + ["InstallIm"]:
        _check(f"方式 A 有 {cond} 条件", f'new cdk.CfnCondition(this, "{cond}"' in oneclick)
    or_args = r",\s*".join(f"install{p.capitalize()}" for p in IM_WEBHOOK_PLATFORMS)
    _check("InstallIm 是全部平台的 Or",
           re.search(rf'"InstallIm"[^}}]*conditionOr\({or_args}\)', oneclick, re.S) is not None,
           "共用资源（IAM 角色 / progress 函数 / 节拍规则）必须"
           "「选了任一平台就建」，挂在单个平台上会让另一个平台的调查进度永远不刷新。"
           f"（期望 conditionOr({', '.join('install' + p.capitalize() for p in IM_WEBHOOK_PLATFORMS)})）")

    # 5) 代码来自 staging 桶 → 每个 IM 函数都必须等 StagerArtifacts。少一条依赖的症状是
    #    **偶发**的 NoSuchKey（CFN 并行创建，函数可能比产物先到）。
    _check("方式 A 给每个 IM 函数挂了 StagerArtifacts 依赖",
           "for (const fn of im.functions)" in oneclick and "addDependency(stagerArtifacts)" in oneclick)
    _check("方式 A 的 IM 依赖层也等 StagerArtifacts",
           re.search(r"imLayerCfn\.addDependency\(stagerArtifacts\)", oneclick) is not None)

    # 6) 排除清单只有一份，两边都读它。抄两份的代价：一键部署的 IM 缺文件
    #    （客户账号里 ImportModuleError）或者超 250MB 解压上限。
    for rel in (IM_SETUP_STACK, IM_BUILD_SCRIPT):
        _check(f"{os.path.basename(rel)} 读共享排除清单",
               os.path.basename(IM_EXCLUDE_FILE) in _read(rel),
               f"必须读 {IM_EXCLUDE_FILE}，不能自己写一份文件清单")
    patterns = [l.strip() for l in _read(IM_EXCLUDE_FILE).splitlines()
                if l.strip() and not l.strip().startswith("#")]
    for sentinel in ("dist/**", ".cdk-out", "**/node_modules/**", ".claude/**", ".*/**", "**/.*"):
        _check(f"排除清单里有哨兵 {sentinel}", sentinel in patterns)
    _check("排除清单**没有** platforms/**", "platforms/**" not in patterns,
           "IM 的三个 handler 全在 platforms/ 下，排掉它 = handler not found")

    # 7) 产物名的三方契约：postprocess 注入清单、package_artifacts 算 sha256、
    #    stager 按 `im-` 前缀在"只装 web"时跳过下载。名字对不上就是客户侧 404 / 白下载。
    postprocess = _read("scripts/postprocess_template.py")
    package = _read(IM_PACKAGE_SCRIPT)
    stager = _read(IM_STAGER)
    for artifact in ("im-code.zip", "im-layer.zip"):
        _check(f"{artifact} 在模板清单里（postprocess）", f'"{artifact}"' in postprocess)
        _check(f"{artifact} 进 SHA256SUMS（package_artifacts）", artifact in package)
        _check(f"{artifact} 带 stager 的跳过前缀 im-", artifact.startswith("im-"))
    # stager 的跳过判据在 2026-09-20 从「只认 im-」泛化成「按前缀分组」（成本 MCP 也用它）。
    # 这里钉的是**机制仍在**，不是某一行的写法：`skip_prefixes` 这个名字 + "im-" 这个前缀
    # + InstallOption 这个开关三者都要在。
    _check("stager 按 im- 前缀跳过（只装 web 时）",
           "skip_prefixes" in stager and '"im-"' in stager and "InstallOption" in stager,
           "少了这段，只装 web 的客户也要白下载 28MiB 的 IM 产物")

    # ── 13) 自建成本 MCP server：两条路径都要能自建（铁律）────────────────────────
    # 只有方式 B 能自建的话，一键部署的客户看到的是「FinOps 有四张 CUR 报表、点进去全空」。
    standalone_src = _read(ONECLICK)
    webcore_src = _read("infra/lib/constructs/web-chat-core.ts")
    webstack_src = _read("infra/lib/web-chat-stack.ts")
    _check("资源定义在两条路径共用的构件里（不是各写一份）",
           "CostMcpFunction" in webcore_src and "CostMcpFunction" not in standalone_src,
           "CostMcpFunction 必须只在 web-chat-core.ts 里出现一次 —— 抄进一键栈就是"
           "「改了 A 忘了 B」的开端（见 im-core.ts 文件头）")
    _check("方式 A 从 staging 桶取代码与层（一键模板禁 Code.fromAsset）",
           "costMcpCodeKey" in standalone_src and "costMcpLayerKey" in standalone_src
           and "fromBucket(stagingBucket, costMcpCodeKey)" in standalone_src)
    _check("方式 B 从本地资产取代码",
           "costMcpCode" in webstack_src and "costMcpSelfHosted" in webstack_src)
    _check("方式 A 用部署期条件（CfnCondition），方式 B 用合成期分支",
           "InstallCostMcp" in standalone_src and "costMcpEnabledCondition" in standalone_src)
    for artifact in ("cost-mcp-code.zip", "cost-mcp-layer.zip"):
        _check(f"{artifact} 在模板清单里（postprocess）", f'"{artifact}"' in postprocess)
        _check(f"{artifact} 由 package_artifacts 打出来", artifact in package)
        _check(f"{artifact} 带 stager 的跳过前缀 cost-mcp-", artifact.startswith("cost-mcp-"))
    _check("stager 按 cost-mcp- 前缀跳过（没填 CUR 表时）",
           '"cost-mcp-"' in stager and "CostMcpEnabled" in stager,
           "少了这段，没配 CUR 的客户也要白下载 30MiB 的依赖层")
    _check("扫描量上限走 workgroup 的 BytesScannedCutoffPerQuery（Athena 没有逐调用上限）",
           "bytesScannedCutoffPerQuery" in webcore_src
           and "enforceWorkGroupConfiguration: true" in webcore_src,
           "少了 Enforce 那条，调用方可以自带 ResultConfiguration 把花费上限绕过去")
    # ⚠️ 判据是「有没有被当**环境变量键**注入」，不是「文件里有没有这个字符串」——
    # `curRoleArn` 那个 prop 的注释**故意**提到 `CUR_ACCESS_KEY_ID` 来解释上游那条路
    # 为什么被删。裸包含判据会把「解释得清楚」当成「还在」（这个坑在
    # tests/test_cost_mcp_sql_safety.py 与 tests/test_webchat_memory_session.py 里各踩过一次，
    # 那两处都改用 AST 只看字符串常量；TS 这边没有现成的 AST，所以判 `KEY:` 这个形状）。
    _check("跨账号读 CUR 只走 AssumeRole（不许把静态 AK/SK 注入成环境变量）",
           "curRoleArn" in webcore_src
           and not re.search(r"CUR_(ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN)\s*:", webcore_src),
           "web-chat-core.ts 把静态凭据当 env 注入了 —— 那条路在并入 cost_mcp 时就该删掉")
    _check("Athena 结果桶交给 stager 在删栈时清空（否则删栈失败）",
           "CostResultsBucket" in standalone_src and "CostResultsBucket" in stager)

    # 8) 群/频道允许清单（IM 四道防线的第三道）必须**两条路径都能开**。
    #
    # 🔴 上面第 2 条只查「props 传没传」，传一个写死的 `""` 照样过 —— 这正是这条防线
    #    曾经在方式 A 上永久缺席的原因（`allowedChatIds: ""`，全栈没有对应参数）。
    #    所以这里查的是**值的来源**：方式 A 必须来自 CfnParameter，方式 B 必须来自
    #    context 键。写死空串的症状不是报错，而是「文档说有这道防线，一键部署的客户
    #    打不开，手改 Lambda 环境变量下次栈更新又被覆盖回空」。
    _check("方式 A 有 ImAllowedChatIds 参数",
           'new cdk.CfnParameter(this, "ImAllowedChatIds"' in oneclick,
           "一键部署必须能填群允许清单 —— 见「方式 A / 方式 B 功能必须对等」铁律")
    _check("方式 A 的 allowedChatIds 取自那个参数（不是写死）",
           re.search(r"allowedChatIds:\s*imAllowedChatIds\.valueAsString", oneclick) is not None,
           "写死字面量 = 这道防线在一键部署上打不开")
    _check("方式 B 的 allowedChatIds 取自 -c imAllowedChatIds",
           'tryGetContext("imAllowedChatIds")' in _strip_comments(_read(IM_SETUP_STACK)),
           "方式 B 少了这个 context 键，两条路径就又不对等了")
    # 🔴 `allowedPattern` 必须放得过**三家**的 id 形态。这条曾经真的挡住过钉钉:
    #    `^[A-Za-z0-9_,:@.-]*$` 里没有 `+` `/` `=`，而钉钉的 `conversationId` 是
    #    base64 形状（`cid…==`）—— 客户按文档粘进来，CloudFormation 在栈更新**开始
    #    之前**就 `does not match pattern` 拒掉，等于这道防线在方式 A 上对钉钉根本
    #    打不开（v1.0.27 修）。所以这里不查正则**长什么样**，而是把三家的样本 id 喂
    #    给模板里那个正则本体跑一遍 —— 正则被改窄了立刻红。
    _pat = re.search(r'new cdk\.CfnParameter\(this, "ImAllowedChatIds"'
                     r'.*?allowedPattern:\s*"([^"]+)"', oneclick, re.S)
    _check("方式 A 的 ImAllowedChatIds 有 allowedPattern", _pat is not None)
    if _pat:
        _rx = re.compile(_pat.group(1))
        for _label, _sample in (
            ("飞书 chat id", "oc_a1b2c3d4e5"),
            ("Slack channel id", "C0123ABCDEF"),
            # 真形态：base64 尾巴一定有 `=`，可能带 `+` 与 `/`。
            ("钉钉 conversationId", "cidAb+cD/ef12GhIjKl=="),
            ("三家混填（逗号分隔）", "oc_a1,C0123ABCDEF,cidAb+cD/ef12GhIjKl=="),
            ("留空 = 不限制", ""),
        ):
            _check(f"allowedPattern 放得过 {_label}",
                   _rx.fullmatch(_sample) is not None,
                   f"{_sample!r} 会被 CloudFormation 在栈更新前拒掉 —— "
                   "这道防线在方式 A 上对该平台打不开")
        # 反向：`constraintDescription` 说了「No spaces.」，那就真的得挡住空格，
        # 否则那句话是假的（客户会以为逗号后面可以敲空格）。
        _check("allowedPattern 仍然挡住空格（constraintDescription 才不是假话）",
               _rx.fullmatch("oc_a1, C0123") is None)

    # 两个平台的环境变量名故意不同（飞书 ALLOWED_CHAT_IDS / Slack ALLOWED_CHANNEL_IDS，
    # 沿用各自平台既有口径），但都必须由同一个 prop 喂 —— 少喂一个就是那个平台没防线。
    for env_name in ("ALLOWED_CHAT_IDS", "ALLOWED_CHANNEL_IDS"):
        _check(f"{env_name} 由 props.allowedChatIds 喂（共享 construct 里）",
               re.search(rf"{env_name}:\s*props\.allowedChatIds", core) is not None,
               f"{IM_CORE_TS} 里 {env_name} 没接上 props.allowedChatIds")


# ⑥ Operator App（控制台上那一步叫「Agent Space → Access → Operator access →
# Configure web app」，API 是 aidevops:EnableOperatorApp）。
#
# 为什么这条要有断言：**不开它，四样 DevOps Agent 能力全废，而失败信息毫不指向这里**。
# 没开过 web app 的 space 没有 `https://<spaceId>.aidevops.global.app.aws` 域名，
# CreateBacklogTask / CreateChat 一律回 `Invalid or unregistered domain` ——
# 深度调查、深度调查（直连）、DevOps 对话、发布 Skill 一起挂。以前的补救是让客户
# 登控制台手点一次；现在三条路径都在建 space 的同时把它开好。
#
# 比前五条多的那条路径：成员账号。多账号客户要点 N 次（每个成员账号自己的控制台里点
# 一次），所以 `infra/member-devops-agent.yaml` 漏掉的代价最大 —— 它也最容易被漏，
# 因为它既不是方式 A 也不是方式 B。
MEMBER_DA_YAML = "infra/member-devops-agent.yaml"

#: 那个角色的三件必需品。少任一件的症状都是**部署成功、功能报错**：
#:   · session tag（`sts:TagSession`）—— AIDevOpsOperatorAppAccessPolicy 把资源写成
#:     `agentspace/${aws:PrincipalTag/AgentSpaceId}`，session tag 就是授权依据；
#:     少了它 EnableOperatorApp 本身能过，web app 起来后一切 aidevops 调用被拒。
#:   · aidevops.amazonaws.com 信任 —— 服务 assume 不进来。
#:   · AIDevOpsOperatorAppAccessPolicy —— 权限从哪来。
#: 前两件在两种源码里长得不一样：CDK 侧的 session tag 是 `.withSessionTags()`
#: （TS 里**不会**出现 `sts:TagSession` 这个字面量 —— 按字面量断言等于永远失败），
#: raw CFN 侧才是信任策略里的那个 action 字面量。
_OPERATOR_ROLE_MUSTS_TS = (".withSessionTags()", "aidevops.amazonaws.com",
                           "AIDevOpsOperatorAppAccessPolicy")
_OPERATOR_ROLE_MUSTS_CFN = ("sts:TagSession", "aidevops.amazonaws.com",
                            "AIDevOpsOperatorAppAccessPolicy")


def test_operator_app_enabled_everywhere() -> None:
    """凡是建 Agent Space 的地方，都必须同时把 Operator App 开好。"""
    print("\ntest_operator_app_enabled_everywhere")

    # 两个 TS 栈：CDK 属性名是 camelCase 的 `operatorApp: { iam: { operatorAppRoleArn }}`。
    for rel in (ONECLICK, SETUP_BACKEND):
        src = _strip_comments(_read(rel))
        name = os.path.basename(rel)
        _check(f"{name} 建 space 时开了 Operator App",
               re.search(r"operatorApp:\s*\{\s*iam:\s*\{", src) is not None,
               "CfnAgentSpace 少了 `operatorApp: { iam: { operatorAppRoleArn: … } }` —— "
               "客户部署完还得自己登控制台点一次 Configure web app，不点则深度调查/直连/"
               "DevOps 对话/发布 Skill 全报 `Invalid or unregistered domain`。")
        _check(f"{name} 传的是自己建的 Operator App 角色",
               "operatorAppRoleArn:" in src and "DevOpsAgentOperatorAppRole" in src,
               "角色 ARN 不是本栈里那个 DevOpsAgentOperatorAppRole —— 硬编码/外部传入的 ARN "
               "会让删栈留下悬空引用，也无法保证下面那三件必需品。")
        for must in _OPERATOR_ROLE_MUSTS_TS:
            _check(f"{name} 的 Operator App 角色带 {must}", must in src,
                   "见本节注释：这三件少任一件都是「部署成功、功能报错」。"
                   "注意 sts:TagSession 在 CDK 侧就是 `.withSessionTags()` —— 别改成手写 "
                   "`addPropertyOverride(\"AssumeRolePolicyDocument.Statement.0.Action\")`，"
                   "那个依赖语句下标，CDK 换了顺序就静默失效。")

    # 成员账号那份 raw CFN：属性名是 PascalCase。
    member = _read(MEMBER_DA_YAML)
    _check("成员账号 StackSet 建 space 时开了 Operator App",
           re.search(r"OperatorApp:\s*\n\s*Iam:\s*\n\s*OperatorAppRoleArn:", member) is not None,
           "多账号客户要为每个成员账号登进它自己的控制台点一次 —— 这是三条路径里漏掉代价最大的一条。")
    # 排障 space 的 web app 允许按实例跳过（存量实例在栈外开过，再 Enable 会被服务端拒、整个
    # 实例回滚，2026-10-23 现网实测）—— 但**默认必须是由本栈开**，否则新接入的账号又回到
    # 「登控制台手点」。上面那条正则匹配的是巡检 space 那份（它不许带条件）。
    _check("排障 space 的 Operator App 只在 OperatorAppAlreadyEnabled=yes 时跳过,默认照开",
           re.search(r"OperatorApp: !If\s*\n\s*- ManageOperatorApp\s*\n\s*- Iam:\s*\n\s*OperatorAppRoleArn:", member)
           is not None
           and re.search(r'OperatorAppAlreadyEnabled:\s*\n\s*Type: String\s*\n\s*Default: "no"', member) is not None
           and 'ManageOperatorApp: !Equals [!Ref OperatorAppAlreadyEnabled, "no"]' in member,
           "默认值改成 yes 或条件写反,新成员账号的排障 space 就没有 web app。")
    for must in _OPERATOR_ROLE_MUSTS_CFN:
        _check(f"member-devops-agent.yaml 的 Operator App 角色带 {must}", must in member)
    # 成员账号里可能同时存在一套**独立 NotiOps 部署**（无 -m 后缀的同名角色）。
    # 后缀是共存的前提，不是风格问题。
    #
    # 🔴 判据是「**每个**带 ${AWS::AccountId} 的 RoleName 都以 -m${SystemAccountId}
    #    收尾」，而不是写死某一个角色名。原来这里写死的是
    #    `notiops-agent-webapp-${AWS::AccountId}-m${SystemAccountId}` —— 两个毛病：
    #
    #      1. 只覆盖三个 notiops-agent-* 角色里的**一个**。另外两个
    #         （primary / trigger）丢了后缀照样撞名、照样 CREATE_FAILED，
    #         而这条断言全绿。
    #      2. 把「基名叫什么」和「有没有后缀」绑在一条正则里。基名是 `operator`
    #         （线上实查 2026-09-03：677 = notiops-agent-operator-111122223333-m444455556666、
    #          088 = notiops-agent-operator-012345678901-m444455556666、
    #          698 部署账号 = notiops-agent-operator-444455556666 无后缀，与 CDK 侧一致），
    #         于是这条断言在**代码正确**的情况下报红，指向一个不存在的问题。
    #
    # ⚠️ `notiops-cross-account-role-${SystemAccountId}` 不带 ${AWS::AccountId}，
    #    因此不在这个判据的范围内 —— 它靠把系统账号 id 嵌进名字本身来避撞
    #    （成员账号自建的那套会嵌它自己的 id），满足同一个意图、形态不同。
    role_names = re.findall(r"RoleName:\s*!Sub\s*\"([^\"]+)\"", member)
    # 自检：判据是「**每一条** RoleName 都被正则解析到」，不是「至少抓到几条」。
    #
    # 🔴 阈值式自检（`len(role_names) >= 3`）挡不住部分漂移：把三个
    #    notiops-agent-* 改成 !Join、留下另外三条 !Sub，计数仍然是 3 —— 自检
    #    全绿而那三个角色已经脱离后缀断言的视野。反向注入实测过这个盲区。
    total_role_lines = len(re.findall(r"^\s*RoleName:", member, re.M))
    _check("成员模板每条 RoleName 都被解析到（自检，防断言空过）",
           len(role_names) == total_role_lines and total_role_lines > 0,
           f"模板里有 {total_role_lines} 条 RoleName，正则只解析出 "
           f"{len(role_names)} 条 —— 没解析到的那些脱离了下面的后缀断言。"
           "改了 RoleName 的写法（比如换成 !Join）就要同步改这里的正则。")
    scoped = [n for n in role_names if "${AWS::AccountId}" in n]
    missing = [n for n in scoped if not n.endswith("-m${SystemAccountId}")]
    _check("成员账号的角色名带 -m<SystemAccountId> 后缀",
           not missing,
           "少了后缀会和成员账号内自建的 NotiOps 部署撞名，StackSet 实例直接 "
           f"CREATE_FAILED。缺后缀的：{missing}")


# ───────────────── 第七个维度：AgentCore Memory（会话记忆） ─────────────────
#
# 为什么单独一节：记忆坏掉的样子**完全静默**。BFF 每轮只发 `prompt`
# （bff/web-chat/agentcore.mjs 的 buildRuntimePayload 里没有历史），所以模型接得上上文靠
# 两件事之一 —— 容器里那个 Agent 对象还在 LRU 缓存里，或者 Memory 把历史读回来。
# 没有后者时，缓存那一格一被顶掉（换模型 / 换主题 / 换账号 / 存一次 Admin 配置 / 闲置 1 小时
# / 重新部署 …）模型就当场失忆，而界面上历史还在（历史存 DynamoDB）。
# 客户看到的是「它刚刚还知道，现在突然不认了」，日志里什么都没有。
#
# 2026-09-01 产品决策：**只保留会话内**（按 sessionId 存原始事件，create_event /
# list_events），**去掉跨会话记忆**（strategy 抽取 + 每轮检索）。于是这一节守两件事：
#   ① 两条路径的 Memory 形状仍然一致（保留期、strategy 集合、推导出的 env 键）；
#   ② 「跨会话」这件事的三个开关**同时**关着 —— 两条部署路径上的 strategy，
#      以及读取端 `memory/session.py` 的 retrieval_config。
# 三者任意一个单独打开都是坏状态：只加 strategy = 白花抽取成本没人读；
# 只加 retrieval_config = 每轮白发检索请求、永远检索不到（而且**不报错**）。
MEMORY_SESSION_PY = "agent-build/NotiOpsWebChat/app/NotiOpsWebChat/memory/session.py"

#: CFN 的 strategy wrapper 键 → agentcore.json 的 `type`。
#: schema 里每个 wrapper 只能带一个 strategy（maxProperties=1），所以键本身就是类型。
_STRATEGY_WRAPPER_TO_TYPE = {
    "SemanticMemoryStrategy": "SEMANTIC",
    "UserPreferenceMemoryStrategy": "USER_PREFERENCE",
    "SummaryMemoryStrategy": "SUMMARIZATION",
    "CustomMemoryStrategy": "CUSTOM",
    "EpisodicMemoryStrategy": "EPISODIC",
}


def _balanced_end(text: str, open_idx: int) -> int:
    """`text[open_idx]` 是一个 `{`，返回与它配对的 `}` 的下标。"""
    if text[open_idx] != "{":
        raise AssertionError(f"_balanced_end: {text[open_idx]!r} is not an opening brace")
    depth = 0
    for k in range(open_idx, len(text)):
        if text[k] == "{":
            depth += 1
        elif text[k] == "}":
            depth -= 1
            if depth == 0:
                return k
    raise AssertionError("_balanced_end: unbalanced braces")


def _memory_setup() -> dict:
    """方式 B：agentcore.json 的 memories[0]。"""
    data = json.loads(_read(SETUP_AGENTCORE_JSON))
    mems = data.get("memories") or []
    if len(mems) != 1:
        raise AssertionError(
            f"{SETUP_AGENTCORE_JSON}: 期望恰好 1 个 memory，实际 {len(mems)} 个 —— "
            "本节的三方对照假设只有一个，多了要先决定 session.py 读哪个")
    m = mems[0]
    strategies = {}
    for s in m.get("strategies", []):
        strategies[s["type"]] = tuple(sorted(s.get("namespaceTemplates", [])))
    return {
        "name": m["name"],
        "expiry": m.get("eventExpiryDuration"),
        "strategies": strategies,
        "reflection": tuple(sorted(
            ns
            for s in m.get("strategies", [])
            for ns in s.get("reflectionNamespaceTemplates", [])
        )),
    }


def _memory_oneclick() -> dict:
    """方式 A：栈里那个 `AWS::BedrockAgentCore::Memory` 资源。

    按花括号深度切出 properties 块再按行取值 —— 和 `_env_keys_oneclick` 同一套办法，
    理由一样：不依赖缩进/行号，但一旦有人把资源整块改写成别的形态，提取器会**失败**
    （抛 AssertionError），不会静默通过。
    """
    src = _strip_comments(_read(ONECLICK))
    i = src.find('type: "AWS::BedrockAgentCore::Memory"')
    if i < 0:
        raise AssertionError(
            f"{ONECLICK}: 找不到 AWS::BedrockAgentCore::Memory 资源 —— "
            "会话记忆在方式 A 上又没了（这正是本节要守的那个漂移）")
    j = src.index("properties: {", i)
    depth, end = 0, None
    for k in range(j, len(src)):
        if src[k] == "{":
            depth += 1
        elif src[k] == "}":
            depth -= 1
            if depth == 0:
                end = k
                break
    if end is None:
        raise AssertionError(f"{ONECLICK}: Memory 的 properties 块没闭合")
    block = src[j:end]

    name_const = re.search(r'const MEMORY_NAME = "([^"]+)"', _read(ONECLICK))
    if not name_const:
        raise AssertionError(f"{ONECLICK}: 找不到 MEMORY_NAME 常量")
    expiry = re.search(r"EventExpiryDuration:\s*(\d+)", block)
    if not expiry:
        raise AssertionError(f"{ONECLICK}: Memory 少了 EventExpiryDuration")

    # 每个 wrapper 一段：从 `{ XxxMemoryStrategy: {` 到下一个 wrapper 之前。
    strategies: dict[str, tuple[str, ...]] = {}
    reflection: list[str] = []
    wrappers = list(re.finditer(r"(\w+MemoryStrategy):\s*\{", block))
    for n, w in enumerate(wrappers):
        seg = block[w.end(): wrappers[n + 1].start() if n + 1 < len(wrappers) else len(block)]
        kind = _STRATEGY_WRAPPER_TO_TYPE.get(w.group(1))
        if kind is None:
            raise AssertionError(f"{ONECLICK}: 未知的 strategy wrapper {w.group(1)!r}")
        # `ReflectionConfiguration` 里也有一个 NamespaceTemplates —— 先把它切出去，
        # 否则反思的 namespace 会被算成 strategy 自己的写入 namespace。
        # 切法必须数括号：namespace 模板里的 `{actorId}` 自带花括号，
        # 用 `\{(.*?)\}` 这种非贪婪匹配会停在 `{actorId` 那个 `}` 上（实测踩过）。
        refl = re.search(r"ReflectionConfiguration:\s*\{", seg)
        if refl:
            refl_end = _balanced_end(seg, refl.end() - 1)
            reflection += re.findall(r'"(/[^"]+)"', seg[refl.end(): refl_end])
            seg = seg[: refl.start()] + seg[refl_end + 1:]
        ns = re.search(r"NamespaceTemplates:\s*\[(.*?)\]", seg, re.S)
        if not ns:
            raise AssertionError(f"{ONECLICK}: {w.group(1)} 少了 NamespaceTemplates")
        strategies[kind] = tuple(sorted(re.findall(r'"(/[^"]+)"', ns.group(1))))
    return {
        "name": name_const.group(1),
        "expiry": int(expiry.group(1)),
        "strategies": strategies,
        "reflection": tuple(sorted(reflection)),
    }


def _memory_retrieval_configured() -> bool:
    """读取端到底有没有配 `retrieval_config` —— 用 **AST** 判断，不用 grep。

    必须用 AST：`memory/session.py` 的文档字符串和注释里会大段解释 retrieval_config
    （本文件自己也一样），grep 会把"解释得清楚"当成"又打开了"。
    两种形态都算打开：赋值给局部变量，或者直接当关键字参数传给 AgentCoreMemoryConfig。
    """
    tree = ast.parse(_read(MEMORY_SESSION_PY))
    for node in ast.walk(tree):
        if isinstance(node, ast.keyword) and node.arg == "retrieval_config":
            return True
        if isinstance(node, ast.Assign):
            if any(isinstance(t, ast.Name) and t.id == "retrieval_config" for t in node.targets):
                return True
        if isinstance(node, ast.AnnAssign):
            if isinstance(node.target, ast.Name) and node.target.id == "retrieval_config":
                return True
    return False


def _memory_namespaces_read() -> set[str]:
    """读取端：`memory/session.py` 的 retrieval_config 里那几个 namespace。

    没配 retrieval_config 时返回**空集**（这是 2026-09-01 之后的正常状态：不检索跨会话
    记忆），而不是抛异常 —— "跨会话是关着的"这件事由调用方断言，这里只负责提取。

    把 Python 的占位符名归一到 AgentCore 的写法（`{actor_id}` → `{actorId}`）——
    两边指的是同一个东西，只是一个是本地变量名、一个是服务端模板变量。
    """
    if not _memory_retrieval_configured():
        return set()
    src = _read(MEMORY_SESSION_PY)
    i = src.find("retrieval_config = {")
    if i < 0:
        raise AssertionError(
            f"{MEMORY_SESSION_PY}: 配了 retrieval_config，但不是本提取器认识的 "
            "`retrieval_config = {` 形态 —— 于是看不见它检索哪些 namespace，"
            "也就无法核对写入端有没有人往那里写（宁可在这里失败，也不要静默放过）")
    end = src.index("\n    }", i)
    found = re.findall(r'f"(/[^"]+)"', src[i:end])
    if not found:
        raise AssertionError(f"{MEMORY_SESSION_PY}: retrieval_config 里没解析出 namespace")
    return {ns.replace("{actor_id}", "{actorId}").replace("{session_id}", "{sessionId}")
            for ns in found}


def test_agentcore_memory_parity() -> None:
    """会话记忆：两条路径的 Memory 形状一致；跨会话那三个开关同时关着。"""
    print("\ntest_agentcore_memory_parity")
    setup, oneclick = _memory_setup(), _memory_oneclick()

    _check("两条路径的 strategy 类型集合相同",
           set(setup["strategies"]) == set(oneclick["strategies"]),
           f"方式 B: {sorted(setup['strategies'])}; 方式 A: {sorted(oneclick['strategies'])}")
    for kind in sorted(set(setup["strategies"]) & set(oneclick["strategies"])):
        _check(f"{kind}: namespace 模板相同",
               setup["strategies"][kind] == oneclick["strategies"][kind],
               f"方式 B: {setup['strategies'][kind]}; 方式 A: {oneclick['strategies'][kind]}")
    _check("EPISODIC 的反思 namespace 相同",
           setup["reflection"] == oneclick["reflection"],
           f"方式 B: {setup['reflection']}; 方式 A: {oneclick['reflection']}")
    _check("事件保留期（天）相同",
           setup["expiry"] == oneclick["expiry"],
           f"方式 B: {setup['expiry']}; 方式 A: {oneclick['expiry']}")

    # 名字**故意不同**（方式 B 的由 CLI 加了应用名前缀，而 Memory 的 Name 是 createOnly
    # 且账号内唯一，同名就没法两条路径共存）。真正必须一致的是**推导出来的环境变量键**。
    key_setup, key_oneclick = _memory_env_key(setup["name"]), _memory_env_key(oneclick["name"])
    _check("两条路径推导出同一个 runtime 环境变量键",
           key_setup == key_oneclick,
           f"方式 B → {key_setup}; 方式 A → {key_oneclick} —— "
           "键不一致时 get_memory_session_manager() 返回 None，会话历史**静默**不落库")
    _check(f"消费方写死读的就是这个键（{key_setup}）",
           key_setup in _read(MEMORY_SESSION_PY),
           f"{MEMORY_SESSION_PY} 读的键和两条路径注入的键不是一个")
    _check("方式 A 真的把这个键注给了 runtime",
           key_oneclick in _env_keys_oneclick(),
           "Memory 资源建了但没注入 id —— 这是最容易漏的一半，且症状与完全没做一模一样")

    # 写入端 ∩ 读取端：strategy 往哪写、session.py 就得从哪读。
    # 现在两边都该是**空**的；这两条断言对"都空"和"都非空且对齐"同样成立，
    # 所以日后真要恢复跨会话记忆时不用改它们。
    written = {ns for nss in oneclick["strategies"].values() for ns in nss}
    read = _memory_namespaces_read()
    _check("读取端的每个 namespace 都有 strategy 在往里写",
           not (read - written),
           f"session.py 检索这些 namespace，但没有任何 strategy 写它们（永远检索不到）：{sorted(read - written)}")
    _check("每个 strategy 写的 namespace 都有人读",
           not (written - read),
           f"这些 strategy 在抽取、但 session.py 从不检索它们（白花抽取成本）：{sorted(written - read)}")

    # 2026-09-01 的产品决策本身：**跨会话记忆是关着的**。
    # 上面两条只保证"写入端与读取端一致"，一致地打开也能过 —— 所以决策要单独钉一条。
    # 如果哪天决定恢复跨会话记忆，这条断言就该在同一个 MR 里被显式改掉（连带
    # 发布回归清单里对应的几条从「已废弃」改回去），
    # 而不是让它悄悄变成"两边都开着也算过"。
    _check("跨会话记忆两条路径都没有 strategy（产品决策：只保留会话内）",
           not setup["strategies"] and not oneclick["strategies"],
           f"方式 B: {sorted(setup['strategies'])}; 方式 A: {sorted(oneclick['strategies'])}")
    _check("读取端也没配 retrieval_config（不做跨会话检索）",
           not _memory_retrieval_configured(),
           f"{MEMORY_SESSION_PY} 又配上了 retrieval_config —— "
           "没有 strategy 的情况下这是每轮白发的检索请求，且**不会报错**")


def _invite_template_oneclick() -> str:
    """方式 A 的 Cognito 邀请邮件那一段源码（地址常量 + `addPropertyOverride` 的模板对象）。

    连地址常量一起截：正文里的地址是那个常量拼出来的，只看模板对象会看不到它从哪来。

    用 `_balanced_end` 而不是正则截断：邮件正文里有 `{username}` / `{####}`，
    非贪婪匹配会停在第一个 `}` 上（`_memory_oneclick` 已经踩过一次同样的坑）。
    这两个占位符各自自带一对括号，所以按深度扫是平衡的。
    """
    text = _read(ONECLICK)
    anchor = '"AdminCreateUserConfig.InviteMessageTemplate"'
    i = text.find(anchor)
    assert i > 0, f"{ONECLICK} 里找不到 {anchor} —— 邀请邮件模板被删了或换了写法"
    j = text.find("{", i)
    assert j > 0, f"{anchor} 之后找不到模板对象"
    url_const = "const chatUrlForEmail"
    k = text.rfind(url_const, 0, i)
    assert k > 0, f"{ONECLICK} 里找不到 `{url_const}` —— 地址常量被改名了，本提取器要跟着改"
    return text[k:_balanced_end(text, j)]


def test_first_login_handoff_parity() -> None:
    """首次登录交付：两条路径都必须让部署者**在拿到临时密码的同时拿到 Web Chat 地址**。

    这一条的机制天生不同，所以不能按"模板要一模一样"来断言：
      · 方式 B 有终端 —— `setup.sh` 用 `--message-action SUPPRESS` 建 admin（**不发邮件**），
        把地址和临时密码一起打印在部署总结里。
      · 方式 A 没有终端 —— 客户手里只有一个 CFN 模板，收到的唯一东西就是 Cognito 那封邮件，
        所以地址必须写进邮件正文（Cognito 只认 `{username}` / `{####}` 两个占位符，
        地址只能由 CFN 在部署期拼成字面量）。
    断言的是**不变量**（密码与地址同时到手），不是实现。
    """
    print("\ntest_first_login_handoff_parity")
    invite = _invite_template_oneclick()

    for ph in ("{username}", "{####}"):
        _check(f"方式 A 的邀请邮件带 {ph}",
               ph in invite,
               "Cognito 硬性要求这两个占位符都出现，缺一个 CFN 直接拒掉整个用户池")
    _check("方式 A 的邀请邮件里带 ChatUrl",
           "distributionDomainName" in invite,
           "邮件里没有引用 ChatCDN 的域名 —— 客户又得回控制台翻 Outputs 才知道去哪登录")
    _check("方式 A 的邮件文案是纯 ASCII",
           invite.isascii(),
           "客户可见文案里的非 ASCII 会被 CFN 收模板时换成 `?`"
           "（scripts/postprocess_template.py 的全局断言同样会拦）")

    setup_sh = _read(SETUP_SH)
    _check("方式 B 建 admin 时明确不发邮件（--message-action SUPPRESS）",
           "--message-action SUPPRESS" in setup_sh,
           "方式 B 改成发邮件了 —— 那它也需要一份带地址的邀请模板，本断言要跟着改")
    _check("方式 B 的部署总结把地址和临时密码一起打印",
           "$CHAT_URL" in setup_sh and "$ADMIN_PASSWORD_MSG" in setup_sh,
           "少了任何一半，方式 B 的部署者就得自己去找另一半")


def test_cur_dashboard_parity() -> None:
    """客户自有 CUR 数据源（cost-agent MCP）：可选加装项，但**两条路径必须一样可选**。

    这一条与 ⑤⑨ 同构（接线只有一份，在 `web-chat-core.ts` 里，两个栈都 import 它），
    所以断言的是「没人把它抄回栈里」+「两条路径都提供了填参数的入口」+「两个桶的缓存
    生命周期一致」。桶那条尤其容易漂：方式 B 的桶在 `notiops-backend-stack.ts`，方式 A
    的在 `minimal-base-core.ts` —— 两份定义，没有任何一处 import 另一处。
    漏了它的后果不是"功能没做"，而是缓存对象常年堆积（缓存 key 带日期，次日就再也不会
    被读到，但对象不会自己消失）。

    另钉一条**成对性**：URL 与函数 ARN 必须同时给。Function URL 里不含函数 ARN，而
    `lambda:InvokeFunctionUrl` 只能按资源授权 —— 只填一半会部署出一个"看起来装好了、
    每次调用 403"的数据源，而 403 只在 CloudTrail 里看得到。两条路径各自的拦法不同
    （方式 A 是 CfnRule，在开栈前拦；方式 B 是 setup.sh 的前置校验），断言的是都拦。
    """
    print("\ntest_cur_dashboard_parity")
    core = _read("infra/lib/constructs/web-chat-core.ts")
    oneclick = _read(ONECLICK)
    setup_sh = _read(SETUP_SH)

    _check("接线只有一份（共享构件里建预热规则与授权）",
           "CurDashWarmup" in core and "InvokeCostAgentMcp" in core,
           "web-chat-core.ts 里找不到预热规则/授权 —— 它们被挪回某个栈了，"
           "那就意味着另一条路径悄悄少了这项能力")
    _check("没人把预热规则抄回一键模板",
           "CurDashWarmup" not in oneclick,
           "两处都建 = 每天预热两次（且方式 A 的物理名冲突会让栈回滚）")

    for rel in ("infra/lib/notiops-backend-stack.ts", "infra/lib/constructs/minimal-base-core.ts"):
        src = _read(rel)
        _check(f"{os.path.basename(rel)} 有 cur-dash-cache 的过期规则",
               "expire-cur-dash-cache-3d" in src and "cur-dash-cache/" in src,
               "缓存 key 带日期、次日即失效，但对象不会自己消失 —— 不清理就是纯垃圾常年堆着")

    _check("方式 A 提供了填 URL 与函数 ARN 的参数",
           "CostAgentMcpUrl" in oneclick and "CostAgentFunctionArn" in oneclick,
           "一键部署的客户只有参数页这一个入口；缺参数 = 这条路径上永远开不了这项能力")
    _check("方式 A 在开栈前就拦住「只填一半」",
           "CostAgentArnRequiredWithUrl" in oneclick,
           "没有 CfnRule = 栈能建起来，但每次调用 403，客户只看到表格空着")
    _check("方式 B 也拦住「只填一半」",
           "COST_AGENT_FN_ARN" in setup_sh and "costAgentFunctionArn=" in setup_sh,
           "setup.sh 没有前置校验/没把 ARN 传给 CDK —— 同一个 403，只是换条路踩")
    _check("方式 B 把函数 ARN 也带给 agent 的执行角色",
           "COST_AGENT_FN_ARN" in _read("scripts/deploy_agent.sh")
           and "InvokeCostAgentMcp" in _read(SETUP_CDK),
           "runtime 角色少了 lambda:InvokeFunctionUrl —— 仪表盘能看（BFF 有权限），"
           "但聊天里问客户费用恒失败降级到 CE，症状是「数字口径莫名变了」")


# ───────────── 第十三个维度：**替客户建 CUR**（阶段一 + 阶段二 + 自愈）─────────────
#
# 为什么它与第十个维度（CUR 仪表盘 / cost-agent MCP）分开算一维：那一维管的是
# 「有了一张 CUR 表之后，怎么把它接起来」；这一维管的是**那张表从哪来**。
# 两件事的失败方式完全不同 ——
#   · 第十维漂移 → 表有、接不上 → 403 / 空表格（看得见）
#   · 本维漂移   → 表根本没被建出来，或者建出来了但字段不一样 → 客户以为"CUR 装了"，
#                  而成本主题静默停在 Cost Explorer（**看不见**，要等客户问到某个维度）
#
# 这一维曾经就是**方式 A 完全没有**的那块：`setup.sh` 一直会替客户建 CUR，而一键模板
# 只能接一张客户已有的表（那时文件头还写着"本栈刻意不含 CUR provisioning"）。
#
# 三件必须对等的事：
#   ① 规格唯一真源。两条路径都必须从 `cur_provisioner/spec.py` 取报告定义与桶策略。
#      各拼一份的症状不是报错，是「同一个成本工具在 A 上答得对、在 B 上答得不对」。
#   ② 阶段二有**自愈**触发。原来只有 T+25h 一次性 schedule，迟到一次就永久停在 DELAYED。
#   ③ 表名运行时可解析。CUR 建好到能查有 ~24h 硬延迟，部署期拿不到表名 —— 两条路径都要
#      能在就绪后自动接上，而不是要求客户"过一天回来再部署一次"。
def test_cur_provisioning_parity() -> None:
    """NotiOps 替客户建 CUR：两条路径都要能建、建得一样、且都能自愈。"""
    print("\ntest_cur_provisioning_parity")
    oneclick = _read(ONECLICK)
    setup_sh = _read(SETUP_SH)
    backend = _read("infra/lib/notiops-backend-stack.ts")
    core = _read("infra/lib/constructs/web-chat-core.ts")
    athena = _read("cost_mcp/athena.py")
    finalizer = _read("lambda6_cur_finalizer/handler.py")

    # ── ① 规格唯一真源 ──
    _check("方式 B 从共享规格取报告定义与桶策略",
           "cur_provisioner.spec report-definition" in setup_sh
           and "cur_provisioner.spec bucket-policy" in setup_sh,
           "setup.sh 又在内联拼 CUR 定义 —— 与方式 A 的 custom resource 会静默漂移，"
           "而症状是「同一个工具在一条路径上答错」，不是报错")
    _check("方式 A 的 custom resource 用的是同一份规格",
           "cur_provisioner.custom_resource.handler" in oneclick,
           "一键模板没有阶段一的 handler = 方式 A 又回到「只能接客户已有的表」")

    # ── ② 两条路径都能建 ──
    _check("方式 A 提供了让 NotiOps 建 CUR 的参数",
           "ProvisionCur" in oneclick and "CurProvisionerFn" in oneclick,
           "一键部署的客户只有参数页这一个入口；没有它 = 这条路径上客户必须自己先建 CUR")
    _check("方式 A 把阶段二的 finalizer 也部署了",
           "lambda6_cur_finalizer.handler.handler" in oneclick,
           "只有阶段一 = CUR 建好了但永远停在 PENDING（Glue 表没人建），"
           "而部署本身报成功")
    _check("方式 A 的 ProvisionCur 与 CurTable 互斥",
           "ProvisionCurExcludesCurTable" in oneclick,
           "两个一起给会建出第二份 CUR（多一份账单费用），而客户以为用的是自己填的那张表")

    # ── ③ 自愈触发：两条路径都要有 ──
    for label, src, rule in (("方式 B", backend, "CurFinalizerSelfHealRule"),
                             ("方式 A", oneclick, "CurFinalizerSchedule")):
        ok = rule in src and "Duration.hours(4)" in src[src.index(rule):src.index(rule) + 1400] \
            if rule in src else False
        _check(f"{label} 的阶段二是**周期性**触发（自愈）", ok,
               "一次性 schedule 不自愈：AWS 交付晚了或 crawler 没爬完，状态就停在 DELAYED "
               "且再也没有下一次 —— 客户看到「装了 CUR 但成本还是走 CE」，没有任何报错")
    _check("finalizer 已 READY 时空跑返回",
           '"unchanged": True' in finalizer,
           "没有短路 = 常驻规则每 4 小时重跑一遍 crawler 发现 + Athena 写保存查询")
    _check("finalizer 没有状态记录时什么都不做",
           '"NOT_PROVISIONED"' in finalizer,
           "没有这道守卫 = 给**没选**这个功能的客户每 4 小时凭空写一条 FAILED 记录")

    # ── ④ 表名运行时解析：两条路径都要接上 ──
    _check("server 能在 CUR_TABLE 为空时从 notiops-config 解析表名",
           "_cur_from_config_table" in athena,
           "没有它 = 客户必须在 CUR 就绪后**再部署一次**才能用上；"
           "而「过一天记得回来再点一次」实际上等于不会点")
    _check("解析只认 READY",
           '!= "READY"' in athena[athena.index("def _cur_from_config_table"):
                                  athena.index("class AthenaEnv")],
           "PENDING/DELAYED 时连上去查会得到**看起来正常的空结果** —— "
           "客户会理解成「NotiOps 说我这个月没花钱」，比明确报错糟得多")
    for label, src in (("方式 A", oneclick), ("方式 B", _read("infra/lib/web-chat-stack.ts"))):
        _check(f"{label} 接上了表名回落通路",
               "curProvisionedByNotiOps: true" in src and "configTableName" in src,
               "这条路径上的客户仍然要过一天回来再部署一次")
    _check("回落通路的 DDB 读权限钉在单个 PK 上",
           "ReadCurAthenaStatusOnly" in core and "dynamodb:LeadingKeys" in core,
           "notiops-config 里还有平台凭证/IM 配置 —— 成本 MCP 没有任何理由能读到它们")

    # ── ⑤ 删除语义：绝不删客户的账单数据 ──
    #
    # ⚠️ 这条**必须**限定在 `CurProvisionerRole` 那一段里，而且要剥掉注释：
    #   · 全文 grep `s3:DeleteBucket` 会命中一个**无关的既有角色**（卸载时清空自己那几个
    #     桶的那个），那是正当的；
    #   · 也会命中源码里解释"为什么一个删除动作都不给"的注释本身。
    # 两种误报都会让人为了让判据变绿去改一段本来正确的代码。
    _role_start = oneclick.index("CurProvisionerRole")
    _role_end = oneclick.index("CurProvisionerFn")
    _role_block = "\n".join(
        line for line in oneclick[_role_start:_role_end].splitlines()
        if not line.lstrip().startswith("//")
    )
    _deletes = [a for a in ("s3:DeleteBucket", "s3:DeleteObject", "cur:DeleteReportDefinition")
                if a in _role_block]
    _check("阶段一的角色没有任何删除权限", not _deletes,
           f"CurProvisionerRole 拿到了 {_deletes} —— CUR 报告删了客户的历史账单明细断档，"
           "而 AWS **不会补发**过去的月份；"
           "「没有权限删」比「代码里记得不要删」更硬")


# ────────── 第十一个维度：DevOps Agent 调查结果回调（异步链路的最后一跳）──────────
#
# （原来写作"第十个维度"。CUR 仪表盘那一维没有这种横幅、说明写在它的 docstring 里，
#  于是它被漏数了一次；⑩ 是 CUR、⑪ 才是这一节，与本文件顶部那份枚举一致。）
#
# 这一节是 2026-09-03 在验证账号上实测出来的缺陷补上的：飞书里发起
# 深度调查，IM 面板一路走到「调查已结束」，而**最终报告与公网访问 URL 永远不来**。
# 根因是方式 A 的单栈里**整条回调链一个都没有**（方式 B 全都有），四处独立的缺口：
#
#   (a) 没写 `da#<部署账号>` 上车记录 → callback 第 2 步返回
#       `{"status":"skipped","reason":"account_not_configured"}`
#   (b) 没建 callback Lambda / `aws.aidevops` 规则 / DLQ → 事件发到 default bus 无人订
#   (c) `imRole` 没有 S3 `investigations/*` → 报告写不进去、presign 出的链接点开 403
#   (d) `im-code-exclude.txt` 把 `devops_agent_callback/**` 剪掉了 → 函数一调就
#       `Runtime.ImportModuleError`
#
# 四个缺口的症状**完全一样**且完全静默：链路是异步的（EventBridge → Lambda），
# 客户那边只看到「调查跑完了，报告不来」，CloudWatch 上一片绿。
# ⇒ 所以四条都要各自有判据，不能只钉「函数建了没」。
CALLBACK_SHARED = "infra/lib/constructs/devops-callback.ts"
BACKEND = "infra/lib/notiops-backend-stack.ts"
STAGER_ONBOARD = "_devops_onboard"

# `da#` 上车记录两条路径都要写。字段集合逐项比对，**允许的差异必须在这里登记**
# （登记 = 有人想过；不登记 = 漏写，而漏写的症状是静默的）。
ONBOARD_FIELD_DIFF_ALLOWED = {
    "trigger_role_arn": (
        "只在**跨账号**分支被读。方式 A 根本不建 notiops-agent-trigger-* 角色 —— "
        "写个假 ARN 反而会让将来真有跨账号需求时静默 assume 失败。\n"
        "        ⚠️ 有**两个**读者，别只记得一个（2026-09-05 现网 D2 就是漏了第二个）：\n"
        "          · core/devops_agent.py —— is_deploy=False 一路，_assume_client "
        "会校验 ARN 里的账号段；\n"
        "          · shared/devops_agent.py::_get_cross_account_client —— "
        "报告链路拉 UI trace 用的那份。它原来无条件 mapping['trigger_role_arn']，"
        "方式 A 缺键 → KeyError → 被 except 吞掉 → 记录列表返回 [] → "
        "「调查 Trace」页面显示 No records found。\n"
        "        所以这条登记的含义是「**每个**读者都必须容忍这个键不存在」，"
        "不是「方式 A 该补上这个键」。"),
    "inspect_agent_space_id": (
        "方式 A 不含资源巡检，没有那个 space。callback 侧对空值记 ERROR 后"
        "照常走排障分支，不会崩。"),
}

_DDB_KEY_RE = re.compile(r"""^\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*:""", re.M)


def _onboard_fields(rel: str, start: str, end: str) -> set[str]:
    """从一段 `Item={...}` / `item = {...}` 字面量里取出写进 DDB 的字段名。"""
    block = _scope(rel, start, end)
    fields = set(_DDB_KEY_RE.findall(block))
    if "PK" not in fields or "SK" not in fields:
        raise AssertionError(
            f"{rel}: 取不到 da# 上车记录的字段（连 PK/SK 都没有）—— 提取器的锚点过期了")
    return fields


def test_devops_callback_parity() -> None:
    """深度调查的**结果回调**：两条路径都必须有完整的消费端。

    与 ⑤⑨ 同构（定义只有一份，两个栈 import 同一个 `constructs/devops-callback.ts`），
    但多三层：代码包、S3 前缀授权、以及部署期那一行上车记录。

    两条路径**允许的差异**只有物理命名与总线：
      · 方式 B 函数名 `notiops-devops-callback`，**两条**规则（default + Custom Bus）；
      · 方式 A 函数名带 `${StackName}-` 前缀（同账号里可能已有 setup.sh 部署的那个，
        撞名会 already-exists 整栈回滚），**只有 default 那条**（它不建 Custom Bus）。
    """
    print("\ntest_devops_callback_parity")
    shared = _read(CALLBACK_SHARED)
    oneclick = _read(ONECLICK)
    backend = _read(BACKEND)
    stager = _read(STAGER)

    # ── 定义只有一份 ──
    _check("回调的定义只有一份（source / detail-type / 超时 / 描述）",
           "DEVOPS_EVENT_SOURCE" in shared and "DEVOPS_INVESTIGATION_DETAIL_TYPES" in shared,
           f"{CALLBACK_SHARED} 里找不到共享常量 —— 它被挪回某个栈了")
    for rel, src in ((ONECLICK, oneclick), (BACKEND, backend)):
        _check(f"{os.path.basename(rel)} import 的是那一份",
               "constructs/devops-callback" in src or "./constructs/devops-callback" in src
               or "./devops-callback" in src,
               "自己抄了一份 = 以后加一个 detail-type 只在一条路径上生效，而且是静默的")

    # ── (b) 方式 A 真的建了消费端 ──
    _check("方式 A 建了 callback Lambda",
           '"DevOpsCallbackFn"' in oneclick and "DEVOPS_CALLBACK_HANDLER" in oneclick,
           "事件发到 default bus 但没有订阅者 —— 报告永远不来，且完全静默")
    _check("方式 A 建了 default bus 的规则",
           'devopsCallbackRuleDescription("default")' in oneclick,
           "没有规则 = 函数建了也没人调它")
    _check("方式 A 给了 EventBridge 调用这个函数的许可",
           '"DevOpsCallbackInvokeByEvents"' in oneclick,
           "缺 lambda:InvokeFunction 的资源策略：规则匹配上了，投递被拒，只留在规则的"
           "FailedInvocations 指标里")
    _check("方式 A 有 DLQ（投不进去 + 函数抛都落它）",
           "DevOpsCallbackDlq" in oneclick and "deadLetterConfig" in oneclick,
           "EventBridge 对这个函数是**异步**调用（方式 B 实测 "
           "AsyncEventsReceived == Invocations）—— 没有 DLQ 就是静默丢弃")

    # ── (c) 报告前缀的 S3 授权 ──
    _check("方式 A 的 IM 角色能读写 investigations/",
           'sid: "ImDevOpsInvestigationReports"' in oneclick
           and "DEVOPS_REPORT_S3_PREFIX" in oneclick,
           "报告写不进桶；就算写进去了，presign 的签名方自己没有 GetObject —— "
           "链接照样生成，客户点开才 AccessDenied（静默降级）")

    # ── (c2) 报告 / trace 链接走 ReportsCDN（2026-10-13）──
    # 回调拿到 REPORTS_CDN_DOMAIN 才会在 reports/ 下放副本、给 CDN 链接（约 7 天）；
    # 拿不到就退回 presigned —— 临时凭证签名，最长约 12 小时（现网实测 71.7 小时后已过期）。
    im_core = _read("infra/lib/constructs/im-core.ts")
    _check("方式 B 的回调拿到了 REPORTS_CDN_DOMAIN",
           'devopsCallbackLambda.addEnvironment("REPORTS_CDN_DOMAIN"' in backend,
           "少了它，方式 B 的 IM 报告卡链接退回 presigned，几小时后就打不开")
    _check("方式 A 的回调也拿到了（经 im.commonEnv）",
           "...im.commonEnv" in oneclick
           and re.search(r"const commonEnv[^;]*REPORTS_CDN_DOMAIN:", im_core, re.S) is not None,
           "两条路径的报告卡链接寿命不一样（一边约 7 天、一边几小时）")

    # ── (d) 代码包里真的有这个模块 ──
    excl = _read("infra/im-code-exclude.txt")
    _check("im-code.zip 没把 devops_agent_callback 剪掉",
           not re.search(r"^devops_agent_callback/\*\*", excl, re.M),
           "方式 A 的回调函数与 IM 三个函数共用 im-code.zip —— 剪掉它，函数一调就 "
           "Runtime.ImportModuleError，而链路是异步的，症状与「压根没建这个函数」一样")
    _check("打包时断言这个包里有 handler.py",
           "devops_agent_callback/handler.py" in _read("scripts/package_artifacts.sh"),
           "排除清单里少一行不会有任何构建报错 —— 判据必须在打包那一步")

    # ── (a) 部署期那一行上车记录 ──
    # ⚠️ 锚点必须**只**框住那个 `Item={...}`：方式 B 的内联 Lambda 里还有一个
    #    `send_cfn` 的响应体字面量（Status / StackId / RequestId …），从函数头开始框
    #    会把那 7 个键也当成 DDB 字段，于是断言报「方式 A 少写了 StackId」这种噪音。
    b_fields = _onboard_fields(BACKEND, "table.put_item(", "send_cfn(event, context, 'SUCCESS'")
    a_fields = _onboard_fields(STAGER, f"def {STAGER_ONBOARD}(", "boto3.resource(")
    missing = sorted((b_fields - a_fields) - set(ONBOARD_FIELD_DIFF_ALLOWED))
    _check("方式 A 也写 da# 上车记录，且字段不少",
           not missing,
           f"方式 A 少写了这些字段：{missing} —— callback 的授权判据"
           "（onboarding_status='active' 与 enabled=True 的**与**）过不去时，"
           "返回的是 account_not_configured，深度调查跑完但报告永远不来")
    extra = sorted(a_fields - b_fields)
    _check("方式 A 没多写方式 B 没有的字段", not extra,
           f"多出来的字段：{extra} —— 两条路径的同一行数据形状漂了")
    for field, why in sorted(ONBOARD_FIELD_DIFF_ALLOWED.items()):
        _check(f"允许的差异仍然成立：方式 A 不写 {field}",
               field in b_fields and field not in a_fields,
               f"登记的理由是「{why}」；现在实际情况与登记不符 —— 要么补上，要么改这张表")

    # 登记「允许方式 A 不写」只是一半；另一半是**每个读者都得容忍它不在**。
    # 2026-09-05 现网 D2：shared/devops_agent.py 无条件下标
    # `mapping["trigger_role_arn"]`，方式 A 缺键 → KeyError → 被 except 吞 →
    # 「调查 Trace」显示 No records found。
    #
    # 断言取**正向证据**（存在 `.get("trigger_role_arn")` 这道判空）而不是
    # 「不许出现下标」：core/devops_agent.py 里那处下标（:188）是**先 .get 判空
    # 早返回、之后才下标**，本身是对的；一刀切禁下标会把正确写法也判红，
    # 于是下一个人只会去改断言。
    for reader in ("core/devops_agent.py", "shared/devops_agent.py"):
        src = _read(reader)
        _check(f"{reader} 对缺失的 trigger_role_arn 有判空",
               re.search(r"""\.get\(\s*['"]trigger_role_arn['"]""", src) is not None,
               "方式 A 的 da# 行没有这个键（上面那张表登记过）。没有判空就意味着"
               "无条件下标 → KeyError；若外层有 except 兜底，症状是静默的空结果，"
               "不是报错")

    _check("方式 A 的 stager 定义了这个 Phase 且真的调用了它",
           f"def {STAGER_ONBOARD}(" in stager
           and re.search(rf"{STAGER_ONBOARD}\(props\)", _strip_comments(stager)) is not None,
           "定义了但没调用 = 静默不生效")
    _check("方式 A 挂上了这个自定义资源",
           '"StagerDevOpsOnboard"' in oneclick and 'Phase: "DevOpsOnboard"' in oneclick,
           "stager 里有这个 Phase 但栈里没有对应的 Custom::，等于没写")
    _check("Delete 分支显式处理了这个 Phase",
           stager.count('elif phase == "DevOpsOnboard"') == 2,
           "stager 的 Delete 兜底分支读 props[\"StagingBucket\"]，这个 Phase 不传它 → "
           "KeyError → 自定义资源 Delete 失败 → **整个栈删不掉**")
    # 自愈触发器：两条路径机制不同，但都必须有一个「会变」的属性。
    _check("方式 B 每次部署都重跑（Date.now()）",
           "timestamp: Date.now().toString()" in backend,
           "配置表被删/重建后 CFN 判定无变化 → da# 记录永久丢失")
    _check("方式 A 每个版本至少自愈一次（ReleaseTag）",
           re.search(r'Phase: "DevOpsOnboard"[\s\S]{0,900}?ReleaseTag', oneclick) is not None,
           "一键模板是**预先合成好**发布的：synth 期的 Date.now() 会被烧成常量，"
           "所有客户拿到同一个值 → 属性永不变化 → 这个 Phase 在升级时根本不重跑")


# ───── 第十二个维度：阿里云只读凭据（Admin「多云」板块存的那**一个** secret）─────
#
# 为什么它单独算一个维度：这条能力今天的全部落地就是「把一对只读 AK/SK 存进一个
# Secrets Manager secret」，而那个 secret 的**名字**是一串手写字面量，在五个互不
# import 的地方各写了一份。前十一个维度结构上都看不见它 —— 读写发生在 BFF 而不是
# AgentCore runtime，所以既不落在 ①② 的 IAM / env 里，也不是 ③ 的 DynamoDB 数据。
#
#   · bff/web-chat/aliyun_config.mjs 的 `SECRET_ID` —— 唯一的消费方
#   · infra/lib/constructs/web-chat-core.ts 的 `aliyunSecretNames` —— BFF 的授权。
#     它在**共享构件**里，两条路径都 import 它，所以授权本身天然对等（与 ⑤⑨⑩ 同构：
#     这里断言的是「没人把它抄回某个栈」，不是「两边写法一样」）
#   · infra/lib/notiops-backend-stack.ts 的 `AliyunCredentialsSecret` —— 方式 B 预建它
#   · infra/lib/notiops-webchat-standalone-stack.ts 的**两份**方式 A 清单
#     （`TeardownDeleteOwnSecrets` 的 resources + `StagerSite` 的 `SecretNames`）
#   · teardown.sh 的 `SECRETS` —— 方式 B 卸载时补删它
#
# 漂移的症状全是静默的，而且比别的维度更难从界面上看出来：前端两条路径**字节相同**，
# 「已配置」这件事只信后端回的标志位（前端不自己推断），所以界面绝不会露出破绽。
#   · 名字在某一处被改掉 / 被参数化 → 授权给的是 A、BFF 读的是 B：
#     GET /admin/aliyun-config 整条 500，PUT 是 AccessDenied，且只坏一条路径。
#   · 方式 A 那两份清单漏了它 → 卸载留下一个装着客户 AK/SK 的孤儿 secret；更贵的是
#     名字被 7-30 天恢复期占着，客户重装后第一次点「保存」就撞
#     `already scheduled for deletion` —— 报错在保存那一下，做错事的是上一次卸载。
#
# 已知且**有意**的差异（登记在此，下面有机器判据钉着它仍然成立）：
#   方式 B 由 notiops-backend-stack.ts 预建这个 secret（`RemovalPolicy.DESTROY`），
#   理由是 tests/test_teardown_secrets.py 那条双向判据 —— 不在 CDK 里建，teardown.sh
#   就不许列它，于是方式 B 卸载会永久留下一个装着客户凭据的 secret。方式 A 的一键模板
#   **不预建任何凭据资源**，secret 由 BFF 在客户首次保存时 CreateSecret 建出来；对价是
#   共享授权里必须有 CreateSecret + TagResource（栈级 Tags 盖不到栈外资源，而本仓强制
#   project / auto-delete 标签，缺 TagResource 的症状是**保存直接失败**，不是"标签少了"），
#   外加那两份"栈外 secret"清理清单。
#
# 分工：方式 B 侧「CDK 里每个 DESTROY 的 secret == teardown.sh 的 SECRETS」由
# tests/test_teardown_secrets.py 双向卡住，本节**不重复**那条判据。本节补的是它看不见的
# 那半边 —— 方式 A 的两份清单（在本断言之前它们没有任何 CI 校验，ONECLICK 里
# `TeardownDeleteOwnSecrets` 上方那段注释当时只能写"只能靠这段注释"），以及
# 「名字的来源在两条路径上是同一种」。
#
# ⚠️ 本节只管**凭据的存放**。存进去之后还没有任何东西读它（多云的调用面还没做），
#    所以别把这里的绿灯读成「多云已经打通」。
#
# ⚠️ 触发条件上有个**已知缺口**（照实说，别当它不存在）：`oneclick-template-tests` 那个
#    job 的 `changes:` 里有本节读的四份源码（web-chat-core.ts / web-chat-stack.ts /
#    bff/web-chat/** / teardown.sh + 一键栈），但**没有** infra/lib/notiops-backend-stack.ts
#    —— 只改那一份（方式 B 预建的 secret 名）时，本节在那个 MR 上压根不跑。
#    兜底是 tests/test_teardown_secrets.py（`pytest-suite`，无 changes 过滤）会因为
#    「CDK 集合 ≠ SECRETS」而红，但它看不见"名字与另外四处不一致"这件事。
#    这不是本节引入的：⑤ 与 ⑩ 早就在读那份源码了。
WEB_CHAT_CORE_TS = "infra/lib/constructs/web-chat-core.ts"
WEB_CHAT_SETUP_STACK = "infra/lib/web-chat-stack.ts"   # 方式 B 调 createWebChatCore 的那个栈
ALIYUN_BFF = "bff/web-chat/aliyun_config.mjs"
TEARDOWN_SH = "teardown.sh"

#: BFF 里那个"留着只为与飞书/钉钉/Slack 三个模块逐字同构"的 env。**今天没有任何部署
#: 路径注入它**，实际生效的永远是右边的字面名。一旦某条路径开始注入它，另一条还按
#: 字面名授权与清理 —— 那就是单边漂移，且症状是 AccessDenied / 孤儿 secret。
ALIYUN_SECRET_ENV = "ALIYUN_SECRET_NAME"

#: 共享授权里必须有的动作。前三条两条路径都要用；后两条是**方式 A 专属的对价**
#: （模板不预建 secret，首次保存靠 BFF 自己 CreateSecret，且必须带上强制标签）。
ALIYUN_GRANT_MUST = (
    "secretsmanager:GetSecretValue",
    "secretsmanager:UpdateSecret",
    "secretsmanager:DescribeSecret",
    "secretsmanager:CreateSecret",
    "secretsmanager:TagResource",
)


def _aliyun_names_shared() -> list[str]:
    """共享构件里那份名字清单 —— 两条路径的 BFF 授权都由它算出 ARN。

    提取的是**引号里的字面量**：这正是"来源"判据的一半。若有人把它改成
    `[someParam.valueAsString]` 或 `[app.node.tryGetContext(...)]`，这里就取不到
    字面量而**失败**（不是静默通过）—— 那种改法会让一条路径可配、另一条写死，
    于是授权与 BFF 读的不再是同一个 secret。
    """
    src = _strip_comments(_read(WEB_CHAT_CORE_TS))
    m = re.search(r"const aliyunSecretNames\s*=\s*\[([^\]]*)\]", src)
    if m is None:
        raise AssertionError(
            f"{WEB_CHAT_CORE_TS}: 找不到 `const aliyunSecretNames = [...]` —— "
            "阿里云凭据的授权清单被改名或挪走了，本节的提取器要跟着改")
    names = re.findall(r'"([^"]+)"', m.group(1))
    if not names:
        raise AssertionError(
            f"{WEB_CHAT_CORE_TS}: aliyunSecretNames 里没有字面量名字（大概被换成了参数 / "
            "context）—— 那样一条路径可配、另一条写死，两条路径的 secret 名会分叉")
    return names


def _aliyun_grant_body() -> str:
    """共享构件里那条 `AliyunCredentialsSecretAccess` 语句的源码段。"""
    src = _strip_comments(_read(WEB_CHAT_CORE_TS))
    i = src.find('sid: "AliyunCredentialsSecretAccess"')
    if i < 0:
        raise AssertionError(
            f"{WEB_CHAT_CORE_TS}: 找不到 AliyunCredentialsSecretAccess 语句 —— "
            "BFF 就没有读写这个 secret 的权限了，而症状是「多云」页整条 500")
    return src[i: src.index("}),", i)]


def _oneclick_external_secret_lists() -> dict[str, list[str]]:
    """方式 A 的两份"栈外 secret"清单（CFN 不会替我们删它们，只能由 StagerFn 收尾）。

    两份都必须列全：一份是**权限**（删得动），一份是**待删名单**（知道要删谁）。
    只加一份的症状分别是 AccessDenied（删栈时那个自定义资源失败）和"名字没进名单、
    悄悄留在账号里"，都不是"少删一个"这么便宜。
    """
    src = _strip_comments(_read(ONECLICK))
    out: dict[str, list[str]] = {}

    i = src.find('sid: "TeardownDeleteOwnSecrets"')
    if i < 0:
        raise AssertionError(
            f"{ONECLICK}: 找不到 TeardownDeleteOwnSecrets 语句 —— 方式 A 的删栈收尾"
            "不再有删 secret 的权限，或者这条判据的锚点过期了")
    j = src.index("resources: [", i)
    out["TeardownDeleteOwnSecrets"] = re.findall(r'"([^"]+)"', src[j: src.index("]", j)])

    k = src.find("SecretNames:")
    if k < 0:
        raise AssertionError(
            f"{ONECLICK}: StagerSite 上找不到 SecretNames 属性 —— 删栈时那批栈外 secret"
            "就没人知道要删谁了（自定义资源的 Delete 事件只带上一次部署的属性）")
    b = src.index("[", k)
    out["SecretNames"] = re.findall(r'"([^"]+)"', src[b: src.index("]", b)])

    for key, names in out.items():
        if not names:
            raise AssertionError(
                f"{ONECLICK}: {key} 里没解析出任何字面量 secret 名 —— 提取器过期了，"
                "宁可在这里失败，也不要让这份清单从此不被校验")
    return out


def _teardown_secrets_list() -> list[str]:
    """方式 B 的 `SECRETS=(...)`。取法与 tests/test_teardown_secrets.py 一致。"""
    m = re.search(r"SECRETS=\(([^)]*)\)", _read(TEARDOWN_SH))
    if m is None:
        raise AssertionError(
            f"{TEARDOWN_SH}: 找不到 SECRETS 数组 —— 改了名要同时改这里和 "
            "tests/test_teardown_secrets.py")
    return re.findall(r'"([^"]+)"', m.group(1))


def test_aliyun_credentials_parity() -> None:
    """阿里云只读凭据：同一个 secret 名，且名字的**来源**在两条路径上是同一种。"""
    print("\ntest_aliyun_credentials_parity")
    core = _strip_comments(_read(WEB_CHAT_CORE_TS))
    oneclick = _strip_comments(_read(ONECLICK))
    backend = _strip_comments(_read(SETUP_BACKEND))
    setup_webchat = _strip_comments(_read(WEB_CHAT_SETUP_STACK))

    names = _aliyun_names_shared()
    _check("共享构件里只有一个阿里云 secret 名", len(names) == 1,
           f"实际是 {names} —— 多于一个就得先决定 BFF 的 SECRET_ID 指哪个，"
           "下面「五处同名」的判据也要跟着改")
    name = names[0]

    # ── 1) 消费方读的就是这个字面名 ──
    # 授权与清理清单都围着这个名字转，唯一真正**用**它的却是 BFF。名字不一致时
    # GetSecretValue 直接 AccessDenied，而那一页只会显示"加载失败"。
    bff = _read(ALIYUN_BFF)
    m = re.search(rf'process\.env\.{ALIYUN_SECRET_ENV}\s*\|\|\s*"([^"]+)"', bff)
    _check(f"{os.path.basename(ALIYUN_BFF)} 的 SECRET_ID 回落到同一个字面名",
           m is not None and m.group(1) == name,
           f"BFF 读的是 {m.group(1)!r} 而两条路径授权/清理的是 {name!r}"
           if m else f"{ALIYUN_BFF} 里找不到 `process.env.{ALIYUN_SECRET_ENV} || \"…\"` 那一行")

    # ⚠️ 「没有任何部署路径注入这个 env」是上面那条回落生效的前提。哪条路径开始注入它，
    #    另一条还按字面名授权与清理，就是单边漂移：一边读 A、一边给 B 的权限。
    injectors = [os.path.basename(rel) for rel, src in (
        (ONECLICK, oneclick), (SETUP_BACKEND, backend),
        (WEB_CHAT_CORE_TS, core), (WEB_CHAT_SETUP_STACK, setup_webchat),
    ) if ALIYUN_SECRET_ENV in src]
    _check(f"没有任何部署路径注入 {ALIYUN_SECRET_ENV}（两条路径都靠同一个字面名）",
           not injectors,
           f"这些地方开始注入它了：{injectors} —— 要注入就必须**两条路径一起**注入同一个值，"
           "并同时改共享授权与那三份清理清单")

    # ── 2) 授权只有一份，两条路径都从共享构件拿 ──
    for rel, src in ((ONECLICK, oneclick), (WEB_CHAT_SETUP_STACK, setup_webchat)):
        _check(f"{os.path.basename(rel)} 走的是同一个 createWebChatCore（授权由它给）",
               "createWebChatCore(" in src,
               "绕过共享构件自己建 BFF = 这条授权只在一条路径上存在，"
               "而症状是那条路径的「多云」页存不进去（AccessDenied）")
        _check(f"{os.path.basename(rel)} 没有自己的阿里云 secret 授权",
               "AliyunCredentialsSecretAccess" not in src,
               "授权被抄回栈里了 —— 抄一份的代价是以后改动作/改名字只在一条路径上生效")

    grant = _aliyun_grant_body()
    granted = set(_ACTION_RE.findall(grant))
    missing = [a for a in ALIYUN_GRANT_MUST if not _covers(granted, a)]
    _check("共享授权覆盖了 BFF 真正会调的那几个动作", not missing,
           f"少了 {missing}（实际给的是 {sorted(granted)}）。"
           "CreateSecret / TagResource 少了是**方式 A 专属**的坏法：模板不预建 secret，"
           "客户第一次点保存就 AccessDenied（强制标签规则要求 CreateSecret 带 Tags）")
    _check("授权的 resources 由那份名字清单算出来（不是另写一遍 ARN）",
           re.search(r"resources:\s*aliyunSecretNames\.map\(", grant) is not None,
           "手写 ARN = 名字在这里又多了一份副本，改名时漏掉它不会有任何报错")
    # 通配可以从两个地方溜进来：写在这条语句里，或者混进那份名字清单（清单里的名字
    # 会被 .map() 拼进 ARN，`notiops/*` 一样生效）—— 两边都要看。
    _check("授权没有退化成通配（既不在语句里，也不在那份名字清单里）",
           "notiops/*" not in grant and not any("*" in n for n in names),
           f"清单是 {names}。通配会把本部署里所有 notiops secret（Bedrock API key、"
           "IM 凭证）一并交给 BFF 改写 —— 爆炸半径与「多云」这一页完全不相称")

    # ── 3) 方式 B 预建这个 secret，用的是同一个名字 ──
    # 「预建」本身是登记过的**有意差异**（见本节头部）：它是方式 B 能把凭据卸载干净的
    # 前提（tests/test_teardown_secrets.py 双向卡着 CDK 与 teardown.sh）。
    m = re.search(r'new secretsmanager\.Secret\(this, "AliyunCredentialsSecret",'
                  r'[\s\S]{0,400}?secretName:\s*"([^"]+)"', backend)
    _check("方式 B 预建的 secret 用的是同一个名字",
           m is not None and m.group(1) == name,
           f"方式 B 建的是 {m.group(1)!r}，其余四处用的是 {name!r}"
           if m else f"{SETUP_BACKEND} 里找不到带字面 secretName 的 AliyunCredentialsSecret")
    # 有意差异的另一半：方式 A **不**预建它。这条不是"方式 A 该补上"，而是"补上就要
    # 同时改掉本节的登记与那两份清理清单的理由"，所以让它在这里现形。
    _check("方式 A 仍然不预建凭据资源（BFF 首次保存时 CreateSecret）",
           "new secretsmanager.Secret(" not in oneclick,
           "一键模板开始预建 secret 了 —— 那么本节头部登记的那条有意差异、"
           "以及那两份「栈外 secret」清理清单的理由都要重写（CFN 会自己删它，"
           "但只是排进 7-30 天恢复期，StagerFn 那一发补删仍然需要）")

    # ── 4) 方式 A 的两份清单（tests/test_teardown_secrets.py 覆盖不到的那半边）──
    lists = _oneclick_external_secret_lists()
    for key in sorted(lists):
        _check(f"方式 A 的 {key} 里有 {name}", name in lists[key],
               f"实际清单是 {lists[key]}。缺它 = 卸载留下一个装着客户 AK/SK 的孤儿 secret，"
               "而且名字被恢复期占着，客户重装后第一次保存就 "
               "`already scheduled for deletion`")
    a, b = set(lists["TeardownDeleteOwnSecrets"]), set(lists["SecretNames"])
    _check("方式 A 的两份栈外 secret 清单逐项相等", a == b,
           f"只在删栈授权里：{sorted(a - b)}；只在 SecretNames 里：{sorted(b - a)} —— "
           "前者是「有权删但没人点名」（白给权限），后者是「点名了但删不动」"
           "（DeleteSecret AccessDenied → 自定义资源 Delete 失败 → 整个栈删不掉）")

    # ── 5) 方式 B 的清理清单里是**同一个字符串** ──
    # 只比这一个名字：「CDK 的 DESTROY 集合 == SECRETS」那条双向判据在
    # tests/test_teardown_secrets.py 里，这里重复一遍只会多一处要同步的地方。
    _check(f"{TEARDOWN_SH} 的 SECRETS 里是同一个字符串", name in _teardown_secrets_list(),
           f"方式 B 的补删清单里没有 {name!r}（集合完整性由 "
           "tests/test_teardown_secrets.py 双向卡着，这里只对名字本身）")

    # ── 6) 来源必须是同一种：两条路径都是写死的字面量 ──
    # 上面第 1/3/4 条已经隐含"取到了字面量"，这一条正面拦住"只给一条路径加可配性"：
    # 方式 A 加个 CfnParameter、方式 B 不加（或反过来），两条路径的 secret 名就此分叉，
    # 而共享授权只认其中一种写法。
    _check("方式 A 没有把这个 secret 名做成 CfnParameter",
           re.search(r'new cdk\.CfnParameter\(this, "[^"]*[Aa]liyun', oneclick) is None,
           "要让名字可配就得**两条路径一起**可配（方式 A 参数 + 方式 B context），"
           "并把共享授权、那三份清理清单、BFF 的回落值一起接上")
    for rel, src in ((WEB_CHAT_CORE_TS, core), (SETUP_BACKEND, backend),
                     (WEB_CHAT_SETUP_STACK, setup_webchat)):
        _check(f"{os.path.basename(rel)} 没有把这个 secret 名做成 -c 可配",
               re.search(r"""tryGetContext\(\s*['"][^'"]*[Aa]liyun""", src) is None,
               "同上：只有方式 B 可配 = 客户改了名字之后，方式 A 的清理清单指向的还是旧名")


def _dimensions_called_in_main() -> set[str]:
    """从本文件自己的 AST 里取出 `main()` 真正调用的那些 `test_*`。

    为什么要绕一圈读自己：**只 def 不调用的维度在 CI 里一次都不跑，却长得跟跑过一样**。
    本文件全部的价值就是"这件事有人守着"，一个没接线的维度比没有这个维度更坏 ——
    它还额外骗走了别人再看一眼的机会。2026-09-12 加第十二维时正好是「12 个 def /
    11 个调用」这个状态，所以这条自检不是假想的。

    ⚠️ 与此配套，`main()` 里故意保持**一行一个直接调用**（而不是收进一张表再 for
       循环）：外部的维度个数自检是用文本方式数那种行的
       （`awk '/^def main\\(/,0' … | grep -c '^ *test_.*()$'`）。改成表驱动会让那条
       自检恒数到 0 —— 用一处静默失效换来的"优雅"。
    """
    with open(__file__, encoding="utf-8") as fh:
        tree = ast.parse(fh.read())
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == "main":
            return {
                n.func.id for n in ast.walk(node)
                if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
                and n.func.id.startswith("test_")
            }
    raise AssertionError("本文件里找不到 main() —— 这条自检的解析器要跟着改")


def main() -> int:
    print("=" * 72)
    print("方式 A（一键部署）与方式 B（setup.sh）的 web 功能一致性")
    # 维度总数**算出来**，不写死：写死的数字一定会和现实分叉，而分叉方向永远是
    # 「清单说有 N 个、实际跑了 N-1 个」。
    declared = {name for name in globals() if name.startswith("test_")}
    called = _dimensions_called_in_main()
    print(f"共 {len(declared)} 个维度")
    print("=" * 72)
    _check("每个 test_* 维度都接进了 main()", declared == called,
           f"定义了但没人调用：{sorted(declared - called)}；"
           f"调用了但没定义：{sorted(called - declared)}。"
           "前者是**静默不跑**（CI 全绿，而那一维实际没人守）；"
           "后者会在下面直接 NameError")
    try:
        test_runtime_role_grants_match()
        test_runtime_env_keys_match()
        test_deploy_time_seeds_match()
        test_runtime_lifecycle_matches()
        test_web_notif_producer_parity()
        test_im_webhook_parity()
        test_operator_app_enabled_everywhere()
        test_agentcore_memory_parity()
        test_first_login_handoff_parity()
        test_cur_dashboard_parity()
        test_devops_callback_parity()
        test_aliyun_credentials_parity()
        test_cur_provisioning_parity()
    except AssertionError as e:
        # 提取器找不到目标 = 有人改了源码的形态。必须失败而不是静默通过 ——
        # 静默通过的断言比没有断言更糟：它让人以为这件事有人守着。
        print(f"  {FAIL} extractor failed: {e}")
        print("\n提取器依赖那两份源码里的章节注释与声明写法。若你改了它们，"
              "请同步更新本文件的提取器，别把断言删掉。")
        return 1
    print("\n" + "=" * 72)
    if _failed:
        print(f"{FAIL} {_failed} 项失败")
        print("\n新增 web 功能时**两条路径都要落地**。只在一条路径上加，"
              "客户看到的就是「界面有开关、点了没反应」。")
        return 1
    print(f"{PASS} 全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
