/**
 * 轻量 i18n —— 中英双语，从第一版内建。
 * 真实工程可换 react-i18next；Phase 0 用零依赖字典 + Context 足够。
 */
import { createContext, useContext } from "react";

export type Locale = "zh" | "en";

type Dict = Record<string, { zh: string; en: string }>;

export const STRINGS: Dict = {
  "app.newChat": { zh: "新对话", en: "New chat" },
  "app.configLoadFailed": {
    zh: "无法加载 NotiOps 的运行配置（/config.json）。请刷新页面重试；一直这样的话，请联系部署这套 NotiOps 的管理员。",
    en: "Could not load the NotiOps runtime configuration (/config.json). Refresh the page to try again; if it keeps happening, contact the administrator who deployed NotiOps.",
  },
  "topic.investigate": { zh: "调查", en: "Investigation" },
  "topic.cost": { zh: "成本", en: "Cost" },
  "topic.cases": { zh: "案例", en: "Cases" },
  "topic.security": { zh: "安全", en: "Security" },
  "topic.whatsnew": { zh: "What's New", en: "What's New" },
  "topic.general": { zh: "通用", en: "General" },
  "whatsnew.card": { zh: "What's New", en: "What's New" },
  "whatsnew.cardSub": { zh: "AWS 最新发布 · 与你的业务结合", en: "Latest AWS launches · tied to your workloads" },
  // （`nav.inspections` —— 外链到老 idle 控制台的入口文案 —— 已随控制台
  //   退役删除，2026-09-04。站内巡检看板用 `insp.*` 命名空间，键名刻意
  //   不同：`inspection.test.ts` 有断言钉着「站内看板不复用旧外链键」。）
  "nav.admin": { zh: "管理", en: "Admin" },

  // ── 资源巡检看板（R10.9）──────────────────────────────
  // 导航与页签
  "insp.title": { zh: "巡检", en: "Inspection" },
  /**
   * 默认落地页。**「待处置」而不是「总览」** —— 客户打开看板要回答的是
   * 「今天我要处置什么」，而总览回答的是「巡检系统本身正常吗」。
   */
  "insp.tab.triage": { zh: "待处置", en: "To act on" },
  /**
   * ⚠️ 导航里已经没有这一项了（内容进了待处置页的「系统状态」折叠区），
   * 但**保留这个 key** —— 系统状态区的标题与 IM 深链 `?tab=overview`
   * 的兼容映射还引用它。删了会让那里显示 `insp.tab.overview` 字面量。
   */
  "insp.tab.overview": { zh: "巡检总览", en: "Overview" },
  "insp.tab.highLoad": { zh: "高负载", en: "High Load" },
  "insp.tab.idle": { zh: "闲置与成本", en: "Idle & Cost" },
  // 「结构性风险」→「配置检查」（2026-08-25）。客户原话：「我也没有要结构性
  // 风险，不知道这个是做什么的」—— 而这一页查的就是**配置**（证书临期 /
  // 引擎 EOL / 备份未开 / 单 AZ / gp2），不看任何指标。
  // 「结构性」是我们内部的分类词，客户词汇表里没有它。
  "insp.tab.structural": { zh: "配置检查", en: "Config Checks" },
  "insp.tab.scope": { zh: "巡检范围", en: "Scope" },
  "insp.tab.config": { zh: "阈值与定时", en: "Thresholds & Schedule" },
  "insp.group.findings": { zh: "巡检发现", en: "Findings" },
  "insp.group.settings": { zh: "配置", en: "Settings" },

  // KPI 卡
  "insp.kpi.total": { zh: "风险总数", en: "Total findings" },
  "insp.kpi.lastRun": { zh: "最近巡检", en: "Last run" },
  "insp.kpi.completeness": { zh: "采集完整度", en: "Data completeness" },
  "insp.kpi.noAnalysis": { zh: "未做根因分析", en: "Without analysis" },
  "insp.kpi.vsPrev": { zh: "较上一轮", en: "vs previous run" },

  // 严重度（与后端 Severity 四值一一对应）
  "insp.sev.CRITICAL": { zh: "紧急", en: "Critical" },
  "insp.sev.HIGH": { zh: "高", en: "High" },
  "insp.sev.MEDIUM": { zh: "中", en: "Medium" },
  "insp.sev.INFO": { zh: "提示", en: "Info" },

  // finding 状态机四态
  "insp.state.new": { zh: "新增", en: "New" },
  "insp.state.active": { zh: "持续", en: "Active" },
  "insp.state.resolving": { zh: "缓解中", en: "Resolving" },
  "insp.state.resolved": { zh: "已解决", en: "Resolved" },
  // 🔴 后端状态机有**五**个态（`FindingState`），这里原来只登记了四个 ——
  //    `chronic` 的卡片徽章上直接印出 `insp.state.chronic` 这串 key 给客户看。
  //    `t()` 找不到键就返回键名本身，不抛不告警。
  //
  // ⚠️ 这不是 `check_frontend_keys` 能抓的：key 是从后端枚举**动态拼**的
  //    （`t(\`insp.state.${f.state}\`)`），静态扫不到。所以另有一条枚举一致性
  //    断言钉住「五个态都有文案」（见 inspection.test.ts）。
  //
  // ⚠️ chronic 恰恰是最需要解释的那一态：本轮未命中但水位没回健康区，
  //    卡片上同时挂着「数据截至 X 天前」的琥珀标 —— 而客户看到的是一行代码。
  "insp.state.chronic": { zh: "长期高位", en: "Chronic" },
  // 判读回来了（有正文）但没解析出结论。
  // 🔴 原来这种情况卡片上那一行整个消失 —— 既没有「判读结论」也没有「判读缺失」，
  //    而 FindingCard 自己写着「必须二者之一，都不显示会让『DA 说没问题』与
  //    『判读没回来』长得一样（R12.4）」。
  "insp.degraded.partialNoVerdict": {
    zh: "已有判读，但没解析出结论 —— 点「详情」看全文",
    en: "Analysis returned but no verdict was parsed - open details for the full text",
  },
  // 🔴 判读**回来了但是空的** —— 与「还在路上」必须分开。
  //    `callback_apply.py` 对 EMPTY / missing_section 只写 parse_status，
  //    不写 body，于是「da_task_id 有、da_body 空」这个组合会**永久**存在。
  //    上一版的判据是 `dispatched && !hasJudgment` → 恒真 → 永远显示
  //    蓝色「1~3 分钟后回来」，客户一直刷新等一个不会来的东西。
  "insp.judge.failed": {
    zh: "这次分析没有拿到结果",
    en: "This analysis returned no result",
  },
  // 🔴 有正文但解析没对上号 —— 那段正文可能是**同批别的 finding** 的分析
  //    （一个 task 最多装 6 条，parse_failed 时挂的是整份报告原文）。
  //    不标注就等于宣称它是本条的结论。
  // ⚠️ 这里**不要**写 markdown 的 `**` —— 它渲染在 `Alert` 的 children 里，
  //    是纯文本，星号会字面显示给客户看。
  "insp.judge.rawWarning": {
    zh: "下面这段是整份报告原文，没能按 finding 切开 —— 它可能包含同一批"
      + "其它资源的分析，不要当成这一条的结论。",
    en: "The text below is the raw report; it could not be split per finding, "
      + "so it may describe other resources from the same batch.",
  },
  // `da_parse_status` 的四档 + 两个降级原因 → 人话。
  // ⚠️ 与 `report_parse.ParseStatus` 对齐；认不出的取值原样显示（见
  //    `format.ts::parseStatusLabel`）。
  // 🔴 闲置分**判据不足**。与「闲置分很低」必须分开 ——
  //    后端为此专门把 0 改成了 `None`（`dto.py::IdleScore.available_weight`：
  //    「0 在排序里等于『完全不闲』——『什么都不知道』被呈现成了『非常确定
  //    不闲』」），而读侧原来把 `None` 退回灰色的「提示」徽标，
  //    与低分卡片长得一模一样，那份努力就白费了。
  //    两者的处置动作完全不同：一个不用管，一个要去查为什么没有指标。
  "insp.idle.undecided": { zh: "未判定", en: "not scored" },
  "insp.idle.undecidedWhy": {
    zh: "监控数据不足，本轮未判定 —— 不是「不闲」，是我们还不知道。"
      + "去查这台资源的 CloudWatch 指标为什么读不到。",
    en: "Not enough monitoring data to score this round; this is not "
      + "a statement that the resource is busy.",
  },
  /* ── 7.9a skill 门禁的 8 档降级（D22）───────────────────────────────────
     真源是后端 `inspection/domain/journal_gate.py::Degradation`。
     ⚠️ 那边加了新档就要在这里补一条 —— `degradationLabel` 认不出时**原样
        返回英文枚举**（不返回空串），所以漏了不会白屏，但客户会看到
        `no_data_access` 这种字。有源码级断言钉住 8 档齐全。
     🔴 文案要写「下一步去查什么」，不是只翻译枚举名。这几档的价值全在
        「客户/运维读完知道该动哪里」——「读不到 journal」远不如
        「无法证明 skill 加载过（可能调查还在跑，也可能是我们权限不足）」。 */
  // 前四档 ⇒ 判定为**不可信**（trustworthy=false）
  "insp.gate.skill_not_loaded": {
    zh: "我们的判读 skill 一份都没加载 —— 结论等于通用 AI 发挥，不是按我们的方法论判的",
    en: "none of our judgement skills were loaded; the conclusion is generic AI output, not our methodology",
  },
  "insp.gate.wrong_skill": {
    zh: "加载的是另一份判读 skill（派发措辞路由写偏了）—— 用错了方法论",
    en: "a different judgement skill was loaded (dispatch wording mis-routed); wrong methodology applied",
  },
  "insp.gate.no_journal": {
    zh: "读不到调查日志，无法证明 skill 加载过 —— 可能调查还在跑，也可能是我们权限不足；「无法证明」不等于「没问题」",
    en: "the investigation journal was unreadable, so skill loading cannot be proven; the run may still be in flight, or our permissions may be insufficient. Unproven is not the same as fine",
  },
  // 路径从「更多」写起：2026-10-10 起「管理」收进侧栏「更多」（默认收起），一级导航里看不到它。
  // 落点是该账号那一行底下的 InspectionCrossAccountSection 第②步（AdminPanel.tsx）。
  "insp.gate.no_data_access": {
    zh: "AI 拿不到这个账号的数据（Agent Space 少了账号关联）—— 报告格式完好但里面没有真实分析，去「更多 → 管理 → 账户」把该账号关联进巡检 space（该账号的「巡检的跨账号前置」→「一键关联」）",
    en: "the agent could not read this account's data (the agent space is missing the account association); the report looks complete but contains no real analysis. Link the account into the inspection agent space under More → Admin → Accounts (that account's \"Cross-account prerequisites for inspection\" → \"Link now\")",
  },
  // 后四档：方法论**已生效**，只是有折扣（trustworthy=true）
  "insp.gate.compaction": {
    zh: "上下文被压缩过，这批判读有精度损失（载荷偏长时会发生）",
    en: "the context window was compacted, so this batch lost some precision (happens on long payloads)",
  },
  "insp.gate.analysis_gap": {
    zh: "部分证据拿不到，结论基于不完整的数据（不是什么都拿不到）",
    en: "some evidence was unavailable, so the conclusion rests on incomplete data (not a total blackout)",
  },
  "insp.gate.extra_skill": {
    zh: "同时还命中了别的 skill（可能是这个账号自己装的）—— 结论的依据混了两套方法论",
    en: "another skill was also activated (possibly one installed in this account); the conclusion mixes two methodologies",
  },
  "insp.gate.parse_failed": {
    zh: "AI 的输出解析不出来，原文已保留（去查输出是否被截断）",
    en: "the agent's output could not be parsed; the raw text is kept (check whether the output was truncated)",
  },
  /* 两个徽标的**面上文字**。
     ⚠️ 键名故意用 camelCase：这个前缀下 snake_case 的那些是后端
        `Degradation` 的枚举值（有 `test_前端的降级码译名没有多余项` 逐个对着
        后端核）。camelCase = 纯 UI 文案、后端没有对应档。混用大小写风格在
        这里是**判据的一部分**，不是随手写的。
     ⚠️ `{n}` 靠 `.replace("{n}", …)` 填，占位符名字改了界面上就显示原文
        （`insp.warn.dispatchGap` 同套，那条有断言钉着）。 */
  "insp.gate.badgeUntrusted": {
    zh: "判读不可信 ⓘ", en: "unverified judgement ⓘ",
  },
  "insp.gate.badgeCaveats": {
    zh: "判读有降级 {n} ⓘ", en: "{n} caveat(s) ⓘ",
  },
  /* 开头句 —— 徽标 `title`（悬浮/屏幕阅读器）与详情抽屉的 Alert header
     共用**同一对键**：两处说的是同一件事，各写一份迟早漂移。
     ⚠️ 不带结尾冒号：抽屉 header 单独成行用不上，`degradeTitle` 拼接时自己加。 */
  "insp.gate.headUntrusted": {
    zh: "这份判读没能证明是按我们的判读方法论做出来的，结论仅供参考",
    en: "This judgement could not be shown to follow our methodology",
  },
  "insp.gate.headDegraded": {
    zh: "方法论已生效，但这份判读有以下折扣",
    en: "Methodology applied, with the following caveats",
  },
  /* 「实际加载了什么」—— 排查 wrong_skill / skill_not_loaded 的唯一直接线索。
     空数组说成「一个都没加载」（那正是 skill_not_loaded 的形态），不省略。 */
  "insp.gate.skillsLoaded": {
    zh: "实际加载的 skill：{s}", en: "skills actually loaded: {s}",
  },
  "insp.gate.skillsNone": {
    zh: "实际一个判读 skill 都没加载",
    en: "no judgement skill was loaded at all",
  },
  "insp.parse.ok": { zh: "解析正常", en: "parsed cleanly" },
  "insp.parse.partial": {
    zh: "只对上了一部分 —— 缺的那几条判读是缺失的，不是「没问题」",
    en: "only partially matched; the missing ones are missing, not clean",
  },
  "insp.parse.parse_failed": {
    zh: "一节都没对上号（去查 skill 有没有加载 / 输出被截断）",
    en: "no section matched (check skill loading / truncated output)",
  },
  "insp.parse.empty": {
    zh: "DA 没有返回内容（去查 DA 那侧）",
    en: "the agent returned nothing (check the agent side)",
  },
  "insp.parse.missing_section": {
    zh: "这一条没有出现在判读里（同批其它条目对上了）",
    en: "this finding did not appear in the analysis (others in the batch did)",
  },
  "insp.parse.investigation_failed": {
    zh: "DevOps Agent 那侧的任务执行失败",
    en: "the DevOps Agent task failed",
  },
  "insp.parse.investigation_timed_out": {
    zh: "DevOps Agent 那侧的任务超时，没有完成",
    en: "the DevOps Agent task timed out",
  },
  "insp.parse.no_callback": {
    zh: "任务已结束，但结果没有传回来",
    en: "the task finished but its result never came back",
  },
  // 🔴 「本轮被跳过」必须与「跑完了」分开说。后端 try_acquire_run_lock 的条件
  //    不放行「今天已有成功的一轮」，而跳过是静默的（消息删除、不进 DLQ）。
  //    原来前端把这种情况显示成绿字「跑完了」—— 客户以为看到的是刚拉的指标。
  "insp.run.skippedToday": {
    zh: "本轮被跳过 —— 今天已经有一轮成功的巡检，指标没有重新采集。"
      + "看板上显示的仍是那一轮的数据。要强制重跑请改用后台触发（或等明天）。",
    en: "This run was skipped - a successful run already happened today, so "
      + "metrics were not re-collected. The dashboard still shows that run's "
      + "data. Use a backend trigger to force a re-run (or wait for tomorrow).",
  },
  // 手动一轮会占掉当天的槽位 —— 这件事必须在按钮旁边说清楚。
  "insp.run.takesTodaySlot": {
    // ⚠️ 纯文本容器（tooltip），不能用 `**`。
    zh: "手动一轮会占用今天的巡检槽位：跑完之后当天的定时轮不再执行"
      + "（调度只看「今天有没有成功的一轮」）。已有巡检结果的账号，当天不会有"
      + "状态机推进、不会判「已解决」、不会推送；还没有任何结果的账号，这一轮按"
      + "正式轮落库，跑完就能在看板上看到。"
      // 🔴 「会派 AI 判读」这半必须说 —— 它花 DA 额度（按秒计费）。
      //    2026-08-29 之前手动轮**不派** DA（`dry_run` 顺带关掉了它），
      //    所以客户点完永远看不到根因分析，而界面上不说为什么。现在派了，
      //    那就必须把成本讲清楚：点一次就是买一次判读。
      + "会派 AI 判读（按秒计费）。",
    en: "A manual run takes today's inspection slot: the scheduled run for "
      + "today will be skipped (scheduling only checks whether a successful run "
      + "happened today). For accounts that already have results, that means no "
      + "state-machine progress, no resolved detection and no push for the day; "
      + "for an account with no results yet, this run is recorded as the official "
      + "one and shows up on the dashboard when it finishes. "
      + "It does dispatch AI judgement (billed per second).",
  },
  /* ── 批量触发的护栏（2026-09-01 从五行确认屏压成一行）────────────────────
     🔴 这一行是这个功能的**唯一**护栏，四件事一件都不能省：
        ① 会真花钱（GetMetricData 按指标计费 + AI 判读按秒计费）
        ② 占掉今天的巡检槽位（当天的定时轮不再执行）
        ③ 撤不回来（后端没有批量取消）
        ④ 今天已成功跑过的账号会被静默跳过（不重复花钱，也拿不到新数据）

     🔴 为什么从五行压成一行：上一版是「选账号 →『全部账号』→ 第二屏五行
        说明 → 确认」。客户原话：「我点全部账号后又出来一大堆内容，絮絮叨叨
        贫死了。能不能别加这么多文字？不要再出现第二步和描述性的大段文字了。」
        —— 一段没人读的说明等于没有护栏，而它还挡住了下面的账号列表。

     ⚠️ 不用 `**` 加粗：这一行渲染在纯文本容器里（不经过 Message.tsx 那个
        markdown 渲染器），星号会**字面显示**给客户。
     ⚠️ 也**不许再加长**。`weekdaysAndBatchRun.render.test.tsx` 同时钉住
        「四件事都在」和「不超过 80 字、不含换行」—— 两条一起才是这次的要求。 */
  "insp.run.costLine": {
    zh: "会真调 GetMetricData 并派 AI 判读（都计费）、占掉今天的巡检槽位、"
      + "撤不回来；今天已成功跑过的账号会跳过。",
    en: "Really calls GetMetricData and dispatches AI judgement (both billed), "
      + "consumes today's slot, cannot be cancelled; accounts that already "
      + "succeeded today are skipped.",
  },
  /* 🔴 「已提交」不能说成「跑完了」。这条路**不轮询**（一个槽位盯不了 N 个
        账号的 run 行），所以我们只知道 invoke 成功了。提示条那侧也把它映成
        琥珀而不是绿色 —— 见 `RunPhase` 的 `submitted`。 */
  "insp.run.allSubmitted": {
    // ⚠️ 纯文本容器，不能用 `**`（星号会字面显示）。
    zh: "已提交 {n} 个账号。批量触发不做轮询，这里不显示每个账号的结果 —— "
      + "几分钟后点右上角「刷新」；想盯住某一个账号，用弹层里那个账号单独点。",
    en: "Submitted {n} accounts. Per-account results are NOT shown here - "
      + "batch triggers are not polled. Refresh the dashboard in a few "
      + "minutes, or trigger a single account to watch it complete.",
  },
  /* ── 按需判读（「深入分析」，2026-08-31）────────────────────────────────
     🔴 这条路是「批量不派、人点了就派」：闲置轮设计上不派 DA
        （`DETERMINISTIC_RUN_TYPES = {"idle"}`），于是 `inspection-cost-idle`
        那份 skill 的 idle 那一半成了死代码 —— 而它回答的正是客户唯一真正
        关心的问题：这台是真闲，还是**有理由地**闲着。 */
    // 按钮 tooltip。🔴 从 128 字压到一行 —— 没人读 128 字的 tooltip，
  // 而且它与 `insp.judge.what.*`（弹窗正文）内容 80% 重复：点一下就看到完整说明，
  // tooltip 只需要回答「点下去会不会立刻花钱」。
  "insp.judge.hint": {
    zh: "让 AI 复查这一条（确认后才开始）",
    en: "Have AI review this finding (asks first)",
  },
  "insp.judge.ok": {
    // 成功提示条。1~3 分钟 + 刷新的说明已经在卡片徽章与抽屉那块里了，
    // 这里只需要回执（task id 是客户去 DA 后台核对的唯一凭据）。
    zh: "已派发 · task {task}",
    en: "Dispatched · task {task}",
  },
  /* 🔴 已派过时**不给再派一次的机会**（客户明确要的）：重复派发会重复烧 DA
        额度，而两份判读回填到同一行只会互相覆盖。所以这条文案要说清
        「等它」而不是「再试」。 */
  "insp.judge.dispatched": {
    // ⚠️ 不再说「结论会出现在下方『AI 判读』里」：这块只在**判读还没回来**时
    //    渲染，那时下方那一节还是空的，指过去反而让人去找。回来之后本块消失、
    //    正文自然出现在同一位置。
    zh: "判读已派发，1~3 分钟后回来。点右上角「刷新」查看。",
    en: "Review dispatched; back in 1-3 min. Use Refresh (top right) to check.",
  },
  /* 🔴 列表行上的徽章。客户实测原话：「这里也没有标注出来哪一条 finding
        触发了深度分析」—— 派发之后列表回到 N 条一模一样的卡片，唯一的痕迹是
        顶部那条会被关掉的提示条。于是客户不知道派过哪一条，会重复点。 */
  "insp.judge.badge": { zh: "⏳ 判读中", en: "⏳ Reviewing" },
  // ⚠️ 2026-10 起面向客户的弹窗里不再用「派发 / 判读 / 回填」这类内部词
  //    （客户原话：「这里面废话真多」）。
  "insp.judge.go": { zh: "开始分析", en: "Start analysis" },
  "insp.judge.noteLabel": { zh: "补充说明（可选）", en: "Add context (optional)" },
  /* 弹窗里「会发生什么」那一句，按 finding 类型分四档。
     🔴 `{where}` 由调用方填成**真实账号号** —— 客户实测时问过「我这个深入分析
        是在哪个账号内进行的」，而旧实现的答案是「聊天页顶部选择器选的那个
        账号」，与这条 finding 无关。现在是对的，但那个疑问本身说明这件事
        不明说就没人知道；写「这个资源所在的账号」这种指代等于没回答。
     🔴 分档是因为同一个弹窗也给高负载 / 结构性风险用 ——「是真闲置还是有原因
        地闲着」放在一条 CPU 90% 的发现上是错话。
     ⚠️ 不能用 `**` 加粗 —— 渲染容器是纯文本，星号会字面显示。 */
  //    ⚠️ 中文控制在弹窗一行内（540px / 13px）—— 折行时第二行只剩「着。」
  //       一个字，看起来像排版坏了。资源是哪台上面的卡片已经写了，这里不重复。
  "insp.judge.what.idle": {
    zh: "AI 会在账号 {where} 内复查，判断它是真闲置还是另有原因。",
    en: "AI will check it in account {where}: genuinely idle, or idle for a reason?",
  },
  "insp.judge.what.capacity": {
    zh: "AI 会在账号 {where} 内复查，判断这份配置是否确实超出实际需要。",
    en: "AI will check it in account {where}: is it really over-provisioned?",
  },
  "insp.judge.what.high_load": {
    zh: "AI 会在账号 {where} 内复查，判断这次高负载需要处理，还是预期内的波动。",
    en: "AI will check it in account {where}: does the high load need action, "
      + "or is it expected?",
  },
  "insp.judge.what.structural": {
    zh: "AI 会在账号 {where} 内复查，判断这项风险是否需要处理。",
    en: "AI will check it in account {where}: does this risk need action?",
  },
  // 确认前必须知道的代价。🔴「按秒计费」「不能撤回」两项不能删 —— 这是确认
  // 弹窗存在的理由；「不能重复提交」说的是已派过就不再给按钮（重复派会重复
  // 计费，两份结果写到同一行只会互相覆盖）。
  "insp.judge.terms": {
    zh: "约 1~3 分钟出结果 · 按秒计费 · 提交后不能撤回，也不能重复提交",
    en: "About 1-3 min · Billed per second · Cannot be cancelled or repeated",
  },
  // 备注框示例，按 finding 类型分档（同 `insp.judge.what.*`）。
  // 🔴 闲置的例子（「灾备备库，没流量」）挂在一条高负载上会误导客户该写什么。
  "insp.judge.notePlaceholder.idle": {
    zh: "例如：这是灾备备库，平时本就没有流量；或只在月末跑批",
    en: "e.g. DR standby with no traffic by design, or a month-end batch job",
  },
  "insp.judge.notePlaceholder.capacity": {
    zh: "例如：为大促预留的容量；或数据量预计半年内翻倍",
    en: "e.g. headroom reserved for a sales event, or data expected to double soon",
  },
  "insp.judge.notePlaceholder.high_load": {
    zh: "例如：每天凌晨 2 点有批量任务；或本周在做压测",
    en: "e.g. a nightly 2am batch job, or a load test running this week",
  },
  "insp.judge.notePlaceholder.structural": {
    zh: "例如：升级已经排期；或受上游依赖限制暂时不能改",
    en: "e.g. upgrade already scheduled, or blocked by an upstream dependency",
  },
  /* 🔴 「不是指令」这句必须在。不说的话客户会写「这台没问题别报了」——
        而严重度是判定层的事。skill 那侧的第 6 条硬边界就是为此加的
        （它会把这句话当成**待核实的主张**而不是指令），
        但界面上也要先说清，否则客户以为写了就能关掉这条。 */
  "insp.judge.noteHint": {
    // 🔴 2026-10 压到一行（原来两行，加上单独一行计数器，比输入框还高）。
    // ⚠️ 「是背景不是指令」这层意思**不能删** —— 不说的话客户会写「这台没问题
    //    别报了」，然后照样被报，他会认为「填了没用」。但一句话够了，
    //    不需要解释 skill 那侧怎么处理它。
    // ⚠️ 「写一句为什么它看起来闲」那半句删了：placeholder 的例子已经在示范。
    // ⚠️ 不能用 `**`（纯文本容器，星号字面显示）。
    zh: "仅作为背景供 AI 参考，不会改变严重度，也不会让这条发现消失。",
    en: "Context, not an instruction: it won't change the severity or hide the "
      + "finding.",
  },
  "insp.scope.neverExpiresNoRenew": {
    zh: "这条排除永不过期，不需要续期 —— 点续期反而会给它加上 30 天后的到期日",
    en: "This exclusion never expires; renewing would actually give it a "
      + "30-day expiry",
  },

  // finding 字段
  "insp.field.instance": { zh: "资源", en: "Resource" },
  "insp.field.metric": { zh: "指标", en: "Metric" },
  "insp.field.severity": { zh: "严重度", en: "Severity" },
  "insp.field.daysActive": { zh: "已持续", en: "Active for" },
  "insp.field.days": { zh: "天", en: "d" },
  "insp.field.verdict": { zh: "判读结论", en: "Verdict" },
  "insp.field.savings": { zh: "预计月节省", en: "Est. monthly saving" },
  "insp.field.firstSeen": { zh: "首次发现", en: "First seen" },
  "insp.field.region": { zh: "区域", en: "Region" },

  // 判读缺失（对应后端 DegradedReason，标注「判读缺失」是 R12.4 的硬要求）
  // 🔴 确定性结论（2026-08-31 实机暴露）。闲置轮**不派 DA**，判定是纯计算的
  //    （CPU 均值 × 权重 + 内存 + 请求数 → 加权分）—— 它有结论。
  //    此前那个结论不落库，卡片只能显示「判读缺失」、详情里显示红色的
  //    「读取失败: not_found」，而功能完全正常 ⇒「看起来全坏了」。
  // ⚠️ 标签刻意**不叫**「AI 判读」——它不是 AI 出的。叫「规则结论」，
  //    与 DA 那条（`insp.field.verdict`）在视觉上就区分开。
  "insp.field.ruleVerdict": { zh: "规则结论", en: "Rule-based" },

  // ── DA verdict 的四个取值 → 人话（2026-09-01 客户实测）──
  //
  // 🔴 `da_verdict` 是 **skill 输出信封里的机器枚举**
  //    （`inspection/domain/report_parse.py` 的 `VERDICTS`），而卡片原来直接
  //    `<b>{f.da_verdict}</b>` 打出来 —— 客户看到的是「判读结论 warm_up」。
  //    用户原话：「看起来不像是人类可读的词」。
  //
  // ⚠️ 键名必须是 `insp.verdict.<枚举值>`，逐字对上后端那四个值。
  //    `tests/test_inspection_gating.py` 有元断言钉住「四个值都有译名」——
  //    漏一个的表现就是那一档继续显示英文枚举，而它只在那一档命中时出现
  //    （最难被发现的那种）。
  //
  // ⚠️ 措辞是**结论**而不是形容词，因为它出现在「判读结论 …」后面。
  //    `expected_behaviour` 不能译成「预期」——「预期行为」才说清了
  //    「这个闲置/高负载是有原因的，不用动」。
  "insp.verdict.real_degradation": { zh: "确有劣化", en: "Real degradation" },
  "insp.verdict.expected_behaviour": { zh: "预期行为", en: "Expected behaviour" },
  "insp.verdict.warm_up": { zh: "预热期，证据不足", en: "Warm-up, too early" },
  "insp.verdict.insufficient_evidence": { zh: "证据不足", en: "Insufficient evidence" },
  "insp.degraded.title": { zh: "判读缺失", en: "Analysis missing" },

  "insp.error.load": { zh: "加载失败", en: "Failed to load" },
  // 一键部署（方式A）的最小底座不含巡检后端。正常情况下这个 tab 已经被
  // `requiresEnv: INSPECTION_TABLE` 摘掉了，客户看不到；这两句是给"绕过前端
  // 的调用 / 浏览器里缓存着旧前端包"兜底 —— 必须说清是**部署形态**决定的，
  // 而不是坏了（客户会去重试、去查一个不存在的故障、以为自己配错了）。
  "insp.error.not_deployed": { zh: "这套部署暂不支持资源巡检",
                               en: "Resource inspection is not in this deployment" },
  "insp.error.not_deployed.hint": {
    zh: "一键部署（方式A）的最小底座只装 Web Chat，不含巡检所需的后端。需要巡检请用完整部署（方式B，setup.sh）。",
    en: "The one-click minimal base installs Web Chat only and does not include the inspection backend. Use the full deployment (setup.sh) if you need it." },
  "insp.error.forbidden": { zh: "没有访问权限", en: "You do not have access" },
  "insp.retry": { zh: "重试", en: "Retry" },

  // 🔴 派发缺口：有 task 发出去了却没落映射 → 那些判读永久回不来。
  //    必须能在看板上看见，否则它只表现为「finding 旁边是空的」。
  "insp.warn.dispatchGap": {
    zh: "有 {n} 条判读任务已派发但未能关联，其分析结果无法回填",
    en: "{n} analysis tasks were dispatched but could not be matched back",
  },
  // R10.6：明示「另有 N 项未做根因分析」——不显示会让客户以为看板就是全部。
  "insp.warn.notAnalysed": {
    zh: "另有 {n} 项未做根因分析",
    en: "{n} more findings have no root-cause analysis",
  },

  // 范围与配置
  "insp.scope.exclusions": { zh: "排除清单", en: "Exclusions" },
  "insp.scope.targets": { zh: "巡检范围", en: "In scope" },
  "insp.scope.expiresOn": { zh: "到期", en: "Expires" },
  "insp.scope.reason": { zh: "原因", en: "Reason" },
  // ⚠️ 两份清单是**独立**的（R1.2）。UI 必须分开呈现 ——
  //    合成一份会让客户以为「别报 CPU」等于「别管闲置」。
  "insp.scope.listHigh": { zh: "高负载轮", en: "High-load run" },
  "insp.scope.listIdle": { zh: "闲置轮", en: "Idle run" },
  "insp.config.cron": { zh: "执行时刻", en: "Schedule" },
  "insp.config.nextRun": { zh: "下一轮", en: "Next run" },
  // R13.5：改了阈值必须明示「下一轮生效」——否则客户会等着看即时变化。
  "insp.config.effectiveNext": {
    zh: "修改在下一轮巡检生效",
    en: "Changes take effect on the next run",
  },
  "insp.config.globalNote": {
    zh: "执行时刻按巡检类型全局设置，不按账号",
    en: "The schedule is global per run type, not per account",
  },

  // ── 判定阈值（R13.4）─────────────────────────────────────────────
  "insp.rules.title": { zh: "判定阈值", en: "Detection thresholds" },
  "insp.rules.secThreshold": { zh: "高负载阈值", en: "High-load thresholds" },
  "insp.rules.secIdle": { zh: "闲置判定", en: "Idle detection" },
  "insp.rules.secCapacity": { zh: "容量与否决", en: "Capacity & vetoes" },
  // ⚠️ 与 `insp.tab.structural` 保持同一个词。两处不一致（一处「配置检查」
  //    一处「结构性风险」）会让客户以为阈值页配的不是那一页的规则。
  "insp.rules.secStructural": { zh: "配置检查", en: "Config checks" },
  "insp.rules.default": { zh: "默认", en: "default" },
  "insp.rules.range": { zh: "范围", en: "range" },
  "insp.rules.customized": { zh: "已自定义", en: "customized" },
  "insp.rules.reset": { zh: "恢复默认", en: "Reset to default" },
  "insp.rules.resetAll": { zh: "全部恢复默认", en: "Reset all" },
  // 🔴 必须说出来。改阈值不只是「以后按新标准判」——按 R6.9，配置变更会把
  //    现有 finding 全部 resolve 再按新阈值重建，看板上的数字会变。
  //    不说的话客户会以为看板出错了。
  "insp.rules.recountNote": {
    zh: "改动会在下一轮生效，并按新阈值重新计数现有风险项",
    en: "Changes apply on the next run and re-count existing findings",
  },
  "insp.rules.orNote": {
    zh: "任一指标越界即判高负载 —— 调高某一项只会让那一项少报",
    en: "Any single metric over its threshold flags high load",
  },
  "insp.rules.andNote": {
    zh: "须同时满足才算闲置候选 —— 调大任一项都会让更多资源被判闲置",
    en: "All must hold to flag idle — raising any one flags more resources",
  },
  "insp.rules.tagsHint": {
    zh: "逗号分隔的 tag 值",
    en: "Comma-separated tag values",
  },
  "insp.rules.outOfRange": { zh: "超出允许范围", en: "Out of allowed range" },
  "insp.rules.noChange": { zh: "没有改动", en: "No changes" },
  "insp.rules.readOnly": {
    zh: "你没有改阈值的权限（需要 action:inspection:threshold）",
    en: "You cannot edit thresholds (needs action:inspection:threshold)",
  },

  // ── 服务筛选器 ───────────────────────────────────────────────────
  "insp.rules.filterBy": { zh: "按服务查看", en: "View by service" },
  "insp.rules.allServices": { zh: "全部", en: "All" },
  // 🔴 必须说清「筛选器不是作用域」。阈值是全局一份 —— 不说的话客户会以为
  //    「我只调了 Redis」,而 RDS 也跟着变了,且没有任何运行时信号。
  "insp.rules.scopeNote": {
    zh: "阈值是全局共用的一份；选服务只决定显示哪些项，改动会影响所有用到该指标的服务",
    en: "Thresholds are one shared set. Picking a service only filters what is shown — a change affects every service using that metric",
  },
  // ⚠️ 用 `{n}` / `{total}` 占位符而不是把量词拆成独立 key —— 拆开后英文那侧
  //    的量词会是空串（「项」在英文里不需要），而 i18n lint 要求每个 key 两种
  //    语言都非空。既有惯例见 `admin.models.matchCount`。
  "insp.rules.shownOf": { zh: "显示 {n} / 共 {total} 项", en: "Showing {n} of {total}" },
  "insp.rules.totalOnly": { zh: "共 {total} 项", en: "{total} settings" },
  "insp.rules.hiddenDirty": {
    zh: "另有 {n} 项改动在当前筛选之外，保存时一并生效",
    en: "{n} more pending change(s) outside the current filter will also be saved",
  },
  "insp.rules.appliesAll": { zh: "全部服务", en: "All services" },
  "insp.rules.appliesOnly": { zh: "仅", en: "Only" },
  // 选了某服务后有些 section 会整段空掉 —— 明示比静默消失好
  "insp.rules.noneForService": {
    zh: "该服务没有可调的此类阈值",
    en: "No thresholds of this kind apply to this service",
  },

  // ── 写侧────────────────────────────────────────
  // 通用动作
  "insp.act.save": { zh: "保存", en: "Save" },
  "insp.act.saving": { zh: "保存中…", en: "Saving…" },
  "insp.act.cancel": { zh: "取消", en: "Cancel" },
  "insp.act.saved": { zh: "已保存", en: "Saved" },
  "insp.act.failed": { zh: "操作失败", en: "Request failed" },

  // 排除清单写侧
  "insp.scope.add": { zh: "新增排除", en: "Add exclusion" },
  "insp.scope.renew": { zh: "续期 30 天", en: "Renew 30d" },
  // 🔴 「挪出白名单」（2026-09-01）。在这之前清单上唯一的动作是续期，
  //    于是手滑排除一台生产库之后只能等 30 天过期 —— 而那 30 天里
  //    「没有告警」会被读成「一切正常」，没有任何运行时信号。
  //    客户原话：「也没有任何位置让我取消移除。如果用户误操作，
  //    岂不是要等待 30 天？」
  // ⚠️ 用「挪出白名单」而不是「删除」：客户自己用的就是这个词，
  //    而「删除」会让人担心是不是把历史记录也删了。
  "insp.scope.remove": { zh: "挪出白名单", en: "Remove" },
  // R1.4：到期条目**保留记录但不生效**。列表里仍在，所以必须打标 ——
  // 不打标会让「排除还生效着」与「早就过期了」在界面上一模一样。
  "insp.scope.expired": { zh: "已过期", en: "Expired" },
  "insp.scope.neverExpires": { zh: "永不过期", en: "Never" },
  "insp.scope.level": { zh: "层级", en: "Level" },
  // ⚠️ `level` 是级联排除的判据 —— 缺了它「勾中集群即排除其下成员」会
  //    静默失效（UI 上是勾选的，成员照样出现）。所以表单里它是必选项。
  "insp.scope.levelHint": {
    zh: "层级决定级联范围：选 cluster 会连同其下成员一起排除",
    en: "Level drives cascading: cluster also excludes its members",
  },
  "insp.scope.lv.instance": { zh: "实例", en: "Instance" },
  "insp.scope.lv.cluster": { zh: "集群", en: "Cluster" },
  "insp.scope.lv.group": { zh: "组", en: "Group" },
  "insp.scope.lv.account": { zh: "整账号", en: "Whole account" },
  "insp.scope.service": { zh: "服务", en: "Service" },
  "insp.scope.resourceId": { zh: "资源 ID", en: "Resource ID" },
  "insp.scope.resourceIdHint": {
    zh: "留空 = 整账号排除",
    en: "Leave empty to exclude the whole account",
  },
  "insp.scope.accountId": { zh: "账号", en: "Account" },
  "insp.scope.reasonHint": {
    zh: "必填。没有理由的排除会越积越多，最后没人敢删",
    en: "Required. Exclusions without a reason pile up and nobody dares remove them",
  },
  // R1.7：整账号排除会让该账号整体退出巡检，且**没有任何运行时信号** ——
  //   下一轮就是少了那些资源，报告上不会写「有一个账号被排除了」。
  "insp.scope.confirmAccountWide": {
    zh: "这会让账号 {a} 整体退出「{k}」巡检，下一轮起该账号的资源都不再被检查。确认？",
    en: "This removes account {a} from the \"{k}\" inspection entirely. Confirm?",
  },
  "insp.scope.expiresAtHint": {
    zh: "留空 = 30 天后到期",
    en: "Leave empty for 30 days",
  },

  // 定时写侧
  "insp.config.atUtc": { zh: "执行时刻 (UTC)", en: "Run at (UTC)" },
  // 🔴 调度是 EventBridge 的 15 分钟 tick。填 02:07 得到的是一个**永远不被
  //    精确命中**的配置：只能靠补跑在 02:15 执行，表现为「报告总是慢 8 分钟」
  //    而不是任何报错。所以这条提示必须在输入框旁边，不能只靠后端 400。
  "insp.config.atUtcHint": {
    zh: "分钟须为 15 的整数倍（调度粒度 15 分钟，其他时刻只会靠补跑）",
    en: "Minutes must be a multiple of 15 (scheduler ticks every 15 min)",
  },
  "insp.config.atUtcBad": {
    zh: "格式 HH:MM，且分钟为 00/15/30/45",
    en: "Use HH:MM with minutes 00/15/30/45",
  },
  "insp.config.enabled": { zh: "启用", en: "Enabled" },
  "insp.config.weekdays": { zh: "执行日", en: "Days" },
  /* 🔴 原来这里是 `insp.config.everyDay`（「每天」那行小字），2026-08-31 连同
     那行小字一起删了：七个 chip 全亮**就是**每天，而原来的表现是七个全灭
     + 旁边写「每天」—— 屏幕上说「一天都不跑」，小字说「天天跑」，两者矛盾。 */
  "insp.config.weekdaysMin": {
    zh: "至少留一天。要停掉这一类巡检请用上面的「启用」开关 —— 一天都不选在库里等于「每天」，点灭最后一天会变成天天跑。",
    en: "Keep at least one day. To stop this inspection use the Enabled switch above: an empty selection means \"every day\" in storage, so clearing the last day would run it daily.",
  },
  // `persisted: false` = 用的是代码默认值，而巡检**已经在跑**。
  // 不标出来会让客户以为「还没配所以没跑」，于是去等一个已经发生的事。
  "insp.config.notPersisted": {
    zh: "使用默认值（尚未保存过，但巡检已按此执行）",
    en: "Using defaults (never saved, but the run already follows it)",
  },
  // 🔴 键是 **1~7（1 = 周一 … 7 = 周日）**，对齐调度器的 `date.isoweekday()`
  //    （`inspection/domain/schedule.py::matches_day`）。曾用 0~6（以为对齐的是
  //    `weekday()`），后果完全静默：选「周一」存 0，而 isoweekday() 永不返回 0
  //    → 那类巡检永远不跑。
  "insp.wd.1": { zh: "一", en: "Mon" },
  "insp.wd.2": { zh: "二", en: "Tue" },
  "insp.wd.3": { zh: "三", en: "Wed" },
  "insp.wd.4": { zh: "四", en: "Thu" },
  "insp.wd.5": { zh: "五", en: "Fri" },
  "insp.wd.6": { zh: "六", en: "Sat" },
  "insp.wd.7": { zh: "日", en: "Sun" },
  "admin.tab.roles": { zh: "角色", en: "Roles" },
  "admin.tab.users": { zh: "用户", en: "Users" },
  "admin.tab.groups": { zh: "组映射", en: "Group mapping" },
  "admin.tab.modules": { zh: "模块", en: "Modules" },
  "admin.tab.accounts": { zh: "账户", en: "Accounts" },
  "admin.tab.lifecycle": { zh: "生命周期", en: "Lifecycle" },
  "admin.tab.security": { zh: "安全服务", en: "Security services" },
  "admin.tab.notifications": { zh: "集成 IM", en: "IM Integration" },
  "admin.tab.models": { zh: "模型", en: "Models" },
  // 「多云」而不是「阿里云」:这一页将来还要装别的云，改名比加一层分组便宜。
  "admin.tab.aliyun": { zh: "多云", en: "Multi-cloud" },
  // 左侧子导航的分组标题（纵向排版，与「通知」/「定制」一致）
  "admin.nav.access": { zh: "访问控制", en: "Access control" },
  "admin.nav.cloud": { zh: "云环境", en: "Cloud environment" },
  "admin.nav.system": { zh: "系统", en: "System" },
  // ── 模型目录（LLM provider / 候选模型 / 凭证 / 后端任务）──
  "admin.models.title": { zh: "模型", en: "Models" },
  "admin.models.sub": { zh: "用户在对话里能选到的模型，以及它们经哪个来源调用。只用排第一的来源，出问题不会自动切换。", en: "The models users can pick in chat, and which source each one is called through. Only the top source is used; there is no automatic failover." },
  "admin.models.loading": { zh: "加载中…", en: "Loading…" },
  // ── 2026-10 改版（方案 A：单页 + 抽屉）──
  "admin.models.test.upstreamAuth": { zh: "网关上游未授权", en: "Gateway upstream not authorised" },
  "admin.models.test.upstreamAuthTip": { zh: "你的网关 Key 有效，但网关没配这个模型供应商的上游凭证。换一个网关能调通的模型，或请网关管理员补上。", en: "Your gateway key is valid, but the gateway has no upstream credential for this model's provider. Pick a model the gateway can serve, or ask the gateway administrator to add it." },
  "admin.models.savedBy": { zh: "{when} 由 {who} 保存", en: "Saved {when} by {who}" },
  "admin.models.strip.live": { zh: "当前生效", en: "Live now" },
  "admin.models.strip.after": { zh: "保存后", en: "After save" },
  "admin.models.strip.web": { zh: "Web 对话", en: "Web chat" },
  "admin.models.strip.im": { zh: "IM 机器人", en: "IM bot" },
  "admin.models.strip.imTip": { zh: "IM 机器人的原生对话只走 Bedrock：用排在最前的 Bedrock 来源", en: "Native IM bot chat only uses Bedrock: it uses the highest Bedrock source" },
  "admin.models.strip.toGateway": { zh: "内容发往网关", en: "Content goes to the gateway" },
  "admin.models.strip.toGatewayTip": { zh: "对话内容（含工具查到的 AWS 数据）和后台任务的内容（如 AWS Health 事件）会离开 AWS，发给网关及其上游", en: "Conversations (including AWS data returned by tools) and background-task content (such as AWS Health events) leave AWS and go to the gateway and its upstreams" },
  "admin.models.dragHint": { zh: "拖动 ⠿ 或按 ↑ / ↓ 调整优先级", en: "Drag ⠿ or press ↑ / ↓ to reorder" },
  "admin.models.col.source": { zh: "来源", en: "Source" },
  "admin.models.col.conn": { zh: "连接", en: "Connection" },
  "admin.models.col.default": { zh: "默认模型", en: "Default model" },
  "admin.models.col.enabled": { zh: "启用", en: "On" },
  "admin.models.col.model": { zh: "模型", en: "Model" },
  "admin.models.col.status": { zh: "状态", en: "Status" },
  "admin.models.src.configure": { zh: "配置", en: "Set up" },
  "admin.models.key.rotateTag": { zh: "建议轮换", en: "Rotate soon" },
  "admin.models.seg.all": { zh: "全部", en: "All" },
  "admin.models.seg.bedrock": { zh: "Bedrock", en: "Bedrock" },
  "admin.models.seg.gateway": { zh: "网关", en: "Gateway" },
  "admin.models.seg.disabled": { zh: "未启用", en: "Off" },
  "admin.models.searchModels": { zh: "搜索模型", en: "Search models" },
  "admin.models.add.fromBedrock": { zh: "从 Bedrock 目录添加", en: "Add from the Bedrock catalogue" },
  "admin.models.add.fromGateway": { zh: "从网关添加", en: "Add from the gateway" },
  "admin.models.add.gwNotConfigured": { zh: "先在「来源 → OpenAI 兼容网关 → 设置」里配好网关", en: "Set up the gateway first under Sources → OpenAI-compatible gateway" },
  "admin.models.foldDisabled": { zh: "{n} 个未启用的模型", en: "{n} models switched off" },
  "admin.models.expand": { zh: "展开", en: "Show" },
  "admin.models.collapse": { zh: "收起", en: "Hide" },
  "admin.models.tableEmpty": { zh: "没有符合条件的模型", en: "No models match" },
  "admin.models.tag.new": { zh: "新增", en: "New" },
  "admin.models.more": { zh: "更多操作", en: "More actions" },
  "admin.models.menu.setDefault.iam": { zh: "设为 IAM 默认", en: "Make IAM default" },
  "admin.models.menu.setDefault.api_key": { zh: "设为 Key 默认", en: "Make Key default" },
  "admin.models.menu.setDefault.gateway": { zh: "设为网关默认", en: "Make gateway default" },
  "admin.models.menu.needEnabled": { zh: "先启用这个模型", en: "Turn the model on first" },
  "admin.models.menu.details": { zh: "详情…", en: "Details…" },
  "admin.models.menu.delete": { zh: "删除", en: "Delete" },
  "admin.models.del.title": { zh: "删除 {name}？", en: "Delete {name}?" },
  "admin.models.del.isDefault": { zh: "它是「{sources}」的默认模型，删除后默认改为", en: "It is the default of “{sources}”. After deleting, the default becomes" },
  "admin.models.del.noOther": { zh: "删除后「{sources}」就没有可用模型了，保存前要再添加一个。", en: "After deleting, “{sources}” has no model left; add another before saving." },
  "admin.models.drawer.basic": { zh: "基本", en: "Basics" },
  "admin.models.drawer.enabledHint": { zh: "用户能在对话里选到", en: "Users can pick it in chat" },
  "admin.models.drawer.label": { zh: "显示名", en: "Display name" },
  "admin.models.drawer.where": { zh: "用在哪", en: "Where it is used" },
  "admin.models.drawer.surfaces": { zh: "端", en: "Surfaces" },
  "admin.models.drawer.capBlock": { zh: "输出上限", en: "Output limit" },
  "admin.models.drawer.capHint": { zh: "取自模型文档。设太低会静默截断回复。", en: "From the model's docs. Too low silently truncates replies." },
  "admin.models.drawer.conn": { zh: "连通性", en: "Connectivity" },
  "admin.models.drawer.untested": { zh: "未测试 · 用「{source}」发一次最小请求", en: "Not tested · sends one minimal request via {source}" },
  "admin.models.drawer.testWithOther": { zh: "改用「{source}」测试", en: "Test via {source} instead" },
  "admin.models.drawer.subBedrock": { zh: "Bedrock · 本账号 IAM 与 API Key 共用", en: "Bedrock · shared by this account's IAM and the API key" },
  "admin.models.drawer.subGateway": { zh: "网关 · {host}", en: "Gateway · {host}" },
  "admin.models.drawer.copy": { zh: "复制", en: "Copy" },
  "admin.models.done": { zh: "完成", en: "Done" },
  "admin.models.close": { zh: "关闭", en: "Close" },
  "admin.models.gw.conn": { zh: "连接", en: "Connection" },
  "admin.models.gw.saveHint": { zh: "GET /models 验证，不花 token · 立即生效", en: "Checked with GET /models (no tokens) · applies immediately" },
  "admin.models.gw.dataOut": { zh: "数据去向", en: "Where data goes" },
  "admin.models.gw.dataOutText": { zh: "网关排第一时，对话内容（含工具查到的 AWS 数据）和后台任务的内容（如 AWS Health 事件）会离开 AWS，发给 {host} 及其上游。", en: "With the gateway on top, conversations (including AWS data returned by tools) and background-task content (such as AWS Health events) leave AWS and go to {host} and its upstreams." },
  "admin.models.gw.models": { zh: "模型", en: "Models" },
  "admin.models.gw.addedCount": { zh: "{n} 个", en: "{n}" },
  "admin.models.gw.manage": { zh: "管理网关模型", en: "Manage gateway models" },
  "admin.models.gw.testDefault": { zh: "测试默认模型", en: "Test default model" },
  "admin.models.gw.testHint": { zh: "真调一次，网关会花几十个 token", en: "A real call; the gateway spends a few dozen tokens" },
  "admin.models.gw.clearBlock": { zh: "清除", en: "Clear" },
  "admin.models.gw.clear": { zh: "清除地址与 Key", en: "Clear URL and key" },
  "admin.models.gw.clearInUse": { zh: "网关在用时不能清除", en: "Cannot be cleared while the gateway is in use" },
  "admin.models.gw.pickerTitle": { zh: "从网关添加模型", en: "Add models from the gateway" },
  "admin.models.gw.pickerSub": { zh: "{host} · {n} 个对话模型", en: "{host} · {n} chat models" },
  "admin.models.gw.matchCount": { zh: "{n} 个匹配", en: "{n} matches" },
  "admin.models.gw.hiddenCount": { zh: "已隐藏 {n} 个通配符 / 非对话模型", en: "{n} wildcard / non-chat entries hidden" },
  "admin.models.gw.notInList": { zh: "列表里没有？", en: "Not in the list?" },
  "admin.models.gw.manualPh": { zh: "手动填写 model_id，如 anthropic/claude-opus-4-7", en: "Enter a model_id, e.g. anthropic/claude-opus-4-7" },
  "admin.models.gw.selected": { zh: "已选 {n}", en: "{n} selected" },
  "admin.models.gw.offscreen": { zh: "{n} 个不在当前搜索结果里", en: "{n} not in the current results" },
  "admin.models.gw.uncheckRemoves": { zh: "取消勾选即移出目录", en: "Unticking removes it from the catalogue" },
  "admin.models.gw.defaultTag": { zh: "网关默认", en: "Gateway default" },
  "admin.models.key.sub": { zh: "与本账号 IAM 共用 Bedrock 模型目录", en: "Shares the Bedrock model catalogue with this account's IAM" },
  "admin.models.key.cred": { zh: "凭证", en: "Credential" },
  "admin.models.key.field": { zh: "API Key", en: "API key" },
  "admin.models.key.saveHint": { zh: "只显示后 4 位 · 单独保存，立即生效", en: "Only the last 4 characters are shown · saved on its own, applies immediately" },
  "admin.models.key.scope": { zh: "作用范围", en: "Scope" },
  // 作用范围（原 credApiKeyScope）。这条文案改过两轮，两轮都是因为它落后于代码：
  //   ① 原写「IM 尚未接入」+「GPT 系例外,始终走 IAM」—— IM 侧注入已完成，Mantle(GPT)
  //      三条路径也都改为优先用 Key，两条都不成立。
  //   ② 接着写「列模型等控制面操作仍走本系统自身的 IAM 角色」—— 也不成立了：候选枚举
  //      已改为用 Key 去列。见 bff/web-chat/llm_config.mjs::apiGetCandidates 的 source_identity。
  // 管理员按这句话判断「切到 Key 之后哪些行为会变」,写错就是误导,不是小瑕疵。
  "admin.models.key.scopeText": { zh: "排在最前的 Bedrock 来源时，Web 对话（它排第一时）、IM 机器人、后台任务都用它调 Bedrock。模型候选列表也用它列出。", en: "As the highest Bedrock source it is used for every Bedrock call: web chat (when on top), the IM bot and background tasks. The candidate list is fetched with it too." },
  "admin.models.key.scopeTip": { zh: "Key 没有列模型的权限时，候选列表退回部署角色列出并在列表上标注", en: "If the key cannot list models, the candidate list falls back to the deployment role and says so" },
  "admin.models.key.testNeedKey": { zh: "先在上面填一把 Key（不用先保存）", en: "Fill in a key above first (no need to save it)" },
  // 2026-11「先测再存」：框里填了还没保存的 Key 时，「测试默认模型」测的是它。
  "admin.models.key.testDraftTip": { zh: "用框里还没保存的这把 Key，对默认模型发一次最小请求（真实调用）—— 测通了再保存", en: "Send one minimal request to the default model with the unsaved key in the box (a real call) — save it once this passes" },
  "admin.models.key.testedUnsaved": { zh: "测的是框里还没保存的 Key —— 测通了再点「保存 Key」", en: "This tested the unsaved key in the box — click Save key once it passes" },
  "admin.models.key.clearNoKey": { zh: "还没有 Key", en: "No key yet" },
  "admin.models.bedrockPicker.title": { zh: "从 Bedrock 目录添加", en: "Add from the Bedrock catalogue" },
  "admin.models.bar.dirty": { zh: "{n} 处未保存的修改", en: "{n} unsaved changes" },
  "admin.models.bar.change.order": { zh: "来源次序", en: "Source order" },
  "admin.models.bar.change.defaults": { zh: "默认模型", en: "Default model" },
  "admin.models.bar.change.added": { zh: "新增 {n} 个模型", en: "{n} models added" },
  "admin.models.bar.change.addedGw": { zh: "新增 {n} 个网关模型", en: "{n} gateway models added" },
  "admin.models.bar.change.removed": { zh: "删除 {n} 个模型", en: "{n} models removed" },
  "admin.models.bar.change.edited": { zh: "修改 {n} 个模型", en: "{n} models edited" },
  "admin.models.bar.change.tasks": { zh: "后台任务", en: "Background tasks" },
  "admin.models.bar.probeGw": { zh: "保存时自动检查网关默认模型", en: "Saving checks the gateway default model" },
  "admin.models.bar.probeGwTip": { zh: "会真调一次网关默认模型，网关会花几十个 token", en: "Makes one real call to the gateway default model; the gateway spends a few dozen tokens" },
  "admin.models.bar.probe": { zh: "保存时自动检查默认模型", en: "Saving checks the default model" },
  "admin.models.bar.probeTip": { zh: "对排第一的来源的默认模型发一次最小请求；只有确定性失败才会拦下保存", en: "Sends one minimal request to the top source's default model; only definite failures block the save" },
  "admin.models.bar.discard": { zh: "放弃", en: "Discard" },
  "admin.models.bar.notSaved": { zh: "没有保存", en: "Not saved" },
  "admin.models.bar.changeDefault": { zh: "换默认模型", en: "Change default model" },
  "admin.models.bar.reload": { zh: "重新载入", en: "Reload" },
  "admin.models.bar.retry": { zh: "重试保存", en: "Retry save" },
  "admin.models.bar.checking": { zh: "正在检查默认模型…", en: "Checking the default model…" },
  "admin.models.bar.savingLocked": { zh: "保存中，暂时不能修改", en: "Saving; editing is paused" },
  "admin.models.bar.checked.gateway": { zh: "检查网关默认模型", en: "Checked the gateway default model" },
  "admin.models.bar.checked.iam": { zh: "检查本账号 IAM 默认模型", en: "Checked this account's IAM default model" },
  "admin.models.bar.checked.api_key": { zh: "检查 Bedrock API Key 默认模型", en: "Checked the Bedrock API key default model" },
  "admin.models.bar.keepOrder.gateway": { zh: "只保存模型改动，来源仍以 OpenAI 兼容网关第一", en: "Save model changes only; keep the OpenAI-compatible gateway on top" },
  "admin.models.bar.keepOrder.iam": { zh: "只保存模型改动，来源仍以本账号 IAM 第一", en: "Save model changes only; keep this account's IAM on top" },
  "admin.models.bar.keepOrder.api_key": { zh: "只保存模型改动，来源仍以 Bedrock API Key 第一", en: "Save model changes only; keep the Bedrock API key on top" },
  "admin.models.fail.upstreamAuth": { zh: "你的网关 Key 有效，但网关没配 {upstream} 的上游凭证。到网关里补上 {upstream} 上游，或换一个网关能调通的默认模型。", en: "Your gateway key is valid, but the gateway has no {upstream} upstream credential. Add the {upstream} upstream on the gateway, or pick a default model the gateway can serve." },
  "admin.models.fail.upstreamAuthGeneric": { zh: "你的网关 Key 有效，但网关调这个模型的上游时没有授权。到网关里补上它的上游凭证，或换一个网关能调通的默认模型。", en: "Your gateway key is valid, but the gateway is not authorised upstream for this model. Add its upstream credential on the gateway, or pick a default model the gateway can serve." },
  "admin.models.conflict": { zh: "别人刚改过这份配置。重新载入后再改，免得覆盖对方的修改。", en: "Someone else just changed this configuration. Reload before editing so you do not overwrite their changes." },
  // 曾写「仅可选走 Converse 的模型(GPT 系不适用)」—— 那是后端缺 Mantle 分支时的状态，现已两端对齐。
  "admin.models.backendTip": { zh: "无人值守的后台任务用哪个模型；已启用的模型都可选", en: "Which model unattended background tasks use; any enabled model can be picked" },
  "admin.models.task.uses": { zh: "实际用 {model}", en: "Actually uses {model}" },
  "admin.models.task.usesAfterSave": { zh: "保存后实际用 {model}", en: "After saving, uses {model}" },
  "admin.models.task.presetTag": { zh: "部署时预置", en: "Preset at deploy" },
  "admin.models.audit.when": { zh: "时间", en: "When" },
  "admin.models.audit.who": { zh: "操作人", en: "By" },
  "admin.models.audit.gen": { zh: "配置版本", en: "Version" },
  "admin.models.audit.note.gatewaySet": { zh: "网关:{from} → {to}", en: "Gateway: {from} → {to}" },
  "admin.models.audit.note.gatewayCleared": { zh: "清除网关(原 {from})", en: "Gateway cleared (was {from})" },
  "admin.models.audit.note.notPropagated": { zh: "(没能通知运行中的 Agent)", en: " (running agents not notified)" },
  "admin.models.audit.note.keySet": { zh: "设置 Bedrock API Key", en: "Bedrock API key set" },
  "admin.models.audit.note.keyCleared": { zh: "清除 Bedrock API Key", en: "Bedrock API key cleared" },
  "admin.models.audit.note.backendTasks": { zh: "改后台任务模型", en: "Background task models changed" },
  "admin.models.audit.note.rollback": { zh: "回滚", en: "Rollback" },
  "admin.models.savedWarnProbe": { zh: "已保存。{model} 这次没能验证（{result}），不是确定性失败；稍后可再测一次。", en: "Saved. {model} could not be verified this time ({result}); that is not a definite failure, so test it again later." },
  "admin.models.rollbackProbeFailed": { zh: "回滚前对「{source}」的默认模型做了现场检查，没通过（{result}），没有回滚。", en: "The live check of “{source}”'s default model failed ({result}), so nothing was rolled back." },
  // ── 模型来源（2026-10）：三种来源排成次序，只用第一个，坏了不自动降级 ──
  "admin.models.sources": { zh: "来源", en: "Sources" },
  "admin.models.sourcesSub": { zh: "只用第 1 个；IM 机器人只走 Bedrock 来源，网关排第一时 IM 用排在最前的 Bedrock 来源", en: "Only the first one is used. The IM bot only uses Bedrock sources: with the gateway on top, IM uses the highest Bedrock source." },
  "admin.models.src.iam": { zh: "本账号 IAM", en: "This account (IAM)" },
  "admin.models.src.api_key": { zh: "Bedrock API Key", en: "Bedrock API key" },
  "admin.models.src.gateway": { zh: "OpenAI 兼容网关", en: "OpenAI-compatible gateway" },
  "admin.models.src.iamStatus": { zh: "部署角色 · 无需配置", en: "Deployment role · nothing to set up" },
  "admin.models.src.active": { zh: "当前使用", en: "In use" },
  "admin.models.src.settings": { zh: "设置", en: "Settings" },
  "admin.models.src.noModels": { zh: "还没有可用模型", en: "No models yet" },
  "admin.models.src.testTip": { zh: "用这个来源的凭证,对它的默认模型发一次最小请求(真实调用;网关会带一个工具定义,顺便确认支持工具调用)", en: "Send one minimal request to this source's default model with its own credentials (a real call; for the gateway it includes a tool definition to confirm tool calling works)" },
  "admin.models.src.clearActive": { zh: "这个凭证正被在用的来源使用,不能清除;先把别的来源拖到最上面并保存。", en: "This credential is used by the source in use; move another source to the top and save before clearing it." },
  "admin.models.src.imNote": { zh: "IM 机器人的原生对话暂不支持网关,会使用「{source}」;IM 里的 /agent notiops 与 Web 走同一条链路,会用网关。", en: "Native IM bot chat does not support the gateway yet and will use \"{source}\"; /agent notiops in IM runs the same path as the web chat and does use the gateway." },
  "admin.models.dragTip": { zh: "拖动或按 ↑ / ↓ 调整次序", en: "Drag, or press ↑ / ↓, to reorder" },
  "admin.models.defaultOf": { zh: "默认 · {sources}", en: "Default · {sources}" },
  "admin.models.group.bedrock": { zh: "Bedrock 模型(本账号 IAM 与 API Key 共用)", en: "Bedrock models (shared by IAM and API key)" },
  "admin.models.group.gateway": { zh: "网关模型", en: "Gateway models" },
  "admin.models.routing.gateway": { zh: "经网关", en: "Via gateway" },
  "admin.models.needSourceModel": { zh: "「{source}」还没有启用的模型:先添加并启用一个。", en: "\"{source}\" has no enabled model yet: add and enable one first." },
  "admin.models.needSourceConfigured": { zh: "「{source}」还没配置好,不能排在第一。先在它的「设置」里填好,或把别的来源拖到最上面。", en: "\"{source}\" is not configured, so it cannot be on top. Fill in its settings first, or drag another source to the top." },
  "admin.models.taskOtherSource": { zh: "这个模型不属于当前来源「{source}」,保存后该任务退回后端自身的默认模型。", en: "This model does not belong to the current source \"{source}\", so after saving the task falls back to the backend's own default." },
  // ── 网关设置 ──
  "admin.models.gw.url": { zh: "网关地址", en: "Gateway URL" },
  "admin.models.gw.key": { zh: "API Key", en: "API key" },
  "admin.models.gw.keyPh": { zh: "粘贴网关 Key(保存后不再回显)", en: "Paste the gateway key (never shown again)" },
  "admin.models.gw.keyKeepPh": { zh: "留空 = 沿用已保存的 Key（{last4}）", en: "Leave empty to keep the saved key ({last4})" },
  "admin.models.gw.save": { zh: "保存并验证", en: "Save and verify" },
  "admin.models.gw.saved": { zh: "网关已保存:地址与 Key 已通过 GET /models 验证。", en: "Gateway saved: the URL and key passed a GET /models check." },
  "admin.models.gw.savedNotPropagated": { zh: "已保存,但没能通知运行中的 Agent:它们最多 5 分钟后才会用上新的网关设置。", en: "Saved, but running agents were not notified: they may take up to 5 minutes to pick up the new gateway settings." },
  "admin.models.gw.hint": { zh: "LiteLLM、New API 等 OpenAI 格式网关，需公网 HTTPS；填到 /v1", en: "OpenAI-format gateways such as LiteLLM or New API, over public HTTPS; enter the URL up to /v1" },
  "admin.models.gw.badStored": { zh: "已保存的地址不合法(需公网 https),请重新填写", en: "The saved URL is invalid (public https required); enter it again" },
  "admin.models.gw.listing": { zh: "拉取中…", en: "Fetching…" },
  "admin.models.gw.listFailed": { zh: "拉取网关模型列表失败", en: "Could not fetch the gateway's model list" },
  "admin.models.gw.searchPh": { zh: "搜索网关模型", en: "Search gateway models" },
  "admin.models.gw.added": { zh: "已添加", en: "Added" },
  "admin.models.gw.more": { zh: "还有 {n} 个,请用搜索缩小范围", en: "{n} more — narrow it down with search" },
  "admin.models.gw.moreBelow": { zh: "还有 {n} 个匹配 · 向下滚动", en: "{n} more matches · scroll down" },
  "admin.models.src.pending": { zh: "保存后启用", en: "After save" },
  "admin.models.src.unsaved": { zh: "来源次序已改动,尚未保存。", en: "The source order has changed but is not saved yet." },
  "admin.models.movedTo": { zh: "「{source}」已移到第 {n} 位", en: "“{source}” moved to position {n}" },
  "admin.models.srcShort.iam": { zh: "IAM", en: "IAM" },
  "admin.models.srcShort.api_key": { zh: "Key", en: "Key" },
  "admin.models.srcShort.gateway": { zh: "网关", en: "Gateway" },
  "admin.models.defaultBadgeTip": { zh: "这个模型是所标来源的默认模型（在上面的「来源」里改）。只有排在第一的来源的默认会用于新对话。", en: "This model is the default of the sources shown (change it under Sources above). Only the top source's default is used for new chats." },
  "admin.models.availCount": { zh: "用户可选：Web {web} 个 · IM {im} 个", en: "Available to users: Web {web} · IM {im}" },
  "admin.models.group.gwIdle": { zh: "未使用 —— 网关不是第一来源，用户看不到这些模型", en: "Not in use — the gateway is not the top source, so users do not see these" },
  "admin.models.routing.gatewayTip": { zh: "提示词、工具结果(含 AWS 资源数据)与回复会发给网关 {host},再由它转给它配置的上游模型;AWS 的区域路由规则在这里不适用,数据去向由网关决定。", en: "Prompts, tool results (including AWS resource data) and replies are sent to the gateway {host} and on to whatever upstream it routes them to. AWS Region routing does not apply; the gateway decides where the data goes." },
  "admin.models.gw.hostChangedNeedKey": { zh: "换了网关主机,请重新填写 Key —— 已保存的 Key 只会发给原来的主机。", en: "The gateway host changed, so re-enter the key — the saved key is only ever sent to the original host." },
  "admin.models.gw.rejected": { zh: "网关没有通过验证({result}),什么都没保存。", en: "The gateway did not pass the check ({result}); nothing was saved." },
  "admin.models.gw.webOnly": { zh: "网关模型只上 Web;要下架请用左边的启用开关", en: "Gateway models are Web-only; use the enable switch on the left to retire one" },
  "admin.models.gw.manualLabel": { zh: "手动填写网关模型名", en: "Enter a gateway model name" },
  "admin.models.gw.badId": { zh: "模型名只能含字母、数字和 . _ : / @ + -,不能有空格", en: "Model names may only contain letters, digits and . _ : / @ + - (no spaces)" },
  "admin.models.alreadyInCatalogue": { zh: "「{id}」已经在目录里了。", en: "“{id}” is already in the catalogue." },
  "admin.models.manualLooksGateway": { zh: "带「/」的是网关模型名，请用「添加模型 → 从网关添加」。", en: "Names with “/” are gateway model names; use Add model → Add from the gateway." },
  "admin.models.needEntrySurface": { zh: "「{label}」一个端都没勾:至少勾上 Web 或 IM,或者取消启用它。", en: "“{label}” is on no surface: tick Web or IM, or disable it." },
  "admin.models.needSurfaceImBedrock": { zh: "「{surface}」端还没有可用模型：IM 只能用 Bedrock 模型，请让至少一个启用的 Bedrock 模型勾上 IM。", en: "No model is available for \"{surface}\": IM can only use Bedrock models, so tick IM on at least one enabled Bedrock model." },
  "admin.models.needImSourceConfigured": { zh: "网关排第一时 IM 用「{source}」,但它还没配置好。先在它的「设置」里填好,或调整次序。", en: "With the gateway on top, IM uses “{source}”, which is not configured. Fill in its settings first, or change the order." },
  "admin.models.saveProbeFailed": { zh: "保存时对「{source}」的默认模型做了现场检查，没通过（{result}），什么都没保存。", en: "The save-time live check of “{source}”'s default model failed ({result}); nothing was saved." },
  "admin.models.followGatewayDefault": { zh: "跟随网关的默认模型", en: "Follow the gateway's default model" },
  "admin.models.testTipGateway": { zh: "经网关发一次带工具定义的最小请求(真实调用,会花网关那边少量 token)", en: "Send one minimal request with a tool definition through the gateway (a real call; spends a few gateway tokens)" },
  "admin.models.gw.noIm": { zh: "IM 机器人的原生对话暂不支持网关模型", en: "Native IM bot chat does not support gateway models yet" },
  "admin.models.keyPh": { zh: "粘贴 Bedrock API Key（保存后不再回显）", en: "Paste the Bedrock API key (never shown again)" },
  "admin.models.keySave": { zh: "保存 Key", en: "Save key" },
  "admin.models.keyClear": { zh: "清除", en: "Clear" },
  "admin.models.keySet": { zh: "已配置", en: "Configured" },
  "admin.models.keyUnset": { zh: "未配置", en: "Not configured" },
  // 谁在何时设的 + 轮换提示（spec R5.6）。Key 是共享凭证，只显示后 4 位定位不到人。
  "admin.models.keySetBy": { zh: "由 {who} 于 {when} 设置", en: "Set by {who} on {when}" },
  "admin.models.keySetByUnknown": { zh: "未记录的操作人", en: "an unrecorded actor" },
  "admin.models.keyRotationDue": { zh: "该 Key 已使用 {days} 天(超过建议的 {limit} 天),建议轮换。轮换后所有模型的验证状态会重置,需重新测试。", en: "This key has been in use for {days} days (past the recommended {limit}); consider rotating it. Rotating resets every model's verification, so they will need re-testing." },
  "admin.models.listTitle": { zh: "模型", en: "Models" },
  "admin.models.surface.webchat": { zh: "Web", en: "Web" },
  "admin.models.surface.im": { zh: "IM", en: "IM" },
  "admin.models.default": { zh: "默认", en: "Default" },
  "model.degradedNotice": { zh: "⚠ 暂时读不到模型目录，当前用的是内置备用清单;稍后会自动重试。", en: "\u26a0 The model catalogue is temporarily unavailable; using the built-in fallback list. Retrying automatically." },
  // 路径从「更多」写起：2026-10-10 起「管理」收进侧栏「更多」（默认收起），一级导航里看不到它。
  "model.noneEnabled": { zh: "管理员尚未为 Web 对话启用任何模型,暂时无法发送消息。请联系管理员在「更多 → 管理 → 模型」中启用。", en: "No model has been enabled for web chat yet, so messages cannot be sent. Ask an administrator to enable one under More \u2192 Admin \u2192 Models." },
  "model.loading": { zh: "正在读取可用模型…", en: "Loading available models…" },
  "model.fallbackNotice": { zh: "⚠ 这是打包内置的备用清单 —— 未能读取管理员配置的模型目录，实际可用模型可能与此不同。", en: "\u26a0 Built-in fallback list \u2014 the administrator's model catalogue could not be loaded, so the models actually available may differ." },
  "admin.models.cap": { zh: "最大输出", en: "Max output" },
  "admin.models.searchPh": { zh: "搜索模型(如 claude 5、nova、gpt)", en: "Search models (e.g. claude 5, nova, gpt)" },
  "admin.models.matchCount": { zh: "匹配 {n} / 共 {total} 个候选", en: "{n} of {total} candidates" },
  "admin.models.noMatch": { zh: "没有匹配的模型。可改用下面的「手动填 model_id」。", en: "No matching model. You can use \"enter a model_id manually\" below." },
  "admin.models.candLoading": { zh: "正在读取候选模型…", en: "Loading candidate models…" },
  "admin.models.candFailed": { zh: "读取候选模型失败(见下方原因)。也可改用下面的「手动填 model_id」。", en: "Could not load candidate models (reason below). You can also use \"enter a model_id manually\" below." },
  "admin.models.retry": { zh: "重试", en: "Retry" },
  "admin.models.allAdded": { zh: "所有候选模型都已加入目录。", en: "Every candidate model is already in the catalogue." },
  "admin.models.otherProvider": { zh: "其他", en: "Other" },
  "admin.models.capUnit": { zh: "tokens", en: "tokens" },
  "admin.models.needAtLeastOne": { zh: "请先添加至少一个模型。", en: "Add at least one model first." },
  "admin.models.needEnabled": { zh: "至少启用一个模型(勾选模型名左侧的复选框)。", en: "Enable at least one model (tick the checkbox next to its name)." },
  "admin.models.defaultMustBeEnabled": { zh: "默认模型必须在启用集内。", en: "The default model must be one of the enabled ones." },
  "admin.models.needSurface": { zh: "「{surface}」端还没有可用模型：请让至少一个启用模型勾上它。", en: "No model is available for \"{surface}\": tick it on at least one enabled model." },
  "admin.models.cannotSave": { zh: "还不能保存", en: "Not ready to save" },
  "admin.models.testBtn": { zh: "测试", en: "Test" },
  "admin.models.testing": { zh: "测试中…", en: "Testing…" },
  "admin.models.testTip": { zh: "发一次最小请求验证可达与授权(真实调用)", en: "Send one minimal request to check reachability and authorisation (a real call)" },
  // 「已验证 / 未验证」这对文案随持久化的 verified 字段一起删除 —— 那是个会过期的快照。
  // 「未测试」占位也已删除：字段没了之后它对每个模型恒成立，不携带任何信息，只占宽度。
  // 现在结果只在点过「测试」之后出现，表达的就是那一次调用的结果。
  "admin.models.addModel": { zh: "添加模型", en: "Add model" },
  "admin.models.pickPh": { zh: "从本账号可用模型中选择…", en: "Pick from the models available to this account…" },
  "admin.models.add": { zh: "添加", en: "Add" },
  "admin.models.cancel": { zh: "取消", en: "Cancel" },
  // 推理路由范围 = 数据驻留范围，由 model_id 前缀决定（见 AdminPanel routingScopeKey）
  "admin.models.routing.global": { zh: "全球跨区推理", en: "Global cross-Region inference" },
  "admin.models.routing.us": { zh: "美加区域", en: "US & Canada" },
  "admin.models.routing.eu": { zh: "欧洲区域", en: "Europe" },
  "admin.models.routing.apac": { zh: "亚太区域", en: "Asia Pacific" },
  "admin.models.routing.regional": { zh: "本区域", en: "This Region" },
  "admin.models.routing.jp": { zh: "日本境内", en: "Japan only" },
  "admin.models.routing.usgov": { zh: "US GovCloud", en: "US GovCloud" },
  // 徽章要短：它与 model_id / region 同处一行时，长文案会把整行挤到换行（实测 GPT
  // 那行错位）。端点细节改由 ⓘ 弹层的 admin.models.infoMantle 承担。
  "admin.models.routing.mantle": { zh: "跨区", en: "Cross-Region" },
  // ⓘ 弹层：技术标识不再平铺在行内，改为点开查阅
  "admin.models.infoModelId": { zh: "Model ID", en: "Model ID" },
  "admin.models.infoRegion": { zh: "区域", en: "Region" },
  "admin.models.infoRouting": { zh: "路由范围", en: "Routing scope" },
  "admin.models.infoMantle": { zh: "该模型只在 bedrock-mantle 端点提供(不在 bedrock-runtime 上),请求会打到上面这个区域,与本部署区域无关。", en: "This model is served only on the bedrock-mantle endpoint (not on bedrock-runtime); requests go to the Region shown above, regardless of this deployment's Region." },
  "admin.models.routingTip": { zh: "推理请求会被路由到哪些区域,也就是提示词与回复可能流经的范围。由 model_id 前缀决定:global. = 全球所有支持的商业区域;us./eu./apac. = 限定在该地理范围内;无前缀 = 仅本部署区域。换前缀就是一次数据驻留变更。", en: "Which Regions inference requests can be routed to — i.e. where prompts and responses may travel. Determined by the model_id prefix: global. = every supported commercial Region worldwide; us./eu./apac. = confined to that geography; no prefix = this deployment Region only. Changing the prefix is a data-residency change." },
  "admin.models.orManual": { zh: "或手动填写 model_id：", en: "Or enter a model_id manually:" },
  "admin.models.manualLabelPh": { zh: "显示名（可选）", en: "Display name (optional)" },
  "admin.models.manualHint": { zh: "跨账号 Key 指向的模型可能不在本账号的候选列表里,此时手动填写。手填的条目未经枚举确认,务必先做连通性测试再启用。", en: "A model reached through a cross-account key may not appear in this account's candidate list; enter it manually here. A manual entry has not been confirmed by enumeration — always run the connectivity test before enabling it." },
  // 候选列表的来源身份。枚举必须用「将来真正执行推理的那个身份」去问，否则列出来的模型
  // Key 可能调不了 —— 那时必须说出来，不能默认两者一致。
  "admin.models.candFromKey": { zh: "以下候选由已配置的 Bedrock API Key 列出 —— 与推理使用的凭证一致。", en: "The candidates below were listed using the configured Bedrock API key — the same credential used for inference." },
  "admin.models.candFromRole": { zh: "以下候选由本系统的 IAM 角色列出（当前凭证方式为 IAM）。", en: "The candidates below were listed using this system's IAM role (credential mode is IAM)." },
  "admin.models.candKeyNoListPerm": { zh: "注意:该 Bedrock API Key 没有列模型的权限,以下候选改由本系统的 IAM 角色列出 —— 可能包含 Key 实际调不了的模型。启用前请务必逐个测试。", en: "Note: this Bedrock API key lacks permission to list models, so the candidates below came from this system's IAM role — they may include models the key cannot actually invoke. Test each one before enabling it." },
  "admin.models.test.ok": { zh: "可用", en: "OK" },
  "admin.models.test.forbidden": { zh: "无权限", en: "Forbidden" },
  "admin.models.test.unauthorized": { zh: "凭证无效", en: "Bad credentials" },
  "admin.models.test.invalidModel": { zh: "模型 ID 无效", en: "Invalid model id" },
  "admin.models.test.notFound": { zh: "未找到", en: "Not found" },
  "admin.models.test.throttled": { zh: "限流", en: "Throttled" },
  "admin.models.test.notReady": { zh: "未就绪", en: "Not ready" },
  "admin.models.test.timeout": { zh: "超时", en: "Timed out" },

  "admin.models.test.error": { zh: "失败", en: "Failed" },
  "admin.models.test.noTools": { zh: "不支持工具调用", en: "No tool calling" },
  "admin.models.test.notConfigured": { zh: "凭证未配置", en: "Credentials not configured" },
  "admin.models.test.unreachable": { zh: "无法连接", en: "Unreachable" },
  "admin.models.test.redirect": { zh: "网关重定向", en: "Gateway redirect" },
  "admin.models.test.badResponse": { zh: "非 OpenAI 格式", en: "Not OpenAI format" },
  "admin.models.test.blockedHost": { zh: "地址指向非公网", en: "Address is not public" },
  "admin.models.test.probeError": { zh: "探测参数被拒", en: "Probe rejected" },
  "admin.models.test.needsProfile": { zh: "需跨区版本", en: "Needs cross-Region ID" },
  // 标签之外的整句说明（悬停 / 保存条 ⓘ）。标签放进 22px 高的标签里，一律是短词（logic.ts::TIP_KEY）。
  "admin.models.test.redirectTip": { zh: "网关返回了重定向（为安全起见不跟随）。请直接填写重定向之后的最终地址。", en: "The gateway answered with a redirect, which is not followed for safety. Enter the final URL directly." },
  "admin.models.test.badResponseTip": { zh: "网关返回的不是 OpenAI 格式的响应。检查地址是否填到 /v1。", en: "The gateway did not answer in OpenAI format. Check that the URL goes up to /v1." },
  "admin.models.test.probeErrorTip": { zh: "探测参数不被接受（疑似本系统的探测请求有问题，非模型不可用），请反馈。", en: "The probe request was rejected (likely a bug in our probe, not the model); please report it." },
  "admin.models.test.needsProfileTip": { zh: "本区域不支持直调该模型，请改用带 global. / apac. 前缀的跨区域版本（在「添加模型」里搜同名模型）。", en: "This Region cannot invoke the model directly; use the cross-Region version prefixed global. / apac. (search the same name under Add model)." },
  // 网关条目的 probe_error：网关对最小请求回 400/422，确定性失败、会拦保存 —— 不是「本系统的 bug，请反馈」。
  "admin.models.test.gwProbeError": { zh: "网关拒绝请求", en: "Gateway rejected" },
  "admin.models.test.gwProbeErrorTip": { zh: "网关拒绝了最小请求（400/422），这个模型现在经网关调不通。看看网关日志里的报错，或换一个网关能调通的模型。", en: "The gateway rejected a minimal request (400/422), so this model cannot be reached through it right now. Check the gateway logs, or pick a model the gateway can serve." },
  "admin.models.backendTitle": { zh: "后台任务", en: "Background tasks" },

  "admin.models.task.phd_translate": { zh: "PHD 事件翻译与摘要", en: "PHD event translation and summary" },
  "admin.models.task.devops_report_summarize": { zh: "调查报告精简", en: "Investigation report summarisation" },
  "admin.models.task.security_digest_summarize": { zh: "安全日报总结", en: "Security digest summary" },
  "admin.models.followDefault": { zh: "跟随默认模型", en: "Follow the default model" },
  "admin.models.taskPreset": { zh: "后端此刻用的是部署时预置的「{model}」,不是默认模型;在这里选一个模型并保存即可接管。", en: "The backend currently uses \u201c{model}\u201d, preset at deploy time, not the default model; pick a model here and save to take over." },
  "admin.models.outOfSync": { zh: "上次同步到后端失败,请重新保存。", en: "The last sync to the backend failed; save again." },
  "admin.models.syncUnknown": { zh: "无法读取后端当前值,同步状态未知。", en: "Could not read the backend's current value; sync state unknown." },
  // 换 Key = 换 IAM 身份（Key 背后是独立 IAM user，权限可被按模型收窄），旧的「已验证」
  // 随之失效。不说出来的话，管理员只看到绿勾变灰，还会撞上「默认模型未验证」的保存拦截。
  "admin.models.keyChangedRetest": { zh: "页面上的测试结果已清空 —— 凭证换了,旧结果不再代表现在的状况。可点「全部测试」用新凭证重测一遍。保存时系统会自动现场校验默认模型。", en: "The test results on this page were cleared: the credential changed, so the old results no longer reflect reality. Use \"Test all\" to re-check with the new credential. On save, the system verifies the default model live anyway." },
  "admin.models.testAll": { zh: "全部测试", en: "Test all" },
  "admin.models.sum.ok": { zh: "{n} 可用", en: "{n} OK" },
  "admin.models.sum.bad": { zh: "{n} 未通过", en: "{n} not passing" },
  "admin.models.testAllTip": { zh: "逐个真调已启用的模型(网关模型也会经网关真调一次,花少量 token)。AWS 没有「列出某凭证可调模型」的接口,能不能调只能实际调一次才知道。串行执行以免触发限流。", en: "Really calls each enabled model one at a time (gateway models too, spending a few gateway tokens). AWS has no API that lists which models a credential may invoke, so the only reliable answer is to call each one. Runs serially to avoid throttling." },
  "admin.models.probedWithKey": { zh: "测试用的是 Bedrock API Key", en: "Tested with the Bedrock API key" },
  "admin.models.probedWithRole": { zh: "测试用的是部署角色，不是 API Key", en: "Tested with the deployment role, not the API key" },
  "admin.models.probedWithKeyTip": { zh: "以上测试结果用的是已配置的 Bedrock API Key，与推理请求实际使用的凭证一致。", en: "The results above were obtained with the configured Bedrock API key, the same credential inference requests actually use." },
  "admin.models.probedWithRoleTip": { zh: "以上测试结果用的是本系统的部署角色，不是 Bedrock API Key（排在最前的 Bedrock 来源是本账号 IAM，或 Key 未配置）。若稍后改用 Key，需要重新测试。", en: "The results above used this system's deployment role, not a Bedrock API key (the top Bedrock source is this account's IAM, or no key is set). Re-test if you switch to the key later." },
  "admin.models.save": { zh: "保存", en: "Save" },
  "admin.models.saved": { zh: "已保存", en: "Saved" },
  "admin.models.generation": { zh: "配置版本", en: "Config version" },
  "admin.models.audit": { zh: "变更记录", en: "Change history" },
  "admin.models.auditEmpty": { zh: "暂无变更记录。", en: "No changes recorded yet." },
  "admin.models.rollback": { zh: "回滚到此前", en: "Roll back to before" },
  // 这一页从「只有飞书」变成「按平台分页」（2026-09-08 加钉钉），所以标题不再写平台名 ——
  // 写死「飞书机器人」会让切到钉钉分页的客户以为自己填错了地方。
  "admin.notif.title": { zh: "IM 机器人", en: "IM Bots" },
  "admin.notif.loading": { zh: "加载中…", en: "Loading…" },
  "admin.notif.secretPh": { zh: "留空或保持 **** 不变则不修改", en: "Leave masked (****) to keep unchanged" },
  "admin.notif.secretHint": { zh: "仅显示后 4 位;输入新值将覆盖。", en: "Only last 4 chars shown; enter a new value to replace." },
  // Encrypt Key / Verification Token:webhook 模式下的唯一鉴权手段。ingress 冷启动硬校验,
  // 任一为空直接崩(platforms/feishu/lambda_ingress.py「硬约束 A」)—— 所以这里写"必填",
  // 不写"可选"。
  "admin.notif.encryptHint": { zh: "自己生成的随机串(建议 ≥32 位),必须与飞书「加密策略」页填的完全一致。仅显示后 4 位。", en: "A random string you generate (32+ chars recommended); must match the Encryption Strategy page in the Feishu console exactly. Only last 4 chars shown." },
  "admin.notif.tokenHint": { zh: "飞书「加密策略」页直接给出,复制过来。仅显示后 4 位。", en: "Shown on the Feishu Encryption Strategy page — copy it here. Only last 4 chars shown." },
  "admin.notif.keysRequired": { zh: "Webhook 模式下这两把钥匙是必填项:缺任一,IM 入口会在冷启动时直接失败(飞书那边显示「校验失败」)。必须先在这里保存,再去飞书填请求地址。", en: "Both keys are required in webhook mode: if either is empty the IM entry point fails at cold start (Feishu shows a verification failure). Save them here BEFORE setting the request URL in Feishu." },
  "admin.notif.chatIds": { zh: "推送群组 Chat ID", en: "Target group chat IDs" },
  // 🔴 2026-10-11 改：原文说「每日报告、告警推送、调查回调」都发到这些群，三样里两样不对。
  //    `notify_chat_ids` 只有 lambda4_notifier（每日运维通知，02:00 UTC）和 phd_event_forwarder
  //    （AWS Health）读，两个都只在 NotiOpsBackendStack（setup.sh）里建；告警类实时推送
  //    （shared/report_delivery/push_handler.py）只认自己的 PUSH_TARGET_* 环境变量，哪条部署路径都不设；
  //    调查回调早就不推这里（devops_agent_callback/handler.py：_notify_im 已删）；巡检推送读的是
  //    `inspchat#target` 行（inspection/domain/targets.py），也不读这份列表。
  "admin.notif.chatIdsHint": { zh: "出方向:每日运维通知(每天 02:00 UTC)和 AWS Health 事件通知发到这些群。这两样只有完整部署(setup.sh)才有 —— 一键部署里这份列表收不到任何推送。调查结果回贴发起调查的那个会话,不发到这里;巡检推送也不读这份列表。群里 @机器人 的收方向不用在这里登记,由飞书的事件订阅决定。", en: "Outbound only: the daily notification (02:00 UTC) and AWS Health event notifications go to these chats. Both exist only on the full (setup.sh) deployment — on a one-click deployment this list receives nothing. Investigation results are posted back to the conversation that started them, not here, and inspection push does not read this list. Inbound (@mention in a chat) needs no entry here — it is driven by the Feishu event subscription." },
  // 页面上的四步速览 + 打开右侧抽屉的超链接。详细步骤内容在 content/feishuGuide.ts。
  "admin.notif.steps.title": { zh: "在飞书开放平台要做的四步", en: "Four steps in the Feishu console" },
  "admin.notif.steps.s1": { zh: "创建/打开自建应用,开通机器人能力与 im / cardkit 权限,创建版本并发布。", en: "Create or open a custom app, enable the bot capability plus the im / cardkit scopes, then publish a version." },
  "admin.notif.steps.s2": { zh: "事件与回调 → 加密策略:填一个 Encrypt Key、复制 Verification Token,回到上面保存。", en: "Events & Callbacks → Encryption Strategy: set an Encrypt Key, copy the Verification Token, then save both above." },
  "admin.notif.steps.s3": { zh: "事件配置:订阅方式改为「将事件发送至开发者服务器」,请求地址填栈输出的 FeishuWebhookUrl,订阅 im.message.receive_v1。", en: "Event config: switch delivery to \"send to developer server\", set the request URL to the stack output FeishuWebhookUrl, and subscribe im.message.receive_v1." },
  "admin.notif.steps.s4": { zh: "回调配置:同一个 URL,订阅 card.action.trigger(卡片按钮全靠它)。", en: "Callback config: the same URL, subscribe card.action.trigger (card buttons depend on it)." },
  "admin.notif.steps.order": { zh: "顺序是硬的:先保存上面两把钥匙,再去飞书填请求地址。反了的症状是飞书显示「校验失败」,看起来像地址填错了。", en: "The order is not optional: save the two keys above first, then set the request URL in Feishu. Doing it the other way round shows up as \"verification failed\" in Feishu, which looks like a wrong URL." },
  "admin.notif.guideLink": { zh: "查看详细配置步骤", en: "View the detailed setup steps" },
  "admin.notif.guideTitle": { zh: "配置飞书机器人", en: "Set up the Feishu bot" },
  "admin.notif.guideSub": { zh: "本页保存凭证,飞书控制台改订阅方式与请求地址。两边都做完才通。", en: "Credentials are saved on this page; delivery mode and request URL are set in the Feishu console. It only works once both are done." },
  "admin.notif.test": { zh: "测试", en: "Test" },
  "admin.notif.testing": { zh: "发送中…", en: "Sending…" },
  "admin.notif.testTip": { zh: "用上面填的 App ID / App Secret 向该群真实发一条测试消息 —— 不用先保存，测通了再保存", en: "Sends a real test message to this chat with the App ID / App Secret filled in above — no need to save first; save once it works" },
  // 2026-11：「测试」改成用表单里现在填的值（不用先保存）。见 AdminPanel `imTestText`。
  "admin.notif.testMissing": { zh: "先把 App ID 和 App Secret 填上再测 —— 不用先保存。", en: "Fill in App ID and App Secret first — they do not need to be saved before testing." },
  "admin.notif.dt.testMissing": { zh: "先把 AppKey 和 AppSecret 填上再测 —— 不用先保存。", en: "Fill in AppKey and AppSecret first — they do not need to be saved before testing." },
  "admin.notif.sl.testMissing": { zh: "先把 Bot User OAuth Token 填上再测 —— 不用先保存。", en: "Fill in the Bot User OAuth Token first — it does not need to be saved before testing." },
  "admin.notif.testSent": { zh: "测试消息已发出：App ID / App Secret 有效，机器人在这个群里。Encrypt Key / Verification Token 要等你在飞书保存「请求地址」时才会被校验。", en: "Test message sent: App ID / App Secret are valid and the bot is in this chat. Encrypt Key / Verification Token are only checked by Feishu when you save the request URL there." },
  "admin.notif.testBadCreds": { zh: "飞书不认这组 App ID / App Secret：{detail}", en: "Feishu rejected this App ID / App Secret: {detail}" },
  "admin.notif.testUnsaved": { zh: "表单里的改动还没保存 —— 确认无误后点「保存」。", en: "Your changes are not saved yet — click Save once you are happy with them." },
  "admin.notif.addChat": { zh: "添加群组", en: "Add chat" },
  "admin.notif.save": { zh: "保存", en: "Save" },
  "admin.notif.saving": { zh: "保存中…", en: "Saving…" },
  "admin.notif.saved": { zh: "已保存", en: "Saved" },
  // 抽屉第 3 步的 webhook 地址框。地址本身由后端查出来（不是文案），这里只有周边的界面字。
  "admin.notif.url.label": { zh: "飞书请求地址(Webhook)", en: "Feishu request URL (webhook)" },
  "admin.notif.url.copy": { zh: "复制", en: "Copy" },
  "admin.notif.url.copied": { zh: "已复制", en: "Copied" },
  // 空串的三种原因（没装 IM / 名字对不上 / 查询无权限）对客户是同一个动作：去 Outputs 里看。
  // 所以不分开报 —— 分开报要么泄露内部细节,要么让客户面对一个他解决不了的区分。
  "admin.notif.url.missing": { zh: "取不到地址。请到 CloudFormation 控制台 → 你的栈 → Outputs → FeishuWebhookUrl 里复制(只装了 web 的栈没有这一项)。", en: "Could not retrieve the URL. Copy it from the CloudFormation console → your stack → Outputs → FeishuWebhookUrl (a web-only stack has no such output)." },

  /* ── 钉钉 DingTalk（与飞书同一页,顶部切平台）──
   * 钉钉与飞书有三处**能力差异**,文案里必须说清 ——「不许静默降级」:
   *   ① 没有 Encrypt Key / Verification Token:验签用的就是 AppSecret 本身,只有一个 Secret 要填;
   *   ② 保存回调地址时**没有** URL challenge:填错了钉钉不报错,机器人只是永远不回话;
   *   ③ 没有「往任意群发一条测试消息」的接口:群 id(openConversationId)只能从机器人收到的
   *      回调里拿。所以「测试」= 验凭证(换一次 access token) + 可选地往自定义机器人推一条。
   * 这三条都在钉钉开放平台上逐条核实过,后端那一半在 bff/web-chat/dingtalk_config.mjs。 */
  "admin.notif.platform": { zh: "平台", en: "Platform" },
  "admin.notif.platform.feishu": { zh: "飞书 / Lark", en: "Feishu / Lark" },
  "admin.notif.platform.dingtalk": { zh: "钉钉 DingTalk", en: "DingTalk" },
  "admin.notif.dt.appKeyHint": { zh: "钉钉开放平台 →「应用开发 → 企业内部应用 → 你的应用 → 凭证与基础信息」里的 AppKey。不是凭证(单独拿它换不到 token),所以明文显示,方便你核对填的是哪个应用。", en: "The AppKey from DingTalk Open Platform → App development → Internal app → your app → Credentials & Basic Info. It is not a secret on its own (a token needs both key and secret), so it is shown in full to let you confirm which app you configured." },
  "admin.notif.dt.secretHint": { zh: "与 AppKey 同一页的 AppSecret。钉钉用它同时做两件事:换 access token、以及校验入站请求的 sign 头 —— 不像 Slack 另有一个签名密钥。仅显示后 4 位。", en: "The AppSecret from that same page. DingTalk uses it for two things at once: fetching access tokens and verifying the inbound `sign` header — unlike Slack there is no separate signing secret. Only last 4 chars shown." },
  "admin.notif.dt.pushUrl": { zh: "自定义机器人推送地址(可选)", en: "Custom-robot push URL (optional)" },
  // 🔴 2026-10-11 改（连同下面的 pushUrlPh / noChatIds）：原文说这个地址用于「巡检广播、主动通知」、
  //    留空「不启用主动推送」—— 与代码不符。读它的只有 shared/report_delivery/dingtalk_sender.py：
  //    ① 报告回贴的兜底（`_deliver_to_chat`：服务端 API 投不出去才落到这里）；
  //    ② `send_markdown`（巡检推送），而巡检推送目标（`inspchat#target` 行）本版本没有任何客户能用的
  //       登记途径；
  //    ③ push heads-up —— 可 push_handler 的 `_push_configured()` 只认 PUSH_TARGET_* /
  //       DINGTALK_PUSH_WEBHOOK_URL 环境变量，哪条部署路径都不设 ⇒ 恒为 disabled。
  //    lambda4 日报与 PHD 转发只发飞书。口径与 docs/im-bot-interaction.md「钉钉交互方式」那段一致。
  //    另：这条 hint 是纯文本渲染（SecretField 直接 `{hint}`），原文里的 `**不需要**` 会把星号原样
  //    显示出来，所以改写时去掉了。
  "admin.notif.dt.pushUrlHint": { zh: "只给出方向用,而且这一版只有两处会用到它:① 调查报告回贴的兜底 —— 正常走服务端 API 投回发起调查的会话,投不出去才改发到这个群;② 巡检推送 —— 但巡检只有完整部署(setup.sh)才有,而本版本还没有把群登记成巡检推送目标的途径。每日通知、Health 和实时事件推送都不投钉钉。群里 @机器人 的问答不需要它。形如 https://oapi.dingtalk.com/robot/send?access_token=… —— 这串本身就是凭证(谁拿到都能往那个群发消息),所以只显示后 4 位、只接受这一个地址形态。", en: "Outbound only, and in this release only two things use it: (1) the fallback for investigation reports — they normally go back to the conversation that started them through the server API, and land in this group only when that fails; (2) inspection push — but inspection exists only on the full (setup.sh) deployment, and this release has no way yet to register a group as an inspection push target. The daily notification, Health and real-time event pushes are not sent to DingTalk. In-chat Q&A does NOT need it. Looks like https://oapi.dingtalk.com/robot/send?access_token=… — that URL IS a credential (anyone holding it can post to that group), so only the last 4 chars are shown and only this exact shape is accepted." },
  "admin.notif.dt.pushUrlPh": { zh: "可留空:对话不受影响,只是报告回贴少了兜底", en: "Optional: chat is unaffected; reports just lose their fallback route" },
  "admin.notif.dt.keysRequired": { zh: "AppKey / AppSecret 是必填项:缺任一,IM 入口会在冷启动时直接失败。钉钉**没有** URL 校验这一步 —— 顺序反了不会当场报错,机器人只是不回话,所以务必先在这里保存,再去钉钉填消息接收地址。", en: "AppKey and AppSecret are both required: if either is empty the IM entry point fails at cold start. DingTalk has NO URL challenge — getting the order wrong raises no error, the robot simply stays silent, so save them here BEFORE setting the callback URL in DingTalk." },
  "admin.notif.dt.noChatIds": { zh: "钉钉这里没有「推送群组」列表:群里 @机器人 的回复走钉钉回调里带的一次性会话地址(sessionWebhook),调查报告回贴走服务端 API 投回发起调查的会话,都不需要登记群 id;上面那个自定义机器人地址眼下实际只用作报告投不出去时的兜底(巡检推送本版本配不起来)。", en: "There is no \"target group chats\" list for DingTalk: replies to an @mention use the one-time session webhook carried in DingTalk's own callback, and investigation reports go back to the conversation that started them through the server API, so no chat id needs registering; in practice the custom-robot URL above only serves as the fallback for reports that cannot be delivered that way (inspection push cannot be set up in this release)." },
  "admin.notif.dt.test": { zh: "测试凭证", en: "Test credentials" },
  "admin.notif.dt.testing": { zh: "校验中…", en: "Checking…" },
  "admin.notif.dt.testTip": { zh: "用 AppKey / AppSecret 换一次 access token(凭证是否正确的权威判据);填了推送地址的话再往那个群发一条（用表单里现在填的值，不用先保存）", en: "Fetches one access token with the AppKey/AppSecret (the authoritative check); if a push URL is set, also posts one message to that group (uses the values in the form; no need to save first)" },
  "admin.notif.dt.steps.title": { zh: "在钉钉开放平台要做的四步", en: "Four steps in the DingTalk console" },
  "admin.notif.dt.steps.s1": { zh: "创建企业内部应用,在「机器人」页开启机器人能力并发布。", en: "Create an internal app, enable the Bot capability on its Robot page, and publish it." },
  "admin.notif.dt.steps.s2": { zh: "「凭证与基础信息」里复制 AppKey / AppSecret,回到上面保存。", en: "Copy the AppKey and AppSecret from Credentials & Basic Info, then save them above." },
  "admin.notif.dt.steps.s3": { zh: "机器人 → 消息接收模式:选「HTTP 模式」,消息接收地址填栈输出的 DingtalkWebhookUrl。", en: "Robot → Message receiving mode: pick HTTP mode and set the callback URL to the stack output DingtalkWebhookUrl." },
  "admin.notif.dt.steps.s4": { zh: "把机器人加进群(群设置 → 智能群助手 → 添加机器人),然后 @机器人 试一句。", en: "Add the robot to a group (Group settings → Group assistant → Add robot), then @mention it once to verify." },
  "admin.notif.dt.steps.order": { zh: "顺序同样是硬的,但症状更隐蔽:钉钉保存消息接收地址时不做任何校验,填错或没填凭证都不报错 —— 机器人只是安静地不回话。", en: "The order matters here too, but the failure is quieter: DingTalk validates nothing when you save the callback URL, so a wrong URL or missing credentials raise no error — the robot just silently never replies." },
  "admin.notif.dt.guideTitle": { zh: "配置钉钉机器人", en: "Set up the DingTalk bot" },
  "admin.notif.dt.guideSub": { zh: "本页保存 AppKey / AppSecret,钉钉控制台开 HTTP 模式并填消息接收地址。两边都做完才通。", en: "AppKey and AppSecret are saved on this page; HTTP mode and the callback URL are set in the DingTalk console. It only works once both are done." },
  "admin.notif.dt.url.label": { zh: "钉钉消息接收地址(Webhook)", en: "DingTalk callback URL (webhook)" },
  "admin.notif.dt.url.missing": { zh: "取不到地址。请到 CloudFormation 控制台 → 你的栈 → Outputs → DingtalkWebhookUrl 里复制(没装钉钉的栈没有这一项)。", en: "Could not retrieve the URL. Copy it from the CloudFormation console → your stack → Outputs → DingtalkWebhookUrl (a stack deployed without DingTalk has no such output)." },
  // ── Slack ──────────────────────────────────────────────────────────────
  // 与另两个平台的**结构性**差别，界面文案里必须体现，别照抄钉钉那套:
  //   · 两个字段都是凭证（飞书的 AppID / 钉钉的 AppKey 是明文可核对的，这里没有）;
  //   · 「未配置」不等于「空」（方式 B 里 CDK 给的是随机串）—— notEmptyWarn 那条;
  //   · 「测试凭证」验不了 signing secret（没有任何 API 能验），但能报出缺的 scope。
  "admin.notif.platform.slack": { zh: "Slack", en: "Slack" },
  "admin.notif.sl.botTokenHint": { zh: "Slack App → OAuth & Permissions 页顶部的 Bot User OAuth Token(xoxb- 开头)。这串本身就是凭证 —— 谁拿到都能以这个机器人的身份发消息，所以只显示后 4 位、也不进日志。改过 scope 之后必须重新安装一次应用，token 才会带上新权限。", en: "The Bot User OAuth Token at the top of your Slack app's OAuth & Permissions page (starts with xoxb-). It IS a credential — anyone holding it can post as your bot — so only the last 4 chars are shown and it is never logged. After changing scopes you must reinstall the app before the token carries them." },
  "admin.notif.sl.signingHint": { zh: "Slack App → Basic Information → App Credentials → Signing Secret(点 Show 才显示，32 位小写十六进制)。入口用它对每个请求做 HMAC 验签。仅显示后 4 位。它是入口在**冷启动时**读的，刚改完热着的执行环境还拿着旧值 —— 若 Slack 那边立刻重试仍报 401，几分钟后再试。", en: "Slack app → Basic Information → App Credentials → Signing Secret (click Show; 32 lowercase hex chars). The entry point HMAC-verifies every request with it. Only last 4 chars shown. It is read when the entry point cold-starts, so warm execution environments keep the old value for a few minutes — if Slack's retry still returns 401 right after saving, try again shortly." },
  "admin.notif.sl.keysRequired": { zh: "两个都必填。顺序是硬的:先在这里保存 Signing Secret，再去 Slack 填 Request URL —— Slack 保存地址时会**立刻**发一次校验请求，签名过不了就显示校验失败，看起来像地址填错了。", en: "Both are required, and the order is hard: save the signing secret here BEFORE pasting the Request URL into Slack. Slack sends a verification request the moment you save that URL, and a failed signature shows up as \"verification failed\" — which looks like a wrong URL." },
  "admin.notif.sl.notEmptyWarn": { zh: "⚠️「未配置」不等于「空」:脚本部署里这两个 Secret 由 CDK 创建，值是一串随机字符。所以忘了填不会提示没配，而是表现成「密钥不对」—— bot token 没填则机器人一句话都发不出(invalid_auth)，signing secret 没填则每个请求 401。本页按值的形状判断，显示「未配置」就是真的没填过。", en: "⚠️ \"Not configured\" is not the same as \"empty\": with script deployment CDK creates these two secrets with a random value. So forgetting to fill them in surfaces as \"wrong key\", not \"not configured\" — an unset bot token means the bot says nothing at all (invalid_auth), an unset signing secret means every request gets 401. This page judges by the value's shape, so \"Not configured\" really does mean never filled in." },
  "admin.notif.sl.test": { zh: "测试凭证", en: "Test credentials" },
  "admin.notif.sl.testing": { zh: "校验中…", en: "Checking…" },
  "admin.notif.sl.testTip": { zh: "用 bot token 调一次 auth.test(凭证是否有效的权威判据)，并把缺的 Bot Token Scopes 逐条报出来。signing secret 没有任何 API 能验 —— 唯一的验证是在 Slack 后台保存 Request URL。（用表单里现在填的值，不用先保存）", en: "Calls auth.test once with the bot token (the authoritative check) and names every missing bot token scope. No API can verify the signing secret — the only check is saving the Request URL in your Slack app. (uses the values in the form; no need to save first)" },
  "admin.notif.sl.steps.title": { zh: "在 Slack 后台要做的四步", en: "Four steps in the Slack console" },
  "admin.notif.sl.steps.s1": { zh: "api.slack.com/apps → Create New App → From scratch 新建应用。", en: "api.slack.com/apps → Create New App → From scratch." },
  "admin.notif.sl.steps.s2": { zh: "OAuth & Permissions 里加 7 条 Bot Token Scopes，然后 Install to Workspace，复制 xoxb- 开头的 token;Signing Secret 在 Basic Information 里。两个都回到上面保存。", en: "Add the 7 bot token scopes under OAuth & Permissions, click Install to Workspace, copy the xoxb- token; the signing secret is under Basic Information. Save both above." },
  "admin.notif.sl.steps.s3": { zh: "Event Subscriptions / Interactivity & Shortcuts 的 Request URL 都填栈输出的 SlackWebhookUrl(同一个地址)，并订阅 4 个 bot events。不要开 Socket Mode。", en: "Set the Request URL on both Event Subscriptions and Interactivity & Shortcuts to the stack output SlackWebhookUrl (the same URL), and subscribe to the 4 bot events. Do NOT enable Socket Mode." },
  "admin.notif.sl.steps.s4": { zh: "在频道里 /invite @你的机器人，然后 @机器人 试一句。", en: "Run /invite @your-bot in a channel, then @mention it once to verify." },
  "admin.notif.sl.steps.order": { zh: "Slack 是三个平台里唯一会**当场告诉你对不对**的:Request URL 下面出现绿色 Verified 才算通。这也是全流程中唯一能验证 signing secret 的动作 —— 所以先保存凭证，再去填地址。", en: "Slack is the only one of the three platforms that tells you on the spot: you need the green Verified under the Request URL. That is also the only step that verifies your signing secret — so save the credentials here first, then paste the URL." },
  "admin.notif.sl.guideTitle": { zh: "配置 Slack 机器人", en: "Set up the Slack bot" },
  "admin.notif.sl.guideSub": { zh: "本页保存 Bot Token / Signing Secret，Slack 后台勾权限并把 Request URL 填到三处(都是同一个地址)。两边都做完才通。", en: "The bot token and signing secret are saved on this page; scopes and the three Request URLs (all the same URL) are set in the Slack console. It only works once both are done." },
  "admin.notif.sl.url.label": { zh: "Slack Request URL(三处都填这一个)", en: "Slack Request URL (all three places take this one)" },
  "admin.notif.sl.url.missing": { zh: "取不到地址。请到 CloudFormation 控制台 → 你的栈 → Outputs → SlackWebhookUrl 里复制(没装 Slack 的栈没有这一项)。", en: "Could not retrieve the URL. Copy it from the CloudFormation console → your stack → Outputs → SlackWebhookUrl (a stack deployed without Slack has no such output)." },

  /* ── 多云:阿里云只读凭据（2026-09-12）───────────────────────────────────
   * 与上面三个 IM 平台**不是一类东西**，只是界面形状像:那三个是我们的机器人在客户 IM 里的
   * 身份，这一个是**客户另一朵云账号的凭据**。所以文案有三件事必须写明，都属于「不许静默降级」:
   *   ① **只支持 AccessKey 一种模式**。RAM 角色 / OIDC（免长期密钥）那条路的出站契约还没
   *      核实完，界面上就不留半个入口 —— 后端对 auth_mode 只放 "ak"，别的显式 400。
   *   ② **这副 AK 不是「数字员工能看到什么」的边界**。🔁 2026-09-13 修订：这一条原来写的是
   *      「AliyunReadOnlyAccess 按 *:Describe* / *:List* / *:Get* 通配覆盖，连数据面的读也覆盖」。
   *      那个策略名**根本不存在**（枚举全部 979 条系统策略确认），而且真正推荐的路径**根本不挂
   *      账号级只读** —— 实测把 ReadOnlyAccess 从那个 RAM 用户上摘掉后，数字员工读到的资源
   *      实体逐字不变（5 类 18 个、零权限错误），因为那些读走的是 STAROps / 云监控自己的资源
   *      中心，不消耗客户给我们的这副 AK。
   *      🔁 2026-09-13 **第二次修订**（同一条文案，两次都不许改回去）：上一版这里的结论写成
   *      「边界在 STAROps 纳管范围与数字员工自己那个角色上，不在这副 AK 上 —— 客户想收紧，得去
   *      那两处收」。**那句错在两处**：① 内置员工**没有自己的角色**（实测 GetDigitalEmployee
   *      回来的 roleArn 是空字符串），「去改员工角色」只对自建员工成立；② 官方权限配置页的口径是
   *      **系统内置员工继承调用者权限** ⇒ 对内置员工，这副 AK 的 RAM 策略**就是它权限上限的一半**，
   *      写成「这副 AK 不是边界」会让客户推出「那挂个账号级只读也无所谓」—— 正好和 steps.s2 里
   *      刚劝住的那件事对着干。现在的口径：①「只挂官方那一条」= 把上限按到最小；② 实体库那一段
   *      不花这副 AK、由纳管范围决定，叠 Deny 收不住；③「继承调用者权限」的确切范围**未实测**
   *      （内置员工连 aliyun CLI 都被 STAROps 自己禁掉，那条继承今天没有落地路径），按上限读。
   *   ③ **本页没有「测试连接」按钮**。做一个"看起来验过了"的按钮，客户会把「通过」读成
   *      「多云功能已可用」，而只验格式既不证明密钥有效、更不证明 RAM 授权够。没有就是没有，
   *      由 noTest 那条文案讲明白替代判据（去「新对话」问一句；或去 RAM 控制台看密钥的
   *      "最后使用时间"）。
   * zh 用 ** 强调、en 不用（与 content/aliyunGuide.ts 同一排版约定;这些值都按纯文本渲染）。 */
  "admin.aliyun.title": { zh: "阿里云凭据", en: "Alibaba Cloud credentials" },
  // 🔁 2026-09-13:这句话上一版是「至少挂上 AliyunReadOnlyAccess」，两个错 —— 那个策略名不存在，
  // 而且「至少挂上、再叠一份」这个口径本身也错（真账号实测：官方那一条就够）。理由见 steps.s2 的注释。
  "admin.aliyun.sub": { zh: "登记一副**只读** AccessKey，NotiOps 用它以只读方式访问你的阿里云资源。请新建一个专用 RAM 用户，**只挂官方的 AliyunSTAROpsReadOnlyAccess 这一条**(内置数字员工到此为止;数字员工是自建的还要再加一条限定到它自己的策略，见下面第 2 步) —— **绝不要填主账号(根账号)的密钥**:主账号密钥等于账号本身的全部权限，泄漏之后没有任何权限收敛能兜底。", en: "Register one read-only AccessKey pair; NotiOps uses it to read your Alibaba Cloud resources. Create a dedicated RAM user and attach the official AliyunSTAROpsReadOnlyAccess policy ONLY (that is the whole grant for a built-in digital employee; a custom one needs one more policy scoped to itself -- see step 2 below), and never paste your root account's key: a root key carries the account's full authority, and no amount of permission tightening contains a leak after the fact." },
  "admin.aliyun.akIdHint": { zh: "RAM 控制台 → 身份管理 → 用户 → 你的用户 → AccessKey 里的 AccessKey ID(通常以 LTAI 开头)。它不是凭证(阿里云签名要 id 与 secret 成对)，所以明文显示，方便你核对填的是哪一副密钥。", en: "The AccessKey ID from RAM console → Identities → Users → your user → AccessKey (usually starts with LTAI). It is not a credential on its own (Alibaba Cloud signing needs both id and secret), so it is shown in full to let you confirm which key pair is configured." },
  "admin.aliyun.akSecretHint": { zh: "与 AccessKey ID 同时生成的 AccessKey Secret。⚠️ 它**只在创建的那一刻显示一次**，关掉页面就再也取不回来(只能删掉重建一副)。仅显示后 4 位，不进日志、连长度都不记。", en: "The AccessKey Secret generated alongside the ID. It is shown only at creation time -- once you leave that page it cannot be retrieved again, only replaced. Only the last 4 chars are shown here; it is never logged, not even its length." },
  "admin.aliyun.region": { zh: "默认地域", en: "Default region" },
  "admin.aliyun.regionHint": { zh: "调用阿里云接口时用的默认地域，填你账号资源所在的那个(例如 cn-hangzhou)。要写地域 **id**:小写字母、数字和连字符 —— 不是「华东1(杭州)」这样的中文名，也不是一整条 endpoint 地址。", en: "The default region used when calling Alibaba Cloud APIs -- use the one your resources live in (for example cn-hangzhou). It must be a region id: lowercase letters, digits and hyphens only. Not a display name, and not a full endpoint URL." },
  "admin.aliyun.required": { zh: "两个都必填:缺任一，阿里云那边一次调用都发不出去，所以本页会显示「未配置」而不是「配了一半」。只想改地域时不用重填密钥 —— 保持密钥框里的 **** 不动即可。", en: "Both are required: with either one missing not a single call can be signed, so this page reports \"not configured\" rather than \"half configured\". To change only the region, leave the masked (****) secret untouched -- you do not need to retype the key." },
  // ⚠️ 这条文案的**理由**在 STAROps 对话上线时换过一次。旧理由是「能证明密钥有效的调用还没
  // 接进来」—— 那句已经不成立(现在就有一条真的阿里云调用)，但**结论没变**:只验格式的
  // 「通过」会被读成「阿里云侧真的能用」，而格式对既不代表密钥有效、更不代表 RAM 授权够。
  // 真正的验证办法现在有了，所以直接写在文案里。
  "admin.aliyun.noTest": { zh: "本页**没有「测试连接」**:格式对不代表密钥有效，更不代表 RAM 授权够 —— 只验格式的「通过」会被读成「阿里云侧真的能用」。真正的验证只有一条:去「新对话」选「阿里云 STAROps」问一句。想确认这副密钥有没有被用上，去 RAM 控制台看它的「最后使用时间」。", en: "There is no \"test connection\" button here: a well-formed key proves neither that the key is valid nor that its RAM permissions suffice, so a format-only \"pass\" would read as \"Alibaba Cloud works now\". There is exactly one real check -- start a new conversation, pick Alibaba Cloud STAROps and ask something. To see whether the key is being used at all, check its Last used time in the RAM console." },
  "admin.aliyun.configured": { zh: "已配置", en: "Configured" },
  "admin.aliyun.notConfigured": { zh: "未配置", en: "Not configured" },
  "admin.aliyun.steps.title": { zh: "在阿里云控制台要做的三步", en: "Three steps in the Alibaba Cloud console" },
  "admin.aliyun.steps.s1": { zh: "用主账号登录 RAM 控制台(ram.console.aliyun.com) → 身份管理 → 用户 → 创建用户，访问方式只勾「使用永久 AccessKey 访问」。", en: "Sign in with your root account, open the RAM console (ram.console.aliyun.com) → Identities → Users → Create User, and tick only \"Using permanent AccessKey to access\"." },
  // ⚠️ 这一步的文案 2026-09-13 被真账号实测**两次推翻**，别再按印象改回去:
  //   ·「勾上 AliyunReadOnlyAccess 就完了」→ 假:那个策略名**不存在**(枚举全部 979 条系统策略确认)。
  //   ·「只读通配盖不到 CreateThread / CreateChat，所以客户要自己手写一份策略」→ 也是假:官方的
  //     AliyunSTAROpsReadOnlyAccess **自己就含**这两个 Action(资源限定 digitalemployee/apsara-*)，
  //     内置员工只勾这一条就实测跑通了全链路，客户一行 JSON 都不用写。
  //   · 真正缺的那半只对**自建**员工存在,而且原因**不是** ram:PassRole，是官方策略的资源 ARN 前缀
  //     把非 apsara-* 的员工挡死(实测 CreateThread → 403 NoPermission)。补 PassRole 治不了它。
  // 这个缺陷的形状仍是最坏那种:界面显示已接入、能选中，**第一句话才被拒** —— 所以自建员工那一句
  // 必须留在这里，不能只写在抽屉里。
  "admin.aliyun.steps.s2": { zh: "给这个用户新增授权:授权范围选整个账号，策略里搜 AliyunSTAROpsReadOnlyAccess 并勾上 —— 官方的 STAROps 只读系统策略，它自己就含对话要用的 starops:CreateThread / starops:CreateChat。**内置**数字员工(ID 以 apsara- 开头)**只需要这一条**，别再挂账号级只读。⚠️ 数字员工是**自建**的(ID 不以 apsara- 开头)还差一条:官方策略把这两个 Action 的资源限死在 digitalemployee/apsara-*，所以要再建一条自定义策略，Action 只放 starops:CreateThread 与 starops:CreateChat，Resource **两条都写**:acs:starops:*:*:digitalemployee/<数字员工ID> 和 同样的 ARN 再加 /*(子资源;2026-09-14 实测少了它仍会被拒，补上它同一副 AK 立刻全通 —— 缺的就是它)。地域与账号 ID 那两位刻意留成 *:*，那是实测跑通的形状，填成具体值我们没实测过。建完还要真的「新增授权」给那个 RAM 用户，改过的策略还要确认生效的是新版本。少了它，界面会显示已接入、问第一句才吃 403。", en: "Grant that user permission: set the scope to the whole account, search for AliyunSTAROpsReadOnlyAccess and tick it -- the official STAROps read-only system policy, which already carries the starops:CreateThread / starops:CreateChat a conversation needs. For a BUILT-IN digital employee (an ID starting with apsara-) that one policy is the whole grant; do not add account-wide read-only. A CUSTOM digital employee (an ID that does not start with apsara-) needs one more: the official policy pins those two actions to digitalemployee/apsara-*, so create a custom policy carrying only starops:CreateThread and starops:CreateChat and list BOTH resource ARNs: acs:starops:*:*:digitalemployee/<employee-id> and the same ARN plus /* (sub-resources; measured 2026-09-14, leaving it out is still refused, and adding it made the same key pair work immediately -- that one ARN was the whole gap). The region and account-id positions are deliberately left as *:* because that is the shape we measured working; we have not measured the narrowed form. Then actually GRANT that policy to the RAM user, and after any edit confirm the version in effect is the new one. Without it this page still reports configured and only the first question is refused with a 403." },
  "admin.aliyun.steps.s3": { zh: "把 AccessKey ID / Secret 复制到上面并保存 —— 务必在关闭那个页面之前做，Secret 只显示一次。", en: "Copy the AccessKey ID and Secret into the form above and save -- do it before closing that page, since the secret is shown only once." },
  "admin.aliyun.steps.order": { zh: "顺序不硬(阿里云那边不校验我们)，但有一件事不可逆:Secret 关页面就没了。另外要知道:**「只读」不等于「数字员工看不到敏感数据」，但这副 AK 也不是无关紧要的** —— 内置数字员工按官方权限配置页的口径**继承调用者权限**，所以这副 AK 的策略就是它权限上限的一半(这才是「只挂 AliyunSTAROpsReadOnlyAccess 一条、别挂账号级只读」的真正理由);而它读资源清单那一段走 STAROps / 云监控自己的资源中心、**不花这副 AK**，那一半由纳管进去的资源范围决定，在这副 AK 上叠 Deny 收不住。⚠️ 内置员工**没有自己的角色**可改(实测 roleArn 为空)，「去改员工角色」只对自建员工成立。", en: "The order is not hard here (nothing on the Alibaba Cloud side validates us), but one thing is irreversible: the secret is gone once you close that page. Also worth knowing: read-only does not mean the digital employee cannot see sensitive data -- and this key pair is not irrelevant either. Per Alibaba Cloud's own permission-configuration page a built-in digital employee inherits the CALLER's permissions, so the policy on this key pair is half of its permission ceiling (that is the real reason to attach AliyunSTAROpsReadOnlyAccess only and never account-wide read-only). The part where it reads a resource inventory goes through STAROps' / CloudMonitor's own entity store and does not consume this key; that half is decided by which resources are onboarded there, and no Deny policy on this key narrows it. Note a built-in employee has no role of its own to tighten (measured: an empty roleArn) -- the adjust-the-employee-role path exists for custom employees only." },
  "admin.aliyun.guideTitle": { zh: "配置阿里云只读凭据", en: "Set up read-only Alibaba Cloud credentials" },
  "admin.aliyun.guideSub": { zh: "全程只有一个方向:在阿里云控制台建一个只读 RAM 用户，把它的 AccessKey 复制到本页。我们这边没有任何要交给阿里云的地址。", en: "This flow only goes one way: create a read-only RAM user in the Alibaba Cloud console and copy its AccessKey into this page. Nothing of ours has to be handed to Alibaba Cloud." },
  // ── STAROps 数字员工（「新对话」里第三个对话对象的全部配置）─────────────────
  // 这一段的文案有一件事必须说清:**答话的是客户自己在阿里云上的数字员工**，NotiOps 只是
  // 把问题转过去。不说清，客户会把 STAROps 的结论当成 NotiOps 的结论，出错时找错人核实。
  // en 一律写 "Alibaba Cloud"（与本页其余 admin.aliyun.* 同一个品牌名，不要混用 "Aliyun"）。
  "admin.aliyun.so.title": { zh: "STAROps 数字员工", en: "STAROps digital employee" },
  "admin.aliyun.so.sub": {
    zh: "填上数字员工 ID，「新对话」里就会多出一个可选的对话对象「阿里云 STAROps」。选它之后，问题原文会带着上面那副只读密钥发到你自己的 STAROps 数字员工，**回答由它给出**，不经过 NotiOps 的模型 —— 所以这条路径在我们这边不消耗 token，用量记在你自己的阿里云账号上。",
    en: "Fill in a digital employee ID here and a third conversation object, \"Alibaba Cloud STAROps\", becomes selectable when starting a new conversation. Pick it and your question is signed with the read-only key above and sent to your own STAROps digital employee, which produces the answer -- none of it passes through a NotiOps model, so this path consumes no tokens on our side and its usage is billed to your own Alibaba Cloud account.",
  },
  // 这两句写的是**对话那一侧看得见的后果**，而不是又一个"已配置/未配置"：管理员在这一页
  // 关心的唯一问题是"客户现在能不能选它"。置灰(而不是隐藏)是实情，别写成"不出现"。
  "admin.aliyun.so.configured": { zh: "已接入 —— 新对话里可以选「阿里云 STAROps」", en: "Ready -- \"Alibaba Cloud STAROps\" can be picked in a new conversation" },
  "admin.aliyun.so.notConfigured": { zh: "未接入 —— 新对话里那一段是置灰的", en: "Not ready -- that segment is greyed out in new conversations" },
  // 🔴 2026-09-13 现网配置时改名：原来叫「数字员工名称」，**这个说法是错的**。
  //    要填的是 STAROps 控制台里那个 **ID**（内置员工形如 `apsara-ops`，实测过），不是它的
  //    显示名称（`GetDigitalEmployee` 的 `displayName` 与 `name` 是两个字段）。写「名称」会把客户直接推向唯一
  //    那个我们诊断不了的错误：阿里云对不存在的员工回一个语义为空的 404
  //    `DigitalEmployeeNotExist`，界面只能说"连不上"，指不到真因。
  //    我们自己的代码就是这两件事不同的证据：`starops_chat.mjs` 里连上以后显示的是
  //    `emp.displayName || emp.name` —— displayName 与 name 是 GetDigitalEmployee 回的
  //    两个不同字段，而我们请求里发出去的是 name。
  //    ⚠️ 只改**文案**：存储键仍是 `starops_employee`、阿里云的入参仍叫 `digitalEmployeeName`
  //    （逐字抄他们的 API，别为了对齐文案去改线上字段名，那会把已存的配置读空）。
  "admin.aliyun.so.employee": { zh: "数字员工 ID", en: "Digital employee ID" },
  "admin.aliyun.so.employeeHint": {
    zh: "STAROps 控制台里那个数字员工的 **ID**（内置员工形如 `apsara-ops`），**不是给人看的显示名** —— 如果控制台另外显示了一个便于阅读的名字，填那个是**连不上**的。只允许字母、数字、点、连字符和下划线，**大小写要完全一致** —— 不能有空格或斜杠。填错时阿里云回的是一个语义为空的 404，界面只能说「连不上」，指不到真因，所以请对着控制台复制粘贴。",
    en: "The digital employee's **ID** as shown in the STAROps console (a built-in one looks like `apsara-ops`) -- **not the human-readable display name**: if the console also shows a friendlier name for it, filling that in does not connect. Letters, digits, dot, hyphen and underscore only, matching case exactly -- no spaces or slashes. A wrong value comes back from Alibaba Cloud as a semantically empty 404 that we can only report as \"cannot reach it\", so copy it from the console rather than typing it.",
  },
  "admin.aliyun.so.region": { zh: "STAROps 接口地域", en: "STAROps API region" },
  "admin.aliyun.so.regionHint": {
    zh: "STAROps 服务**只有这两个地域**，所以这里是下拉而不是输入框。要选你的数字员工所在的那个。它与上面那个「默认地域」是两件事:那个是读你阿里云资源用的(可以是 cn-hangzhou)，这个是 STAROps 自己的接口地址。选错了同样只表现为一个空 404，很容易被误读成员工 ID 填错。",
    en: "STAROps exists in these two regions only, which is why this is a dropdown rather than a text field. Pick the one your digital employee lives in. It is not the same thing as the default region above: that one is used to read your Alibaba Cloud resources (it may well be cn-hangzhou), while this one is the STAROps API endpoint itself. A wrong choice here also surfaces as an empty 404 and is easily misread as a wrong employee ID.",
  },
  "admin.aliyun.so.workspace": { zh: "工作空间 ID（可留空）", en: "Workspace ID (optional)" },
  "admin.aliyun.so.workspaceHint": {
    zh: "数字员工排查时使用的工作空间，从 STAROps 控制台复制。留空就不传这一项，由数字员工按它自己的默认设置来 —— 大多数部署留空即可。这个值只在本页(管理员)显示，不进日志、也不会出现在非管理员的接口响应里。",
    en: "The workspace the digital employee works in; copy it from the STAROps console. Leave it empty to omit it and let the employee use its own default -- that is right for most deployments. This value is shown only here, to admins; it is never logged and never appears in non-admin API responses.",
  },
  // 🔴 「项目」必须点明是**日志服务(SLS)**的 project：阿里云上"项目"这个词至少有三层意思，
  //    写成笼统的"项目名"客户会填一个业务项目名，然后收到一个查不到日志的空回答。
  "admin.aliyun.so.project": { zh: "日志服务（SLS）项目名（可留空）", en: "Log Service (SLS) project (optional)" },
  "admin.aliyun.so.projectHint": {
    zh: "这里填的是**日志服务(SLS)**里的 Project 名，不是泛指的「项目」—— 数字员工查日志时在这个 Project 下找。留空就不传，由它自己决定查哪个。",
    en: "This is the Project name in Log Service (SLS), not a generic \"project\" -- it is where the digital employee looks when it reads logs. Leave it empty to omit it and let the employee decide.",
  },
  "admin.aliyun.so.optionalPh": { zh: "可留空", en: "Optional" },
  "admin.aliyun.so.required": {
    zh: "四项里**只有「数字员工 ID」必填**:地域有默认值，工作空间与项目留空就不传。这一段与上面的凭据共用同一个保存按钮 —— 没有「配了一半」的中间态:缺密钥时，填了员工 ID 对话里也仍然是置灰的。",
    en: "Of the four, only the digital employee ID is required: the region has a default, and an empty workspace or project is simply not sent. This section shares the single Save button with the credentials above, so there is no half-configured state -- without a key pair, filling in an employee ID still leaves that segment greyed out.",
  },
  // 🔴 原名「添加组织外账号(跨 Payer)」对一大类客户是**错的**：
  //    partner-resold 客户手里没有 payer 账号、系统部署在某个 linked account
  //    上，他要加的 456 与部署账号 123 **在同一个组织里** —— 只是他没有管理
  //    账号权限。看到「组织外」他会以为这条路不适用自己。
  //    判据不是「在不在同一组织」，而是「有没有管理账号权限」。
  "admin.xpayer.title": { zh: "手动接入账号（不需要管理账号权限）", en: "Manual onboarding (no management-account access needed)" },

  // ── 跨账号**巡检**的前置（2026-08-25）──
  //
  // 与上面的接入 / DA 关联是独立的两件事：那些让账号「接进来」，
  // 这些让**巡检**能真的采到它。
  //
  // 🔴 文案里必须说清「巡检共用系统账号的一个 space」—— 否则客户会去
  //    成员账号自己的 space 里找 monitor account 的设置，而那里没有。
  "admin.inspxacct.title": {
    zh: "巡检的跨账号前置", en: "Cross-account prerequisites for inspection" },
  "admin.inspxacct.desc": {
    zh: "巡检要采到这个账号，需要下面两件。① 是必需的，缺了整轮巡检直接失败；② 影响 AI 判读能挖多深，缺了判读仍会出结论。两个都要账号所有者在自己账号里部署 CloudFormation，我们代不了。",
    en: "Two independent things are needed. ① is required — without it the whole inspection run fails. ② affects how deep the AI analysis can dig; without it the analysis still concludes. Both require the account owner to deploy CloudFormation in their own account.",
  },
  "admin.inspxacct.step1": { zh: "采集角色（必需）", en: "Collection role (required)" },
  "admin.inspxacct.step1Hint": {
    zh: "巡检用它 AssumeRole 进目标账号读 RDS / ElastiCache / CloudWatch。接入时那个 CloudFormation 栈已经建好它了（同 Org 的一键接入也一样），保存账号时会自动 AssumeRole 验一次。显示缺失说明栈是老模板部署的、或者部署时把 CreateCollectionRole 选成了 no —— 那就用下面的链接补一个栈。",
    en: "Inspection assumes it to read RDS / ElastiCache / CloudWatch in the target account. The onboarding CloudFormation stack already creates it (same for one-click onboarding), and saving the account verifies it automatically. If it shows missing, the stack predates that change or was deployed with CreateCollectionRole=no - use the link below to add it.",
  },

  "admin.inspxacct.step2": {
    zh: "关联进巡检 Agent Space（可选）", en: "Link into the inspection agent space (optional)" },
  "admin.inspxacct.step2Hint": {
    zh: "让 AI 判读能主动查目标账号的 Performance Insights / 事件，不只看我们打包进去的指标。成员账号那一侧的角色已经由接入的那个栈建好，剩下的关联是系统账号里的一次 API 调用 —— 点「一键关联」即可，不用进 DevOps Agent 控制台。\n\n不做这一步巡检照常采集和判定，只是判读少了主动深挖那一半。",
    en: "Lets the AI analysis query Performance Insights and events in the target account directly, instead of only the metrics we package for it. The role on the member side is already created by the onboarding stack; linking it is a single API call in the system account - just click Link, no console trip needed.\n\nWithout this, inspection still collects and scores normally; the analysis just cannot dig deeper on its own.",
  },

  "admin.inspxacct.spaceLabel": { zh: "巡检 Agent Space", en: "Inspection agent space" },
  // 🔴 两步在**不同账号**里操作 —— 这是跨账号流程最容易搞错的一件事。
  //    徽章直接写出账号号码，不要只说「目标账号」/「系统账号」
  //    （客户手里可能有好几个账号，"系统账号"是哪个他未必记得）。
  "admin.inspxacct.inTarget": { zh: "在此账号操作 →", en: "do this in →" },
  "admin.inspxacct.inSystem": { zh: "在系统账号操作 →", en: "do this in the system account →" },
  "admin.inspxacct.copyBtn": { zh: "复制", en: "Copy" },
  "admin.inspxacct.copied": { zh: "已复制", en: "copied" },
  "admin.inspxacct.copyFailed": {
    zh: "复制失败（浏览器不允许访问剪贴板）—— 请手动选中复制。",
    en: "Copy failed (clipboard blocked) — please select and copy manually." },
  // 🔴 第②步是在 AWS 控制台里做的，做完必须有办法让状态灯更新 ——
  //    这个按钮是那一步唯一的反馈渠道。
  "admin.inspxacct.recheckBtn": { zh: "重新检查", en: "Re-check" },
  "admin.inspxacct.stackBtn": { zh: "生成部署链接", en: "Get deploy link" },
  "admin.inspxacct.stackOpen": {
    zh: "在目标账号打开 CloudFormation 部署 ↗",
    en: "Open CloudFormation in the target account ↗" },
  "admin.inspxacct.stackHint": {
    zh: "⚠️ 用**目标账号**的控制台登录后再点这个链接（不是系统账号）。参数已经填好，直接下一步到底、勾选 IAM 确认框即可。链接 12 小时内有效。部署完回来点「验证并登记」。",
    en: "⚠️ Sign in to the TARGET account's console before opening this link (not the system account). Parameters are pre-filled — just proceed and tick the IAM acknowledgement. Link valid for 12h. Come back and click Verify afterwards.",
  },
  "admin.inspxacct.verifyBtn": { zh: "验证并登记采集角色", en: "Verify & register role" },
  "admin.inspxacct.verifyOk": { zh: "AssumeRole 通过，已登记", en: "AssumeRole succeeded, registered" },
  "admin.inspxacct.done": { zh: "已完成", en: "done" },
  "admin.inspxacct.missingRequired": { zh: "缺失（巡检会失败）", en: "missing (inspection will fail)" },
  "admin.inspxacct.missingOptional": { zh: "未关联（判读会降级）", en: "not linked (analysis degraded)" },
  // per-account 巡检 space（2026-11-05 多账号审查 C-5）：判读派进成员**自己的**巡检 space。
  "admin.inspxacct.ownSpace": { zh: "在它自己的巡检 Space", en: "in its own inspection space" },
  "admin.inspxacct.noOwnSpace": {
    zh: "没有巡检 Space（成员栈是旧模板或回填漏了，判读跑不了）",
    en: "no inspection space (old member stack or missing backfill; analysis cannot run)",
  },
  // ⚠️ 「查不到」与「没关联」必须分开：前者去查我们的权限，后者去关联。
  "admin.inspxacct.unknown": { zh: "查不到（不等于未关联）", en: "unknown (not the same as unlinked)" },
  "admin.inspxacct.mismatch": {
    zh: "⚠️ 已登记的 ARN 与模板会建出来的不一致 —— 可能贴错了，或换过部署账号。AssumeRole 会一直失败：",
    en: "⚠️ The registered ARN differs from what the template creates — wrong paste, or the deployment account changed. AssumeRole will keep failing:",
  },
  // 折叠标题上的状态徽章。三档，因为①与②的**后果量级不同**：
  // ①缺失 = 整轮巡检失败（阻塞）；②未关联 = 判读少了主动深挖那一半（降级）。
  // 🔴 客户 2026-08-27 原话：「做成这么小的一行，而且还自动折叠起来了，
  //    我都没有发现，以为已经完全配置好了」—— 折叠且不显示状态 = 「这里没事」。
  "admin.inspxacct.headBlocking": {
    zh: "缺采集角色 · 巡检会失败", en: "collection role missing - inspection will fail",
  },
  "admin.inspxacct.headDegraded": {
    zh: "判读未关联 · 会降级", en: "analysis not linked - degraded",
  },
  "admin.inspxacct.headReady": { zh: "已就绪", en: "ready" },
  "admin.inspxacct.whyToggle": {
    zh: "这两件事分别是什么、角色 ARN 是哪些",
    en: "What these two are, and which role ARNs",
  },
  "admin.inspxacct.tmplBtn": { zh: "生成模板 URL", en: "Get template URL" },
  // 🔴 ①缺失时的唯一下一步。采集角色已经合并进接入用的那个模板，所以缺它
  //    意味着**那个栈是旧模板部署的** —— 正确动作是 update 已有栈，不是再建
  //    一个（Launch Stack URL 是 create/review，会去建第二个栈）。
  // ⚠️ 拿不到成员账号里那个栈的 stackId（跨账号），给不了 update 深链，
  //    所以给模板 URL + 三步指令。
  "admin.inspxacct.updateStackHint": {
    zh: "采集角色现在由接入时那个 CloudFormation 栈一并建出来 —— 显示缺失说明"
      + "那个栈是这次改动之前部署的，更新一次就能同时补齐①和②。\n"
      + "在账号 {account} 的 CloudFormation 里选中栈 {stack} → 更新 → "
      + "替换现有模板 → 粘贴下面这个 S3 URL → 两个新参数保持预填值 → 更新。"
      + "完成后点上面①的「验证并登记采集角色」。",
    en: "The collection role is now created by the same onboarding CloudFormation "
      + "stack - showing missing means that stack predates this change. Updating "
      + "it once satisfies both steps.\nIn account {account}, open CloudFormation, "
      + "select stack {stack} -> Update -> Replace existing template -> paste the "
      + "S3 URL below -> keep the prefilled values for the two new parameters -> "
      + "Update. Then click Verify in step 1 above.",
  },
  "admin.inspxacct.assocBtn": { zh: "一键关联", en: "Link now" },
  // 🔴 客户 2026-08-27 原话：「我也不懂什么叫一键关联，关联的是什么？谁来操作？」
  //    「一键关联」这四个字既没说做什么、也没说谁在做。徽章说了「在系统账号操作」，
  //    但那回答的是「在哪」不是「谁」—— 客户合理地以为要他自己去那个账号操作。
  "admin.inspxacct.assocTip": {
    zh: "由 NotiOps 代做，你不用进控制台。做的是控制台「添加辅助云来源」向导的"
      + "最后一步（第 7 步「连接到代理」）：把这个账号的角色注册到系统账号的巡检"
      + "Agent Space 上。前 6 步（建 IAM 角色 + 抄信任策略）已经由接入时那个"
      + "CloudFormation 栈做完了。",
    en: "NotiOps does this for you - no console needed. It performs the last step "
      + "of the console's \"add secondary cloud source\" wizard (step 7, \"connect "
      + "to agent\"): registering this account's role on the inspection agent space "
      + "in the system account. Steps 1-6 (creating the IAM role and pasting the "
      + "trust policy) were already done by the onboarding CloudFormation stack.",
  },
  // 🔴 「已登记但对不上」是独立的一态，不能显示成「已完成」。
  //    登记的 ARN 与模板会建的不一致 = 贴错过账号 / 换过部署账号，
  //    两种都会让 AssumeRole 永远失败，而每一轮巡检都在后台失败一次。
  "admin.inspxacct.mismatchShort": {
    zh: "已登记但与预期不符（巡检会失败）",
    en: "registered but does not match (inspection will fail)",
  },
  "admin.inspxacct.assocOk": {
    zh: "已关联进巡检 Agent Space",
    en: "Linked into the inspection agent space",
  },
  "admin.inspxacct.assocExists": {
    zh: "本来就已关联（没有重复创建）",
    en: "Already linked (nothing created)",
  },
  // 🔴 `invalid` 与「未关联」是两回事：关联建了，但成员账号里那个角色不存在
  //    或信任策略不对 —— DA assume 不进去。显示成「已关联」会掩盖它。
  "admin.inspxacct.assocInvalid": {
    zh: "关联已建但校验为 invalid —— 目标账号里那个角色不存在或信任策略不对。"
      + "去目标账号确认接入栈里的 InspectionMonitorRole 建出来了（部署时 "
      + "InspectionAgentSpaceArn 留空就不会建），然后再点一次「重新检查」。",
    en: "Linked but validation says invalid - the role in the target account is "
      + "missing or its trust policy does not match. Check that the onboarding "
      + "stack created InspectionMonitorRole (it is skipped when "
      + "InspectionAgentSpaceArn is left empty), then re-check.",
  },
  "admin.inspxacct.assocPending": {
    zh: "关联待确认 —— 稍等几秒再点「重新检查」（IAM 角色刚建完需要传播）。",
    en: "Link pending confirmation - wait a few seconds and re-check (a freshly "
      + "created IAM role takes a moment to propagate).",
  },
  "admin.inspxacct.noSpace": {
    zh: "🔴 读不到巡检 Agent Space ID —— 主栈的 InspectionAgentSpaceId 没注入到 BFF，重新部署 NotiOpsBackendStack 与 WebChatStack。",
    en: "🔴 Inspection agent space ID unavailable — the main stack's InspectionAgentSpaceId is not wired into the BFF. Redeploy NotiOpsBackendStack and WebChatStack.",
  },
  // ③ 是 2026-10-11 补的：组织管理账号那一行的 `admin.accounts.mgmtAcctHint` 把人指到这里，
  //    这句却说「两种情况」，两段文案互相打架。纯文本渲染（AdminPanel 直接 `{t(...)}`），
  //    原来 zh 里的 `**那个账号**` 会把星号原样显示，顺手去掉。
  "admin.xpayer.desc": { zh: "这几种情况都走这条：① 账号不在本组织；② 在同一组织但你没有管理账号权限（例如 partner-resold，手里只有 linked account）；③ 委派管理员部署时的组织管理账号本身（StackSets 下发不到它，那一行没有「一键接入」）。流程：输入账号 ID → 生成 CloudFormation 链接 → 用那个账号登录控制台部署 → 把 Outputs 回填到这里。全程不需要 Organizations 权限。", en: "Use this in any of these cases: (1) the account is outside this organization; (2) it is in the same organization but you lack management-account access (e.g. partner-resold, you only hold linked accounts); (3) it is the organization's management account itself in a delegated-administrator deployment (StackSets cannot deploy to it, so its row has no \"Onboard\" button). Flow: enter account ID → generate a CloudFormation link → sign in AS THAT ACCOUNT and deploy → paste the Outputs back here. No Organizations permissions required." },
  "admin.xpayer.acctLabel": { zh: "目标账号 ID (12 位)", en: "Target account ID (12 digits)" },
  "admin.xpayer.invalidId": { zh: "账号 ID 格式错误(需 12 位数字)", en: "Invalid account ID (must be 12 digits)" },
  "admin.xpayer.genBtn": { zh: "生成链接", en: "Generate link" },
  "admin.xpayer.copyLink": { zh: "复制 Launch Stack 链接", en: "Copy the Launch Stack link" },
  "admin.xpayer.copied": { zh: "已复制。发给目标账号管理员，用目标账号登录后打开。", en: "Copied. Send it to the target account admin — open it while signed in to the target account." },
  "admin.xpayer.stackHint": { zh: "将此链接发给目标账号管理员,用【目标账号】登录后在其 AWS 控制台一键部署;完成后把 Stack Outputs 里的 AgentSpaceId 和 TriggerRoleArn 贴回下方。⚠️ 别自己点开 —— 链接用打开者当前登录的账号建栈,在这里点开会把栈建进部署账号。", en: "Share this link with the target account admin to deploy while signed in to the TARGET account; once done, paste the AgentSpaceId and TriggerRoleArn from the Stack Outputs below. Do not open it yourself — the link deploys into whichever account the opener is signed in to." },
  "admin.xpayer.saveBtn": { zh: "保存并激活", en: "Save & activate" },
  // 🔴 **别再写「（可选）」。** 2026-08-31 实机接入时用户明确反馈「我被误导了」。
  //
  //    「可选」只对一种人成立：栈是**旧版**、Outputs 里压根没有
  //    `InspectionAgentSpaceId` 这一项。而任何部署**当前**模板的人，那个 Output
  //    就摆在栈的 Outputs 页上 —— 对他们来说这是必填，留空唯一的效果是把这个
  //    账号的 AI 判读整个关掉。
  //
  //    而留空是**静默**的：写侧不拒、不 warning，那个字段直接不进
  //    UpdateExpression（`member_accounts.mjs` 的 `inspectSpaceId ? ... : ""`）。
  //    表现是巡检看板上 finding 照出、每条旁边的判读永远空着，
  //    而看板上「判读为空」与「DA 说这条没问题」长得一样。
  //
  // ⇒ 标签改成「必填」，把「旧版模板可留空」降级成提示里的一句例外。
  //   ⚠️ **不能**直接做成表单必填校验 —— 那会把旧模板的存量账号挡在门外，
  //     而他们除了重新部署栈别无他法。所以是「文案上必填 + 校验上允许空」。
  "admin.xpayer.inspectSpaceLabel": {
    zh: "巡检 Agent Space ID（必填）",
    en: "Inspection Agent Space ID (required)" },
  "admin.xpayer.inspectSpaceHint": {
    zh: "填模板输出里的 InspectionAgentSpaceId（与上面那个 Agent Space ID 是**两个不同**的值）。"
      + "🔴 留空 = 这个账号不做 AI 判读：采集与确定性规则照跑、finding 照出，"
      + "但每条 finding 旁边的判读永远是空的，而看板上「判读为空」与「DA 说这条没问题」长得一样。"
      + "排障不受影响。只有一种情况该留空：你的栈是旧版模板、Outputs 里没有这一项 —— 那要重新部署栈才有。",
    en: "Paste the InspectionAgentSpaceId output (a **different** value from the Agent Space ID above). "
      + "Leaving it empty disables AI judgment for this account: collection and rule-based findings still run, "
      + "but every finding's analysis stays empty -- and on the dashboard \"no analysis\" looks exactly like "
      + "\"the agent found nothing wrong\". Troubleshooting is unaffected. The only reason to leave it empty is "
      + "an older template whose Outputs do not expose it -- redeploy the stack to get it." },
  "admin.xpayer.saved": { zh: "已保存并激活", en: "Saved and activated" },
  "admin.xpayer.testBtn": { zh: "测试连接", en: "Test connection" },
  "admin.xpayer.testOk": { zh: "✅ 连接成功", en: "✅ Connection successful" },
  "admin.accounts.onboardTitle": { zh: "成员账号接入", en: "Member account onboarding" },
  "admin.accounts.onboardDesc": { zh: "组织内账号一键接入：自动下发只读采集角色 + DevOps/PHD 事件转发（CloudFormation StackSets），完成后自动登记并启用。", en: "One-click onboarding for organization accounts: provisions the read-only role + DevOps/PHD event forwarding via CloudFormation StackSets, then registers and enables the account." },
  "admin.accounts.colAccount": { zh: "账号", en: "Account" },
  "admin.accounts.colStatus": { zh: "接入状态", en: "Status" },
  "admin.accounts.colRegions": { zh: "采集 Region", en: "Regions" },
  "admin.accounts.colAction": { zh: "操作", en: "Action" },
  "admin.accounts.stActive": { zh: "已接入", en: "Onboarded" },
  "admin.accounts.stProvisioning": { zh: "接入中…", en: "Provisioning…" },
  "admin.accounts.stFailed": { zh: "接入失败", en: "Failed" },
  "admin.accounts.stRegistered": { zh: "已登记（未启用）", en: "Registered (disabled)" },
  "admin.accounts.stNone": { zh: "未接入", en: "Not onboarded" },
  "admin.accounts.onboardBtn": { zh: "一键接入", en: "Onboard" },
  "admin.accounts.retryBtn": { zh: "重试接入", en: "Retry" },
  // 🔴 `*` 那句提示是这个字段的**全部**用户文档。没有它的话「怎么让它扫
  //    全部 region」在界面上无从得知（2026-08-29 之前巡检恒扫全部、压根不
  //    读这个字段，客户填 us-east-1 保存成功，第二天报告里冒出 eu-west-1 的
  //    finding，回来改这个框改成什么都没用）。现在它生效了，代价是「全部」
  //    要显式表达 —— 就是这个 `*`。
  "admin.accounts.regionsPrompt": {
    zh: "NotiOps 只在这些 region 里巡检该账号的资源并采集指标（逗号分隔，如 us-east-1,us-east-2）。填 * 表示全部 region；留空默认 us-east-1。改动下一轮巡检生效。",
    en: "NotiOps inspects this account's resources and collects metrics only in these regions (comma-separated, e.g. us-east-1,us-east-2). Use * for all regions; empty defaults to us-east-1. Takes effect on the next inspection run." },
  "admin.accounts.regionsSaved": { zh: "巡检范围已更新", en: "Inspection scope updated" },
  /* ── 巡检范围字段行（2026-09-07 UX 重做）──
     原「改 Region」是个长得像状态徽章的悬空按钮（regionsEdit 键已随之退役）：
     动作与数据分离、动词悬空、说明藏在编辑态。现在值有名字（巡检范围）、
     编辑挂在值旁边、说明常驻（ⓘ + 编辑器内）。 */
  "admin.accounts.scopeLabel": { zh: "巡检范围", en: "Inspection scope" },
  "admin.accounts.scopeAll": { zh: "全部 region (*)", en: "All regions (*)" },
  "admin.accounts.scopeEditBtn": { zh: "编辑", en: "Edit" },
  "admin.accounts.scopeHint": { zh: "NotiOps 在这些 region 里发现并巡检该账号的资源（RDS / Aurora / ElastiCache）并采集监控指标。这不会改动账号里的任何资源。填 * 表示全部 region；改动下一轮巡检生效。", en: "NotiOps discovers and inspects this account's resources (RDS / Aurora / ElastiCache) and collects metrics in these regions only. It changes nothing inside the account. Use * for all regions; takes effect on the next inspection run." },
  "admin.accounts.scopeHintDeploy": { zh: "NotiOps 在这些 region 里发现并巡检本账号（系统部署所在账号）的资源并采集指标。不配置时默认扫全部 region —— 本账号是系统家底所在，漏扫的代价比多扫大，收窄是显式动作。改动下一轮巡检生效。", en: "NotiOps discovers and inspects this account's (the deployment account's) resources and collects metrics in these regions. When unset it defaults to ALL regions - narrowing is an explicit action. Takes effect on the next inspection run." },
  "admin.accounts.scopePromptDeploy": { zh: "部署账号的巡检范围（逗号分隔，如 ap-northeast-1,us-east-1）。填 * = 扫全部 region（不配置时的默认）。改动下一轮巡检生效。", en: "Inspection scope of the deployment account (comma-separated, e.g. ap-northeast-1,us-east-1). Use * to scan all regions (the default when unset). Takes effect on the next inspection run." },
  "admin.accounts.deployRowTitle": { zh: "部署账号", en: "Deployment account" },
  "admin.accounts.deployRowBadge": { zh: "本账号", en: "This account" },
  "admin.accounts.deployRowBadgeTip": { zh: "NotiOps 系统部署所在的账号。它不属于「成员接入」（数据天然可见、没有可下线的资源），这里只提供巡检范围的配置。", en: "The account NotiOps is deployed in. It is not a 'member onboarding' (its data is natively visible; nothing to offboard) - only its inspection scope is configurable here." },
  /* ── 账号显示名（alias）─────────────────────────────────────────────────
     🔴 这几条为什么重要：`account_name` / `account_alias` 此前**只在接入那一刻
        写一次**，来源是 `organizations:DescribeAccount` 的 Account.Name。
        跨组织接入的账号那个调用拿不到东西（账号不在本组织里）→ 两个字段都空
        → 客户在账号选择器和 IM 推送里看到的是**十二位数字**，
        而他手里可能有五个这样的账号。 */
  "admin.accounts.aliasEdit": { zh: "改名", en: "Rename" },
  "admin.accounts.aliasHint": {
    zh: "改这个账号在选择器、看板和 IM 推送里显示的名字。不动任何 AWS 资源。",
    en: "Change how this account is labelled in the selector, dashboards and IM "
      + "pushes. Touches no AWS resources.",
  },
  "admin.accounts.aliasManual": { zh: "自定义名", en: "Custom name" },
  "admin.accounts.aliasManualHint": {
    zh: "这个名字是在这里手填的，不是 AWS Organizations 里的账号名 —— "
      + "在 AWS 控制台里搜不到它。排查时请用下面那个 12 位账号号。",
    en: "This label was set here, not in AWS Organizations - you will not find "
      + "it in the AWS console. Use the 12-digit account ID below when "
      + "troubleshooting.",
  },
  "admin.accounts.aliasPrompt": {
    zh: "影响：账号选择器、各看板的账号列、IM 推送的标题标签、调查记录的账号名。\n"
      // 🔴 「留空 = 清空」这条必须说 —— 否则清空之后回退成什么完全不可预测。
      + "留空 = 清空自定义名，回退成 AWS Organizations 里的账号名"
      + "（取不到时显示 12 位账号号）。\n"
      // 🔴 这条不说的话客户改完会去 DevOps Agent 控制台找那个新名字，找不到，
      //    然后以为保存失败了、反复重试。space 创建时名字就定死了，没有 rename API。
      + "⚠️ 不会重命名已经建好的 DevOps Agent space —— 那个名字在创建时就定死了。\n"
      + "最多 64 个字符；不能是纯数字（列表里显示成「名字 · 账号号」，"
      + "两串数字并排分不出哪个是账号号）。",
    en: "Affects: the account selector, the account column on every dashboard, "
      + "the IM push title label and the account name on investigation records.\n"
      + "Leave empty to clear the custom name and fall back to the AWS "
      + "Organizations account name (or the 12-digit ID if unavailable).\n"
      + "Note: this does NOT rename an existing DevOps Agent space - that name "
      + "is fixed at creation time.\n"
      + "Max 64 characters; cannot be all digits (the list renders "
      + "\"name - account id\", and two number strings side by side are "
      + "indistinguishable).",
  },
  "admin.accounts.aliasSaved": {
    zh: "显示名已更新 —— 选择器、看板和 IM 推送的标签都改好了。",
    en: "Name updated - the selector, dashboards and IM push labels all reflect it.",
  },
  /* 🔴 `da#` 行不存在（只做了接入、还没做 DevOps Agent 关联）时后端跳过那一行，
        也就是 IM 推送里那个账号的标签**没有变**。两种结果在列表上长得一样，
        所以必须分成两条文案。 */
  "admin.accounts.aliasSavedNoPush": {
    zh: "显示名已更新（选择器与看板）。\n"
      + "⚠️ IM 推送的标签**没有改** —— 这个账号还没做 DevOps Agent 关联，"
      + "推送里用的仍然是「账号 <账号号>」。做完关联后再改一次名即可。",
    en: "Name updated for the selector and dashboards.\n"
      + "Note: the IM push label was NOT changed - this account has no DevOps "
      + "Agent association yet, so pushes still use \"account <id>\". "
      + "Rename again after associating.",
  },
  // 🔴 存量账号的升级信号（per-account agent space 之后）。
  //    不显示它的后果：那些账号采集照跑、花 GetMetricData，而判读永远为空，
  //    而看板上「N 条未做根因分析」与「DA 说这些没问题」长得一样。
  "admin.accounts.needsUpdate": { zh: "待更新栈", en: "Stack update needed" },
  "admin.accounts.outOfOrg": { zh: "组织外", en: "Outside organization" },
  "admin.accounts.outOfOrgHint": {
    zh: "这个账号不在部署账号所属的 AWS Organizations 里，是通过「跨 Payer 接入」"
      + "手动加进来的。它照常被巡检采集与判读，但一键接入走 StackSet，覆盖不到它，"
      + "所以不显示。「下线」只删 NotiOps 这边的登记，它账号里的栈要去它自己的"
      + " CloudFormation 控制台删；调整部署内容也在那里改那个栈。",
    en: "This account is not in the deployment account's AWS Organizations; it was "
      + "added manually via cross-payer onboarding. It is collected and analyzed "
      + "normally, but one-click onboarding goes through StackSets and cannot reach it, "
      + "so it is not shown. \"Offboard\" only removes NotiOps's registration; delete the "
      + "stack in that account's own CloudFormation console, and change what is deployed "
      + "there the same way.",
  },
  // 🔴 组织管理账号：只有「从 StackSets 委派管理员账号部署」时这一行才会出现。
  //    CloudFormation **不会**把 stack 部署到管理账号（即使它在被 target 的 OU 里），
  //    所以一键接入按钮对它不渲染 —— 而不渲染必须解释，否则运维看到的是
  //    「这一行有账号、有区域、没有按钮」，会当成界面坏了。
  // 🔴 2026-10-11 改：原文让人「先在管理账号里手工部署 member-account-onboarding.yaml，再用
  //    「手动接入账号」登记」—— 照做必回滚。手动接入的链接写死 `param_CreateCollectionRole=yes`
  //    （bff/web-chat/member_accounts.mjs::generateLaunchStackUrl），member-devops-agent.yaml 于是也建
  //    `notiops-idle-detection-role-<系统账号>`，与 onboarding 那份**同名** ⇒ 后部的那个
  //    EntityAlreadyExists、整栈回滚；两份的事件转发规则名字不同、不报错，但都建会把每个调查事件
  //    投两次。口径与 docs/DEPLOYMENT.md §0.1.2 那段 🔴、setup.sh 委派管理员分支的提示一致。
  "admin.accounts.mgmtAcct": { zh: "管理账号", en: "Management account" },
  "admin.accounts.mgmtAcctHint": {
    zh: "这是本组织的 AWS Organizations 管理账号。CloudFormation StackSets 不会把栈部署到"
      + "管理账号（即使它在下发范围里），所以一键接入对它不可用，那个按钮不显示。"
      + "要让 NotiOps 查这个账号，只用下方「手动接入账号」：「生成链接」→ 用管理账号登录部署"
      + "那个栈 → 回填 Stack Outputs →「测试连接」→「保存并激活」，采集角色由那个栈一并建好。"
      + "别再手工部署 member-account-onboarding.yaml：两个栈建同名采集角色，后部署的那个会报"
      + " EntityAlreadyExists、整栈回滚。已经部署过的话，在 quick-create 页把 CreateCollectionRole"
      + " 改成 no；那个栈建了事件转发的话，DevOpsEventBusArn 也清空（否则每个调查事件投两次）。",
    en: "This is the AWS Organizations management account. CloudFormation StackSets never "
      + "deploys a stack to the management account (even when it is in the target scope), "
      + "so one-click onboarding is unavailable and that button is hidden. To let NotiOps "
      + "query this account, use \"Manual onboarding\" below and nothing else: \"Generate "
      + "link\" → deploy that stack while signed in to the management account → paste the "
      + "Stack Outputs back → \"Test connection\" → \"Save & activate\"; that stack creates "
      + "the collection role too. Do not also deploy member-account-onboarding.yaml by "
      + "hand: both stacks create a collection role with the same name, so the second one "
      + "fails with EntityAlreadyExists and rolls back. If it is already deployed there, set "
      + "CreateCollectionRole to no on the quick-create page; if that stack forwards events, "
      + "also clear DevOpsEventBusArn (otherwise every investigation event is delivered twice).",
  },
  // ⚠️ 提示里必须给**具体步骤**，因为 CloudFormation 的 quick-create 链接
  //    只支持「创建」（官方文档确认没有更新栈的形式），我们给不了一键链接。
  //    也必须覆盖两种读法：旧模板没有那个输出 / 新模板但回填时留空了。
  "admin.accounts.needsUpdateHint": {
    zh: "这个账号还没有登记巡检 Agent Space，所以只有规则判定、没有 AI 判读"
      + "（采集与排障不受影响）。两种原因："
      + "① 部署的是旧版模板（Outputs 里没有 InspectionAgentSpaceId）——"
      + "去 CloudFormation 控制台选中 notiops-devops-agent-<账号> 栈 → 更新 →"
      + "替换现有模板 → 用上面「生成部署链接」拿到的模板 URL；"
      + "② 部署过新模板但回填时那一栏留空 —— 直接回填即可。",
    en: "This account has no inspection Agent Space registered, so it gets "
      + "rule-based findings only, no AI judgment (collection and "
      + "troubleshooting are unaffected). Two possible causes: "
      + "(1) it runs an older template version with no InspectionAgentSpaceId "
      + "output - in the CloudFormation console select the "
      + "notiops-devops-agent-<account> stack, choose Update, replace the "
      + "existing template with the URL from \"Generate deploy link\"; "
      + "(2) it runs the new template but the field was left blank when "
      + "filling back the outputs - just fill it in." },
  "admin.accounts.confirmBtn": { zh: "确认接入", en: "Confirm" },
  "admin.accounts.cancelBtn": { zh: "取消", en: "Cancel" },
  "admin.accounts.refresh": { zh: "刷新", en: "Refresh" },
  "admin.accounts.visTitle": { zh: "账号数据可见性", en: "Account data visibility" },
  "admin.accounts.visDesc": { zh: "控制哪些用户/组能看到成员账号的数据（FinOps、调查等）。未配置 = 可见全部；admin 恒可见全部。", en: "Control which users/groups can see member account data (FinOps, investigations, etc.). Unconfigured = all visible; admin always sees all." },
  "admin.accounts.visPrincipal": { zh: "主体", en: "Principal" },
  "admin.accounts.visUser": { zh: "用户", en: "User" },
  "admin.accounts.visGroup": { zh: "组", en: "Group" },
  "admin.accounts.visAll": { zh: "全部账号", en: "All accounts" },
  "admin.accounts.visSave": { zh: "保存", en: "Save" },
  "admin.accounts.visReset": { zh: "清除限制（恢复全部可见）", en: "Clear restriction (all visible)" },
  "admin.accounts.visSaved": { zh: "已保存", en: "Saved" },
  "admin.accounts.visPick": { zh: "选择用户或组以配置可见账号", en: "Select a user or group to configure visible accounts" },
  "admin.accounts.empty": { zh: "组织内没有 ACTIVE 账号", en: "No ACTIVE accounts in the organization" },
  // ⚠️ 「组织里没有别的账号」与「还没登记过任何账号」是两件不同的事 ——
  //    混成一句会让人以为组织是空的。
  "admin.accounts.emptyRegistered": {
    zh: "还没有接入任何账号。用下面的「手动接入账号」加第一个。",
    en: "No accounts onboarded yet. Use Manual onboarding below to add the first one." },
  "admin.accounts.onboardDescRegistered": {
    zh: "已接入的账号（一键接入与手动接入都列在这里）。一键接入需要以多账号模式"
      + "部署（组织管理账号，或已注册的 StackSets 委派管理员成员账号），当前不"
      + "可用 —— 用下面的「手动接入账号」逐个加。",
    en: "Onboarded accounts (both one-click and manual are listed here). One-click "
      + "onboarding needs a multi-account deployment (the organization management "
      + "account, or a registered StackSets delegated administrator), which is not "
      + "available here - use \"Manual onboarding\" below.",
  },
  // 🔴 这个键漏加过一次，页面上直接印出 "admin.accounts.noOneClick" 原文。
  //    `t()` 找不到键就返回键名本身 —— 不抛、不告警，而 scripts/lint_i18n.py
  //    只查 core/i18n.py（Python 侧），压根不查这个文件。已在那个脚本里补上
  //    前端键的存在性检查。
  "admin.accounts.noOneClick": {
    // 🔴 **必须带上那条具体命令。** 改这段文案时我一度只写了「以多账号模式
    //    部署」，把 `./setup.sh --multi-account` 丢了 —— 而运维看到「需要多账号
    //    模式」之后的第一个问题就是「怎么开」。老那句
    //    （`admin.accounts.orgDisabled`，已删）是有命令的，这是可操作性的退步。
    //
    // ⚠️ 老那句还有半句「非组织场景请在目标账号手动部署
    //    infra/member-account-onboarding.yaml」—— 那句**现在是错的**：
    //    采集角色已经合并进 member-devops-agent.yaml，手动接入只部署一个栈，
    //    而且那条路有 UI 入口（下面那个折叠区），不需要人去翻仓库里的 yaml。
    //
    // ⚠️ 两条部署路径各有各的开法（2026-10-11）：原来只写了 `./setup.sh --multi-account`，
    //    一键部署的客户照着做等于被支去装另一条路径。一键部署的开法与模板输出
    //    `DeployModeStatus` 同一个口径：更新栈，DeployMode=MultiAccount + 组织 id。
    //    这个 div 按纯文本渲染（`pre-line`），所以文案里不写 `**` 加粗。
    zh: "一键接入不可用 —— 它要 CloudFormation StackSets，只有以多账号模式"
      + "部署才有：要么在组织管理账号上，要么在管理账号已注册为 StackSets "
      + "委派管理员的成员账号上。要启用：完整部署（setup.sh）在这两类账号之一上重新跑一次 "
      + "`./setup.sh --multi-account`；一键部署在这两类账号之一上更新栈，"
      + "把 DeployMode 改成 MultiAccount 并填上组织 id（o-xxxx）。\n"
      + "不想动部署的话用下面的「手动接入账号」：生成一条 CloudFormation 链接，"
      + "让账号所有者在自己账号里点一下部署，回填两个值即可 —— "
      + "不需要任何组织权限，也不需要重新部署。",
    en: "One-click onboarding is unavailable - it needs CloudFormation StackSets, "
      + "which requires a multi-account deployment either from the organization "
      + "management account or from a member account the management account has "
      + "registered as a StackSets delegated administrator. "
      + "To enable it from one of those accounts: on a setup.sh deployment, "
      + "re-run `./setup.sh --multi-account`; on a one-click deployment, update "
      + "the stack with DeployMode=MultiAccount and your organization id (o-xxxx).\n"
      + "If you would rather not touch the deployment, use \"Manual onboarding\" "
      + "below: we generate a CloudFormation link, the account owner deploys it in "
      + "their own account, and you paste two values back - no organization "
      + "permissions and no redeploy needed.",
  },
  "admin.accounts.srcOneClick": { zh: "一键接入", en: "one-click" },
  "admin.accounts.srcManual": { zh: "手动接入", en: "manual" },
  "admin.accounts.srcOneClickTip": {
    zh: "由 CloudFormation StackSets 下发。下线时成员账号里的栈会被一并删除。",
    en: "Provisioned by CloudFormation StackSets. Offboarding also deletes the "
      + "stack in the member account.",
  },
  "admin.accounts.srcManualTip": {
    zh: "客户在自己账号里部署的 CloudFormation 栈。下线只清本地登记 —— 那个栈"
      + "我们删不了，要账号所有者自己删。",
    en: "A CloudFormation stack the account owner deployed themselves. Offboarding "
      + "only clears our records - we cannot delete that stack, the owner must.",
  },
  "admin.accounts.offboardManualWarn": {
    zh: "⚠️ 这是手动接入的账号：下线只会清掉我们这边的登记。目标账号里的 "
      + "CloudFormation 栈（Agent Space + IAM 角色）我们删不了，要账号所有者"
      + "自己去删 —— Agent Space 是计费资源。",
    en: "WARNING this account was onboarded manually: offboarding only clears our "
      + "records. We cannot delete the CloudFormation stack in the target account "
      + "(agent space + IAM roles) - the account owner must. An agent space is a "
      + "billed resource.",
  },
  "admin.accounts.offboardRetained": {
    zh: "已清除登记。请让账号所有者在目标账号删除这个 CloudFormation 栈：",
    en: "Records cleared. Ask the account owner to delete this CloudFormation "
      + "stack in the target account:",
  },
  "admin.accounts.noOrgList": {
    zh: "读不到组织账号列表（当前身份没有 organizations:ListAccounts —— partner-resold 或 linked account 部署时是正常的）。所以上面只显示已接入的账号，加新账号请用下面的「手动接入账号」输入账号 ID。",
    en: "Cannot list organization accounts (this identity lacks organizations:ListAccounts — normal for partner-resold or linked-account deployments). Only onboarded accounts are listed above; add new ones by account ID via Manual onboarding below.",
  },
  "admin.accounts.disableBtn": { zh: "停用", en: "Disable" },
  "admin.accounts.enableBtn": { zh: "启用", en: "Enable" },
  "admin.accounts.offboardBtn": { zh: "下线", en: "Offboard" },
  "admin.accounts.stOffboarding": { zh: "下线中…", en: "Offboarding…" },
  "notif.eos.in90riskShort": { zh: "90 天内到期", en: "due in 90d" },
  "notif.eos.orgTable": { zh: "按账号风险分布（点击下钻）", en: "Risk by account (click to drill down)" },
  "notif.eos.pastEol": { zh: "已过期", en: "past EOL" },
  "notif.eos.unavail": { zh: "不可用", en: "unavailable" },
  "notif.sched.allAccounts": { zh: "全部账号", en: "All accounts" },
  "notif.summary.byAccount": { zh: "按账号分布（点击下钻）", en: "By account (click to drill down)" },
  "notif.acct.org": { zh: "全组织（汇总视图）", en: "Whole org (aggregate)" },
  "notif.acct.orgScope": { zh: "全组织", en: "Organization-wide" },
  "notif.acct.deployScope": { zh: "部署账号", en: "Deployment account" },
  "notif.summary.openEvents": { zh: "个进行中事件", en: "open events" },
  "notif.summary.widest": { zh: "影响面最大", en: "Widest impact" },
  "admin.accounts.daStep2": { zh: "第二步: DevOps Agent", en: "Step 2: DevOps Agent" },
  "admin.accounts.daEnabled": { zh: "调查能力已启用", en: "Investigations enabled" },
  "admin.accounts.daPending": { zh: "关联进行中", en: "Association in progress" },
  "admin.accounts.daMissing": { zh: "未关联（无法对该账号发起深度调查）", en: "Not associated (deep investigations unavailable)" },
  "admin.accounts.daGuideBtn": { zh: "一键关联", en: "Associate" },
  "admin.accounts.daAssociating": { zh: "关联中（建 Agent Space）…", en: "Associating (creating agent space)…" },
  // `failed` 由 BFF 的 devopsAgentAssocStatus / 列表对账写入（成员栈部署失败）。2026-10-11 之前
  // 它落进 daBadge 的兜底分支、显示成上面那个「关联进行中」—— 失败的账号看起来永远在跑。
  "admin.accounts.daFailed": { zh: "关联失败", en: "Association failed" },
  // 🔴 2026-10-11 改：原文指向「Idle 控制台」的 4 步向导，那个控制台 2026-09-04 已退役。
  //    现在第二步 = 同一行的「一键关联」（associateDevopsAgent → notiops-member-devops-agent
  //    StackSet 实例），而且一键接入成功后 BFF 会自动发起一次（onboardStatus，失败不阻断）。
  //    只在这一行还有那颗按钮时作为 title 出现（AdminPanel.tsx daBadge 的 showGuide）。
  "admin.accounts.daGuideTip": { zh: "数据采集已就绪；深度调查还需完成第二步：在这个账号建 Agent Space 并关联。一键接入成功后会自动发起这一步；还没完成或失败了，点旁边的「一键关联」重试 —— 仍失败的话，看 StackSet notiops-member-devops-agent 里这个账号那个实例的状态原因。", en: "Data collection is ready; deep investigations also need step 2: creating and linking an agent space in this account. It starts automatically once one-click onboarding succeeds; if it has not completed or has failed, click \"Associate\" next to this to retry. If it keeps failing, check the status reason of this account's instance in the notiops-member-devops-agent StackSet." },
  "admin.accounts.offboardConfirm": { zh: "下线将删除该账号内的采集角色与事件转发（StackSet 实例），并从登记中移除。再次输入账号 ID 确认：", en: "Offboarding deletes the collection role and event forwarding (StackSet instances) in that account and removes the registration. Re-type the account ID to confirm:" },
  "admin.eol.hint": { zh: "手动覆盖资源版本的 EOS 日期（优先级最高）。RDS/EKS 默认走实时 API，其余服务走内置表——此处覆盖对所有服务生效。日期格式 YYYY-MM-DD。", en: "Manually override a version's EOS date (highest priority). RDS/EKS use live APIs by default, others use the built-in table — overrides here apply to all services. Date format YYYY-MM-DD." },
  "admin.eol.service": { zh: "服务", en: "Service" },
  "admin.eol.version": { zh: "版本标识", en: "Version key" },
  "admin.eol.date": { zh: "EOS 日期", en: "EOS date" },
  "admin.eol.default": { zh: "内置默认", en: "built-in default" },
  "admin.eol.overridden": { zh: "已覆盖", en: "overridden" },
  "admin.eol.add": { zh: "添加覆盖", en: "Add override" },
  "admin.eol.save": { zh: "保存覆盖", en: "Save overrides" },
  "admin.eol.saved": { zh: "已保存", en: "Saved" },
  "admin.eol.remove": { zh: "移除覆盖", en: "Remove override" },
  "admin.eol.newService": { zh: "服务（如 lambda / rds / eks）", en: "Service (e.g. lambda / rds / eks)" },
  "admin.eol.empty": { zh: "暂无覆盖。下方可添加，或参考内置默认。", en: "No overrides yet. Add below, or see built-in defaults." },
  "admin.eol.tableAsOf": { zh: "内置表更新于", en: "Built-in table as of" },
  "admin.groups.hint": { zh: "把 Cognito 组映射到角色：组内成员自动获得这些角色的权限（与逐人分配的角色取并集）。适合大规模统一配置。", en: "Map Cognito groups to roles — members inherit those roles' permissions (union with individually-assigned roles). Ideal for managing many users at once." },
  "admin.groups.roles": { zh: "映射到角色", en: "Mapped roles" },
  "admin.groups.save": { zh: "保存映射", en: "Save mapping" },
  "admin.groups.saved": { zh: "已保存", en: "Saved" },
  "admin.groups.empty": { zh: "用户池暂无 Cognito 组。可在 Cognito 控制台创建组后在此映射。", en: "No Cognito groups in the pool yet. Create groups in the Cognito console, then map them here." },
  "admin.groups.new": { zh: "新建组", en: "New group" },
  "admin.groups.name": { zh: "组名", en: "Group name" },
  "admin.groups.desc": { zh: "描述（可选）", en: "Description (optional)" },
  "admin.groups.delete": { zh: "删除组", en: "Delete group" },
  "admin.groups.protected": { zh: "内置组，不可删除", en: "Built-in group, cannot delete" },
  "admin.groups.members": { zh: "成员", en: "Members" },
  "admin.groups.manageMembers": { zh: "管理成员", en: "Manage members" },
  "admin.groups.addMember": { zh: "添加成员", en: "Add member" },
  "admin.groups.pickUser": { zh: "选择用户…", en: "Select user…" },
  "admin.groups.noMembers": { zh: "暂无成员", en: "No members yet" },
  "admin.groups.defaultTag": { zh: "默认映射", en: "default" },
  "admin.confirm.deleteGroup": { zh: "确认删除组「{name}」？组内成员将失去该组带来的权限。", en: "Delete group \"{name}\"? Members will lose permissions granted by this group." },
  "admin.loading": { zh: "加载中…", en: "Loading…" },
  "admin.error": { zh: "操作失败", en: "Action failed" },
  "admin.roles.new": { zh: "新建角色", en: "New role" },
  "admin.roles.name": { zh: "角色名", en: "Role name" },
  // 下面四条是「新建角色点了没反应」的修复：命名规则前置 + 三种失败各自说人话。
  // ⚠️ 规则文案与服务端 apiSaveRole 的正则同源（AdminPanel 的 ROLE_NAME_RE），改一处要改三处。
  "admin.roles.nameRule": { zh: "字母、数字、: _ - ，2–64 位（不支持中文和空格）", en: "Letters, digits, : _ - · 2–64 chars (no spaces or non-ASCII)" },
  "admin.roles.err.empty": { zh: "请先填写角色名", en: "Enter a role name first" },
  "admin.roles.err.name": { zh: "角色名不合法：只能用字母、数字、: _ - ，长度 2–64 位，不支持中文和空格。", en: "Invalid role name — only letters, digits, : _ - are allowed, 2–64 characters, no spaces or non-ASCII." },
  "admin.roles.err.exists": { zh: "角色「{name}」已存在，已为你选中它（继续新建会清空它现有的权限）。", en: "Role \"{name}\" already exists — selected it for you (creating it again would wipe its current permissions)." },
  "admin.roles.save": { zh: "保存角色", en: "Save role" },
  "admin.roles.delete": { zh: "删除", en: "Delete" },
  "admin.roles.preset": { zh: "预置", en: "Preset" },
  "admin.roles.perms": { zh: "权限（勾选到 subtab / dashboard 级）", en: "Permissions (down to subtab / dashboard)" },
  "admin.roles.whole": { zh: "整个", en: "Entire" },
  "admin.roles.saved": { zh: "已保存", en: "Saved" },
  "admin.roles.adminReadonly": { zh: "内置超级管理员角色，权限为全部（*），不可编辑。", en: "Built-in super-admin role — full access (*), not editable." },
  "admin.roles.inuse": { zh: "角色被 {n} 个用户使用，无法删除", en: "Role is used by {n} user(s), cannot delete" },
  "admin.users.roles": { zh: "角色", en: "Roles" },
  "admin.users.denies": { zh: "显式屏蔽（权限键，逗号分隔）", en: "Denies (permission keys, comma-separated)" },
  "admin.users.save": { zh: "保存", en: "Save" },
  "admin.users.saved": { zh: "已保存", en: "Saved" },
  "admin.modules.hint": { zh: "关闭的模块对所有用户隐藏（模块开关优先于个人权限）。", en: "Disabled modules are hidden for everyone (module toggle overrides individual permissions)." },
  "admin.modules.enabled": { zh: "已启用", en: "Enabled" },
  "admin.modules.disabled": { zh: "已停用", en: "Disabled" },
  "admin.confirm.deleteRole": { zh: "确认删除角色「{name}」？此操作不可撤销。", en: "Delete role \"{name}\"? This cannot be undone." },
  "admin.confirm.deleteUser": { zh: "确认删除用户「{name}」？该用户将无法再登录。", en: "Delete user \"{name}\"? They will no longer be able to sign in." },
  "admin.users.count": { zh: "共 {n} 个用户", en: "{n} user(s)" },
  "admin.users.new": { zh: "新建用户", en: "New user" },
  "admin.users.username": { zh: "用户名", en: "Username" },
  "admin.users.email": { zh: "邮箱（必填）", en: "Email (required)" },
  "admin.users.create": { zh: "创建", en: "Create" },
  "admin.users.delete": { zh: "删除", en: "Delete" },
  "admin.users.mfaOn": { zh: "两步验证", en: "2-step on" },
  "admin.users.mfaOff": { zh: "未开两步验证", en: "2-step off" },
  "admin.users.mfaReset": { zh: "重置两步验证", en: "Reset two-step verification" },
  "admin.users.mfaResetConfirm": { zh: "重置「{name}」的两步验证？他现在的验证器会失效、所有会话会被退出，下次登录时重新绑定。只在他换了或丢了手机时这样做。", en: "Reset two-step verification for \"{name}\"? Their current authenticator stops working, all their sessions are signed out, and they set it up again at their next sign-in. Do this only when they changed or lost their phone." },
  "admin.users.mfaResetDone": { zh: "已重置「{name}」的两步验证", en: "Two-step verification was reset for \"{name}\"" },
  "admin.users.pwReset": { zh: "重置密码", en: "Reset password" },
  "admin.users.pwResetConfirm": { zh: "为「{name}」生成一个临时密码？他所有设备上的登录会失效（最长 1 小时内），下次登录必须改成自己的新密码。两步验证不变。", en: "Create a temporary password for \"{name}\"? They are signed out on every device (within an hour) and must choose a new password at their next sign-in. Two-step verification is not changed." },
  "admin.users.pwResetDone": { zh: "已为「{name}」重置密码", en: "Password reset for \"{name}\"" },
  "admin.users.pwResetNote": { zh: "临时密码（只显示这一次，请转告用户；7 天内有效，下次登录必须改）：", en: "Temporary password (shown once — share it with the user; valid for 7 days, must be changed at the next sign-in):" },
  "admin.users.emailNone": { zh: "未绑定邮箱", en: "No email" },
  "admin.users.emailNoneHint": { zh: "没有已验证邮箱：忘记密码只能由管理员重置", en: "No verified email: only an administrator can reset this user's password" },
  "admin.users.emailLabel": { zh: "邮箱（忘记密码时收验证码）", en: "Email (receives password-reset codes)" },
  "admin.users.emailSave": { zh: "保存邮箱", en: "Save email" },
  "admin.users.emailSaved": { zh: "已保存邮箱（视为已验证）", en: "Email saved (marked as verified)" },
  "admin.users.err.email_required": { zh: "请填写邮箱：新用户必须有邮箱，忘记密码时才能自助找回。", en: "Enter an email address: every new user needs one so they can reset a forgotten password." },
  "admin.users.err.invalid_email": { zh: "邮箱格式不对。", en: "That does not look like a valid email address." },
  "admin.users.err.email_in_use": { zh: "这个邮箱已经被另一个用户使用。", en: "That email address is already used by another user." },
  "admin.users.err.user_exists": { zh: "这个用户名已经存在。", en: "That username already exists." },
  "admin.users.err.invalid_username": { zh: "用户名只能包含字母、数字和 . _ @ + -，并且不能是邮箱格式。", en: "Usernames may contain letters, digits and . _ @ + - and must not look like an email address." },
  "admin.users.err.cannot_reset_self": { zh: "不能在这里重置自己的密码，请用左下角菜单里的「账户与密码」。", en: "You can't reset your own password here; use Account & password in the menu at the bottom left." },
  "admin.users.err.user_not_found": { zh: "找不到这个用户（可能刚被删除），请刷新。", en: "That user was not found (maybe just deleted). Refresh the list." },
  "admin.users.search": { zh: "搜索用户名…", en: "Search username…" },
  "admin.users.copy": { zh: "复制", en: "Copy" },
  "admin.users.tempPwNote": { zh: "临时密码（仅显示一次，请转告用户；首次登录需改密）：", en: "Temporary password (shown once — share with the user; must change on first login):" },
  "admin.users.created": { zh: "已创建用户「{name}」", en: "User \"{name}\" created" },
  "admin.users.selected": { zh: "已选 {n} 个", en: "{n} selected" },
  "admin.users.bulkRole": { zh: "选择角色…", en: "Select role…" },
  "admin.users.bulkAdd": { zh: "批量赋予", en: "Add to selected" },
  "admin.users.bulkRemove": { zh: "批量移除", en: "Remove from selected" },
  "admin.users.bulkDone": { zh: "批量完成（{n} 个用户）", en: "Done ({n} users)" },
  "admin.users.selectAll": { zh: "全选（当前筛选）", en: "Select all (filtered)" },
  // 注：原来的 admin.subtitle（「管理角色、用户、组映射与模块开关」）随横向 tab 一起下线 ——
  // 纵向排版下左侧子导航已经把所有分节列全了，再放一句总述纯属重复；每个分节自带 SectionHead。
  "admin.title": { zh: "管理控制台", en: "Admin Console" },
  "admin.roles.listTitle": { zh: "角色", en: "Roles" },
  "admin.roles.pick": { zh: "从左侧选择一个角色来编辑权限", en: "Select a role on the left to edit its permissions" },
  "admin.roles.groupTip": { zh: "勾选 / 取消该组全部卡片", en: "Toggle all cards in this group" },
  "admin.users.createTitle": { zh: "新建用户", en: "Create user" },
  "admin.users.status.confirmed": { zh: "已激活", en: "Active" },
  "admin.users.status.forceChange": { zh: "待改密", en: "Pending password" },
  "admin.users.status.resetRequired": { zh: "需重置", en: "Reset required" },
  "admin.users.status.unconfirmed": { zh: "未确认", en: "Unconfirmed" },
  "admin.users.status.archived": { zh: "已归档", en: "Archived" },
  "admin.role.admin": { zh: "管理员", en: "Administrator" },
  "admin.role.viewer": { zh: "只读查看", en: "Viewer" },
  "admin.role.finops": { zh: "FinOps", en: "FinOps" },
  "admin.role.support": { zh: "支持/运维", en: "Support / Ops" },
  "admin.role.developer": { zh: "开发者", en: "Developer" },
  "admin.role.serviceManager": { zh: "服务经理", en: "Service manager" },
  "admin.role.notifications": { zh: "通知", en: "Notifications" },
  "admin.users.roleFilter": { zh: "过滤角色…", en: "Filter roles…" },
  "admin.group.admin": { zh: "管理员组", en: "Administrators" },
  "admin.group.member": { zh: "成员", en: "Members" },
  "admin.group.finops-team": { zh: "FinOps 团队", en: "FinOps team" },
  "admin.group.sre-ops": { zh: "SRE / 运维", en: "SRE / Ops" },
  "admin.group.support-lead": { zh: "支持负责人", en: "Support lead" },
  "admin.group.service-manager": { zh: "服务经理", en: "Service manager" },
  "admin.group.read-only": { zh: "只读", en: "Read-only" },
  "admin.group.dev-team": { zh: "开发团队", en: "Dev team" },
  "nav.customize": { zh: "定制", en: "Customize" },
  "nav.more": { zh: "更多", en: "More" },
  // 通知（主动观察 push）
  "topic.notifications": { zh: "通知", en: "Notifications" },
  "notif.title": { zh: "通知", en: "Notifications" },
  "notif.subtitle": {
    zh: "AWS 事件主动通知",
    en: "Proactive AWS event alerts",
  },
  "notif.markAllRead": { zh: "全部标记已读", en: "Mark all read" },
  "notif.refresh": { zh: "刷新", en: "Refresh" },
  "notif.investigate": { zh: "深入调查", en: "Investigate" },
  "notif.ask": { zh: "就此提问", en: "Ask about this" },
  "notif.console": { zh: "控制台", en: "Console" },
  "notif.filter.all": { zh: "全部", en: "All" },
  "notif.filter.unread": { zh: "未读", en: "Unread" },
  "notif.new": { zh: "新", en: "NEW" },
  "notif.sev.critical": { zh: "严重", en: "Critical" },
  "notif.sev.warn": { zh: "警告", en: "Warning" },
  "notif.sev.info": { zh: "信息", en: "Info" },
  "notif.toast": { zh: "条新通知", en: "new notification(s)" },
  // 加载失败 ≠ 暂无事件。失败必须自己说出来并给「重试」，否则一次抖动就被画成"收件箱是空的"。
  "notif.loadFailed": { zh: "收件箱加载失败（不是没有事件）。", en: "Failed to load the inbox (this does not mean there are no events)." },
  "notif.retry": { zh: "重试", en: "Retry" },
  // Health Dashboard 区块
  "notif.health.title": { zh: "AWS Health Dashboard", en: "AWS Health Dashboard" },
  "notif.health.serviceHealth": { zh: "服务运行状况", en: "Service health" },
  "notif.health.accountHealth": { zh: "您的账户运行状况", en: "Your account health" },
  "notif.health.openIssues": { zh: "尚未处理和最近的问题", en: "Open and recent issues" },
  "notif.health.scheduledChanges": { zh: "计划的更改", en: "Scheduled changes" },
  "notif.health.statusHistory": { zh: "状态历史", en: "Status history" },
  "notif.health.otherNotifications": { zh: "其他通知", en: "Other notifications" },
  "notif.health.eventLog": { zh: "事件日志", en: "Event log" },
  "notif.health.noIssues": { zh: "最近没有问题", en: "No recent issues" },
  "notif.health.noScheduled": { zh: "无计划的更改", en: "No scheduled changes" },
  "notif.health.viewList": { zh: "列表", en: "List" },
  "notif.health.viewTimeline": { zh: "时间轴", en: "Timeline" },
  "notif.health.viewCalendar": { zh: "日历", en: "Calendar" },
  "notif.sched.window7": { zh: "未来 7 天", en: "Next 7 days" },
  "notif.sched.window30": { zh: "未来 30 天", en: "Next 30 days" },
  "notif.sched.window60": { zh: "未来 60 天", en: "Next 60 days" },
  "notif.sched.changes": { zh: "项变更", en: "changes" },
  "notif.eos.title": { zh: "生命周期 / EOS", en: "Lifecycle / EOS" },
  "notif.eos.past": { zh: "已过期 EOS", en: "Past EOS" },
  "notif.eos.in7": { zh: "7 天内到期", en: "EOS ≤7 days" },
  "notif.eos.in30": { zh: "30 天内到期", en: "EOS ≤30 days" },
  "notif.eos.in90": { zh: "90 天内到期", en: "EOS ≤90 days" },
  "notif.eos.supported": { zh: "受支持比例", en: "Supported ratio" },
  "notif.eos.byService": { zh: "按服务（风险/总）", en: "By service (risk/total)" },
  "notif.eos.upcoming": { zh: "即将到期（90 天内）", en: "Upcoming (≤90 days)" },
  "notif.eos.none": { zh: "未发现即将 EOS 的资源", en: "No resources approaching EOS" },
  "notif.eos.resources": { zh: "项资源", en: "resources" },
  "notif.eos.daysLeft": { zh: "剩 {n} 天", en: "{n} days left" },
  "notif.eos.overdue": { zh: "已过期 {n} 天", en: "{n} days overdue" },
  "notif.eos.regions": { zh: "已扫描 {n} 个 region", en: "scanned {n} regions" },
  "notif.eos.unavailable": { zh: "EOS 数据不可用（检查 IAM 权限或稍后重试）", en: "EOS data unavailable (check IAM or retry)" },
  "notif.eos.health": { zh: "AWS Health 结束支持通知（权威）", en: "AWS Health end-of-support notices (authoritative)" },
  "notif.health.openConsole": { zh: "在控制台查看", en: "View in console" },
  "notif.health.moreInConsole": { zh: "还有 {n} 条，去控制台查看", en: "{n} more — view in console" },
  "notif.health.windowNote": { zh: "仅显示近 {d} 天；完整历史见控制台", en: "Showing last {d} days; full history in console" },
  // 「没问到」不能画成「需 Business/Enterprise Support」——那是一条具体且错误的诊断,
  // 用户会照着它去查甚至升级支持计划,而真实原因在我们这边。
  "notif.health.loadFailed": { zh: "AWS Health 数据加载失败（不是支持计划的问题）。", en: "Failed to load AWS Health data (this is not a support-plan issue)." },
  "notif.health.unavailable": { zh: "Health Dashboard 需要 Business 或 Enterprise Support 计划。可直接在控制台查看。", en: "Health Dashboard requires a Business or Enterprise Support plan. View directly in the console." },
  "notif.health.otherCount": { zh: "{n} 条其他通知", en: "{n} other notifications" },
  // 事件通知按类型分组(每组对应 core/push_event.py 的一个 normalizer / 一条 EventBridge 规则)
  "notif.evt.cloudwatch": { zh: "CloudWatch 告警", en: "CloudWatch alarms" },
  "notif.evt.cloudwatch.sub": { zh: "告警进入 ALARM 状态时推送", en: "Pushed when an alarm enters ALARM state" },
  "notif.evt.health": { zh: "Health 事件推送", en: "Health event alerts" },
  "notif.evt.health.sub": { zh: "AWS Health 实际影响事件（issue）实时落库；计划变更/账户通知见上方 AWS Health 分组", en: "AWS Health impact events (issues) captured in real time; scheduled changes and account notices are under AWS Health above" },
  "notif.evt.backup": { zh: "AWS Backup", en: "AWS Backup" },
  "notif.evt.backup.sub": { zh: "备份作业失败/状态变化", en: "Backup job failures and state changes" },
  "notif.evt.spot": { zh: "EC2 Spot 中断", en: "EC2 Spot interruptions" },
  "notif.evt.spot.sub": { zh: "Spot 实例回收前两分钟警告", en: "Two-minute Spot instance interruption warnings" },
  "notif.evt.autoscaling": { zh: "Auto Scaling", en: "Auto Scaling" },
  "notif.evt.autoscaling.sub": { zh: "实例启动失败（容量/配额/AMI 等）", en: "Instance launch failures (capacity, quota, AMI, etc.)" },
  "notif.evt.guardduty": { zh: "GuardDuty", en: "GuardDuty" },
  "notif.evt.guardduty.sub": { zh: "威胁检测发现（按严重度阈值过滤）", en: "Threat findings, filtered by severity threshold" },
  "notif.evt.cost": { zh: "成本异常", en: "Cost anomalies" },
  "notif.evt.cost.sub": { zh: "Cost Anomaly Detection 检出的异常支出", en: "Anomalous spend detected by Cost Anomaly Detection" },
  "notif.evt.ta": { zh: "Trusted Advisor", en: "Trusted Advisor" },
  "notif.evt.ta.sub": { zh: "检查项状态变化（按类别过滤）", en: "Check item status changes, filtered by category" },
  "notif.evt.rds": { zh: "RDS 事件", en: "RDS events" },
  "notif.evt.rds.sub": { zh: "数据库实例事件（故障转移/维护/存储等）", en: "DB instance events (failover, maintenance, storage, etc.)" },
  "notif.evt.config": { zh: "Config 合规", en: "Config compliance" },
  "notif.evt.config.sub": { zh: "Config 规则合规状态变化", en: "Config rule compliance changes" },
  "notif.evt.other": { zh: "其他事件", en: "Other events" },
  "notif.evt.other.sub": { zh: "尚未归类的事件源", en: "Event sources not yet categorized" },
  "notif.evt.empty": { zh: "暂无此类事件", en: "No events of this type yet" },
  "notif.evt.emptyOptIn": { zh: "暂无此类事件。该事件源默认关闭，需先启用对应的 EventBridge 规则。", en: "No events of this type yet. This source is off by default — enable its EventBridge rule first." },
  // 默认已开、但还依赖客户侧前置条件的源：空着不代表 NotiOps 没工作，说清要先做什么
  "notif.evt.emptyPrereq.guardduty": { zh: "暂无此类事件。通知已默认开启；若账号尚未启用 GuardDuty，则不会产生任何检测结果。", en: "No events of this type yet. Notifications are on by default; if GuardDuty is not enabled in this account, it produces no findings." },
  "notif.evt.emptyPrereq.cost": { zh: "暂无此类事件。通知已默认开启；需先在 Cost Explorer 创建成本异常监控器，且事件只在 us-east-1 发出。", en: "No events of this type yet. Notifications are on by default; create a Cost Anomaly monitor first, and note these events are only emitted in us-east-1." },
  "notif.evt.emptyPrereq.ta": { zh: "暂无此类事件。通知已默认开启；需 Business/Enterprise 及以上支持计划，且事件只在 us-east-1 发出。", en: "No events of this type yet. Notifications are on by default; requires a Business/Enterprise or higher support plan, and these events are only emitted in us-east-1." },
  // 收件箱被 limit 截断时的如实提示(不静默截断;总数查不到时退化成 Unknown 版本)
  "notif.inbox.truncated": { zh: "显示最新 {n} 条，共 {total} 条", en: "Showing the newest {n} of {total}" },
  "notif.inbox.truncatedUnknown": { zh: "显示最新 {n} 条，还有更早的通知未显示", en: "Showing the newest {n}; older alerts are not shown" },
  // 两层目录左侧子导航分组
  "notif.nav.group.health": { zh: "AWS Health", en: "AWS Health" },
  "notif.nav.group.events": { zh: "事件通知", en: "Event alerts" },
  // 完整通知详情(渐进式加载)
  "notif.detail.show": { zh: "显示完整通知", en: "Show full notification" },
  "notif.detail.hide": { zh: "收起", en: "Collapse" },
  "notif.detail.loading": { zh: "加载详情…", en: "Loading details…" },
  "notif.detail.start": { zh: "开始时间", en: "Start time" },
  "notif.detail.end": { zh: "结束时间", en: "End time" },
  "notif.detail.updated": { zh: "最后更新", en: "Last updated" },
  "notif.detail.affected": { zh: "受影响的资源", en: "Affected resources" },
  "notif.detail.affectedNone": { zh: "无受影响的资源记录", en: "No affected resources recorded" },
  "notif.detail.affectedMore": { zh: "仅显示前 {n} 个，完整列表见控制台", en: "Showing first {n}; full list in console" },
  "notif.detail.description": { zh: "详情", en: "Details" },
  "notif.detail.failed": { zh: "详情加载失败，请重试或去控制台查看。", en: "Failed to load details. Retry or view in console." },
  // Customize 页
  "cz.title": { zh: "定制 NotiOps", en: "Customize NotiOps" },
  "cz.subtitle": {
    zh: "用 Skills、连接器和插件，塑造 NotiOps 为你工作的方式。",
    en: "Skills, connectors, and plugins shape how NotiOps works for you.",
  },
  // 侧栏「更多」里那一项（2026-10-10 起与 巡检 / 管理 一起收进「更多」，不再是一级导航；
  // 也复用作 Skills 页的顶栏标题，见 ChatApp.tsx 的 view==="skills"）。
  //
  // ⚠️ zh 是「技能」、**不要**改回原文 "Skills"（2026-09-11 产品决定）：这一栏是**导航标签**，
  //    与它并列的兄弟全是中文（「更多」里的 巡检 / 管理，一级的 通知 / 调查 / 成本 / 案例 / 更多），
  //    夹一个英文词进去是这一列里唯一的异类。英文界面照旧 "Skills"。
  //    产品**功能名**仍然叫 Skill / Skills（`cz.skills.title`、`cmd.skills.*`、
  //    「新建 Skill」等都保持原文）—— 只有这一条导航标签本地化。
  "cz.nav.skills": { zh: "技能", en: "Skills" },
  "cz.nav.connectors": { zh: "连接器", en: "Connectors" },
  "cz.nav.plugins": { zh: "插件", en: "Plugins" },
  "cz.skills.title": { zh: "Skills", en: "Skills" },
  "cz.skills.desc": {
    zh: "把你的流程、团队规范和专业知识教给 NotiOps——让它按你的方式做事。",
    en: "Teach NotiOps your processes, team norms, and expertise — so it works your way.",
  },
  "cz.skills.new": { zh: "新建 Skill", en: "Create new skill" },
  "cz.skills.empty": {
    zh: "还没有自定义 Skill。新建一个，把你的专业知识/流程沉淀给 NotiOps。",
    en: "No custom skills yet. Create one to give NotiOps your expertise and processes.",
  },
  "cz.skills.search": { zh: "搜索 Skill（名称 / ID / 说明）…", en: "Search skills (name / ID / description)…" },
  "cz.skills.noMatch": { zh: "没有匹配的 Skill。", en: "No matching skills." },
  "cz.skills.sort.recent": { zh: "最近更新", en: "Recently updated" },
  "cz.skills.sort.name": { zh: "按名称", en: "By name" },
  "cz.skills.group.preset": { zh: "预置 Skills", en: "Preset skills" },
  "cz.skills.group.mine": { zh: "我的 Skills", en: "My skills" },
  "cz.skill.tag.preset": { zh: "预置", en: "Preset" },
  "cz.skill.tag.mine": { zh: "自建", en: "Custom" },
  "cz.skill.edit": { zh: "编辑", en: "Edit" },
  // 发布到 DevOps Agent（世界 B）
  "cz.da.publish": { zh: "发布到 DevOps Agent", en: "Publish to DevOps Agent" },
  "cz.da.published": { zh: "已发布", en: "Published" },
  "cz.da.publishedN": { zh: "已发布 ×{n}", en: "Published ×{n}" },
  "cz.da.publishedTip": { zh: "已发布到 DevOps Agent 的 Agent Space", en: "Published to DevOps Agent's Agent Space" },
  "cz.da.title": { zh: "发布到 DevOps Agent", en: "Publish to DevOps Agent" },
  "cz.da.subtitle": { zh: "把「{name}」作为 skill 装进 DevOps Agent 的 Agent Space", en: "Install “{name}” as a skill in DevOps Agent's Agent Space" },
  // 🔴 必须说清「不影响巡检判读」。这里发布的目标是**排障** Agent Space
  //    （DEVOPS_AGENT_SPACE_ID），而巡检判读用的是另一个专属 space
  //    （INSPECT_AGENT_SPACE_ID）。两个刻意拆开：
  //      · 判读 skill 进排障 space → 客户的深度调查可能误加载它们
  //        （skill 激活是 description 语义匹配，命中并不精确）
  //      · 通用 skill 进巡检 space → 判读被带偏，而判读有严格的输出信封契约
  //        （必须按 `## <finding_id>` 分节），偏了就 parse_failed
  //    不说明的话客户会以为「发布了就会影响巡检结论」，然后为巡检的判读质量
  //    在这里反复发布 skill —— 而那永远不会生效。
  "cz.da.intro": {
    zh: "发布后，DevOps Agent 在做**深度调查**时会按 skill 的描述自动决定是否使用它。仅上传文档（不含脚本），只读边界不受影响。\n\n⚠️ 这里发布的 skill **不影响资源巡检的 AI 判读** —— 巡检用的是另一个专属 Agent Space，它的判读 skill 随代码发布（`inspection/skills/`），刻意与调查隔离，避免互相误激活。",
    en: "Once published, DevOps Agent decides whether to use this skill during DEEP INVESTIGATIONS, based on its description. Documents only (no scripts); the read-only boundary is unaffected.\n\n⚠️ Skills published here do NOT affect resource-inspection AI analysis — inspection uses a separate dedicated Agent Space whose judgement skills ship with the code (`inspection/skills/`), deliberately isolated to avoid cross-activation.",
  },
  "cz.da.notiopsTools": { zh: "⚠️ 这个 Skill 要用 NotiOps 自带的工具：{tools}。AWS DevOps Agent 里没有这些工具 —— 发布后，在深度调查、DevOps 对话和定时任务里，这些步骤都做不了（定时任务不能选它）。在对话对象为「NotiOps」的会话里用它不受影响。", en: "⚠️ This skill needs NotiOps's own tools: {tools}. AWS DevOps Agent does not have them: once published, these steps cannot run in deep investigations, DevOps conversations or scheduled tasks (it cannot be picked for a scheduled task). Using it in a conversation whose responder is “NotiOps” is not affected." },
  // 路径从「更多」写起：2026-10-10 起「管理」收进侧栏「更多」（默认收起），一级导航里看不到它。
  "cz.da.noTargets": {
    zh: "暂无可用的 Agent Space。请先在「更多 → 管理 → 账户」里接入 DevOps Agent。",
    en: "No Agent Space available. Onboard DevOps Agent first under More → Admin → Accounts.",
  },
  "cz.da.scope.self": { zh: "本账号", en: "This account" },
  "cz.da.scope.cross": { zh: "成员账号", en: "Member account" },
  "cz.da.publishBtn": { zh: "发布", en: "Publish" },
  "cz.da.publishing": { zh: "发布中…", en: "Publishing…" },
  "cz.da.reupload": { zh: "重新发布", en: "Re-publish" },
  "cz.da.remove": { zh: "撤下", en: "Remove" },
  "cz.da.state.published": { zh: "已发布", en: "Published" },
  "cz.da.state.stale": { zh: "Agent Space 里是 v{have}，最新是 v{latest}，点「重新发布」更新", en: "The Agent Space has v{have}; the latest is v{latest}. Re-publish to update it" },
  "cz.da.state.missing": { zh: "Agent Space 里已经没有这份了（可能在 DevOps Agent 控制台里被删除），需要重新发布", en: "No longer in this Agent Space (it may have been deleted in the DevOps Agent console). Publish it again" },
  "cz.da.state.noMarker": { zh: "这份是旧版本发布的，没有带触发标记。重新发布一次，深度调查和定时任务才能稳定地选中它", en: "Published by an older version without the trigger marker. Re-publish so investigations and scheduled tasks reliably pick it" },
  "cz.da.state.checkFailed": { zh: "暂时没能核实这个目标里的状态，显示的是上次发布的记录", en: "Could not verify this target right now; showing the last publish record" },
  "cz.da.staleTip": { zh: "有新版本还没发布到 DevOps Agent", en: "A newer version has not been published to DevOps Agent" },
  "cz.da.confirmRemove": { zh: "从「{name}」撤下这个 skill？", en: "Remove this skill from “{name}”?" },
  "cz.da.close": { zh: "关闭", en: "Close" },
  // ── 定时任务（更多 → 定时任务；components/RoutinesPanel.tsx）──
  "rt.nav": { zh: "定时任务", en: "Scheduled tasks" },
  "rt.title": { zh: "定时任务", en: "Scheduled tasks" },
  "rt.subtitle": {
    zh: "按计划自动发起一次 DevOps Agent 深度调查，用一个已发布到 DevOps Agent 的 Skill。每次运行的结果写成一个会话（可以接着追问），并发一条站内通知；报告保留 30 天。",
    en: "Runs a DevOps Agent deep investigation on a schedule, using a skill published to DevOps Agent. Each run's result becomes a chat you can follow up in, plus a notification; reports are kept for 30 days.",
  },
  "rt.new": { zh: "新建定时任务", en: "New scheduled task" },
  "rt.empty": { zh: "还没有定时任务。挑一个已发布到 DevOps Agent 的 Skill，设好频率，它就会按时自动跑。", en: "No scheduled tasks yet. Pick a skill published to DevOps Agent, set how often, and it runs on its own." },
  "rt.switchOff": { zh: "定时任务的总开关已关闭：到点不会派发（进行中的照样收结果）。这个开关只能由运维用 CLI 打开，见部署文档。", en: "The scheduled-task kill switch is off: nothing is dispatched (runs in progress still finish). Operators turn it back on with the CLI; see the deployment guide." },
  "rt.daUnavailable": { zh: "这个部署没有可用的 DevOps Agent（Agent Space），定时任务跑不起来。", en: "This deployment has no usable DevOps Agent (Agent Space), so scheduled tasks cannot run." },
  "rt.loadFailed": { zh: "加载失败", en: "Failed to load" },
  "rt.retry": { zh: "重试", en: "Retry" },
  "rt.readonly": { zh: "你可以查看定时任务，但没有管理权限（需要 action:routines:manage）。", en: "You can view scheduled tasks but not manage them (needs action:routines:manage)." },
  "rt.col.skill": { zh: "Skill", en: "Skill" },
  "rt.col.account": { zh: "目标账号", en: "Target account" },
  "rt.col.schedule": { zh: "频率", en: "Schedule" },
  "rt.col.next": { zh: "下次运行", en: "Next run" },
  "rt.col.last": { zh: "上次结果", en: "Last result" },
  "rt.col.owner": { zh: "负责人", en: "Owner" },
  "rt.selfAccount": { zh: "本账号", en: "This account" },
  "rt.state.enabled": { zh: "启用中", en: "On" },
  "rt.state.paused": { zh: "已暂停", en: "Paused" },
  "rt.state.done": { zh: "已完成", en: "Finished" },
  "rt.state.running": { zh: "运行中", en: "Running" },
  "rt.state.queued": { zh: "排队中", en: "Queued" },
  "rt.runningSince": { zh: "运行中（{t} 开始）", en: "Running (since {t})" },
  "rt.queuedSince": { zh: "排队中（等待空闲名额）", en: "Queued (waiting for a free slot)" },
  "rt.act.runNow": { zh: "立即运行", en: "Run now" },
  "rt.act.pause": { zh: "暂停", en: "Pause" },
  "rt.act.resume": { zh: "启用", en: "Turn on" },
  "rt.act.edit": { zh: "编辑", en: "Edit" },
  "rt.act.delete": { zh: "删除", en: "Delete" },
  "rt.act.history": { zh: "运行记录", en: "Runs" },
  "rt.act.hideHistory": { zh: "收起记录", en: "Hide runs" },
  "rt.act.openChat": { zh: "打开会话", en: "Open chat" },
  "rt.act.report": { zh: "报告", en: "Report" },
  "rt.act.console": { zh: "DevOps Agent 后台", en: "DevOps Agent console" },
  "rt.confirmDelete": { zh: "删除定时任务「{name}」？已经生成的会话和报告不会删除。", en: "Delete the scheduled task “{name}”? Chats and reports it already produced are kept." },
  "rt.confirmDeleteRunning": { zh: "删除定时任务「{name}」？它有一次运行还没结束，删除后不会再收它的结果。", en: "Delete the scheduled task “{name}”? A run is still in progress; its result will not be collected after deletion." },
  "rt.runStarted": { zh: "已发起，跑完会出现在会话列表和通知里。", en: "Started. The result will appear in your chats and notifications." },
  "rt.runQueued": { zh: "定时调查的名额已满，已排队，名额空出来就开始。", en: "The scheduled-investigation slots are full, so it is queued and will start when one frees up." },
  "rt.history.empty": { zh: "还没有运行记录。", en: "No runs yet." },
  "rt.history.scheduled": { zh: "计划时间", en: "Scheduled" },
  "rt.history.status": { zh: "结果", en: "Result" },
  "rt.history.duration": { zh: "耗时", en: "Duration" },
  "rt.history.skill": { zh: "Skill 加载", en: "Skill loaded" },
  "rt.history.manual": { zh: "（立即运行）", en: "(run now)" },
  "rt.history.catchUp": { zh: "（补跑）", en: "(catch-up)" },
  "rt.history.expired": { zh: "报告已过期（保留 30 天）", en: "Report expired (kept for 30 days)" },
  "rt.history.notOwner": { zh: "会话属于负责人 {owner}", en: "The chat belongs to the owner, {owner}" },
  "rt.skillLoaded.yes": { zh: "已加载", en: "Loaded" },
  "rt.skillLoaded.no": { zh: "未确认加载", en: "Not confirmed" },
  "rt.status.running": { zh: "运行中", en: "Running" },
  "rt.status.queued": { zh: "排队中", en: "Queued" },
  "rt.status.starting": { zh: "发起中", en: "Starting" },
  "rt.status.succeeded": { zh: "成功", en: "Succeeded" },
  "rt.status.failed": { zh: "失败", en: "Failed" },
  "rt.status.skipped": { zh: "已跳过", en: "Skipped" },
  "rt.reason.previous_running": { zh: "上一次还在运行", en: "The previous run was still going" },
  "rt.reason.concurrency_full": { zh: "定时调查名额已满，等了 30 分钟", en: "Scheduled-investigation slots stayed full for 30 minutes" },
  "rt.reason.missed": { zh: "错过了（当时服务没在派发）", en: "Missed (nothing was dispatching then)" },
  "rt.reason.kill_switch": { zh: "总开关关着", en: "The kill switch was off" },
  "rt.reason.skill_deleted": { zh: "Skill 已被删除", en: "The skill was deleted" },
  "rt.reason.skill_not_published": { zh: "Skill 不在 DevOps Agent 里了，请重新发布", en: "The skill is no longer published to DevOps Agent; publish it again" },
  "rt.reason.skill_needs_notiops_tools": { zh: "Skill 要用 NotiOps 自带的工具，DevOps Agent 里没有，不能定时", en: "The skill needs NotiOps's own tools, which DevOps Agent does not have, so it cannot be scheduled" },
  "rt.reason.account_inactive": { zh: "目标账号已停用或已移除接入", en: "The target account was disabled or removed" },
  "rt.reason.owner_deleted": { zh: "负责人的账号已被删除", en: "The owner's user was deleted" },
  "rt.reason.start_failed": { zh: "发起调查失败", en: "Starting the investigation failed" },
  "rt.reason.target_unavailable": { zh: "找不到目标账号的 Agent Space", en: "The target account's Agent Space could not be resolved" },
  "rt.reason.description_too_long": { zh: "上下文太长，超出了调查描述的上限", en: "The context is too long for an investigation description" },
  "rt.reason.skill_read_failed": { zh: "读取 Skill 失败", en: "Reading the skill failed" },
  "rt.reason.no_terminal_state": { zh: "6 小时内没有结束", en: "No final state within 6 hours" },
  "rt.reason.timed_out": { zh: "DevOps Agent 判定超时", en: "DevOps Agent timed out" },
  "rt.reason.canceled": { zh: "调查被取消（也可能是额度用完了）", en: "The investigation was cancelled (possibly out of quota)" },
  "rt.reason.cancelled": { zh: "调查被取消（也可能是额度用完了）", en: "The investigation was cancelled (possibly out of quota)" },
  "rt.reason.paused_by_user": { zh: "手动暂停", en: "Paused by a user" },
  "rt.reason.consecutive_failures": { zh: "连续失败，已自动暂停", en: "Paused after repeated failures" },
  "rt.ed.titleNew": { zh: "新建定时任务", en: "New scheduled task" },
  "rt.ed.titleEdit": { zh: "编辑定时任务", en: "Edit scheduled task" },
  "rt.ed.name": { zh: "名称", en: "Name" },
  "rt.ed.namePh": { zh: "例如：每天早上看 prod 的 RDS", en: "e.g. Morning RDS check in prod" },
  "rt.ed.skill": { zh: "Skill", en: "Skill" },
  "rt.ed.skillPick": { zh: "选一个 Skill", en: "Pick a skill" },
  "rt.ed.skillHint": { zh: "只能选已发布到 DevOps Agent 的 Skill：运行时 DevOps Agent 用它 Agent Space 里安装的那一份。", en: "Only skills published to DevOps Agent can be used: each run uses the copy installed in the Agent Space." },
  "rt.ed.skillNeedsNotiopsTag": { zh: "（不能定时：要用 NotiOps 自带工具）", en: "(cannot be scheduled: needs NotiOps tools)" },
  "rt.ed.skillNeedsNotiops": { zh: "这个 Skill 要用 NotiOps 自带的工具（{tools}），而定时任务交给 AWS DevOps Agent 执行，那边没有这些工具，所以不能定时。请在对话对象为「NotiOps」的会话里用它。", en: "This skill needs NotiOps's own tools ({tools}). Scheduled tasks run in AWS DevOps Agent, which does not have them, so it cannot be scheduled. Use it in a conversation whose responder is “NotiOps”." },
  "rt.ed.noPublished": { zh: "还没有发布到 DevOps Agent 的 Skill。先去「更多 → 技能」里发布一个。", en: "No skill is published to DevOps Agent yet. Publish one under More → Skills first." },
  "rt.ed.staleSkill": { zh: "Agent Space 里装的是 v{have}，最新是 v{latest}；运行时用的是 v{have}。想用最新版就先重新发布。", en: "The Agent Space has v{have}; the latest is v{latest}. Runs use v{have}. Re-publish to use the latest." },
  "rt.ed.account": { zh: "目标账号", en: "Target account" },
  "rt.ed.accountHint": { zh: "只列出这个 Skill 已发布到的账号。", en: "Only the accounts this skill is published to are listed." },
  "rt.ed.context": { zh: "补充上下文", en: "Extra context" },
  "rt.ed.contextPh": { zh: "例如：重点看 prod 的 EKS 集群，看最近 24 小时，结论用中文", en: "e.g. Focus on the prod EKS clusters, look at the last 24 hours, answer in English" },
  "rt.ed.kind": { zh: "频率", en: "How often" },
  "rt.kind.once": { zh: "一次性", en: "Once" },
  "rt.kind.hourly": { zh: "每小时", en: "Hourly" },
  "rt.kind.daily": { zh: "每天", en: "Daily" },
  "rt.kind.weekdays": { zh: "工作日", en: "Weekdays" },
  "rt.kind.weekly": { zh: "每周", en: "Weekly" },
  "rt.kind.monthly": { zh: "每月", en: "Monthly" },
  "rt.kind.cron": { zh: "自定义（cron）", en: "Custom (cron)" },
  "rt.ed.time": { zh: "时间", en: "Time" },
  "rt.ed.minute": { zh: "第几分", en: "Minute past the hour" },
  "rt.ed.days": { zh: "星期", en: "Days" },
  "rt.ed.dom": { zh: "几号", en: "Day of month" },
  "rt.ed.domHint": { zh: "小月没有这一天时，在那个月最后一天跑", en: "Months without that day run on their last day" },
  "rt.ed.date": { zh: "日期", en: "Date" },
  "rt.ed.cron": { zh: "cron 表达式", en: "Cron expression" },
  "rt.ed.cronHint": { zh: "5 段数字：分 时 日 月 周（周日 = 0 或 7），按下面的时区解释；两次运行至少间隔 1 小时。例：0 9 * * 1-5 = 工作日 09:00", en: "5 numeric fields: minute hour day month weekday (Sunday = 0 or 7), in the time zone below; at least 1 hour between runs. Example: 0 9 * * 1-5 = weekdays at 09:00" },
  "rt.ed.tz": { zh: "时区", en: "Time zone" },
  "rt.ed.advanced": { zh: "起止日期（可选）", en: "Start and end dates (optional)" },
  "rt.ed.start": { zh: "开始日期", en: "Start date" },
  "rt.ed.end": { zh: "结束日期", en: "End date" },
  "rt.ed.startsHint": { zh: "到点后 5 分钟内开始（每 5 分钟检查一次）。", en: "Starts within 5 minutes of the set time (checked every 5 minutes)." },
  "rt.ed.save": { zh: "保存", en: "Save" },
  "rt.ed.create": { zh: "创建", en: "Create" },
  "rt.ed.cancel": { zh: "取消", en: "Cancel" },
  "rt.ed.saving": { zh: "保存中…", en: "Saving…" },
  "rt.err.invalid_name": { zh: "名称不能为空，最多 80 个字", en: "The name is required (at most 80 characters)" },
  "rt.err.invalid_skill": { zh: "请选择一个 Skill", en: "Pick a skill" },
  "rt.err.invalid_account": { zh: "账号 ID 应是 12 位数字", en: "An account ID is 12 digits" },
  "rt.err.context_too_long": { zh: "补充上下文最多 2000 字", en: "Extra context is limited to 2,000 characters" },
  "rt.err.invalid_kind": { zh: "请选择频率", en: "Pick how often" },
  "rt.err.invalid_timezone": { zh: "时区不认识，请填 IANA 时区名，如 Asia/Shanghai", en: "Unknown time zone; use an IANA name such as Asia/Shanghai" },
  "rt.err.invalid_time": { zh: "时间格式应是 HH:MM", en: "The time should be HH:MM" },
  "rt.err.invalid_minute": { zh: "分钟应在 0–59 之间", en: "The minute should be 0–59" },
  "rt.err.invalid_days": { zh: "至少选一天", en: "Pick at least one day" },
  "rt.err.invalid_dom": { zh: "几号应在 1–31 之间", en: "The day of month should be 1–31" },
  "rt.err.invalid_date": { zh: "日期不对", en: "That date is not valid" },
  "rt.err.invalid_cron": { zh: "cron 表达式不对：要 5 段数字（分 时 日 月 周），不支持 JAN / MON 这类名字", en: "Invalid cron: use 5 numeric fields (minute hour day month weekday); names like JAN / MON are not supported" },
  "rt.err.end_before_start": { zh: "结束日期早于开始日期", en: "The end date is before the start date" },
  "rt.err.too_frequent": { zh: "太频繁了：两次运行之间至少间隔 1 小时", en: "Too frequent: runs must be at least 1 hour apart" },
  "rt.err.no_future_run": { zh: "按这个设置以后不会再运行（时间已过或日期不存在）", en: "With these settings it would never run again (the time has passed or the date does not exist)" },
  "rt.err.skill_not_published": { zh: "这个 Skill 没有发布到目标账号的 DevOps Agent（或已被撤下）。先在「更多 → 技能」里发布。", en: "This skill is not published to the target account's DevOps Agent (or was removed). Publish it under More → Skills first." },
  "rt.err.skill_needs_notiops_tools": { zh: "这个 Skill 要用 NotiOps 自带的工具（{tools}），而定时任务交给 AWS DevOps Agent 执行，那边没有这些工具，不能定时。请在对话对象为「NotiOps」的会话里用它。", en: "This skill needs NotiOps's own tools ({tools}). Scheduled tasks run in AWS DevOps Agent, which does not have them, so it cannot be scheduled. Use it in a conversation whose responder is “NotiOps”." },
  "rt.err.skill_not_found": { zh: "Skill 不存在", en: "The skill does not exist" },
  "rt.err.account_inactive": { zh: "目标账号已停用或已移除接入", en: "The target account was disabled or removed" },
  "rt.err.target_unavailable": { zh: "找不到目标账号的 Agent Space", en: "The target account's Agent Space could not be resolved" },
  "rt.err.too_many_routines": { zh: "启用中的定时任务最多 {n} 个，先暂停或删除一个", en: "At most {n} scheduled tasks can be on; pause or delete one first" },
  "rt.err.previous_running": { zh: "上一次还在运行，等它结束再试", en: "The previous run is still going; try again after it finishes" },
  "rt.err.kill_switch": { zh: "总开关关着，现在不能运行", en: "The kill switch is off, so it cannot run now" },
  "rt.err.run_now_rate_limited": { zh: "「立即运行」每个任务每小时最多 {n} 次", en: "“Run now” is limited to {n} times an hour per task" },
  "rt.err.not_found": { zh: "这个定时任务已经不存在了", en: "This scheduled task no longer exists" },
  "rt.err.forbidden": { zh: "没有权限", en: "Not allowed" },
  "rt.err.generic": { zh: "操作失败（{code}）", en: "That did not work ({code})" },
  "rt.skillCard.schedule": { zh: "定时运行", en: "Schedule" },
  "rt.source": { zh: "NotiOps 定时任务", en: "NotiOps scheduled task" },
  "rt.notif.report": { zh: "查看报告", en: "View report" },
  "cz.soon": { zh: "即将上线", en: "Coming soon" },
  "cz.connectors.desc": {
    zh: "连接你已在用的工具，让 NotiOps 读写它们（即将上线）。",
    en: "Connect the tools you already use so NotiOps can read and write to them (coming soon).",
  },
  "cz.plugins.desc": {
    zh: "为你的领域添加预置知识包（即将上线）。",
    en: "Add pre-built knowledge packs for your field (coming soon).",
  },
  "cz.skill.name": { zh: "名称", en: "Name" },
  "cz.skill.namePh": { zh: "如：我们团队的发布流程", en: "e.g. Our team's release process" },
  "cz.skill.desc": { zh: "说明（何时使用）", en: "Description (when to use)" },
  "cz.skill.descPh": { zh: "一句话说明这个 Skill 适用的场景", en: "One line on when this skill applies" },
  "cz.skill.body": { zh: "内容（流程 / 规范 / 知识）", en: "Content (process / norms / knowledge)" },
  "cz.skill.bodyPh": { zh: "用 Markdown 写清楚步骤、规范或专业知识…", en: "Write the steps, norms, or expertise in Markdown…" },
  // Composer：开了「深度调查」（经我们的 agent 转交 DevOps Agent）但选中的 skill 尚未发布到
  // DevOps Agent 时的行内提示 —— 那条路径不传正文，未发布就真的不会被激活。
  // 2026-09-13 起这条转交路径没有界面入口（见 Composer.tsx 里渲染它的那段注释），文案照样按
  // **当前**侧栏位置写：Skills 在「更多」里、中文标签是「技能」—— 入口加回来时这句直接能用。
  "composer.skill.notPublished": {
    zh: "该 Skill 尚未发布到 DevOps Agent，深度调查时不会被激活。到左侧「更多 → 技能」里发布后即可生效。",
    en: "This skill isn't published to DevOps Agent yet, so it won't be activated in deep investigation. Publish it from More → Skills in the sidebar to enable.",
  },
  // 两条**直连**路径（「深度调查（直连）」/「DevOps 对话」）：BFF 会把 skill 正文内联进发给
  // DevOps Agent 的那段话（bff/web-chat/devops_skill.mjs），所以未发布也生效 —— 不能套用上面
  // 那句「不会被激活」。这里如实说清：谁在执行、无需发布、以及唯一的缺口（references/ 取不到）。
  // ⚠️ 例外（2026-10-30）：深度调查的描述上限是 10,000 字（CreateBacklogTask），正文放不下的长 Skill
  //    BFF 不再截断硬发，而是要求先发布、改为引用安装的那份（devops_skill.mjs 的 buildInvestigationDescription）。
  "composer.skill.directInline": {
    zh: "该 Skill 的正文会随本轮内联发给 DevOps Agent 执行，无需发布；若它附带 references/ 参考文件，那部分在这条路径上取不到。正文很长（超过约 1 万字）的 Skill 做深度调查前要先发布，发布后改为引用安装的那份。",
    en: "This skill's body is inlined into what we send DevOps Agent this turn, so publishing isn't required; if it ships references/ files, those aren't reachable on this path. Very long skills (over about 10,000 characters) must be published before a deep investigation, which then refers to the installed copy.",
  },
  "cz.skill.save": { zh: "保存", en: "Save" },
  "cz.skill.cancel": { zh: "取消", en: "Cancel" },
  "cz.skill.delete": { zh: "删除", en: "Delete" },
  "cz.skill.id": { zh: "Skill ID（唯一，用于 /命令）", en: "Skill ID (unique, for /command)" },
  "cz.skill.idPh": { zh: "如 rds-health-check（小写字母/数字/连字符）", en: "e.g. rds-health-check (lowercase, digits, hyphens)" },
  "cz.skill.idTaken": { zh: "该 ID 已存在，换一个", en: "This ID already exists — pick another" },
  "cz.skill.idBad": { zh: "ID 只能用小写字母/数字/连字符，2-64 位", en: "ID: lowercase a-z, 0-9, hyphens, 2-64 chars" },
  "cz.skill.upload": { zh: "上传 zip", en: "Upload zip" },
  "cz.skill.uploadHint": { zh: "支持 Claude Skills 格式（含 SKILL.md 的 zip）", en: "Claude Skills format (zip with SKILL.md)" },
  "cz.skill.versions": { zh: "版本历史", en: "Version history" },
  "cz.skill.useVersion": { zh: "用此版本运行", en: "Run with this version" },
  "cz.skill.rollback": { zh: "设为当前版本", en: "Make latest" },
  "cz.skill.latest": { zh: "当前", en: "latest" },
  "cz.skill.importing": { zh: "导入中…", en: "Importing…" },
  "cz.skill.discardConfirm": { zh: "有未保存的修改，确定要离开吗？", en: "You have unsaved changes. Leave anyway?" },
  "cz.skill.importOk": { zh: "已导入", en: "Imported" },
  // 新建 skill 的方式选择器（Create new / Import existing）
  "cz.add.title": { zh: "选择添加 Skill 的方式：", en: "Choose how you want to add a skill:" },
  "cz.add.createGroup": { zh: "新建", en: "CREATE NEW" },
  "cz.add.importGroup": { zh: "导入已有", en: "IMPORT EXISTING" },
  "cz.add.create": { zh: "创建 Skill", en: "Create skill" },
  "cz.add.createDesc": { zh: "填写表单，直接创建一个 Skill", en: "Fill out a form to create a skill directly" },
  "cz.add.upload": { zh: "上传 Skill", en: "Upload skill" },
  "cz.add.uploadDesc": { zh: "上传含 SKILL.md 及附属资源的 zip 文件", en: "Upload a zip file with SKILL.md and additional resources" },
  // 上传对话框
  "cz.up.title": { zh: "上传 Skill", en: "Upload skill" },
  "cz.up.subtitle": {
    zh: "帮助 NotiOps 理解何时使用这个 Skill。请具体说明它适用的场景、应用或要解决的问题。",
    en: "Help NotiOps understand when to use this skill. Be specific about the scenarios, applications, or problems it addresses.",
  },
  "cz.up.intro": {
    zh: "上传一个包含你 Skill 的 zip 文件。zip 中必须包含一个 SKILL.md 文件，且 frontmatter 里带有 name 与 description。",
    en: "Upload a zip file containing your skill. The zip must include a SKILL.md file with name and description in the frontmatter.",
  },
  "cz.up.drop": { zh: "拖拽文件到此处，或点击浏览", en: "Drag and drop a file here, or click to browse" },
  "cz.up.dropHint": { zh: "仅限 ZIP 文件，最大 6 MB", en: "ZIP files only, max 6 MB" },
  "cz.up.dropActive": { zh: "松手即可上传", en: "Drop to upload" },
  "cz.up.picked": { zh: "已选择", en: "Selected" },
  "cz.up.reqTitle": { zh: "zip 文件要求", en: "Zip file requirements" },
  "cz.up.req1": { zh: "必须包含带 name 和 description 的 SKILL.md 文件", en: "Must contain a SKILL.md file with name and description" },
  "cz.up.req2": { zh: "可包含 references/、assets/ 或其他文件夹", en: "May include references/, assets/, or other folders" },
  "cz.up.req3": { zh: "暂不支持脚本（scripts）", en: "Scripts are not currently supported" },
  "cz.up.cancel": { zh: "取消", en: "Cancel" },
  "cz.up.submit": { zh: "上传", en: "Upload" },
  "cz.up.badType": { zh: "请选择 .zip 文件", en: "Please select a .zip file" },
  "cz.up.tooBig": { zh: "文件超过 6 MB 上限", en: "File exceeds the 6 MB limit" },
  "topic.soon": {
    zh: "「{name}」专属主题页即将上线，敬请期待。当前可用「New chat」聊任意功能。",
    en: "The “{name}” topic page is coming soon. For now use “New chat” for anything.",
  },
  "sidebar.today": { zh: "今天", en: "Today" },
  "sidebar.earlier": { zh: "更早", en: "Earlier" },
  "sidebar.pinned": { zh: "已置顶", en: "Pinned" },
  // 会话分组的一键折叠/展开（仅 ≥2 个非空组时显示）
  "sidebar.collapseAll": { zh: "折叠全部", en: "Collapse all" },
  "sidebar.expandAll": { zh: "展开全部", en: "Expand all" },
  "conv.rename": { zh: "重命名", en: "Rename" },
  "conv.pin": { zh: "置顶会话", en: "Pin chat" },
  "conv.unpin": { zh: "取消置顶", en: "Unpin chat" },
  "conv.delete": { zh: "删除", en: "Delete" },
  "conv.deleteConfirm": { zh: "确定删除这个会话？", en: "Delete this chat?" },
  "conv.menu": { zh: "更多操作", en: "More" },
  "conv.busy": { zh: "正在生成回复…", en: "Generating a response…" },
  "conv.unread": { zh: "有新回复未读", en: "New response — unread" },
  "composer.placeholder": { zh: "给 NotiOps 发消息…（/命令 · $skill）", en: "Message NotiOps… (/command · $skill)" },
  // 开着「DevOps 对话」时的提示语：答话的是客户自己的 DevOps Agent，不是 NotiOps；
  // 这条路径也不走 /命令 与 skill，所以不重复那两个提示。
  "composer.placeholder.devopschat": { zh: "跟 DevOps Agent 对话…", en: "Chat with DevOps Agent…" },
  // 「STAROps 对话」的占位符：答话的是客户自己在**阿里云**上的数字员工。这里点名"阿里云"
  // 不是啰嗦 —— 输入框是客户唯一确认"我这句话要发去哪朵云"的地方，只写"STAROps"会让
  // 从上一段 AWS 会话切过来的人分不清。同样不提 /命令 与 skill：那条链路不接（见 Composer）。
  "composer.placeholder.starops": { zh: "跟阿里云 STAROps 数字员工对话…", en: "Chat with your Alibaba Cloud STAROps digital employee…" },
  "chip.investigate": { zh: "调查一个资源", en: "Investigate a resource" },
  "chip.cases": { zh: "我的 Support cases", en: "My Support cases" },
  "chip.cost": { zh: "本月成本异常", en: "This month's cost anomalies" },
  "chip.health": { zh: "RDS 健康巡检", en: "RDS health check" },
  // 通用主题 prompt 池（额外项）
  "chip.g.diff": { zh: "ALB 和 NLB 有什么区别？", en: "What's the difference between ALB and NLB?" },
  "chip.g.save": { zh: "如何降低我的 EC2 成本？", en: "How can I reduce my EC2 costs?" },
  "chip.g.arch": { zh: "设计一个高可用的 Web 应用架构", en: "Design a highly available web app architecture" },
  "chip.g.latest": { zh: "最近 AWS 有什么新发布？", en: "What's new at AWS recently?" },
  // Cases 主题 prompt 池
  "chip.cases.open": { zh: "列出我所有未结的 cases", en: "List all my open cases" },
  "chip.cases.analyze": { zh: "分析我最近的一个 case 并解释", en: "Analyze my latest case and explain it" },
  "chip.cases.bySeverity": { zh: "按严重级别列出我的 cases", en: "List my cases by severity" },
  "chip.cases.draft": { zh: "帮我给某个 case 起草一条回复", en: "Help me draft a reply to a case" },
  "chip.cases.recent": { zh: "最近 30 天我提过哪些 cases？", en: "What cases did I open in the last 30 days?" },
  "chip.cases.summary": { zh: "总结我所有 cases 的整体情况", en: "Summarize the overall status of all my cases" },
  "chip.cases.create": { zh: "帮我创建一个新的 support case", en: "Help me create a new support case" },
  // 故障调查主题 prompt 池
  "chip.inv.resource": { zh: "调查一个资源的当前状态", en: "Investigate a resource's current state" },
  "chip.inv.ec2reboot": { zh: "我的 EC2 实例昨晚是否发生过重启？", en: "Did my EC2 instance reboot last night?" },
  "chip.inv.logs": { zh: "帮我解读这段报错日志", en: "Help me interpret this error log" },
  "chip.inv.connectivity": { zh: "排查 EC2 无法 SSH 连接的原因", en: "Troubleshoot why I can't SSH into my EC2" },
  "chip.inv.cwalarms": { zh: "最近有哪些 CloudWatch 告警触发？", en: "Which CloudWatch alarms fired recently?" },
  "chip.inv.rootcause": { zh: "帮我分析这个故障的可能根因", en: "Analyze the likely root cause of this incident" },
  // FinOps 主题 prompt 池
  "chip.fin.anomaly": { zh: "本月有哪些成本异常？", en: "Any cost anomalies this month?" },
  "chip.fin.topcost": { zh: "哪些服务花费最高？", en: "Which services cost the most?" },
  "chip.fin.savings": { zh: "如何降低我的云成本？", en: "How can I reduce my cloud costs?" },
  "chip.fin.trend": { zh: "最近的成本趋势如何？", en: "What's my recent cost trend?" },
  "chip.fin.ri": { zh: "我适合买预留实例或 Savings Plans 吗？", en: "Should I buy RIs or Savings Plans?" },
  "chip.fin.untagged": { zh: "有哪些未打标签的高成本资源？", en: "Any high-cost untagged resources?" },
  // 安全主题 prompt 池
  "chip.sec.findings": { zh: "我有哪些安全风险发现？", en: "What security findings do I have?" },
  "chip.sec.publics3": { zh: "有哪些 S3 桶是公开可访问的？", en: "Which S3 buckets are publicly accessible?" },
  "chip.sec.opensg": { zh: "有哪些安全组对 0.0.0.0/0 开放？", en: "Which security groups are open to 0.0.0.0/0?" },
  "chip.sec.iamreview": { zh: "帮我审查 IAM 权限风险", en: "Review my IAM permission risks" },
  "chip.sec.mfa": { zh: "哪些 IAM 用户没有启用 MFA？", en: "Which IAM users don't have MFA enabled?" },
  "chip.sec.bestpractice": { zh: "云安全最佳实践有哪些？", en: "What are cloud security best practices?" },
  // What's New 主题 prompt 池
  "chip.wn.recent": { zh: "最近 3 天 AWS 有哪些新发布？", en: "What did AWS launch in the last 3 days?" },
  "chip.wn.mine": { zh: "最近有哪些和我账号在用服务相关的发布？", en: "Recent launches relevant to my account's services?" },
  "chip.wn.digest": { zh: "给我本周 AWS 新发布摘要", en: "Give me this week's AWS What's New digest" },
  "chip.wn.service": { zh: "最近 Bedrock 有什么新功能？", en: "What's new with Bedrock recently?" },
  "chip.wn.ai": { zh: "最近有哪些 AI / 生成式 AI 相关发布？", en: "Any recent AI / generative-AI launches?" },
  "chip.wn.trends": { zh: "当下值得关注的 AWS 重点趋势和旗舰发布有哪些？", en: "Notable AWS trends and flagship launches right now?" },
  "composer.hint": {
    zh: "NotiOps 可能出错，重要结论请核实",
    en: "NotiOps can make mistakes — verify important conclusions",
  },
  // 通用会话选了 DevOps Agent 时的免责声明：答话的不是 NotiOps，主语必须跟着换。
  "composer.hint.devops": {
    zh: "DevOps Agent 可能出错，重要结论请核实",
    en: "DevOps Agent can make mistakes — verify important conclusions",
  },
  // 同理的第三个主语：阿里云 STAROps 数字员工。**不能**复用上面那条 —— 落款写成
  // "DevOps Agent"等于告诉客户去找 AWS 侧核实一个阿里云给出的结论。
  "composer.hint.starops": {
    zh: "STAROps 数字员工可能出错，重要结论请核实",
    en: "The STAROps digital employee can make mistakes — verify important conclusions",
  },
  "composer.stop": { zh: "停止生成", en: "Stop generating" },
  // 「上一轮还在进行」（待办 #30）：消息流末尾的等待提示，后面跟一个「新对话」按钮。{t} = 已等了多久（m:ss）。
  "turnwait.text": {
    zh: "⏳ 这个会话的上一轮还在进行中（已 {t}），它结束后回答会自动出现在这里。不想等可以点输入框右下角的停止按钮停掉它，或者换个",
    en: "⏳ The previous turn in this conversation is still running ({t} so far); its answer will appear here when it finishes. To stop waiting, stop it with the button at the bottom right of the input box, or start a",
  },
  // "/" 命令菜单
  "cmd.button.hint": { zh: "命令菜单（/）", en: "Command menu (/)" },
  "cmd.typeToFilter": { zh: "输入以筛选…", en: "Type to filter…" },
  "cmd.filterHint": { zh: "输入以筛选", en: "Type to filter" },
  // 命令菜单表头：「技能 (27)」。条数如实写出来 —— 列表是**全部** skill、超出高度靠滚动，
  // 不再随机取 3 个（那让客户以为自己只有 3 个 skill）。
  "cmd.skills.head": { zh: "技能", en: "Skills" },
  "cmd.skills.empty": { zh: "还没有 Skill", en: "No skills yet" },
  "cmd.skills.noMatch": { zh: "没有匹配的 Skill", en: "No matching skill" },
  "cmd.skills.manage": { zh: "管理 Skills", en: "Manage skills" },
  "cmd.skills.add": { zh: "新建 Skill", en: "Add skill" },
  "composer.account.default": { zh: "当前账号（部署账号）", en: "Current account (deployment)" },
  "composer.account.hint": { zh: "选择对哪个 AWS 账号操作", en: "Choose which AWS account to operate on" },
  // 通用对话主页（Codex 式）：居中 logo + 项目化标题 + 随机抽 4 张启动卡片。
  // 每张卡片只有一句话描述，点击即把这句话填入输入框（停留在通用对话，可改写后发送）。
  "home.headline": { zh: "在 NotiOps 里想做点什么？", en: "What should we do in NotiOps?" },
  // 各主题空态主页标题（与通用主页同一视觉，主题化措辞）
  "home.h.finops": { zh: "一起优化你的云成本", en: "Let's optimize your cloud costs" },
  "home.h.cases": { zh: "处理你的 AWS Support 案例", en: "Handle your AWS support cases" },
  "home.h.investigate": { zh: "排查一下你的 AWS 环境", en: "Let's investigate your AWS environment" },
  // ── 输入框上方的「仪表盘」粗粒度入口（有看板的主题都用这一套）─────────────────────
  // 故意起得很粗：点进去才是原来那棵树（告警总览/当前告警/…、TA 安全检查/Security Hub/…、
  // 成本总览/…、案例总览/…）。以后往树里加面板不用动这几个名字，也就不会每加一个面板就在
  // 输入框上多出一颗 pill。
  //
  // ⚠️ 命名口径（2026-09-11 第二轮，别再统一成同一个词尾）：第一版四个都叫「XX 态势」，
  // 客户看了原话「我发现取的 dashboard 名字都是 XX 态势」—— 整齐是整齐，但三个是硬套：
  //   · 「安全态势」**保留** —— posture 在安全语境是行业术语（CSPM = Cloud Security
  //     Posture Management），这个词尾只有安全撑得住；
  //   · 其余三个按各自看板的**语义内核**分别取名，中英各自读得通就行，不追求词形对齐。
  //     `Case posture` 这种在英文里基本不成立，这是换名的直接原因之一。
  // 依据（改名前先数过树里有什么）：ops 7 项里 6 项是告警/健康/EOL 风险；cost 11 项一半
  // 「花了多少」一半「怎么省」；cases 4 项全是「现在到哪一步、该谁动」。
  // ⚠️ 已知撞词，刻意接受：「运行概览」与该树第一项「告警总览」语义相近（客户在两个候选里
  // 明确选了「运行概览」而不是「运行健康」）。不要因为觉得撞词就自行改回去。
  "dash.pill.ops": { zh: "运行概览", en: "Operations overview" },
  "dash.pill.security": { zh: "安全态势", en: "Security posture" },
  "dash.pill.cost": { zh: "支出与优化", en: "Spend & savings" },
  "dash.pill.cases": { zh: "案例进展", en: "Case progress" },
  "home.h.whatsnew": { zh: "看看 AWS 有什么新发布", en: "See what's new at AWS" },
  "home.card.inspect.desc": { zh: "巡检闲置和低利用率资源，列出可优化项", en: "Scan for idle and underused resources and what to trim" },
  "home.card.alarm.desc": { zh: "排查一条 CloudWatch 告警，定位根因", en: "Investigate a CloudWatch alarm and trace the root cause" },
  "home.card.cost.desc": { zh: "分析本月成本异常，找出主要驱动因素", en: "Analyze this month's cost spike and its main drivers" },
  "home.card.security.desc": { zh: "生成一份带优先级的安全态势报告", en: "Generate a prioritized security posture report" },
  "home.card.rds.desc": { zh: "做一次 RDS 健康巡检，找出隐患", en: "Run an RDS health check and surface risks" },
  "home.card.cases.desc": { zh: "看看我的 Support 案例，哪些需要关注", en: "Review my support cases and what needs attention" },
  "home.card.quota.desc": { zh: "检查接近上限的服务配额", en: "Check service quotas approaching their limits" },
  "home.card.savings.desc": { zh: "评估 SP/RI 覆盖率和节省空间", en: "Assess Savings Plan / RI coverage and savings" },
  "home.card.whatsnew.desc": { zh: "看看和我相关的 AWS 最新发布", en: "See recent AWS What's New relevant to me" },
  "home.card.publics3.desc": { zh: "找出公网可访问的 S3 桶和开放安全组", en: "Find public S3 buckets and open security groups" },
  "home.card.untagged.desc": { zh: "找出未打标签的资源并归类", en: "Find and group untagged resources" },
  "home.card.arch.desc": { zh: "帮我设计一个高可用的应用架构", en: "Help me design a highly available application architecture" },
  // ── 「对话对象」选择（只在通用会话的新对话主页出现）────────────────────────────
  // 选谁来答这个会话：NotiOps 自己的 agent，还是客户自己的 DevOps Agent（我们侧 0 token）。
  // 可跳过（直接打字 = 默认 NotiOps）；发出第一句后本会话的对象**固定**，不再中途切换。
  // obj.caption 现在**只做 radiogroup 的 aria-label**（读屏用），界面上不显示（产品要求）。
  "obj.caption": {
    zh: "选择这个会话由谁来回答（可跳过，默认 NotiOps；发出第一句后本会话就固定了）",
    en: "Pick who answers this conversation (optional — defaults to NotiOps; locked once you send the first message)",
  },
  // 分段控件上只放名字（选中态靠填充表达，不写"已选"）。
  "obj.notiops.name": { zh: "NotiOps", en: "NotiOps" },
  // 带上 "AWS" 是刻意的：这一排现在有两朵云（第三段是阿里云），只写 "DevOps Agent" 时
  // 客户读不出它是**哪朵云**的。而且答案页脚的署名本来就逐字是 "AWS DevOps Agent"
  // （Message.tsx，硬编码不过 i18n）—— 段名与署名对不上，客户会以为选的和答的不是一个东西。
  "obj.devops.name": { zh: "AWS DevOps Agent", en: "AWS DevOps Agent" },
  // 第三个对象：客户自己的**阿里云** STAROps 数字员工。名字里带「阿里云」是刻意的 ——
  // 这一排另外两个都是 AWS 侧的，不写云名客户会把它读成又一个 AWS 服务，而这一段
  // 真的会把他的问题送到另一朵云上。
  "obj.starops.name": { zh: "阿里云 STAROps", en: "Alibaba Cloud STAROps" },
  // 段名后面那个 beta 徽标（只这一段有）。为什么必须画在**段名旁边**而不是只写进提示行：
  // 客户是在这里做"这句话发给谁"的选择，而这一段与另外两段的成熟度不同 —— 提示行只在选中/
  // 点击后才说话，等他选完再告知就晚了（问题原文已经出境到另一朵云）。
  // "beta" 两种语言都不译：它是行业通行词，译成「测试版」反而会被读成"这是个测试环境"。
  "obj.starops.beta": { zh: "beta", en: "beta" },
  "obj.starops.beta.hint": {
    zh: "阿里云 STAROps 目前是 beta 能力：可用，但还不是正式功能 —— 行为与文案都可能变，也不承诺兼容。",
    en: "Alibaba Cloud STAROps is a beta capability: usable, but not a formal feature yet -- its behaviour and wording may change, and no compatibility is promised.",
  },
  // 控件下面那一行提示：说两边**擅长的事**有什么不同，不解释内部机制（谁调谁、谁扣 token）——
  // 客户在这一步要做的判断是"我这个问题该问谁"，不是"计费怎么走"。
  "obj.notiops.hint": {
    zh: "全局视角 · 巡检、调查、案例与知识库",
    en: "The wider view · inspection, investigation, cases and knowledge",
  },
  // 「免模型配置」是这条路径**对客户最实际的一句好处**（产品指定要写）：答话的是他自己的
  // DevOps Agent，所以不需要在 Bedrock 开通/挑选任何模型 —— 一个还没开通模型的新部署，
  // 选这边就能直接开始用。说"免模型配置"而不是"0 token / 不经我们的模型"：后者是机制，
  // 前者才是他这一步要判断的事。
  "obj.devops.hint": {
    zh: "深入现场 · 实时排查，免模型配置",
    en: "On the ground · live diagnostics, no model setup",
  },
  // STAROps 那一段：同样只说**擅长的事**。「阿里云环境」这四个字是这句里最要紧的信息 ——
  // 它划清了适用边界（问 AWS 的事不该选这边），比任何机制说明都有用。
  "obj.starops.hint": {
    zh: "阿里云环境 · 数字员工排查与巡检",
    en: "Your Alibaba Cloud estate · digital-employee diagnostics and inspection",
  },
  // ── STAROps 那一段置灰时的原因（逐个映射，不回一句笼统的"未配置"）──
  // 这几种缺失的**修法完全不同**，所以必须分开说清"缺哪一项"。全部指向同一个落点：
  // 更多 → 管理 →「多云」→ 阿里云。reason 取值由 BFF 的 loadStarOpsConfig 给出。
  // 这一段眼下随 MULTICLOUD_UI 关着、看不到；路径仍按**当前**侧栏写（2026-10-10 起「管理」收进
  // 「更多」）—— 开关翻回 true 时这几句直接能用。
  "obj.starops.na.creds": {
    zh: "尚未登记阿里云凭据 —— 请管理员在「更多 → 管理 → 多云 → 阿里云」中填写 AccessKey",
    en: "No Alibaba Cloud credentials yet -- an admin needs to add an AccessKey under More -> Admin -> Multi-cloud -> Alibaba Cloud",
  },
  "obj.starops.na.employee": {
    zh: "尚未指定 STAROps 数字员工 —— 请管理员在「更多 → 管理 → 多云 → 阿里云」中填写数字员工 ID",
    en: "No STAROps digital employee set -- an admin needs to fill in its ID under More -> Admin -> Multi-cloud -> Alibaba Cloud",
  },
  "obj.starops.na.badEmployee": {
    zh: "STAROps 数字员工 ID 格式不合法 —— 请管理员在「更多 → 管理 → 多云 → 阿里云」中更正",
    en: "The STAROps digital-employee ID is malformed -- an admin needs to correct it under More -> Admin -> Multi-cloud -> Alibaba Cloud",
  },
  "obj.starops.na.badRegion": {
    zh: "STAROps 地域取值不合法（仅支持 cn-beijing 与 ap-southeast-1）—— 请管理员在「更多 → 管理 → 多云 → 阿里云」中更正",
    en: "Invalid STAROps region (only cn-beijing and ap-southeast-1 are supported) -- an admin needs to correct it under More -> Admin -> Multi-cloud -> Alibaba Cloud",
  },
  "obj.starops.na.badVars": {
    zh: "STAROps 工作空间/项目取值不合法 —— 请管理员在「更多 → 管理 → 多云 → 阿里云」中更正",
    en: "The STAROps workspace/project value is malformed -- an admin needs to correct it under More -> Admin -> Multi-cloud -> Alibaba Cloud",
  },
  "obj.starops.na.other": {
    zh: "STAROps 暂不可用 —— 请管理员检查「更多 → 管理 → 多云 → 阿里云」的配置",
    en: "STAROps is unavailable -- an admin should check the settings under More -> Admin -> Multi-cloud -> Alibaba Cloud",
  },
  // 标题栏的「对话对象」tag：通用会话没有主题 tag，而"谁在答"恰恰是这类会话唯一会变的东西。
  // 锁定后**只靠这个 tag** 说明身份（输入框上方那条身份条已按产品要求去掉）。
  "obj.tag.notiops": { zh: "NotiOps", en: "NotiOps" },
  // 与 obj.devops.name 同一个对象、必须同一个写法（锁定后就只靠这个 tag 说明身份）。
  "obj.tag.devops": { zh: "AWS DevOps Agent", en: "AWS DevOps Agent" },
  "obj.tag.notiops.hint": {
    zh: "本会话由 NotiOps 的 agent 回答",
    en: "This conversation is answered by the NotiOps agent",
  },
  "obj.tag.devops.hint": {
    zh: "本会话由你自己的 DevOps Agent 回答",
    en: "This conversation is answered by your own DevOps Agent",
  },
  "obj.tag.starops": { zh: "阿里云 STAROps", en: "Alibaba Cloud STAROps" },
  "obj.tag.starops.hint": {
    zh: "本会话由你自己的阿里云 STAROps 数字员工回答",
    en: "This conversation is answered by your own Alibaba Cloud STAROps digital employee",
  },
  // 侧栏会话条目上那枚「对话对象」tag 的**短名**。刻意与上面标题栏那三个分开：
  // 侧栏一行里标题本来就在挤，"AWS DevOps Agent" 会把会话标题整条挤没。
  // 全称走 title（复用 obj.tag.*.hint），鼠标一停就能看到，信息没有丢。
  "conv.obj.notiops": { zh: "NotiOps", en: "NotiOps" },
  "conv.obj.devops": { zh: "DevOps", en: "DevOps" },
  "conv.obj.starops": { zh: "STAROps", en: "STAROps" },
  // 选中 DevOps Agent 时的启动卡片：与 NotiOps 那 4 张分开 —— 这条路径不做成本/案例/Skills，
  // 用它们当引导会把客户带到一条答不了的问题上。
  "obj.dv.card.anomaly": { zh: "这个账号最近有什么异常？", en: "Any anomalies in this account recently?" },
  "obj.dv.card.ec2": { zh: "帮我看看这台 EC2 为什么重启了", en: "Help me find out why this EC2 instance rebooted" },
  "obj.dv.card.rds": { zh: "我的 RDS 现在健康吗？", en: "Is my RDS healthy right now?" },
  "obj.dv.card.change": { zh: "最近有哪些变更可能影响可用性？", en: "Which recent changes could affect availability?" },
  // 选中 STAROps 时的启动卡片：全部换成**阿里云**的说法（ECS / SLS / 云监控），并且第一张
  // 就是"发起一次巡检" —— 用户要的正是"在 web 里跟 STAROps 对话并发起调查"，而这条路径
  // 不另设「深度调查」开关：让数字员工从这句自然语言自己发起，就是控制台里的做法。
  // ⚠️ 不要把 AWS 的四张卡直接翻译过来（EC2/RDS/CloudWatch）—— 那会引导客户去问
  //    STAROps 一个它看不到的环境，答案必然是空的，而客户会以为是产品坏了。
  "obj.so.card.inspect": { zh: "帮我巡检一下当前环境有没有风险", en: "Run an inspection -- any risks in my environment right now?" },
  "obj.so.card.ecs": { zh: "帮我看看这台 ECS 实例为什么负载这么高", en: "Help me find out why this ECS instance is running hot" },
  "obj.so.card.alarm": { zh: "云监控刚才那条告警是什么原因？", en: "What caused that CloudMonitor alert just now?" },
  "obj.so.card.log": { zh: "帮我从日志里定位这次错误的根因", en: "Trace the root cause of this error from the logs" },
  "recents.title": { zh: "该主题下的会话", en: "Conversations in this topic" },
  // 简化、合并后的说明（仅有会话列表时显示）
  "recents.note.basic": {
    zh: "会话保留近 30 天",
    en: "Conversations kept for 30 days",
  },
  "recents.note.more": {
    zh: "显示最近 {shown} 个 · 会话保留近 30 天",
    en: "Latest {shown} shown · conversations kept for 30 days",
  },
  // ⚠️ 这一条现在同时是联网按钮的 `title` 前半句和它的 **`aria-label`** —— 那枚按钮
  //    2026-09-13 起**只有图标没有文字**（产品指定），读屏软件唯一能念的就是这句。
  //    别把它改成一句只在 tooltip 里通顺的话（例如加上"（可选）"这类修饰）。
  "composer.websearch": { zh: "联网搜索", en: "Web search" },
  // 短标签(composer 按钮省空间用;完整名走 tooltip/hint)
  // 🗑 2026-09-13 删掉四条：
  //    · `composer.websearch.short`（联网/Web）—— 那枚按钮改成只留图标，短名没有去处了；
  //    · `composer.finops.short`（FinOps）—— 成本主题那项永久置灰的占位删掉了；
  //    · `composer.devops.direct.short`（深度调查（直连））—— 唯一的深度调查改叫「深度调查」，
  //      也就是下面这条 `composer.devops.short`；留着它会变成同一枚按钮的两个名字。
  "composer.devops.short": { zh: "深度调查", en: "Deep Dive" },
  "composer.devopschat.short": { zh: "DevOps 对话", en: "DevOps Chat" },
  "composer.websearch.hint": {
    // 原写「数据不出 AWS」：管理员把 OpenAI 兼容网关排在模型来源第一位时，整轮对话本来就发给了网关，
    // 那半句对整轮不成立。只说搜索本身走哪里。
    zh: "开启后可联网查最新信息（默认走 AWS AgentCore 搜索）",
    en: "Search the web for current info when on (uses AWS AgentCore search by default)",
  },
  // 「谁来答」的正式名。两处在用：工具条上「深度调查」那枚 pill 的 tooltip 前半句，
  // 以及 skill 芯片上那个「DevOps Agent」标记的 tooltip。
  "composer.devops": { zh: "DevOps Agent", en: "DevOps Agent" },
  // 下面两条 `*.hint` 是工具条上那两枚 pill 的 tooltip 后半句。
  // 2026-09-11 统一收短：一行讲清「谁来答 + 多久 + 代价」，其余细节（Bedrock 开通、
  // 需审批动作去哪确认、概念问题会不会先答）留给 USER_GUIDE。**不许**为了短而删掉
  // 「0 token」「不挂工具/Skills」这类会影响客户判断的事实。
  //
  // 🗑 2026-09-13 删掉 `composer.devops.hint` 与 `composer.devops.direct`：前者是"经我们的
  //    agent 转交"那一项的说明（该项已从界面撤掉），后者是它的对照名「DevOps Agent（直连）」。
  // ⚠️ 下面这条键名里仍有 `.direct`，**刻意的** —— 它绑的字段就是 `devopsAgentDirect`。
  //    界面上的名字（深度调查）与字段名不同这件事，在 ModePicker 里有注释交代。
  // 🔁 值在同一天重写过：原来它是"跟转交那一项的差异说明"（「同一个深度调查，绕过大模型
  //    直连 API」），对照对象消失后那句话没有指代了。现在它必须自己把三件事说全 ——
  //    做什么、代价（0 token + 原话透传）、关着是什么。
  "composer.devops.direct.hint": {
    zh: "交给 AWS DevOps Agent 做多信号根因排查并出报告，通常几分钟、0 token（按你的原话透传，不做智能改写）；关着就是 NotiOps 用只读工具即时排查",
    en: "Hand it to AWS DevOps Agent for multi-signal root cause + a report — usually minutes, 0 tokens (your wording passed through as-is); off = NotiOps triages instantly with read-only tools",
  },
  // 「DevOps 对话」：这轮由客户自己的 DevOps Agent 直接回答（不是我们的模型），故 NotiOps 侧 0 token。
  // 文案要说清两件事：谁在答（客户自己的 DevOps Agent）、代价在哪（额度计他自己那边；不挂我们的工具/技能）。
  "composer.devopschat": { zh: "DevOps 对话（直连）", en: "DevOps Chat (Direct)" },
  "composer.devopschat.hint": {
    zh: "直接和你自己的 AWS DevOps Agent 对话 —— 0 token、免模型配置，用量计它那边；代价：本轮不挂 NotiOps 的工具与 Skills",
    en: "Chat with your own AWS DevOps Agent — 0 NotiOps tokens, no model setup, billed to your Agent; NotiOps tools and Skills aren't attached this turn",
  },
  // objMode（通用会话，对象已是客户自己的 DevOps Agent）里那个「深度调查」勾选的说明。
  // 只讲这一轮的行为差别（问答 vs 调查、秒级 vs 几分钟），不重复"直连/0 token"这些机制词 ——
  // 对象已经选定了，机制在选对象那一步就交代过。
  "composer.devops.obj.hint": {
    zh: "勾上后这一轮让它做一次完整的深度调查（多信号根因排查、出报告，通常几分钟）；不勾就是即时问答",
    en: "Have it run a full deep investigation this turn (multi-signal root cause, produces a report, usually minutes); leave it off for instant Q&A",
  },
  // 🗑 2026-09-13 成本主题里那项永久置灰的「FinOps」占位删掉了（产品指定：一个永远点不动的
  //    项除了让客户点一下发现点不动，没有别的作用），随它删掉 `composer.finops.soon`
  //    与 `composer.soon`。功能真上线时这两条也不该照抄回来 —— 那时要写的是**用法**，
  //    不是「即将上线」。
  // 🗑 同一天删掉「回答模式」下拉那一整组：`composer.mode.label` / `.hint` / `.off` /
  //    `.off.desc`。下拉拆回平铺 pill 之后，既没有下拉按钮要标题，也没有「不启用」那一项
  //    （点亮的 pill 再点一次就是关）。
  // DevOps Agent 不可用（这个部署/这个账号没有 Agent Space）。开关置灰 + 说清原因与出路，
  // 而不是让用户点开、发一轮、再吃一句 no_local_agent_space / account_not_onboarded。
  //
  // ⚠️ 这两句**不是只讲「深度调查」**：同一份文案被三处当置灰理由用 ——
  //    ModePicker 的「深度调查」与「DevOps 对话」，以及新对话主页
  //    ChatObjectPicker 里的「DevOps Agent」对话对象。以前开头写死「深度调查不可用：」，
  //    在后两处就是**指错功能**（客户看到的是「DevOps 对话」置灰、说明却在说深度调查）。
  //    所以现在只陈述**原因**，不点名某一个功能：谁被它挡住，界面上那一项自己会显示。
  "composer.devops.na": { zh: "未接入", en: "N/A" },
  "composer.devops.na.self": {
    zh: "本部署账号里没有 AWS DevOps Agent 的 Agent Space，凡是靠它的都用不了。请在本账号创建 Agent Space（或重新部署 NotiOps 让它自动创建）后再用。",
    en: "This deployment account has no AWS DevOps Agent Agent Space, so anything backed by it is unavailable. Create one in this account (or redeploy NotiOps, which creates it automatically) and try again.",
  },
  // 路径从「更多」写起：2026-10-10 起「管理」收进侧栏「更多」（默认收起），一级导航里看不到它。
  "composer.devops.na.account": {
    zh: "所选账号尚未接入 AWS DevOps Agent，凡是靠它的都用不了。请在「更多 → 管理 → 账户」里给该账号完成 DevOps Agent 接入，或切回部署账号。",
    en: "The selected account isn't onboarded to AWS DevOps Agent, so anything backed by it is unavailable. Onboard it under More → Admin → Accounts, or switch back to the deployment account.",
  },
  // Nova Pro 在成本主题不推荐:它对「大量工具 + 大成本明细结果」处理易超限/失败(输出上限仅 5K),
  // Claude / DeepSeek 更稳。见 D 诊断。
  "model.novaFinopsWarn": { zh: "成本分析不推荐(建议用 Claude / DeepSeek)", en: "Not ideal for cost analysis — use Claude / DeepSeek" },
  "msg.copy": { zh: "复制", en: "Copy" },
  "msg.copied": { zh: "已复制", en: "Copied" },
  "msg.regenerate": { zh: "重新生成", en: "Regenerate" },
  "msg.sources": { zh: "Sources", en: "Sources" },
  "thinking": { zh: "思考中", en: "Thinking" },
  "model.desc.opus": { zh: "最强推理 · 深度分析/复杂根因 · 经 Bedrock", en: "Most capable · deep analysis & complex RCA · via Bedrock" },
  "model.desc.claude": { zh: "推理与编码均衡 · 全能 · 经 Bedrock", en: "Balanced reasoning & coding · all-rounder · via Bedrock" },
  "model.desc.haiku": { zh: "快速轻量 · 支持提示缓存 · 经 Bedrock", en: "Fast & lightweight · prompt caching · via Bedrock" },
  "model.desc.nova": { zh: "AWS 原生 · 高性价比 · 经 Bedrock", en: "AWS-native · cost-effective · via Bedrock" },
  "model.desc.deepseek": { zh: "强推理 · 通过 Bedrock", en: "Strong reasoning · via Bedrock" },
  "model.desc.gpt": { zh: "OpenAI 旗舰 · 经 Bedrock", en: "OpenAI flagship · via Bedrock" },
  "model.desc.gptSol": { zh: "OpenAI GPT-5.6 Sol · 经 Bedrock", en: "OpenAI GPT-5.6 Sol · via Bedrock" },
  "model.desc.gptLuna": { zh: "OpenAI GPT-5.6 Luna · 经 Bedrock", en: "OpenAI GPT-5.6 Luna · via Bedrock" },
  "model.desc.grok": { zh: "xAI 旗舰 · 500K 上下文 · 长任务/agentic · 经 Bedrock", en: "xAI flagship · 500K context · long-running agentic work · via Bedrock" },
  "model.desc.glm": { zh: "Z.AI 旗舰 · 工具调用强 · 经 Bedrock", en: "Z.AI flagship · strong tool use · via Bedrock" },
  "model.desc.kimi": { zh: "Moonshot AI 旗舰 · 工具调用 · 经 Bedrock", en: "Moonshot AI flagship · tool use · via Bedrock" },
  "model.desc.gpt6Sol": { zh: "OpenAI GPT-6 Sol · 经 Bedrock", en: "OpenAI GPT-6 Sol · via Bedrock" },
  // 管理员手工添加的模型没有 desc_key，用这句通用描述兜底（避免把 i18n key 原样漏到界面上）
  "model.desc.generic": { zh: "由管理员添加 · 经 Bedrock", en: "Added by an administrator · via Bedrock" },
  "model.flag.exp": { zh: "实验", en: "experimental" },
  "login.title": { zh: "登录 NotiOps", en: "Sign in to NotiOps" },
  "login.username": { zh: "用户名", en: "Username" },
  "login.password": { zh: "密码", en: "Password" },
  "login.newPassword": { zh: "设置新密码", en: "Set a new password" },
  "login.submit": { zh: "登录", en: "Sign in" },
  "login.signout": { zh: "退出登录", en: "Sign out" },
  // 2026-09-11：`login.settings` / `menu.soon` 两个键删了 —— 用户菜单第一项那个
  // 从未实现、点了只弹「即将上线」的「设置」占位项已下线（见 UserMenu.tsx）。
  "menu.language": { zh: "语言", en: "Language" },
  "menu.appearance": { zh: "外观", en: "Appearance" },
  "menu.theme.dark": { zh: "深色", en: "Dark" },
  "menu.theme.light": { zh: "浅色", en: "Light" },
  // 两步验证（验证器 App，TOTP；2026-10-29）—— 左下角菜单项 + 设置框 + 「管理」页门禁提示。见 TwoFactorDialog.tsx。
  "mfa.title": { zh: "两步验证", en: "Two-step verification" },
  "mfa.statusOn": { zh: "已开启", en: "On" },
  "mfa.statusOff": { zh: "未开启", en: "Off" },
  "mfa.intro": { zh: "登录时除了密码，还要输入验证器 App（如 Google Authenticator、Microsoft Authenticator、1Password）生成的 6 位验证码。", en: "Besides your password, signing in also asks for the 6-digit code from an authenticator app (for example Google Authenticator, Microsoft Authenticator or 1Password)." },
  "mfa.adminReason": { zh: "「管理」页能改用户、权限、模型和密钥，所以要求先开启两步验证。", en: "The Admin pages can change users, permissions, models and keys, so they require two-step verification." },
  "mfa.requiredNote": { zh: "这个部署要求所有人开启两步验证，不能关闭。", en: "This deployment requires two-step verification for everyone, so it cannot be turned off." },
  "mfa.enable": { zh: "开启", en: "Turn on" },
  "mfa.rebind": { zh: "换一个验证器", en: "Use a different authenticator" },
  "mfa.disable": { zh: "关闭", en: "Turn off" },
  "mfa.confirmDisable": { zh: "关闭后登录只需要密码；如果你是管理员，「管理」页会要求重新开启。确定关闭吗？", en: "After this, signing in only needs your password, and if you are an admin the Admin pages will ask you to turn it on again. Turn it off?" },
  "mfa.scan": { zh: "用验证器 App 扫描这个二维码，或者手动输入下面的密钥。", en: "Scan this QR code with your authenticator app, or enter the key below manually." },
  "mfa.qrLabel": { zh: "绑定验证器的二维码", en: "Authenticator setup QR code" },
  "mfa.secretLabel": { zh: "密钥", en: "Key" },
  "mfa.codeLabel": { zh: "输入 App 里显示的 6 位验证码", en: "Enter the 6-digit code the app shows" },
  "mfa.verify": { zh: "验证并开启", en: "Verify and turn on" },
  "mfa.cancel": { zh: "取消", en: "Cancel" },
  "mfa.done": { zh: "完成", en: "Done" },
  "mfa.enabledOk": { zh: "两步验证已开启，以后每次登录都要输入验证码。", en: "Two-step verification is on. Every sign-in will now ask for a code." },
  "mfa.rebindOk": { zh: "已换成新的验证器，旧验证器的验证码不再有效。", en: "Switched to the new authenticator. Codes from the old one no longer work." },
  "mfa.disabledOk": { zh: "两步验证已关闭。", en: "Two-step verification is off." },
  "mfa.failed": { zh: "没有成功：{msg}", en: "That did not work: {msg}" },
  "menu.account": { zh: "账户与密码", en: "Account & password" },
  "menu.account.nudge": { zh: "绑定邮箱，忘记密码时可以自己找回", en: "Add an email so you can reset a forgotten password yourself" },
  "account.title": { zh: "账户与密码", en: "Account & password" },
  "account.loading": { zh: "正在读取…", en: "Loading…" },
  "account.close": { zh: "关闭", en: "Close" },
  "account.cancel": { zh: "取消", en: "Cancel" },
  "account.email.title": { zh: "邮箱", en: "Email" },
  "account.email.none": { zh: "还没有绑定邮箱", en: "No email address yet" },
  "account.email.verified": { zh: "已验证", en: "Verified" },
  "account.email.unverified": { zh: "未验证", en: "Not verified" },
  "account.email.hint": { zh: "忘记密码时，登录页的验证码会发到这个邮箱。", en: "If you forget your password, the sign-in page sends a code to this address." },
  "account.email.hintMissing": { zh: "绑定并验证一个邮箱后，忘记密码时可以在登录页自己找回；否则只能请管理员重置。", en: "With a verified email address you can reset a forgotten password yourself on the sign-in page; otherwise an administrator has to do it." },
  "account.email.add": { zh: "绑定邮箱", en: "Add email" },
  "account.email.change": { zh: "更换邮箱", en: "Change email" },
  "account.email.verifyNow": { zh: "验证这个邮箱", en: "Verify this address" },
  "account.email.newLabel": { zh: "新邮箱", en: "New email address" },
  "account.email.send": { zh: "发送验证码", en: "Send code" },
  "account.email.codeSent": { zh: "验证码已发到 {email}（24 小时内有效）。确认之前，原来的邮箱照常可用。", en: "A code was sent to {email} (valid for 24 hours). Until you confirm it, your current address keeps working." },
  "account.email.codeLabel": { zh: "6 位验证码", en: "6-digit code" },
  "account.email.confirm": { zh: "确认", en: "Confirm" },
  "account.email.resend": { zh: "重新发送", en: "Send again" },
  "account.email.done": { zh: "邮箱已验证。", en: "Your email address is verified." },
  "account.password.title": { zh: "密码", en: "Password" },
  "account.password.change": { zh: "修改密码", en: "Change password" },
  "account.password.old": { zh: "当前密码", en: "Current password" },
  "account.password.new": { zh: "新密码", en: "New password" },
  "account.password.confirm": { zh: "再输一次新密码", en: "Confirm new password" },
  "account.password.rule": { zh: "至少 8 位，含大写字母、小写字母和数字。", en: "At least 8 characters, with upper-case and lower-case letters and a digit." },
  "account.password.save": { zh: "保存新密码", en: "Save new password" },
  "account.password.done": { zh: "密码已修改。", en: "Your password was changed." },
  "account.password.mismatch": { zh: "两次输入的新密码不一样。", en: "The two new passwords do not match." },
  "account.signout.title": { zh: "登录设备", en: "Signed-in devices" },
  "account.signout.note": { zh: "退出你在所有设备上的登录（包括这一台）。其它设备最长 1 小时内失效。怀疑账号被盗用、或刚在登录页重置过密码时用它。", en: "Signs you out on every device, including this one. Other devices lose access within an hour. Use it if you think someone else has your password, or after resetting a forgotten password." },
  "account.signout.button": { zh: "退出所有设备", en: "Sign out everywhere" },
  "account.signout.confirm": { zh: "退出所有设备上的登录（包括这一台）？之后需要重新登录。", en: "Sign out on every device, including this one? You will need to sign in again." },
  "account.err.generic": { zh: "没有成功：{msg}", en: "That did not work: {msg}" },
  "account.err.CodeMismatchException": { zh: "验证码不对，请核对最新那封邮件。", en: "That code is not right. Check the latest email." },
  "account.err.ExpiredCodeException": { zh: "验证码已过期，请重新发送。", en: "That code has expired. Send a new one." },
  "account.err.LimitExceededException": { zh: "尝试次数太多，请过一会儿（最长 1 小时）再试。", en: "Too many attempts. Please wait a while (up to an hour) and try again." },
  "account.err.TooManyRequestsException": { zh: "请求太频繁，请稍后再试。", en: "Too many requests. Please try again shortly." },
  "account.err.NotAuthorizedException": { zh: "当前密码不对。", en: "Your current password is not right." },
  "account.err.InvalidPasswordException": { zh: "新密码不符合要求：至少 8 位，含大写字母、小写字母和数字。", en: "The new password does not meet the rules: at least 8 characters, with upper-case and lower-case letters and a digit." },
  "account.err.AliasExistsException": { zh: "这个邮箱已经被另一个账号使用。", en: "That email address is already used by another account." },
  "account.err.InvalidParameterException": { zh: "输入的内容不符合要求，请检查后重试。", en: "Something you entered is not valid. Check it and try again." },
  "account.err.CodeDeliveryFailureException": { zh: "验证码没发出去（可能是当天的发信额度用完了），请稍后再试或联系管理员。", en: "The code could not be sent (the daily email quota may be used up). Try again later or ask your administrator." },
  "mfa.unavailable": { zh: "暂时读不到两步验证的状态，请稍后再试。", en: "Could not read the two-step verification status. Please try again shortly." },
  "mfa.gate.title": { zh: "先开启两步验证", en: "Turn on two-step verification first" },
  "mfa.gate.body": { zh: "开启只要一分钟：用验证器 App 扫一个二维码，再输入它显示的 6 位验证码。", en: "It takes a minute: scan one QR code with an authenticator app and enter the 6-digit code it shows." },
  "mfa.gate.button": { zh: "现在开启", en: "Turn it on now" },
  // 2026-09-12：`menu.changelog` / `menu.learnmore` / `menu.report` / `menu.report.hint`
  // 四个键删了 —— 弹出菜单里那三条外链与左下角那个「提 issue」图标按产品要求一起下线
  // （见 UserMenu.tsx）。菜单现在只有 外观 / 语言 / 退出登录。
  // 左下角用户名右侧的那个图标按钮（只有图标 + title，没有可见文字 ——
  // 侧栏最窄时用户名已经在省略号了，再塞一段文字会把用户名挤没）。
  "menu.star": { zh: "给我们加星", en: "Star us on GitHub" },
  "menu.star.hint": {
    zh: "在 GitHub 给 NotiOps 加星 — https://github.com/aws-samples/sample-notiops",
    en: "Star NotiOps on GitHub — https://github.com/aws-samples/sample-notiops",
  },
  "sources.empty": { zh: "暂无来源", en: "No sources" },
  "panel.close": { zh: "关闭", en: "Close" },
  // DevOps Agent 后台深链（只有 DevOps 那条过程有；面板本身与普通对话共用同一套文案）
  "inv.panel.console": { zh: "在 DevOps Agent 后台查看", en: "View in DevOps Agent console" },
  // 思考过程面板 —— **所有路径共用**（DevOps Agent 与普通对话必须一致，2026-09-04 客户要求）。
  // 原来 DevOps 那条有自己的 inv.panel.title「调查过程」/ inv.entry「查看调查过程」，已删除。
  "think.panel.title": { zh: "思考过程", en: "Thinking" },
  "think.panel.empty": { zh: "思考与工具调用过程将在这里实时更新…", en: "Reasoning and tool calls will stream here…" },
  "think.panel.live": { zh: "进行中", en: "Live" },
  "think.entry": { zh: "查看思考过程", en: "View thinking" },
  "think.entry.count": { zh: "{n} 步", en: "{n} steps" },
  "think.repeat": { zh: "×{n}", en: "×{n}" },
  "sidebar.collapse": { zh: "收起侧边栏", en: "Collapse sidebar" },
  "sidebar.expand": { zh: "展开侧边栏", en: "Expand sidebar" },
};

export function detectLocale(): Locale {
  // 默认英文显示；仅当用户手动切换过（localStorage 有记录）才用其选择。
  const saved = (() => {
    try {
      return localStorage.getItem("notiops-chat-lang");
    } catch {
      return null;
    }
  })();
  if (saved === "zh" || saved === "en") return saved;
  return "en";
}

export function saveLocale(l: Locale) {
  try {
    localStorage.setItem("notiops-chat-lang", l);
  } catch {
    /* ignore */
  }
}

export const LocaleContext = createContext<{ locale: Locale; setLocale: (l: Locale) => void }>({
  locale: "zh",
  setLocale: () => {},
});

// ── 主题（Appearance）──
// 仅 dark / light 两种，默认 dark，用户可手动切 light。
// （曾做过"跟随系统"，但部分浏览器/环境的 prefers-color-scheme 不反映 OS 暗色、
//  会误报 light，体验不可靠，故移除——默认 Dark 更稳。）
export type Theme = "dark" | "light";
export type ThemePref = Theme; // 不再有 system

/** 读用户保存的偏好（默认 dark）。 */
export function detectThemePref(): ThemePref {
  try {
    const saved = localStorage.getItem("notiops-chat-theme");
    if (saved === "dark" || saved === "light") return saved;
  } catch { /* ignore */ }
  return "dark";
}

/** 偏好 → 生效主题（现在一一对应）。 */
export function resolveTheme(pref: ThemePref): Theme {
  return pref === "light" ? "light" : "dark";
}

export function detectTheme(): Theme {
  return detectThemePref();
}
export function saveThemePref(p: ThemePref) {
  try { localStorage.setItem("notiops-chat-theme", p); } catch { /* ignore */ }
}
export function saveTheme(p: ThemePref) { saveThemePref(p); }

export const ThemeContext = createContext<{ pref: ThemePref; theme: Theme; setPref: (p: ThemePref) => void }>({
  pref: "dark",
  theme: "dark",
  setPref: () => {},
});
export function useTheme() {
  return useContext(ThemeContext);
}

export function useT() {
  const { locale } = useContext(LocaleContext);
  return (key: keyof typeof STRINGS | string) => {
    const entry = STRINGS[key as string];
    return entry ? entry[locale] : (key as string);
  };
}

export function useLocale() {
  return useContext(LocaleContext);
}
