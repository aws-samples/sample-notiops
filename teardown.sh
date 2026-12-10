#!/bin/bash
# =============================================================================
# teardown.sh —— 删除 ./setup.sh 部署出来的整套 NotiOps 环境
# =============================================================================
# 和 setup.sh 一一对应:setup.sh 建了什么,这里就删什么 —— 顺序按依赖倒序,
# 并把 setup.sh 用 boto3/CLI 直建的「非 CDK 资源」(CUR 相关的**不删**,见下;
# EventBridge Scheduler、WebSearch Gateway、Secrets 的恢复期)一起收尾。
#
# 两档语义(与一键部署的 TeardownMode 对齐):
#   默认(保数据)          删栈与运行时,保留四张 RETAIN 表(notiops-config /
#                         notiops-conversations / notiops-web-chat /
#                         notiops-inspection)。CUR 报告/CUR 桶/Athena 集成栈**一概保留**。
#   --delete-everything   连表、残留日志组一起删。⚠️ **不含 CUR**:报告定义 / 交付桶 /
#                         Athena 集成栈 / 保存查询都保留 —— 那是账单数据,而且留着重装可直接复用。
#
# ⚠️ 数据桶 notiops-data-<账号>-<区域> 在 setup.sh 这条路径上是 DESTROY +
#    autoDeleteObjects,**两档都会随主栈消失**(Skills、长报告都在里面)。所以本脚本
#    默认会先把它同步到本地备份目录;不想备份用 --no-backup。
#
# 用法:
#   ./teardown.sh --dry-run                    # 只盘点,不删任何东西(先跑这个)
#   ./teardown.sh                              # 删环境、保数据(会要求手输账号号码确认)
#   ./teardown.sh --delete-everything          # 全删(额外要求输入 DELETE EVERYTHING)
#   ./teardown.sh --region us-east-1 --profile my-profile
#   ./teardown.sh --backup-dir ~/notiops-backup   # 指定备份目录
#   ./teardown.sh --delete-member-stacksets    # 多账号部署:连成员账号 StackSet 一起删
#
# 参数:
#   --region <r>                部署区域(默认取 AWS_REGION / AWS_DEFAULT_REGION,再问)
#   --profile <p>               AWS CLI profile(默认取 AWS_PROFILE / default)
#   --dry-run                   只盘点并打印将要执行的删除,不改任何东西
#   --delete-everything         连数据一起删(表 / 残留日志组;**CUR 相关一律保留**)
#   --backup-dir <dir>          备份目录(默认 $HOME/notiops-teardown-backup-<时间戳>,在仓库目录之外)
#   --no-backup                 不做任何备份(数据桶随栈消失,不可恢复)
#   --delete-member-stacksets   删两个成员账号 StackSet 及其实例(跨账号,默认跳过)
#   --yes                       跳过交互确认(自动化用;极其危险,请配合 --dry-run 先验)
#   --lang zh|en                界面语言(默认按 $LANG 判断)
#
# 绝不碰的东西(哪怕名字里有 notiops):CDK bootstrap(CDKToolkit 栈、
# cdk-hnb659fds-assets-* 桶、cdk-hnb659fds-container-assets-* ECR、
# SSM /cdk-bootstrap/hnb659fds/version)、Glue 数据库 cid_cur(属 CID 项目)、
# Security Hub 委派管理员与 Finding Aggregator、任何不在下面允许清单里的资源。
# 本脚本只按【精确名字】删,不做前缀批量删除(日志组清理除外,且那几个前缀都是本项目独占)。
# =============================================================================
set -euo pipefail

# ─── 参数解析 ───
REGION=""
PROFILE=""
DRY_RUN=false
DELETE_EVERYTHING=false
BACKUP_DIR=""
DO_BACKUP=true
DELETE_STACKSETS=false
ASSUME_YES=false
UI_LANG=""

while [ $# -gt 0 ]; do
  case "$1" in
    --region) REGION="${2:-}"; shift 2 ;;
    --profile) PROFILE="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=true; shift ;;
    --delete-everything) DELETE_EVERYTHING=true; shift ;;
    --backup-dir) BACKUP_DIR="${2:-}"; shift 2 ;;
    --no-backup) DO_BACKUP=false; shift ;;
    --delete-member-stacksets) DELETE_STACKSETS=true; shift ;;
    --yes|-y) ASSUME_YES=true; shift ;;
    --lang) UI_LANG="${2:-}"; shift 2 ;;
    --lang=*) UI_LANG="${1#--lang=}"; shift ;;
    -h|--help) grep '^#[^!]' "$0" | sed 's/^# \{0,1\}//' | head -45; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done

# ─── UI 语言检测(与 setup.sh 同一套判据)───
if [ "$UI_LANG" != "en" ] && [ "$UI_LANG" != "zh" ]; then
  case "${LC_ALL:-${LANG:-}}" in
    zh_*|zh|*zh_CN*|*zh_TW*|*zh_HK*) UI_LANG="zh" ;;
    *) UI_LANG="en" ;;
  esac
fi
# t "<中文>" "<English>" —— 按 UI_LANG 输出对应语言。
t() { if [ "$UI_LANG" = "zh" ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }
export UI_LANG

RED=$'\033[31m'; GRN=$'\033[32m'; YEL=$'\033[33m'; BLU=$'\033[34m'; RST=$'\033[0m'
info() { echo "${BLU}[teardown]${RST} $*"; }
ok()   { echo "${GRN}[ ok ]${RST} $*"; }
warn() { echo "${YEL}[warn]${RST} $*"; }
die()  { echo "${RED}[FAIL]${RST} $*" >&2; exit 1; }
step() { echo ""; echo "${BLU}── $* ──${RST}"; }

# ─── 依赖 ───
command -v aws >/dev/null 2>&1 || die "$(t "需要 AWS CLI(未找到 aws 命令)" "AWS CLI is required (aws not found)")"

if [ -n "$PROFILE" ]; then export AWS_PROFILE="$PROFILE"; fi

# 区域:命令行 > 环境变量 > 交互询问。NotiOps 的资源都在部署区,不能猜错。
if [ -z "$REGION" ]; then REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-}}"; fi
if [ -z "$REGION" ]; then
  read -r -p "$(t "部署区域(如 us-east-1): " "Deployment region (e.g. us-east-1): ")" REGION
fi
[ -n "$REGION" ] || die "$(t "必须指定区域(--region)" "A region is required (--region)")"

# `aws` 包装:统一带区域,并把错误吞掉交给调用方判断(只在需要时打印类型化的提示)。
awsc() { aws "$@" --region "$REGION"; }
awsq() { aws "$@" --region "$REGION" --output text 2>/dev/null || true; }

ACCOUNT="$(aws sts get-caller-identity --query Account --output text 2>/dev/null || true)"
[ -n "$ACCOUNT" ] && [ "$ACCOUNT" != "None" ] || \
  die "$(t "取不到当前账号(凭证无效或已过期)" "Cannot resolve the current account (credentials invalid or expired)")"

# ─── 资源清单(全部来自 setup.sh / CDK 里写死的名字)───
STACK_MAIN="NotiOpsBackendStack"
STACK_IM="ImStack"          # IM 的 Webhook + Lambda（现役）
# BotStack = ECS 长连接（2026-09-03 / M2 退役，已不再由 infra/bin/app.ts 实例化）。
# 名字**必须留着**：M2 之前装过的账号里这个栈还在，卸载要能把它一起清掉。
STACK_BOT="BotStack"
STACK_WEBCHAT="WebChatStack"
STACK_AGENT="AgentCore-NotiOpsWebChat-default"
STACK_CUR_ATHENA="notiops-cur-athena-${ACCOUNT}"
BUCKET_FRONTEND="notiops-frontend-${ACCOUNT}-${REGION}"
BUCKET_CHAT_FRONTEND="notiops-chat-frontend-${ACCOUNT}-${REGION}"
BUCKET_DATA="notiops-data-${ACCOUNT}-${REGION}"
BUCKET_CUR="notiops-cur-${ACCOUNT}-${REGION}"
CUR_REPORT="notiops-cur-report"
SCHEDULE_CUR="notiops-cur-finalizer-${ACCOUNT}"
GW_NAME="notiops-websearch-gw"
GW_ROLE="notiops-websearch-gateway-role"
GW_ROLE_POLICY="NotiOpsWebSearchGateway"
STACKSET_ONBOARD="notiops-member-onboarding"
STACKSET_DA="notiops-member-devops-agent"

# ─── service-managed StackSet 的操作身份(CallAs)────────────────────────────
# 多账号部署可以由**组织管理账号**(`CallAs=SELF`)或**已注册的 StackSets 委派管理员**
# (`CallAs=DELEGATED_ADMIN`)驱动 —— 判定逻辑见下面的 detect_stackset_call_as()。
# StackSet 实体在两种形态下都存放在**管理账号**里,委派管理员不带 `--call-as` 时
# `describe-stack-set` 在本账号命名空间里**查不到**它。
#
# 🔴 teardown 里漏掉它的后果比 setup 更糟:盘点阶段判「没有 StackSet」⇒ 不列、不问、
#    不删,`--delete-stacksets` 静默变成 no-op,最后打印「已清理完毕」——
#    而管理账号里的 StackSet 和全组织的成员账号 stack **全都还在**(继续留着只读角色
#    和事件转发规则),客户以为卸干净了。
#
# ⚠️ `SS_CALL_AS` 是**未加引号**展开的参数片段(SELF 时为空串 = 用 CLI 默认值)。
#    与 setup.sh::detect_stackset_call_as 同一套算法,含**按 service principal 过滤**
#    ——一个账号可能是**别的**服务的委派管理员,那也会让它拿到 Organizations 只读权限。
STACKSET_CALL_AS="SELF"
SS_CALL_AS=""
STACKSETS_SERVICE_PRINCIPAL="member.org.stacksets.cloudformation.amazonaws.com"
detect_stackset_call_as() {
  local mgmt
  mgmt=$(aws organizations describe-organization \
    --query 'Organization.MasterAccountId' --output text 2>/dev/null || echo "")
  [ -n "$mgmt" ] && [ "$mgmt" != "None" ] || return 0
  [ "$ACCOUNT" = "$mgmt" ] && return 0        # 管理账号:CallAs=SELF(缺省)
  if aws organizations list-delegated-administrators \
       --service-principal "$STACKSETS_SERVICE_PRINCIPAL" \
       --query 'DelegatedAdministrators[].Id' --output text 2>/dev/null \
     | tr '\t' '\n' | grep -qx "$ACCOUNT"; then
    STACKSET_CALL_AS="DELEGATED_ADMIN"
    SS_CALL_AS="--call-as DELEGATED_ADMIN"
  fi
  return 0
}
detect_stackset_call_as
# ⚠️ 这个清单必须与 CDK 里 RemovalPolicy.RETAIN 的表**一一对应**（少一张的后果：
#    teardown 后那张表带着 PITR 持续计费，且盘点/删除/清点四处循环全看不见它 ——
#    notiops-inspection 就这样漏过一次，2026-09-04 实测删库时靠手工补删）。
#    tests/test_teardown_retained_tables.py 把两边钉在一起，加表先加那边判据。
TABLES_RETAINED=("notiops-config" "notiops-conversations" "notiops-web-chat" "notiops-inspection" "notiops-security")
# ⚠️ 这个清单必须与 CDK 里 `new secretsmanager.Secret` 建的**每一个** secret 一一对应
#    （现在是八个，全都 RemovalPolicy.DESTROY，见 infra/lib/notiops-backend-stack.ts）。
#    少一个的后果不是「少删一个」，而是**下次装不上**：CFN 删 secret 只是把它排进
#    7-30 天恢复期，名字仍然被占着 —— 重装时同名 CreateSecret 直接
#    `InvalidRequestException: ... already scheduled for deletion` → 主栈
#    CREATE_FAILED 回滚。客户看到的是「干净卸载完却重装失败」，而卸载那一次报的是成功。
#    notiops/im-bot-dingtalk（钉钉 2026-09-08 开放）与 notiops/slack-signing-secret
#    （webhook 验签，Socket Mode 时代没有）就这样各漏过一次 —— 与 notiops-inspection
#    漏出 TABLES_RETAINED 完全同类：新资源比这份清单晚出现，没人回来补。
#    tests/test_teardown_secrets.py 把两边钉在一起，加 secret 先加那边判据。
SECRETS=("notiops/im-bot-feishu" "notiops/im-bot-dingtalk" "notiops/slack-bot-token" \
         "notiops/slack-app-token" "notiops/slack-signing-secret" \
         "notiops/bedrock-api-key" "notiops/litellm-config" \
         "notiops/aliyun-credentials")
# 日志组:WebChatStack 走 logRetention(Lambda 自建 log group)、ECS/AgentCore 也各自建,
# 删栈后会剩下孤儿。这几个前缀都是本项目独占(栈名前缀 / notiops 前缀),不会误伤别人。
# 🔴 每一项都必须是**完整的日志组名前缀**,不能写栈名。
#
# `aws logs describe-log-groups --log-group-name-prefix` 是**字面前缀匹配**,而 CDK 给
# Lambda 生成的日志组叫 `/aws/lambda/<栈名>-<逻辑id><hash>` —— 所以写裸栈名
# (`NotiOpsBackendStack`)永远匹配 **0** 条。
#
# 这个 bug 的形态值得记一笔:它**不报错**。`--delete-everything` 跑完退出码 0、脚本还
# 自报「本脚本负责的资源都没了」,而账号里实际留着 20 个日志组(v1.0.29 实测:
# `/aws/lambda/NotiOpsBackendStack-*` 10 个 + `/aws/lambda/WebChatStack-*` 10 个)。
# 前 3 项带了正确前缀、确实删掉了,这正好反证问题出在缺前缀而不是权限或 API。
#
# ⚠️ `ImStack` 是**当前**的 IM 栈名,`BotStack` 是旧名 —— 两个都留着:前者管新部署,
#    后者给老部署兜底。漏掉 `ImStack` 曾经没被观察到,只是因为那次它恰好没产生日志组。
LOG_PREFIXES=("/aws/lambda/notiops" "/aws/vendedlogs/RUMService_notiops" \
              "/aws/bedrock-agentcore/runtimes/NotiOpsWebChat" \
              "/aws/lambda/NotiOpsBackendStack" "/aws/lambda/WebChatStack" \
              "/aws/lambda/ImStack" "/aws/lambda/BotStack" \
              "/aws/lambda/AgentCore-NotiOpsWebChat")

# ─── 小工具 ───
stack_status() {  # $1=栈名;不存在返回空
  aws cloudformation describe-stacks --stack-name "$1" --region "$REGION" \
    --query 'Stacks[0].StackStatus' --output text 2>/dev/null || true
}
bucket_exists() { aws s3api head-bucket --bucket "$1" --region "$REGION" >/dev/null 2>&1; }
table_exists()  { aws dynamodb describe-table --table-name "$1" --region "$REGION" >/dev/null 2>&1; }

# 一键部署(单栈 CloudFormation)用的是【同一套物理名】—— 同一个账号+区域里若装过
# 一键部署,notiops-config / notiops-web-chat / notiops-data-* 可能属于那个栈。
# 清空/删除前先问 CloudFormation「这资源是谁的」:不是本脚本负责的那几个栈,就跳过。
owner_stack() {
  aws cloudformation describe-stack-resources --physical-resource-id "$1" --region "$REGION" \
    --query 'StackResources[0].StackName' --output text 2>/dev/null || true
}
is_our_stack() {
  case "$1" in
    "$STACK_MAIN"|"$STACK_IM"|"$STACK_BOT"|"$STACK_WEBCHAT"|"$STACK_AGENT"|"$STACK_CUR_ATHENA") return 0 ;;
    *) return 1 ;;
  esac
}
# 返回 0 = 可以动;返回 1 = 属于别的栈,必须跳过(并打印是谁的)。
may_touch() {
  local name="$1" own
  own="$(owner_stack "$name")"
  # 没人认领(栈已删 / 非 CFN 建的资源)→ 可以动。
  if [ -z "$own" ] || [ "$own" = "None" ]; then return 0; fi
  if is_our_stack "$own"; then return 0; fi
  warn "$(t "跳过 $name —— 它属于另一个栈 $own(很可能是一键部署的单栈)。" \
           "Skipping $name — it belongs to another stack, $own (most likely the one-click single stack).")"
  echo "$(t "  要删它请去删那个栈(一键部署用栈参数 TeardownMode 控制保不保数据)。" \
           "  Delete that stack instead (the one-click stack controls data retention via its TeardownMode parameter).")"
  return 1
}

run() {  # dry-run 时只打印
  if [ "$DRY_RUN" = true ]; then echo "    ${YEL}would run:${RST} $*"; return 0; fi
  "$@"
}

# =============================================================================
# 1. 盘点 —— 只看,不动
# =============================================================================
step "$(t "盘点(只读)" "Inventory (read-only)")"
echo "$(t "账号: " "Account: ")${ACCOUNT}    $(t "区域: " "Region: ")${REGION}"
echo "$(t "模式: " "Mode: ")$([ "$DELETE_EVERYTHING" = true ] && t "全删(含数据)" "delete everything (incl. data)" || t "保数据" "keep data")$([ "$DRY_RUN" = true ] && t "  · DRY-RUN(不会删任何东西)" "  · DRY-RUN (nothing will be deleted)")"
echo ""

FOUND_ANY=false
echo "$(t "CloudFormation 栈:" "CloudFormation stacks:")"
for s in "$STACK_AGENT" "$STACK_IM" "$STACK_BOT" "$STACK_WEBCHAT" "$STACK_MAIN" "$STACK_CUR_ATHENA"; do
  st="$(stack_status "$s")"
  if [ -n "$st" ] && [ "$st" != "None" ]; then
    echo "  · $s  ($st)"; FOUND_ANY=true
  else
    echo "  · $s  $(t "—— 不存在" "— not present")"
  fi
done

# 盘点阶段就把「属于别的栈」标出来 —— dry-run 要能提前看见同名冲突,而不是删到一半才知道。
own_note() {
  local own; own="$(owner_stack "$1")"
  if [ -z "$own" ] || [ "$own" = "None" ]; then return 0; fi
  if is_our_stack "$own"; then printf '%s' "  [$own]"; return 0; fi
  printf '%s' "  ⚠️ $(t "属于栈 $own,本脚本会跳过" "owned by stack $own — this script will skip it")"
}

echo "$(t "S3 桶:" "S3 buckets:")"
for b in "$BUCKET_FRONTEND" "$BUCKET_CHAT_FRONTEND" "$BUCKET_DATA" "$BUCKET_CUR"; do
  if bucket_exists "$b"; then
    n="$(aws s3 ls "s3://$b" --recursive --summarize 2>/dev/null | awk '/Total Objects:/{print $3}')"
    echo "  · $b  ($(t "对象数 " "objects ")${n:-?})$(own_note "$b")"; FOUND_ANY=true
  else
    echo "  · $b  $(t "—— 不存在" "— not present")"
  fi
done

echo "$(t "DynamoDB 表(RETAIN,删栈带不走):" "DynamoDB tables (RETAIN — stack deletion keeps them):")"
for tb in "${TABLES_RETAINED[@]}"; do
  if table_exists "$tb"; then
    echo "  · $tb$(own_note "$tb")"; FOUND_ANY=true
  else
    echo "  · $tb  $(t "—— 不存在" "— not present")"
  fi
done

echo "$(t "setup.sh 直建的非 CDK 资源:" "Non-CDK resources created directly by setup.sh:")"
CUR_FOUND="$(aws cur describe-report-definitions --region us-east-1 \
  --query "ReportDefinitions[?ReportName=='${CUR_REPORT}'].ReportName" --output text 2>/dev/null || true)"
[ -n "$CUR_FOUND" ] && [ "$CUR_FOUND" != "None" ] && { echo "  · CUR report: $CUR_REPORT"; FOUND_ANY=true; } \
  || echo "  · CUR report: $CUR_REPORT  $(t "—— 不存在" "— not present")"
SCHED_FOUND="$(awsq scheduler get-schedule --name "$SCHEDULE_CUR" --query Name)"
[ -n "$SCHED_FOUND" ] && [ "$SCHED_FOUND" != "None" ] && { echo "  · Scheduler: $SCHEDULE_CUR"; FOUND_ANY=true; } \
  || echo "  · Scheduler: $SCHEDULE_CUR  $(t "—— 不存在" "— not present")"
GW_ID="$(awsq bedrock-agentcore-control list-gateways --query "items[?name=='${GW_NAME}'].gatewayId | [0]")"
[ -n "$GW_ID" ] && [ "$GW_ID" != "None" ] && { echo "  · WebSearch Gateway: $GW_NAME ($GW_ID)"; FOUND_ANY=true; } \
  || { GW_ID=""; echo "  · WebSearch Gateway: $GW_NAME  $(t "—— 不存在" "— not present")"; }
if aws iam get-role --role-name "$GW_ROLE" >/dev/null 2>&1; then
  echo "  · IAM role: $GW_ROLE"; FOUND_ANY=true
else
  echo "  · IAM role: $GW_ROLE  $(t "—— 不存在" "— not present")"
fi
for ss in "$STACKSET_ONBOARD" "$STACKSET_DA"; do
  if aws cloudformation describe-stack-set --stack-set-name "$ss" $SS_CALL_AS --region "$REGION" >/dev/null 2>&1; then
    cnt="$(awsq cloudformation list-stack-instances --stack-set-name "$ss" $SS_CALL_AS --query 'length(Summaries)')"
    echo "  · StackSet: $ss  ($(t "实例 " "instances ")${cnt:-?})"; FOUND_ANY=true
  else
    echo "  · StackSet: $ss  $(t "—— 不存在" "— not present")"
  fi
done

if [ "$FOUND_ANY" = false ]; then
  ok "$(t "这个账号/区域里没有找到任何 NotiOps 资源 —— 无事可做。" "No NotiOps resources found in this account/region — nothing to do.")"
  exit 0
fi

# =============================================================================
# 2. 确认(不可逆)
# =============================================================================
if [ "$DRY_RUN" = true ]; then
  echo ""
  ok "$(t "DRY-RUN 结束:上面是盘点结果。去掉 --dry-run 才会真的删。" "DRY-RUN done: the above is the inventory. Drop --dry-run to actually delete.")"
  echo "$(t "  提示:先看一眼备份目录的默认位置,以及 --delete-everything 会多删什么(见 --help)。" \
           "  Tip: check the default backup location, and what --delete-everything additionally deletes (see --help).")"
  exit 0
fi

step "$(t "确认" "Confirm")"
warn "$(t "即将删除账号 ${ACCOUNT} / ${REGION} 里的 NotiOps 环境。这是不可逆的。" \
         "About to delete the NotiOps environment in account ${ACCOUNT} / ${REGION}. This is irreversible.")"
if [ "$DELETE_EVERYTHING" = true ]; then
  warn "$(t "--delete-everything:四张 RETAIN 表与残留日志组也会删。CUR 相关(报告定义/交付桶/Athena 集成栈/保存查询)【保留】—— 账单数据,且重装可直接复用。" \
           "--delete-everything: the four RETAIN'd tables and leftover log groups are also deleted. Everything CUR-related (report definition, delivery bucket, Athena integration stack, saved queries) is KEPT -- it is billing data, and a reinstall reuses it.")"
fi
if [ "$ASSUME_YES" = false ]; then
  printf "%s" "$(t "请输入 12 位账号号码确认: " "Type the 12-digit account id to confirm: ")"
  read -r ans
  [ "$ans" = "$ACCOUNT" ] || die "$(t "输入不匹配,已取消(未删任何东西)。" "Input did not match — cancelled (nothing deleted).")"
  if [ "$DELETE_EVERYTHING" = true ]; then
    printf "%s" "$(t "再输入 DELETE EVERYTHING 确认删数据: " "Type DELETE EVERYTHING to confirm data deletion: ")"
    read -r ans2
    [ "$ans2" = "DELETE EVERYTHING" ] || die "$(t "输入不匹配,已取消(未删任何东西)。" "Input did not match — cancelled (nothing deleted).")"
  fi
else
  warn "$(t "--yes:跳过交互确认。" "--yes: skipping interactive confirmation.")"
fi

# =============================================================================
# 3. 备份(数据桶两档都会随栈消失,所以默认先备)
# =============================================================================
if [ "$DO_BACKUP" = true ]; then
  step "$(t "备份" "Backup")"
  if [ -z "$BACKUP_DIR" ]; then
    # 默认放在**仓库目录之外**(待办 #36,2026-10-23)。以前默认是当前目录(也就是仓库根),而
    # setup.sh 把仓库根打成 Lambda 代码包 —— 跑过 teardown 再在同一个目录重跑 setup.sh,这份备份
    # (--delete-everything 时含配置表 / 网页会话表的导出)就进了 Lambda 代码包(验证账号实测
    # 45 个文件)。代码包现在已改成允许清单、不会再带上它;默认位置也挪出仓库,备份不再出现在
    # 待提交列表里,也就不会被误提交。
    BACKUP_DIR="${HOME:-.}/notiops-teardown-backup-$(date -u +%Y%m%dT%H%M%SZ)"
  fi
  mkdir -p "$BACKUP_DIR"
  info "$(t "备份目录: " "Backup directory: ")$BACKUP_DIR"
  if bucket_exists "$BUCKET_DATA"; then
    info "$(t "同步数据桶(Skills / 长报告)…" "Syncing the data bucket (skills / reports)…")"
    aws s3 sync "s3://$BUCKET_DATA" "$BACKUP_DIR/data-bucket/" --region "$REGION" >/dev/null \
      && ok "$(t "数据桶已备份" "Data bucket backed up")" \
      || warn "$(t "数据桶同步失败(继续;删除会丢这些对象)" "Data bucket sync failed (continuing; those objects will be lost)")"
  fi
  # 表在保数据模式下不会被删,不必备;全删模式下必须先导出。
  if [ "$DELETE_EVERYTHING" = true ]; then
    for tb in "${TABLES_RETAINED[@]}"; do
      table_exists "$tb" || continue
      info "$(t "导出表 " "Exporting table ")$tb …"
      aws dynamodb scan --table-name "$tb" --region "$REGION" --output json \
        > "$BACKUP_DIR/${tb}.json" 2>/dev/null \
        && ok "$(t "已导出 " "Exported ")$BACKUP_DIR/${tb}.json" \
        || warn "$(t "导出失败(表可能很大,可自行用 DynamoDB 导出到 S3): " "Export failed (table may be large; use DynamoDB export-to-S3): ")$tb"
    done
  fi
else
  warn "$(t "--no-backup:不备份。数据桶(Skills / 长报告)会随主栈一起消失。" \
           "--no-backup: no backup. The data bucket (skills / reports) will be destroyed with the main stack.")"
fi

# =============================================================================
# 4. 删除(按依赖倒序)
# =============================================================================
# ─── CUR 相关的东西:**一概不删**(2026-09-20 产品决策)──────────────────────────
#
# 包括 CUR 报告定义、CUR 交付桶(连里面的 Parquet)、`notiops-cur-athena-<账号>` 那个
# 官方 Athena 集成栈(Glue 库/表/crawler)、以及 lambda6 下发的 Athena 保存查询。
#
# 两个理由,后一个才是决定性的:
#   ① 那是客户的**账单历史**,而 AWS **不补发**过去的月份 —— 删掉就永久断档。
#   ② **留着能让重装立刻可用**。新建 CUR 到首次交付有 ~24h 硬延迟;而如果这些东西还在,
#      重装后 `lambda6_cur_finalizer` 会走「复用既有 CUR」的快路(它按 S3 路径去 Glue
#      **动态发现**已有表,不靠命名约定),**几分钟**就翻 READY,客户不用再等一天。
#      反过来说:删了它们,重装的客户要重新等 24 小时 —— 这是纯粹的损失。
#
# ⚠️ **两种模式下都保留**,所以这个报告在 `--delete-everything` 与保数据模式下都要打 ——
#    它既不属于「保数据模式保留、加个参数就能删」那一类,也不该出现在「删完清点」的
#    「仍在 …」列表里(那会让客户以为没删干净,而那恰恰是设计意图)。
#    脚本的 --help、确认提示、以及四份 README 都已按这个口径改过,别只改一处。
report_cur_kept() {
  local any=false
  [ -n "$CUR_FOUND" ] && [ "$CUR_FOUND" != "None" ] && any=true
  bucket_exists "$BUCKET_CUR" && any=true
  [ "$any" = true ] || return 0
  echo ""
  info "$(t "CUR 相关资源【故意保留】(账单数据,且重装时可直接复用):" \
           "CUR resources are deliberately KEPT (billing data, and a reinstall reuses them):")"
  [ -n "$CUR_FOUND" ] && [ "$CUR_FOUND" != "None" ] && echo "    · $(t "CUR 报告定义: " "CUR report definition: ")$CUR_REPORT"
  bucket_exists "$BUCKET_CUR" && echo "    · $(t "CUR 交付桶: " "CUR delivery bucket: ")$BUCKET_CUR"
  aws cloudformation describe-stacks --stack-name "$STACK_CUR_ATHENA" --region "$REGION" >/dev/null 2>&1 \
    && echo "    · $(t "Athena 集成栈: " "Athena integration stack: ")$STACK_CUR_ATHENA"
  echo "    $(t "重装 NotiOps 时 finalizer 会自动发现并复用它们(几分钟,不用再等 24 小时首次交付)。" \
               "On reinstall the finalizer discovers and reuses them within minutes -- no second 24h wait for first delivery.")"
  echo "    $(t "真要删:先在 Billing 控制台删报告定义,再删桶 —— 注意账单历史 AWS 不补发。" \
               "To really remove them: delete the report definition in the Billing console, then the bucket -- note that AWS does not backfill billing history.")"
}

delete_stack_wait() {  # $1=栈名
  local name="$1" st
  st="$(stack_status "$name")"
  if [ -z "$st" ] || [ "$st" = "None" ]; then
    echo "  · $name $(t "已不存在,跳过" "already gone, skipping")"; return 0
  fi
  info "$(t "删栈 " "Deleting stack ")$name ($st)…"
  run aws cloudformation delete-stack --stack-name "$name" --region "$REGION"
  if aws cloudformation wait stack-delete-complete --stack-name "$name" --region "$REGION" 2>/dev/null; then
    ok "$(t "已删除 " "Deleted ")$name"
  else
    warn "$(t "栈删除未成功: " "Stack deletion did not complete: ")$name ($(stack_status "$name"))"
    echo "$(t "  最近的失败事件:" "  Recent failure events:")"
    awsq cloudformation describe-stack-events --stack-name "$name" \
      --query 'StackEvents[?ResourceStatus==`DELETE_FAILED`].[LogicalResourceId,ResourceStatusReason]' \
      | head -5 | sed 's/^/    /'
    warn "$(t "处理完上面的原因后重跑本脚本(幂等)。" "Fix the cause above, then re-run this script (it is idempotent).")"
  fi
}

empty_bucket() {  # $1=桶名;只清空,不删桶(桶本体交给 CFN,避免 autoDelete 自定义资源报错)
  local b="$1"
  bucket_exists "$b" || { echo "  · $b $(t "不存在,跳过" "not present, skipping")"; return 0; }
  may_touch "$b" || return 0
  info "$(t "清空桶 " "Emptying bucket ")$b …"
  run aws s3 rm "s3://$b" --recursive --region "$REGION" >/dev/null || true
  # 开了版本控制的桶(本项目没开;防御性处理)残留 delete marker 会让 CFN 删桶失败。
  local ver; ver="$(awsq s3api get-bucket-versioning --bucket "$b" --query Status)"
  if [ "$ver" = "Enabled" ] || [ "$ver" = "Suspended" ]; then
    if command -v python3 >/dev/null 2>&1 && [ "$DRY_RUN" = false ]; then
      info "$(t "桶开了版本控制,清历史版本…" "Bucket is versioned; purging versions…")"
      python3 - "$b" "$REGION" <<'PY' || warn "$(t "清历史版本失败,可能需手工清" "Purging versions failed; may need manual cleanup")"
import sys, boto3
b, region = sys.argv[1], sys.argv[2]
s3 = boto3.client("s3", region_name=region)
p = s3.get_paginator("list_object_versions")
for page in p.paginate(Bucket=b):
    objs = [{"Key": o["Key"], "VersionId": o["VersionId"]}
            for k in ("Versions", "DeleteMarkers") for o in page.get(k, [])]
    for i in range(0, len(objs), 1000):
        s3.delete_objects(Bucket=b, Delete={"Objects": objs[i:i + 1000], "Quiet": True})
PY
    else
      warn "$(t "桶开了版本控制但没有 python3,历史版本需手工清: " "Bucket is versioned but python3 is unavailable; purge versions manually: ")$b"
    fi
  fi
}

step "$(t "1/8 AgentCore Runtime(agent 本体)" "1/8 AgentCore Runtime (the agent itself)")"
AGENT_DIR="$(cd "$(dirname "$0")" && pwd)/agent-build/NotiOpsWebChat"
# ⚠️ **先探测 `destroy` 子命令是否存在,再决定走哪条路** —— 别直接调。
#
# 实测(2026-09-20,agentcore CLI 当前版本):**根本没有 `destroy` 这个子命令**
# (help 里是 `invoke` / `remove` / `archive` / `export`)。于是原来那句无条件调用
# **每次必失败一次**:CLI 对未知子命令的反应是打完整 usage,于是日志里先灌进约 60 行
# help,再跟一条 `[warn] agentcore destroy 失败,回退删栈`。
#
# 结果是对的(回退删栈能删干净),所以这不是功能缺陷 —— 但它是**运维可读性**缺陷:
# 那 60 行噪音 + 一条 warn 会把**真正的**失败(比如权限不足)盖掉,看日志的人分不清
# 「这是已知的无害回退」还是「这次真出问题了」。
#
# 探测而不是直接删掉这条路:万一某个版本的 CLI 有 `destroy`,它仍然是更合适的入口
# (它维护自己那个同名 CDK 栈)。
if command -v agentcore >/dev/null 2>&1 && [ -d "$AGENT_DIR" ] \
   && agentcore --help 2>/dev/null | grep -qE '^[[:space:]]+destroy\b'; then
  info "$(t "用 agentcore CLI 删(它维护同名 CDK 栈)…" "Using the agentcore CLI (it owns the same-named CDK stack)…")"
  if [ "$DRY_RUN" = true ]; then
    echo "    ${YEL}would run:${RST} (cd $AGENT_DIR && AWS_REGION=$REGION agentcore destroy -y)"
  elif ( cd "$AGENT_DIR" && AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION" agentcore destroy -y ); then
    ok "$(t "agentcore destroy 完成" "agentcore destroy finished")"
  else
    warn "$(t "agentcore destroy 失败,回退删栈" "agentcore destroy failed; falling back to stack deletion")"
    delete_stack_wait "$STACK_AGENT"
  fi
else
  # 这是**当前 CLI 版本下的正常路径**(它没有 `destroy` 子命令),所以用 info 而不是 warn ——
  # 措辞里也不再暗示"少了什么"。删栈本身就能把 runtime / endpoint 一起删干净。
  info "$(t "agentcore CLI 没有 destroy 子命令(或没装 CLI / 没有 agent-build 目录),直接删栈" \
           "The agentcore CLI has no destroy subcommand (or the CLI / agent-build dir is absent) -- deleting the stack directly")"
  delete_stack_wait "$STACK_AGENT"
fi
# CLI 走完也确认栈真没了(agentcore 版本差异:destroy / delete 行为不完全一致)。
delete_stack_wait "$STACK_AGENT"

step "$(t "2/8 IM 栈(Webhook + 老 ECS) / Web Chat 栈" "2/8 IM stacks (webhook + legacy ECS) / Web Chat stack")"
empty_bucket "$BUCKET_CHAT_FRONTEND"
# ImStack 先删:它是 IM 的现役实现(API Gateway HTTP API + ingress/worker Lambda)。
# 漏了它 = 卸载完 webhook 端点还活着,IM 里发消息还会被处理(拿不到表,报错刷日志)。
delete_stack_wait "$STACK_IM"
delete_stack_wait "$STACK_BOT"
delete_stack_wait "$STACK_WEBCHAT"

step "$(t "3/8 清空主栈的桶(非空会让删栈失败)" "3/8 Empty the main stack's buckets (non-empty buckets fail stack deletion)")"
empty_bucket "$BUCKET_FRONTEND"
empty_bucket "$BUCKET_DATA"

step "$(t "4/8 主栈" "4/8 Main stack")"
delete_stack_wait "$STACK_MAIN"

step "$(t "5/8 CUR → Athena 集成栈" "5/8 CUR → Athena integration stack")"
# 这个栈是 lambda6_cur_finalizer 用官方 crawler-cfn.yml 建的,里面含 Glue 数据库
# athenacurcfn_*(随栈删)。Glue 数据库 cid_cur 属于别的项目,本脚本绝不碰。
# ⚠️ **不删** `notiops-cur-athena-<账号>` —— 它装的是 Glue 库/表/crawler,即「CUR 配置」,
# 留着才能让重装走「复用既有 CUR」快路(见下面 --delete-everything 段的说明)。
# 原来这里是 `delete_stack_wait "$STACK_CUR_ATHENA"`,2026-09-20 按产品决策去掉。

step "$(t "6/8 非 CDK 收尾(Scheduler / Gateway / Secrets)" "6/8 Non-CDK cleanup (scheduler / gateway / secrets)")"
if [ -n "$(awsq scheduler get-schedule --name "$SCHEDULE_CUR" --query Name)" ]; then
  info "$(t "删一次性 Scheduler " "Deleting one-shot schedule ")$SCHEDULE_CUR"
  run aws scheduler delete-schedule --name "$SCHEDULE_CUR" --region "$REGION" >/dev/null || true
fi
if [ -n "$GW_ID" ]; then
  info "$(t "删 WebSearch Gateway target + gateway " "Deleting WebSearch gateway target + gateway ")$GW_ID"
  for tgt in $(awsq bedrock-agentcore-control list-gateway-targets --gateway-identifier "$GW_ID" \
                 --query 'items[].targetId'); do
    [ -n "$tgt" ] && [ "$tgt" != "None" ] || continue
    run aws bedrock-agentcore-control delete-gateway-target --gateway-identifier "$GW_ID" \
      --target-id "$tgt" --region "$REGION" >/dev/null || true
  done
  # 删 target 是**异步**的：DELETE 返回成功只表示"开始删了"。不等它真的消失就删
  # Gateway，服务端会以「还挂着 target」拒掉，而上面那个 `|| true` 把失败吞掉 ——
  # 结果是脚本报告"删完了"，Gateway 却还 READY 留在账号里。
  for _ in $(seq 1 40); do   # 40 × 3s
    remaining="$(awsq bedrock-agentcore-control list-gateway-targets \
      --gateway-identifier "$GW_ID" --query 'length(items)')"
    if [ -z "$remaining" ] || [ "$remaining" = "0" ] || [ "$remaining" = "None" ]; then break; fi
    sleep 3
  done
  run aws bedrock-agentcore-control delete-gateway --gateway-identifier "$GW_ID" --region "$REGION" >/dev/null || true
fi
if aws iam get-role --role-name "$GW_ROLE" >/dev/null 2>&1; then
  info "$(t "删 Gateway 服务角色 " "Deleting gateway service role ")$GW_ROLE"
  run aws iam delete-role-policy --role-name "$GW_ROLE" --policy-name "$GW_ROLE_POLICY" >/dev/null 2>&1 || true
  run aws iam delete-role --role-name "$GW_ROLE" >/dev/null 2>&1 || \
    warn "$(t "角色删除失败(可能还挂着别的策略),需手工清: " "Role deletion failed (other policies may be attached); clean up manually: ")$GW_ROLE"
fi
# Secrets 是 DESTROY,但 CFN 删除会留 7-30 天恢复期 —— 同名重建会冲突,这里立即彻底删。
for sec in "${SECRETS[@]}"; do
  if aws secretsmanager describe-secret --secret-id "$sec" --region "$REGION" >/dev/null 2>&1; then
    info "$(t "彻底删 Secret(不留恢复期)" "Force-deleting secret (no recovery window)")$(t ": " ": ")$sec"
    run aws secretsmanager delete-secret --secret-id "$sec" --force-delete-without-recovery \
      --region "$REGION" >/dev/null 2>&1 || true
  fi
done

step "$(t "7/8 数据(仅 --delete-everything)" "7/8 Data (only with --delete-everything)")"
if [ "$DELETE_EVERYTHING" = true ]; then
  for tb in "${TABLES_RETAINED[@]}"; do
    if table_exists "$tb" && may_touch "$tb"; then
      info "$(t "删表 " "Deleting table ")$tb"
      run aws dynamodb delete-table --table-name "$tb" --region "$REGION" >/dev/null || \
        warn "$(t "删表失败: " "Table deletion failed: ")$tb"
    fi
  done
  # 残留日志组(WebChatStack 的 Lambda 自建、ECS、AgentCore、RUM)。
  for pfx in "${LOG_PREFIXES[@]}"; do
    for lg in $(awsq logs describe-log-groups --log-group-name-prefix "$pfx" --query 'logGroups[].logGroupName'); do
      [ -n "$lg" ] && [ "$lg" != "None" ] || continue
      info "$(t "删日志组 " "Deleting log group ")$lg"
      run aws logs delete-log-group --log-group-name "$lg" --region "$REGION" >/dev/null 2>&1 || true
    done
  done
else
  echo "$(t "保数据模式:以下保留(需要时用 --delete-everything 或手工删)" \
           "Keep-data mode: the following are preserved (use --delete-everything, or delete manually)")"
  for tb in "${TABLES_RETAINED[@]}"; do table_exists "$tb" && echo "  · DynamoDB $tb"; done
  # ⚠️ CUR 相关的不列在这里 —— 这一段的语义是「保数据模式保留、`--delete-everything`
  #    就会删」,而 CUR 是**两种模式下都保留**的。混在一起会让人以为加个参数就能删掉。
  #    它由下面那段单独报(措辞是「故意保留」)。
  echo "  · $(t "残留日志组(见下面的收尾清单)" "leftover log groups (see the follow-up list below)")"
fi
# 两种模式都报一次 —— CUR 相关的东西与 --delete-everything 无关,一律保留。
report_cur_kept

step "$(t "8/8 多账号:成员账号 StackSet" "8/8 Multi-account: member-account StackSets")"
# 跨账号删除影响别人的账号,默认只打印命令。--delete-member-stacksets 才真删。
SS_PRESENT=()
for ss in "$STACKSET_ONBOARD" "$STACKSET_DA"; do
  aws cloudformation describe-stack-set --stack-set-name "$ss" $SS_CALL_AS --region "$REGION" >/dev/null 2>&1 && SS_PRESENT+=("$ss")
done
if [ "${#SS_PRESENT[@]}" -eq 0 ]; then
  echo "$(t "没有 StackSet(单账号部署),跳过。" "No StackSets (single-account deployment) — skipping.")"
elif [ "$DELETE_STACKSETS" = false ]; then
  warn "$(t "发现 StackSet,但默认不删(它在成员账号里建资源,删除会影响别人的账号)。" \
           "StackSets found but not deleted by default (they create resources in member accounts).")"
  echo "$(t "  要删就重跑并加 --delete-member-stacksets,或手工:" "  Re-run with --delete-member-stacksets, or do it manually:")"
  # ⚠️ 打出来的命令里必须带上 `$SS_CALL_AS`(委派管理员形态下才非空)。
  #    少了它客户照着粘贴会得到 StackSetNotFoundException —— 而这个错误看起来像
  #    「已经删过了」,于是就真的不管了,成员账号里的只读角色和转发规则永久留着。
  for ss in "${SS_PRESENT[@]}"; do
    cat <<EOF
    aws cloudformation list-stack-instances --stack-set-name $ss $SS_CALL_AS --region $REGION
    aws cloudformation delete-stack-instances --stack-set-name $ss $SS_CALL_AS --region $REGION \\
      --deployment-targets OrganizationalUnitIds=<ou-id> --regions $REGION --no-retain-stacks
    aws cloudformation delete-stack-set --stack-set-name $ss $SS_CALL_AS --region $REGION
EOF
  done
else
  for ss in "${SS_PRESENT[@]}"; do
    OUS="$(awsq cloudformation list-stack-instances --stack-set-name "$ss" $SS_CALL_AS \
             --query 'Summaries[].OrganizationalUnitId' | tr '\t' '\n' | sort -u | grep -v '^None$' | tr '\n' ' ')"
    if [ -n "${OUS// /}" ]; then
      info "$(t "删 $ss 的实例(OU: ${OUS})…" "Deleting $ss instances (OUs: ${OUS})…")"
      # shellcheck disable=SC2086
      OP="$(awsq cloudformation delete-stack-instances --stack-set-name "$ss" $SS_CALL_AS \
              --deployment-targets OrganizationalUnitIds=$(echo "$OUS" | tr ' ' ',' | sed 's/,$//') \
              --regions "$REGION" --no-retain-stacks --query OperationId)"
      if [ -n "$OP" ] && [ "$OP" != "None" ]; then
        info "$(t "等待 StackSet 操作 " "Waiting for StackSet operation ")$OP …"
        for _ in $(seq 1 120); do
          ST="$(awsq cloudformation describe-stack-set-operation --stack-set-name "$ss" $SS_CALL_AS \
                  --operation-id "$OP" --query 'StackSetOperation.Status')"
          case "$ST" in
            SUCCEEDED) ok "$(t "实例已删除" "Instances deleted")"; break ;;
            FAILED|STOPPED) warn "$(t "StackSet 操作未成功(状态 $ST),StackSet 保留待人工处理" "StackSet operation did not succeed (status $ST); the StackSet is left for manual handling")"; break ;;
            *) sleep 10 ;;
          esac
        done
      fi
    fi
    info "$(t "删 StackSet " "Deleting StackSet ")$ss"
    run aws cloudformation delete-stack-set --stack-set-name "$ss" $SS_CALL_AS --region "$REGION" >/dev/null 2>&1 || \
      warn "$(t "StackSet 删除失败(可能还有实例),需手工处理: " "StackSet deletion failed (instances may remain); handle manually: ")$ss"
  done
fi

# =============================================================================
# 5. 删完清点 + 手工收尾清单
# =============================================================================
step "$(t "删完清点" "Post-deletion inventory")"
LEFT=false
# ⚠️ `$STACK_CUR_ATHENA` 与 `$BUCKET_CUR` **不在这个清点里** —— 它们是**故意保留**的
# (见上面 --delete-everything 段:账单数据 + 重装可直接复用)。把它们留在这里会让每次
# teardown 都报「仍在 …」⇒ 客户以为没删干净,而那恰恰是设计意图。
# 它们由上面那段单独、明确地报出来,措辞是「故意保留」而不是「仍在」。
for s in "$STACK_AGENT" "$STACK_IM" "$STACK_BOT" "$STACK_WEBCHAT" "$STACK_MAIN"; do
  st="$(stack_status "$s")"
  if [ -n "$st" ] && [ "$st" != "None" ]; then echo "  · $(t "仍在: " "still there: ")$s ($st)"; LEFT=true; fi
done
for b in "$BUCKET_FRONTEND" "$BUCKET_CHAT_FRONTEND" "$BUCKET_DATA"; do
  bucket_exists "$b" && { echo "  · $(t "仍在: " "still there: ")S3 $b"; LEFT=true; }
done
for tb in "${TABLES_RETAINED[@]}"; do
  table_exists "$tb" && { echo "  · $(t "仍在: " "still there: ")DynamoDB $tb"; LEFT=true; }
done
[ "$LEFT" = false ] && ok "$(t "清点:本脚本负责的资源都没了。" "Inventory: everything this script owns is gone.")"

step "$(t "本脚本【故意】不做的事(需要就自己来)" "What this script deliberately does NOT do (do it yourself if needed)")"
cat <<EOF
$(t "· 成员账号里的 PHD 事件转发栈:在【每个 linked 账号】跑" \
     "· PHD event-forwarder stacks in member accounts: run in EACH linked account")
    ./setup.sh --phd --remove
$(t "· Security Hub 委派管理员 / Finding Aggregator(setup.sh --multi-account 可选步骤):" \
     "· Security Hub delegated admin / finding aggregator (optional step of setup.sh --multi-account):")
    aws securityhub list-finding-aggregators --region $REGION
    aws securityhub disable-organization-admin-account --admin-account-id $ACCOUNT --region $REGION
$(t "· CDK bootstrap(CDKToolkit 栈、cdk-hnb659fds-assets-* 桶、cdk-hnb659fds-container-assets-* ECR、" \
     "· CDK bootstrap (CDKToolkit stack, cdk-hnb659fds-assets-* bucket, cdk-hnb659fds-container-assets-* ECR,")
  $(t "  SSM /cdk-bootstrap/hnb659fds/version):所有 CDK 项目共用,删了会让本账号其它 CDK 部署失败。" \
       "  SSM /cdk-bootstrap/hnb659fds/version): shared by every CDK project — deleting it breaks other deployments.")
$(t "· Glue 数据库 cid_cur(属 Cloud Intelligence Dashboards)、以及任何不是 NotiOps 建的东西。" \
     "· Glue database cid_cur (belongs to Cloud Intelligence Dashboards) and anything NotiOps did not create.")
$(t "· Bedrock 模型访问权限、Organizations 的服务访问设置 —— 别的项目可能也在用。" \
     "· Bedrock model access and AWS Organizations service-access settings — other projects may rely on them.")
$(t "· 一键部署(方式 A)留下的产物镜像桶 notiops-oneclick-mirror-<账号>-<区>:" \
     "· The one-click (method A) artifact mirror bucket notiops-oneclick-mirror-<account>-<region>:")
  $(t "  不是 setup.sh 建的,所以本脚本不动它。但它装着整套发布产物(约 330 MB)且**一直计费**。" \
       "  setup.sh did not create it, so this script leaves it alone. It holds a full set of release artifacts (~330 MB) and keeps costing money.")
  $(t "  「先用方式 A 试用、后来转方式 B」是 README 推荐的路径,所以这个桶很常见 —— 自己删:" \
       "  Trying method A first and then moving to method B is a documented path, so this bucket is common. Delete it yourself:")
  aws s3 rb s3://notiops-oneclick-mirror-$ACCOUNT-$REGION --force
EOF

# ─── StackSet **实例栈**(StackSet-notiops-member-*)—— 只报,绝不删 ──────────────
#
# 为什么要单独扫一遍:上面的盘点查的是**父 StackSet**(`describe-stack-set`),而
# StackSet 下发到本账号的**实例栈**叫 `StackSet-<名字>-<uuid>`,是一个普通 CFN 栈 ——
# `list-stack-sets` / `describe-stack-set` 查不到它,`describe-stacks` 才查得到。
# 于是 v1.0.29 实测出现过:盘点报「StackSet: notiops-member-onboarding —— 不存在」,
# 而账号里那个实例栈**跑完 teardown 依然在**(里面 5 个资源:两条事件转发规则 + 三个角色)。
#
# 🔴 **为什么只报不删**(这点比"检测到"更重要):
#    实例栈存在通常**不是**因为父 StackSet 被删了变成孤儿,而是因为**父 StackSet 在另一个
#    账号里**(组织管理账号 / 委派管理员)——它还活着,只是本账号看不到(见本文件开头
#    `SS_CALL_AS` 那段说明)。此时本地删掉这个实例栈是**错的**:等于把那套多账号接入
#    从这个账号摘掉,而 StackSets 侧还会检测到漂移。
#    该由谁删:在**管理账号**上删对应的 StackSet 实例,或跑 `./setup.sh --phd --remove`。
#
# ⚠️ 但**必须报出来**,因为 `infra/member-account-onboarding.yaml` 里那些资源名是
#    **确定性的**(`notiops-devops-forwarder-role-<账号>`、`notiops-phd-events-forward` …),
#    所以留着它会让**本账号后续的** `./setup.sh --multi-account` / `--phd` 撞"资源已存在"
#    而失败 —— 而用户如果只看到「不存在」,根本不会知道要先处理它。
ORPHAN_SS="$(awsq cloudformation describe-stacks \
  --query 'Stacks[?starts_with(StackName, `StackSet-notiops-member-`)].StackName' 2>/dev/null || true)"
if [ -n "$ORPHAN_SS" ] && [ "$ORPHAN_SS" != "None" ]; then
  echo ""
  warn "$(t "本账号里还有 StackSet 下发的实例栈(本脚本【故意】不删,见下):" \
           "This account still has StackSet-deployed instance stacks (this script deliberately does NOT delete them):")"
  for s in $ORPHAN_SS; do echo "    · $s"; done
  echo "    $(t "它们的父 StackSet 很可能在【另一个账号】(组织管理账号/委派管理员)里、且仍然活着 ——" \
               "Their parent StackSet most likely lives in ANOTHER account (the org management account / delegated admin) and is still alive --")"
  echo "    $(t "在本账号删掉它们等于把多账号接入摘掉,而 StackSets 侧会检测到漂移。" \
               "deleting them here would remove this account's onboarding while StackSets still tracks it as drift.")"
  echo "    $(t "⚠️ 但留着它们会让本账号后续的 ./setup.sh --multi-account / --phd 撞「资源已存在」而失败。" \
               "WARNING: leaving them will make a later ./setup.sh --multi-account / --phd in THIS account fail on already-existing resource names.")"
  echo "    $(t "正确做法:在管理账号上删对应的 StackSet 实例,或跑 ./setup.sh --phd --remove。" \
               "The right fix: delete the matching StackSet instance from the management account, or run ./setup.sh --phd --remove.")"
fi

echo ""
if [ "$DO_BACKUP" = true ] && [ -n "${BACKUP_DIR:-}" ] && [ -d "$BACKUP_DIR" ]; then
  info "$(t "备份在: " "Backup at: ")$BACKUP_DIR"
fi
ok "$(t "teardown 完成。要重装:重跑 ./setup.sh(重装后邀请邮件会重发、IM 凭据要重新填)。" \
       "Teardown complete. To reinstall: re-run ./setup.sh (the invite email is re-sent and IM credentials must be re-entered).")"
