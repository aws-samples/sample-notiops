#!/bin/bash
set -e

# ─── PHD 模式拦截(在依赖检查之前)───
# --phd 模式只需要 python3 + aws CLI, 不需要 node/npm/cdk/docker/jq
PHD_MODE=false
PHD_REMOVE=false
MULTI_ACCOUNT_MODE=false
UI_LANG=""
for arg in "$@"; do
  case "$arg" in
    --phd) PHD_MODE=true ;;
    --remove) PHD_REMOVE=true ;;
    --multi-account) MULTI_ACCOUNT_MODE=true ;;
    --lang=*) UI_LANG="${arg#--lang=}" ;;
    --lang) UI_LANG="next" ;;   # 兼容 "--lang en"（下一个 arg 是值）
    en|zh) [ "$UI_LANG" = "next" ] && UI_LANG="$arg" ;;
  esac
done

# ─── UI 语言检测(双语交互)───
# 优先级: --lang en/zh 显式指定 > $LANG/$LC_ALL 含 "zh" 则中文 > 默认英文。
# 面向全球客户: 非中文环境一律走英文, 避免看不懂提示。
if [ "$UI_LANG" != "en" ] && [ "$UI_LANG" != "zh" ]; then
  case "${LC_ALL:-${LANG:-}}" in
    zh_*|zh|*zh_CN*|*zh_TW*|*zh_HK*) UI_LANG="zh" ;;
    *) UI_LANG="en" ;;
  esac
fi
# t "<中文>" "<English>" —— 按 UI_LANG 输出对应语言(echo 时用 "$(t ... ...)")。
t() { if [ "$UI_LANG" = "zh" ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }
# 导出 UI_LANG,让被本脚本调用的子脚本(deploy_agent.sh / provision_websearch_gateway.sh /
# check-iam-consistency.py)继承同一语言,输出一致的中/英文(子脚本各自 default en 兜底)。
export UI_LANG

if [ "$PHD_MODE" = true ]; then
  # PHD 模式依赖检查(仅需 python3 + aws)
  command -v python3 >/dev/null 2>&1 || { echo "$(t "错误: 需要安装 Python 3" "Error: Python 3 is required")"; exit 1; }
  command -v aws >/dev/null 2>&1 || { echo "$(t "错误: 需要安装 AWS CLI" "Error: AWS CLI is required")"; exit 1; }

  PROJECT_ROOT="$(cd "$(dirname "$0")" && pwd)"
  PHD_STACK_NAME="phd-event-forwarder"
  PHD_TEMPLATE="$PROJECT_ROOT/infra/phd-event-forwarder.yaml"

  if [ "$PHD_REMOVE" = true ]; then
    # ─── --phd --remove: 删除 PHD Stack ───
    echo "============================================"
    echo "  $(t "PHD 事件转发 — 清理 Linked Account Stack" "PHD Event Forwarding — Remove Linked Account Stack")"
    echo "============================================"
    echo ""

    # 获取 SNS Topic ARN 以提取 Region
    PHD_SNS_TOPIC_ARN="${PHD_SNS_TOPIC_ARN:-}"
    if [ -z "$PHD_SNS_TOPIC_ARN" ]; then
      read -p "$(t "请输入 System Account 的 PHD SNS Topic ARN: " "Enter the System Account's PHD SNS Topic ARN: ")" PHD_SNS_TOPIC_ARN
    fi

    if [ -z "$PHD_SNS_TOPIC_ARN" ]; then
      echo "$(t "错误: PHD_SNS_TOPIC_ARN 不能为空" "Error: PHD_SNS_TOPIC_ARN cannot be empty")"
      exit 1
    fi

    # 从 ARN 第 4 段提取 Region
    PHD_REGION=$(echo "$PHD_SNS_TOPIC_ARN" | cut -d':' -f4)
    if [ -z "$PHD_REGION" ]; then
      echo "$(t "错误: 无法从 ARN 提取 Region: " "Error: cannot extract Region from ARN: ")$PHD_SNS_TOPIC_ARN"
      exit 1
    fi

    echo "$(t "Stack 名称:  " "Stack name:   ")$PHD_STACK_NAME"
    echo "$(t "部署 Region: " "Deploy Region: ")$PHD_REGION"
    echo ""

    aws cloudformation delete-stack \
      --stack-name "$PHD_STACK_NAME" \
      --region "$PHD_REGION"

    echo "$(t "等待 Stack 删除完成..." "Waiting for stack deletion to complete...")"
    aws cloudformation wait stack-delete-complete \
      --stack-name "$PHD_STACK_NAME" \
      --region "$PHD_REGION" 2>/dev/null || true

    echo ""
    echo "$(t "✓ PHD Stack 已删除" "✓ PHD stack deleted")"
    exit 0
  fi

  # ─── --phd: 部署 Linked Account PHD Stack ───
  echo "============================================"
  echo "  $(t "PHD 事件转发 — Linked Account 部署" "PHD Event Forwarding — Linked Account Deployment")"
  echo "============================================"
  echo ""

  # 获取 SNS Topic ARN
  PHD_SNS_TOPIC_ARN="${PHD_SNS_TOPIC_ARN:-}"
  if [ -z "$PHD_SNS_TOPIC_ARN" ]; then
    read -p "$(t "请输入 System Account 的 PHD SNS Topic ARN: " "Enter the System Account's PHD SNS Topic ARN: ")" PHD_SNS_TOPIC_ARN
  fi

  if [ -z "$PHD_SNS_TOPIC_ARN" ]; then
    echo "$(t "错误: PHD_SNS_TOPIC_ARN 不能为空" "Error: PHD_SNS_TOPIC_ARN cannot be empty")"
    exit 1
  fi

  # 从 ARN 第 4 段提取 SNS Topic 所在 Region
  SNS_REGION=$(echo "$PHD_SNS_TOPIC_ARN" | cut -d':' -f4)
  if [ -z "$SNS_REGION" ]; then
    echo "$(t "错误: 无法从 ARN 提取 Region: " "Error: cannot extract Region from ARN: ")$PHD_SNS_TOPIC_ARN"
    exit 1
  fi

  # PHD Stack 必须部署在 SNS Topic 所在 Region(EventBridge 跨账号 SNS Target 只支持同 Region)
  PHD_REGION="$SNS_REGION"

  echo "$(t "SNS Topic ARN: " "SNS Topic ARN: ")$PHD_SNS_TOPIC_ARN"
  echo "$(t "部署 Region:   " "Deploy Region: ")$PHD_REGION"
  echo ""

  if [ ! -f "$PHD_TEMPLATE" ]; then
    echo "$(t "错误: CloudFormation 模板不存在: " "Error: CloudFormation template not found: ")$PHD_TEMPLATE"
    exit 1
  fi

  echo "$(t "部署 CloudFormation Stack..." "Deploying CloudFormation stack...")"
  aws cloudformation deploy \
    --template-file "$PHD_TEMPLATE" \
    --stack-name "$PHD_STACK_NAME" \
    --parameter-overrides "PhdSnsTopicArn=$PHD_SNS_TOPIC_ARN" \
    --capabilities CAPABILITY_NAMED_IAM \
    --region "$PHD_REGION"

  echo ""
  echo "============================================"
  echo "  $(t "PHD 事件转发部署完成！" "PHD Event Forwarding deployed!")"
  echo "============================================"
  echo ""
  echo "$(t "Stack 名称:    " "Stack name:    ")$PHD_STACK_NAME"
  echo "$(t "部署 Region:   " "Deploy Region: ")$PHD_REGION"
  echo "SNS Topic ARN: $PHD_SNS_TOPIC_ARN"
  echo ""
  echo "$(t "本账号的 PHD 事件将自动转发到系统账号处理. " "This account's PHD events will be automatically forwarded to the system account.")"
  echo "$(t "如需卸载, 运行: ./setup.sh --phd --remove" "To uninstall, run: ./setup.sh --phd --remove")"
  exit 0
fi

echo "============================================"
echo "  $(t "NotiOps — 一键部署脚本" "NotiOps — One-Click Deployment")"
echo "============================================"
echo ""

# 检查依赖
command -v node >/dev/null 2>&1 || { echo "$(t "错误: 需要安装 Node.js (22+)" "Error: Node.js (22+) is required")"; exit 1; }
command -v npm >/dev/null 2>&1 || { echo "$(t "错误: 需要安装 npm" "Error: npm is required")"; exit 1; }
command -v python3 >/dev/null 2>&1 || { echo "$(t "错误: 需要安装 Python 3" "Error: Python 3 is required")"; exit 1; }
command -v aws >/dev/null 2>&1 || { echo "$(t "错误: 需要安装 AWS CLI" "Error: AWS CLI is required")"; exit 1; }
command -v jq >/dev/null 2>&1 || { echo "$(t "错误: 需要安装 jq" "Error: jq is required")"; exit 1; }

# ─── python3 的 pyexpat：坏了 pip 就起不来，必须在部署任何东西之前 fail fast ───
# 实测踩过(2026-10)：macOS 26.x 上 Homebrew 的 python@3.14(3.14.7)/ python@3.12 bottle，
# pyexpat 链接系统 /usr/lib/libexpat.1.dylib，而系统那份没导出
# _XML_SetAllocTrackerActivationThreshold → `import xml.parsers.expat` ImportError →
# ensurepip / pip 全挂。以前要等 AgentCore 部署完(~5-10 分钟)到 [2/4] `python3 -m venv .venv`
# 才炸，而且 venv 吞掉了真实 stderr，只剩一句 "ensurepip ... returned non-zero exit status 1"。
# 处方与 scripts/preflight.sh 的同名检查保持一致。
notiops_expat_fail() {
  # $1 = import 失败时的完整输出
  echo ""
  echo "$(t "❌ python3 加载不了 pyexpat —— pip / venv 都起不来，部署会在 [2/4] 失败。已在部署前停下。" \
            "❌ python3 cannot load pyexpat -- pip / venv cannot start and the deploy would fail at [2/4]. Stopped before deploying.")"
  echo "   python3 = $(command -v python3)  ($(python3 --version 2>&1))"
  printf '%s\n' "$1" | grep -E 'ImportError|Symbol not found|Expected in' | head -3 | sed 's/^ */   /'
  if printf '%s' "$1" | grep -q '/usr/lib/libexpat'; then
    echo "$(t "   原因：这份 Python 的 pyexpat 链接到 macOS 自带的 libexpat，系统那份太旧。处方(改 Homebrew Cellar 里的一个文件，" \
              "   Cause: this Python's pyexpat links to the macOS system libexpat, which is too old. Fix (patches one file in the Homebrew Cellar;")"
    echo "$(t "   brew upgrade/reinstall 该 python 后要重做)：" "   redo after brew upgrade/reinstall of that python):")"
    echo "     brew install expat"
    echo "     PYEXPAT=\$(python3 -c \"import sysconfig,os,sys; print(os.path.join(sysconfig.get_path('stdlib'),'lib-dynload','pyexpat.cpython-%d%d-darwin.so' % sys.version_info[:2]))\")"
    echo "     install_name_tool -change /usr/lib/libexpat.1.dylib \"\$(brew --prefix expat)/lib/libexpat.1.dylib\" \"\$PYEXPAT\""
    echo "     codesign --sign - --force \"\$PYEXPAT\""
    echo "     python3 -c 'import xml.parsers.expat' && echo expat-ok"
    echo "$(t "   然后 rm -rf .venv 再重跑 ./setup.sh。" "   Then rm -rf .venv and re-run ./setup.sh.")"
  fi
  exit 1
}
if ! _EXPAT_ERR=$(python3 -c 'import xml.parsers.expat' 2>&1); then
  notiops_expat_fail "$_EXPAT_ERR"
fi


# ─── uv：agent 部署的**硬前置**,必须在这里 fail fast ───
# `agentcore deploy` 打 Python CodeZip 时无条件调 `uv pip install`（@aws/agentcore 的
# dist/lib/packaging/python.js → ensureBinaryAvailable('uv')）。机器上没有 uv,那一步必失败。
#
# 为什么它值得一条独立的前置检查(而不是等 deploy_agent.sh 自己报错):
# 这条依赖过去只写在 agent-build/NotiOpsWebChat/README.md 里,客户不会读到;而失败的形态是
# **静默降级** —— agent 部署失败 → 没有 AGENT_RUNTIME_ARN → BFF 回退 echo,而 web 端照常
# 部署成功、脚本照常打印 Chat URL。客户看到的是"部署成功了,但一提问就回显我说的话"。
# 实测客户侧就是这么坏的(2026-08-26)。所以:装不上就在**第一分钟**拦住,而不是二十分钟后。
#
# 官方安装器把 uv 放在 $HOME/.local/bin(部分平台 ~/.cargo/bin),而非交互式 shell 常常
# 不在 PATH 里 —— 先捞一把再判定,避免"明明装了却说没装"。
# REUSE_AGENT_RUNTIME=true 时不打 agent 包(见下面 Web Chat Agent 那一节),uv 用不上,不检查。
if [ "${SKIP_AGENT:-false}" != "true" ] && [ "${REUSE_AGENT_RUNTIME:-false}" != "true" ] && [ -d "$(cd "$(dirname "$0")" && pwd)/agent-build/NotiOpsWebChat" ]; then
  if ! command -v uv >/dev/null 2>&1; then
    for _uv_dir in "$HOME/.local/bin" "$HOME/.cargo/bin"; do
      [ -x "$_uv_dir/uv" ] && { PATH="$_uv_dir:$PATH"; export PATH; break; }
    done
  fi
  if ! command -v uv >/dev/null 2>&1; then
    echo "$(t "错误: 需要安装 uv (Python 包管理器)" "Error: uv (the Python package manager) is required")"
    echo "$(t "  部署 agent runtime 时,agentcore CLI 用 uv 打 Python 依赖包;缺它会导致" "  The agentcore CLI uses uv to package the agent's Python dependencies; without it")"
    echo "$(t "  agent 部署失败,而 Web Chat 会退化成【只回显你说的话】。" "  the agent deployment fails and Web Chat degrades to ECHOING YOUR MESSAGE BACK.")"
    echo ""
    echo "$(t "  安装(macOS / Linux):" "  Install (macOS / Linux):")"
    echo "      curl -LsSf https://astral.sh/uv/install.sh | sh"
    echo "$(t "  或:" "  Or:")  brew install uv   |   pipx install uv   |   pip3 install uv"
    echo "$(t "  文档: " "  Docs: ")https://docs.astral.sh/uv/getting-started/installation/"
    echo ""
    echo "$(t "  装完新开一个终端(或 source ~/.bashrc / ~/.zshrc)让 uv 进 PATH,再重跑本脚本。" "  After installing, open a new shell (or source your rc file) so uv is on PATH, then re-run this script.")"
    echo "$(t "  （只想先部署 web 端、之后再补 agent:SKIP_AGENT=true ./setup.sh）" "  (To deploy only the web side for now and add the agent later: SKIP_AGENT=true ./setup.sh)")"
    exit 1
  fi
fi

# 容器构建工具:**已不再需要**(2026-09-03,IM 重构 M2)。
# 唯一需要 docker/finch 的地方是老 BotStack 那 5 处 `ContainerImage.fromAsset("../")`
# ——ECS 长连接容器。IM 现在走 Webhook + Lambda(ImStack),依赖打成普通 zip 层
# (scripts/build_im_layer.sh 用 pip --platform manylinux2014_x86_64,不用容器)。
# 所以这里不再探测、也不再有"选了 IM 就必须装 Docker"的硬闸门。
#
# ⚠️ 别顺手把 finch 支持加回来:若将来又引入 Docker 资产,同时要改
#   docs/PREREQUISITES.md{,.en.md} 的「容器运行时」那一行(现在写的是**不需要**)、
#   docs/DEPLOYMENT.md{,.en.md} 的前置条件表、仓库根那两份 README(中英各一),
#   以及 scripts/preflight.sh(它现在**完全没有**容器这一项),
#   否则客户按文档准备好环境、到跑的时候才炸(见「不许静默降级」)。

# 检查 CDK CLI
if ! command -v cdk >/dev/null 2>&1; then
  echo "$(t "未检测到 CDK CLI, 正在安装..." "CDK CLI not found, installing...")"
  npm install -g aws-cdk
fi

# ─── 选择 AWS Profile ───
echo "$(t "请选择部署目标 AWS Profile: " "Select the target AWS Profile for deployment:")"
echo ""

# 读取本地所有 profile 名称
PROFILES=()
if [ -f ~/.aws/credentials ]; then
  while IFS= read -r line; do
    PROFILES+=("$line")
  done < <(grep '^\[' ~/.aws/credentials | sed 's/\[//;s/\]//' | sort)
fi
if [ -f ~/.aws/config ]; then
  while IFS= read -r line; do
    PROFILES+=("$line")
  done < <(grep '^\[profile ' ~/.aws/config | sed 's/\[profile //;s/\]//' | sort)
fi

# 去重
PROFILES=($(printf '%s\n' "${PROFILES[@]}" | sort -u))

if [ ${#PROFILES[@]} -eq 0 ]; then
  echo "$(t "  未检测到 AWS Profile, 使用当前环境凭证" "  No AWS Profile found, using current environment credentials")"
else
  CURRENT_PROFILE="${AWS_PROFILE:-default}"
  echo "$(t "  当前 AWS_PROFILE: " "  Current AWS_PROFILE: ")$CURRENT_PROFILE"
  echo ""
  echo "$(t "  可用 Profile 列表: " "  Available Profiles:")"
  IDX=1
  for p in "${PROFILES[@]}"; do
    if [ "$p" = "$CURRENT_PROFILE" ]; then
      echo "  $IDX) $p  $(t "← 当前" "← current")"
    else
      echo "  $IDX) $p"
    fi
    IDX=$((IDX + 1))
  done
  echo ""
  echo "  0) $(t "保持当前" "Keep current") ($CURRENT_PROFILE)"
  echo ""
  read -p "$(t "请输入选项" "Enter choice") [0-$((${#PROFILES[@]}))]($(t "默认" "default") 0): " PROFILE_CHOICE

  if [ -n "$PROFILE_CHOICE" ] && [ "$PROFILE_CHOICE" != "0" ]; then
    SELECTED_IDX=$((PROFILE_CHOICE - 1))
    if [ $SELECTED_IDX -ge 0 ] && [ $SELECTED_IDX -lt ${#PROFILES[@]} ]; then
      export AWS_PROFILE="${PROFILES[$SELECTED_IDX]}"
      echo ""
      echo "  $(t "✓ 已切换到 Profile: " "✓ Switched to Profile: ")$AWS_PROFILE"
    else
      echo "  $(t "无效选项, 保持当前 Profile: " "Invalid choice, keeping current Profile: ")$CURRENT_PROFILE"
    fi
  else
    echo "  $(t "保持当前 Profile: " "Keeping current Profile: ")$CURRENT_PROFILE"
  fi

  # 验证凭证有效性
  echo ""
  echo "$(t "  验证 AWS 凭证..." "  Validating AWS credentials...")"
  # 注意: set -e 下 `VAR=$(cmd)` 若 cmd 失败会立即退出脚本, 导致下面的错误提示来不及打印(静默退出)。
  # 放进 if 条件里可让 set -e 不触发, 从而正常打印错误。
  if ! CALLER_IDENTITY=$(aws sts get-caller-identity 2>&1); then
    echo "  $(t "❌ AWS 凭证无效或已过期: " "❌ AWS credentials invalid or expired: ")$CALLER_IDENTITY"
    echo "$(t "  请检查 Profile 配置, 或执行 SSO 登录后重试: aws sso login --profile <profile>" "  Check your Profile config, or run SSO login and retry: aws sso login --profile <profile>")"
    exit 1
  fi

  DEPLOY_ACCOUNT=$(echo "$CALLER_IDENTITY" | jq -r '.Account')
  DEPLOY_USER=$(echo "$CALLER_IDENTITY" | jq -r '.Arn')
  echo "  $(t "✓ 目标账号: " "✓ Target account: ")$DEPLOY_ACCOUNT"
  echo "$(t "    身份:     " "    Identity:   ")$DEPLOY_USER"
  echo ""
  read -p "$(t "确认部署到该账号？[Y/n]: " "Confirm deployment to this account? [Y/n]: ")" ACCOUNT_CONFIRM
  case "${ACCOUNT_CONFIRM:-Y}" in
    [nN]*) echo "$(t "  已取消部署" "  Deployment cancelled")"; exit 0 ;;
  esac
fi

echo ""

# 选择部署 Region
echo "$(t "请选择部署 Region: " "Select the deployment Region:")"
echo ""
echo "  1) us-east-1       $(t "(弗吉尼亚)" "(N. Virginia)")"
echo "  2) ap-northeast-1  $(t "(东京)" "(Tokyo)")"
echo "  3) us-west-2       $(t "(俄勒冈)" "(Oregon)")"
echo "  4) eu-west-1       $(t "(爱尔兰)" "(Ireland)")"
echo "  5) ap-southeast-1  $(t "(新加坡)" "(Singapore)")"
echo "  6) $(t "自定义输入" "Custom input")"
echo ""
read -p "$(t "请输入选项" "Enter choice") [1-6]($(t "默认" "default") 1): " REGION_CHOICE

case "${REGION_CHOICE:-1}" in
  1) DEPLOY_REGION="us-east-1" ;;
  2) DEPLOY_REGION="ap-northeast-1" ;;
  3) DEPLOY_REGION="us-west-2" ;;
  4) DEPLOY_REGION="eu-west-1" ;;
  5) DEPLOY_REGION="ap-southeast-1" ;;
  6) read -p "$(t "请输入 Region(如 eu-central-1): " "Enter Region (e.g. eu-central-1): ")" DEPLOY_REGION ;;
  *) DEPLOY_REGION="us-east-1" ;;
esac

# 默认 region 2026-10-15 从 ap-northeast-1 改成 us-east-1(选项 1 / 2 对调)。以前装在东京、重跑 setup.sh
# 升级时习惯性直接回车的人,会被带去 us-east-1 新装一套 —— 全局唯一的 IAM 角色名一撞,主栈回滚失败。
# 只在「直接回车 + us-east-1 没有部署 + ap-northeast-1 有部署」这一种情况下问一次(默认 N);
# 其它情况一个字都不多打。查不到(无权限 / 网络)就当没有,不拦人。
if [ -z "$REGION_CHOICE" ] \
   && ! aws cloudformation describe-stacks --region us-east-1 --stack-name NotiOpsBackendStack >/dev/null 2>&1 \
   && aws cloudformation describe-stacks --region ap-northeast-1 --stack-name NotiOpsBackendStack >/dev/null 2>&1; then
  echo ""
  echo "  $(t "⚠️ 默认 region 已从 ap-northeast-1 改成 us-east-1,而 ap-northeast-1 里已经有一套 NotiOps(NotiOpsBackendStack)。" "⚠️ The default region changed from ap-northeast-1 to us-east-1, and ap-northeast-1 already has a NotiOps deployment (NotiOpsBackendStack).")"
  echo "  $(t "   要升级那一套,请重跑 ./setup.sh 并选 2) ap-northeast-1。" "   To upgrade that deployment, re-run ./setup.sh and choose 2) ap-northeast-1.")"
  read -p "  $(t "仍要在 us-east-1 新部署一套吗?[y/N]: " "Deploy a new copy in us-east-1 anyway? [y/N]: ")" NEW_DEFAULT_CONFIRM
  case "${NEW_DEFAULT_CONFIRM:-N}" in
    [yY]*) ;;
    *) echo "$(t "  已取消部署" "  Deployment cancelled")"; exit 0 ;;
  esac
fi

echo ""
echo "$(t "部署 Region: " "Deploy Region: ")$DEPLOY_REGION"
export DEPLOY_REGION="$DEPLOY_REGION"

# Force AWS_REGION / AWS_DEFAULT_REGION to the chosen DEPLOY_REGION for
# this script run. If the user's shell has a stale region (e.g.
# AWS_REGION=us-west-2) but they pick us-east-1 here, both the AWS CLI
# and the CDK CLI would otherwise look up the WRONG region's CDK
# bootstrap and fail with a confusing "SSM parameter ... not found"
# error. Overriding here keeps the entire deploy aligned.
export AWS_REGION="$DEPLOY_REGION"
export AWS_DEFAULT_REGION="$DEPLOY_REGION"

# ─── PHD 事件转发开关(默认启用,部署时不再提问)───
#
# 为什么不再问：这个问题在这个位置**没法回答**。它问的是「要不要把 Health 事件额外推到
# 飞书群」，而「要不要装飞书」是**后面**才问的 —— 老提示语自己都写着「生效前提:在稍后的
# 『IM 平台选择』步骤启用飞书」。等于让客户先决定飞书的事，再问他要不要飞书。
#
# 为什么默认开：
#   · 没配飞书时它**什么都不做也几乎不花钱** —— phd_event_forwarder/handler.py 在调
#     Bedrock **之前**先判 notify_chat_ids，没有收件人就直接返回（那个顺序是刻意的，
#     函数头有 ⚠️ 说明）。剩下的成本只有一次 Lambda 调用。
#   · 资源静置不收费：SNS Topic、EventBridge Rule、Lambda 都是按用量计费。
#   · 配了飞书的客户从此**不需要知道有这个开关**就能拿到推送。
#
# 与 Web 收件箱无关（不要混淆）：AWS Health 事件默认【已经】进 Web Chat 通知收件箱
# （notiops-backend-stack.ts 的 webNotif Health source, on:true），那条路与本开关
# 完全无关、也不受它影响。本开关只管【额外那条飞书推送】。
#
# 仍然可以关：`ENABLE_PHD=false ./setup.sh`（非交互逃生口，见 docs/DEPLOYMENT.md）。
# 目前只支持飞书（notifier.py 走 shared.feishu_sender），钉钉 / Slack 尚未接。
ENABLE_PHD="${ENABLE_PHD:-true}"

# ─── Organizations 检测(--multi-account)───
# 若当前部署账号能驱动 service-managed StackSet,启用 org 模式:
#   · CDK 传 -c organizationId=<o-xxxx>:解锁 LOCKED_ACCOUNT_ID 闸门 +
#     Custom Bus / PHD SNS Topic 改用 aws:PrincipalOrgID 整组放行
#   · 跳过 PHD / DevOps Agent 逐账号允许清单交互(由 OrgID 条件替代)
#   · 部署完成后通过 CloudFormation StackSets(service-managed)向成员账号
#     批量下发 infra/member-account-onboarding.yaml(只读角色 + 事件转发)
# 驱动不了时退回原有逐账号允许清单模式,成员账号需手动部署该模板。
#
# 📌 「能驱动」有**两种**身份(2026-09-08 起支持第二种):
#      组织管理账号                → CallAs=SELF
#      已注册的 StackSets 委派管理员 → CallAs=DELEGATED_ADMIN
#    很多组织的管理账号是纯 payer、不允许部署任何工作负载,只支持第一种等于这类客户
#    根本用不上多账号。判定逻辑见下面的 detect_stackset_call_as()。
ORG_MODE=false
ORG_ID=""
ORG_FLAG=""

# ─── service-managed StackSet 的操作身份(CallAs)────────────────────────────
# 🔴 探测**必须在下面那个「降级守卫」之前**跑完。守卫的判据是
#    `describe-stack-set notiops-member-onboarding` 存不存在,而委派管理员不带
#    `--call-as DELEGATED_ADMIN` 时那个调用**查不到**已经存在的 StackSet ——
#    于是守卫判「现网不是多账号」,不带 flag 重跑就静默把现网降级成单账号。
#    这正是这条铁律要防的那类失败:一个静默少掉的能力比一个会报错的按钮更难发现。
#
# 🔴 第二步**必须按 service principal 过滤**。一个账号可能是**别的**服务
#    (GuardDuty、Config …)的委派管理员 —— 那也会让它拿到 Organizations 只读权限,
#    `list-delegated-administrators` 因此能调通、还能返回一串账号。不过滤就会把这类
#    账号误判成「能用多账号」,然后在第一次 create-stack-set 上以 AccessDenied 收场。
#
# ⚠️ `SS_CALL_AS` 是**未加引号**展开的参数片段(SELF 时为空串 = 用 CLI 默认值,
#    少一个能写错的地方)。每一个 `aws cloudformation *stack-set*` 调用都要带上它。
STACKSET_CALL_AS="SELF"
SS_CALL_AS=""
ORG_MGMT_ID=""
STACKSETS_SERVICE_PRINCIPAL="member.org.stacksets.cloudformation.amazonaws.com"
detect_stackset_call_as() {
  local probe mgmt me
  probe=$(aws organizations describe-organization \
    --query 'Organization.[Id,MasterAccountId]' --output text 2>/dev/null || echo "")
  [ -n "$probe" ] || return 0
  mgmt=$(echo "$probe" | awk '{print $2}')
  ORG_MGMT_ID="$mgmt"
  me=$(aws sts get-caller-identity --query Account --output text 2>/dev/null || echo "")
  [ -n "$me" ] || return 0
  [ "$me" = "$mgmt" ] && return 0          # 管理账号:CallAs=SELF(缺省)
  if aws organizations list-delegated-administrators \
       --service-principal "$STACKSETS_SERVICE_PRINCIPAL" \
       --query 'DelegatedAdministrators[].Id' --output text 2>/dev/null \
     | tr '\t' '\n' | grep -qx "$me"; then
    STACKSET_CALL_AS="DELEGATED_ADMIN"
    SS_CALL_AS="--call-as DELEGATED_ADMIN"
  fi
  return 0
}
detect_stackset_call_as

# 🔴 **没带 `--multi-account` 时，成员账号接入整条路是死的 —— 而脚本会正常结束。**
#
#    `MULTI_ACCOUNT_MODE` 默认 false（只有 CLI 传 `--multi-account` 才为真），
#    而下面整段 Organizations 检测挂在它上面 ⇒ `ORG_MODE=false` ⇒
#    两个 StackSet（notiops-member-onboarding / notiops-member-devops-agent）
#    压根不创建。
#
#    表现：`cdk deploy` 成功、看板能打开、Web Chat 能聊，**只有多账号那一整套
#    静默地不存在** —— 下面那段检测没跑 ⇒ ORG_FLAG 为空 ⇒ web-chat 栈的
#    organizationId 为空 ⇒ MEMBER_ONBOARDING_STACKSET_NAME 注入成空串 ⇒
#    跨账号查询一律 org_mode_disabled、LOCKED_ACCOUNT_ID 把一切钉在部署账号上。
#
# ⚠️ **不是「按钮还在、点了报 StackSetNotFound」**（这段注释 2026-09-04 原本
#    这么写，与代码不符）：BFF 的 `oneClickOnboardAvailable()`
#    （`bff/web-chat/member_accounts.mjs:57`）只看那个 env 有没有值，前端拿到
#    `oneClickOnboard: false` 后把一键接入整块**换成一段提示**
#    （`AdminPanel.tsx:2175`，文案 `admin.accounts.noOneClick`），逐账号的接入
#    按钮也一并不渲染（`:2305`）—— 所以没有可点的东西、也不会有那个报错。
#
#    真正的坏处正在于此：**没有任何东西在部署当时告诉你选错了**，而唯一的补救
#    是带 flag 重跑整个 setup.sh（~15 分钟）。一个静默少掉的能力比一个会报错的
#    按钮更难发现 —— 客户看到的是「文档里写的一键接入我这儿没有」。
#
#    而 README 把 `./setup.sh` 写成「一键部署（唯一入口）」。
#
# ⇒ 当前账号能管成员账号却没带 flag 时，**当场问**（不是打一行警告就往下走）。
#
#   为什么从「只警告」改成「问」（2026-09-04，实测踩中）：这段原本只 echo 三行
#   就继续部署。而它打印的位置在几十行 CDK/巡检/权限检查输出的**中间**，
#   一次真实部署里被直接刷过去了 —— 部署完打开管理页才发现一键接入那一块
#   压根没渲染出来，那时已经过了 15 分钟，只能整套重跑。
#   决定权仍在用户手里（默认 N = 保持单账号），所以「不自动开启」那条原则没破。
#
# 🔴 **触发**判据是「组织里还有别的 ACTIVE 账号」（organizations list-accounts），
#    不是「是不是管理账号」—— 只按后者判不知道有没有成员账号可接，而给一个
#    「只有自己一个账号」的组织提示多账号纯是噪音。顺带只数 ACTIVE：
#    SUSPENDED 账号接不进来，算进去会虚报。
#
# 🔴 但**问不问「现在就开多账号吗」**另有一条：只在**能驱动 StackSet 的账号**上问
#    （管理账号，或已注册的 StackSets 委派管理员 —— 见上面的 `detect_stackset_call_as`）。
#    两者都不是的账号答了 y 也会在 create-stack-set 那步失败 —— 在那儿问等于许一个
#    做不到的诺，白花 15 分钟。
if [ "$MULTI_ACCOUNT_MODE" != true ]; then
  # 🔴 降级守卫（2026-09-06 交叉 review 抓出）：现网**已经是**多账号部署时，
  #    不带 flag 重跑不是「少个功能」而是**降级现网**：
  #      · LOCKED_ACCOUNT_ID 被重新锁死（成本分析/深度调查退回单账号）
  #      · PHD SNS 的 PrincipalOrgID 整组放行语句被删（成员账号 Publish 变 AccessDenied）
  #      · 一键接入按钮还在，点了报 StackSetNotFound
  #    所以这里的默认值与「首装询问」相反：保护现网状态，默认**保持多账号**。
  #    判据用「member-onboarding StackSet 存在」—— 它只在 --multi-account 路径创建。
  #    ⚠️ `$SS_CALL_AS`：委派管理员不带它就查不到那个 StackSet ⇒ 守卫失效 ⇒ 静默降级。
  if aws cloudformation describe-stack-set --stack-set-name notiops-member-onboarding \
       $SS_CALL_AS --region "${DEPLOY_REGION:-us-east-1}" >/dev/null 2>&1; then
    echo ""
    echo "  $(t "⚠ 现网已是多账号部署（member-onboarding StackSet 存在），但本次没带 --multi-account。" "⚠ The live deployment is multi-account (the member-onboarding StackSet exists), but --multi-account was NOT passed.")"
    echo "    $(t "按单账号重部会【降级现网】：重锁账号闸门、删掉 PHD 的组织放行、一键接入报错。" "Redeploying single-account would DOWNGRADE it: relock the account gate, drop the PHD org-wide allow, break one-click onboarding.")"
    if [ -t 0 ]; then
      read -p "    $(t "保持多账号模式继续？[Y/n]: " "Keep multi-account mode? [Y/n]: ")" _keep_multi || true
      case "${_keep_multi:-}" in
        [nN]*)
          echo "    $(t "⚠ 按你的选择降级为单账号部署 —— 上述三个后果会真实发生。" "⚠ Downgrading to single-account per your choice — the three consequences above WILL happen.")"
          ;;
        *)
          MULTI_ACCOUNT_MODE=true
          echo "    $(t "✓ 保持多账号模式。" "✓ Keeping multi-account mode.")"
          ;;
      esac
    else
      MULTI_ACCOUNT_MODE=true
      echo "    $(t "(非交互环境) 自动保持多账号模式，避免静默降级现网。" "(Non-interactive) keeping multi-account mode to avoid silently downgrading the live deployment.")"
    fi
    echo ""
  fi
fi
if [ "$MULTI_ACCOUNT_MODE" != true ]; then
  _org_probe=$(aws organizations describe-organization \
    --query 'Organization.[Id,MasterAccountId]' --output text 2>/dev/null || echo "")
  if [ -n "$_org_probe" ]; then
    _org_id=$(echo "$_org_probe" | awk '{print $1}')
    _org_mgmt=$(echo "$_org_probe" | awk '{print $2}')
    _me=$(aws sts get-caller-identity --query Account --output text 2>/dev/null || echo "")
    # 列不出来(AccessDenied / 非 org)就不提示 —— 那种部署本来就只能单账号，
    # 提示了也没有可执行的下一步，只会变成噪音。
    _org_total=$(aws organizations list-accounts \
      --query 'length(Accounts[?Status==`ACTIVE`])' --output text 2>/dev/null || echo "")
    _org_members=""
    case "$_org_total" in
      ''|*[!0-9]*) _org_members="" ;;
      *) _org_members=$(( _org_total - 1 )) ;;   # 减掉当前账号自己
    esac
    if [ -n "$_org_members" ] && [ "$_org_members" -gt 0 ]; then
      echo ""
      echo "  $(t "⚠ 检测到 AWS Organizations: ${_org_id}" "⚠ AWS Organizations detected: ${_org_id}")"
      if [ -n "$_me" ] && [ "$_me" = "$_org_mgmt" ]; then
        echo "    $(t "当前账号 ${_me} 是组织管理账号(payer)，组织内另有 ${_org_members} 个 ACTIVE 成员账号。" "This account (${_me}) is the Organization management account (payer); the org has ${_org_members} other ACTIVE member account(s).")"
      elif [ "$STACKSET_CALL_AS" = "DELEGATED_ADMIN" ]; then
        echo "    $(t "当前账号 ${_me} 是已注册的 StackSets 委派管理员，组织内另有 ${_org_members} 个 ACTIVE 账号（管理账号是 ${_org_mgmt}）。" "This account (${_me}) is a registered StackSets delegated administrator; the org has ${_org_members} other ACTIVE account(s) (management account: ${_org_mgmt}).")"
      else
        echo "    $(t "当前账号 ${_me} 能列出组织里的账号，另有 ${_org_members} 个 ACTIVE 账号（管理账号是 ${_org_mgmt}）。" "This account (${_me}) can list org accounts; there are ${_org_members} other ACTIVE account(s) (management account: ${_org_mgmt}).")"
      fi
      echo "    $(t "本次**没有**带 --multi-account ⇒ 两个成员账号 StackSet 不会创建。" "--multi-account was NOT passed ⇒ the two member-account StackSets will not be created.")"
      echo "    $(t "后果：管理页里「一键接入」/「一键关联」整块不会出现（换成一段说明），跨账号查询报 org_mode_disabled。" "Consequence: the Admin page will not show the one-click onboarding section at all (a note replaces it), and cross-account queries return org_mode_disabled.")"
      echo "    $(t "(「手动接入账号」那条路不受影响：客户自行部署 CFN + 回填 Outputs)" "(The \"manual onboarding\" path is unaffected: the customer deploys the CFN themselves and you backfill the Outputs.)")"
      if { [ -z "$_me" ] || [ "$_me" != "$_org_mgmt" ]; } && [ "$STACKSET_CALL_AS" != "DELEGATED_ADMIN" ]; then
        # 🔴 不在这里问「要不要开多账号」：本账号既不是管理账号、也不是已注册的 StackSets
        #    委派管理员，开了会在 create-stack-set 那步失败。问了等于许一个做不到的诺。
        #    ⇒ 给的是**可直接复制的注册命令**，而不是「换个账号重来」。
        echo "    $(t "🔴 而且本账号现在**开不了**多账号：它既不是组织管理账号 ${_org_mgmt}，" "🔴 And this account CANNOT enable it yet: it is neither the management account ${_org_mgmt},")"
        echo "       $(t "也不是已注册的 CloudFormation StackSets 委派管理员。" "nor a registered CloudFormation StackSets delegated administrator.")"
        echo "    $(t "出路（任选一条）：" "Ways forward (pick one):")"
        echo "      1. $(t "让管理账号 ${_org_mgmt} 把本账号注册成委派管理员（一条命令），然后重跑本脚本：" "have the management account ${_org_mgmt} register this account as a delegated administrator (one command), then re-run this script:")"
        echo "         aws organizations register-delegated-administrator \\"
        echo "           --service-principal ${STACKSETS_SERVICE_PRINCIPAL} --account-id ${_me}"
        echo "         $(t "注意：委派管理员对组织内**任何**账号都有完整部署权限，无法收窄到某个 OU。" "Note: a delegated administrator has full deployment permissions to EVERY account in the org and cannot be scoped to specific OUs.")"
        echo "      2. $(t "换到管理账号 ${_org_mgmt} 上跑 ./setup.sh --multi-account" "run ./setup.sh --multi-account in the management account ${_org_mgmt}")"
        echo "    $(t "ℹ 本次按单账号继续。详见 docs/DEPLOYMENT.md §0.1.2。" "ℹ Continuing single-account this run. See docs/DEPLOYMENT.md 0.1.2.")"
      elif [ -t 0 ]; then
        # ⚠️ `|| true`：`set -e` 下 read 读到 EOF 返回非 0 会让整个脚本退出。
        read -p "    $(t "现在就启用多账号模式(等同 --multi-account)？[y/N]: " "Enable multi-account mode now (same as --multi-account)? [y/N]: ")" _want_multi || true
        case "${_want_multi:-}" in
          [yY]*)
            MULTI_ACCOUNT_MODE=true
            echo "    $(t "✓ 已启用多账号模式 —— 会建两个 StackSet 并向 OU 下发成员账号资源。" "✓ Multi-account mode enabled — the two StackSets will be created and rolled out to the OU.")"
            ;;
          *)
            echo "    $(t "ℹ 继续单账号部署。以后要一键接入：重跑 ./setup.sh --multi-account" "ℹ Continuing single-account. To enable one-click onboarding later, re-run: ./setup.sh --multi-account")"
            ;;
        esac
      else
        echo "    $(t "(非交互环境，按单账号继续) 要一键接入：./setup.sh --multi-account" "(Non-interactive; continuing single-account.) For one-click onboarding: ./setup.sh --multi-account")"
      fi
      echo ""
    fi
  fi
fi

if [ "$MULTI_ACCOUNT_MODE" = true ]; then
  echo ""
  echo "$(t "─── 多账号模式: Organizations 检测 ───" "─── Multi-Account Mode: Organizations Detection ───")"
  ORG_INFO=$(aws organizations describe-organization \
    --query 'Organization.[Id,MasterAccountId]' --output text 2>/dev/null || echo "")
  if [ -n "$ORG_INFO" ]; then
    ORG_ID=$(echo "$ORG_INFO" | awk '{print $1}')
    ORG_MGMT_ACCOUNT=$(echo "$ORG_INFO" | awk '{print $2}')
    CURRENT_ACCOUNT=$(aws sts get-caller-identity --query Account --output text 2>/dev/null || echo "")
    if [ "$CURRENT_ACCOUNT" = "$ORG_MGMT_ACCOUNT" ]; then
      ORG_MODE=true
      echo "  $(t "✓ 当前账号是组织管理账号(Org: " "✓ Current account is the Organization management account (Org: ")$ORG_ID)"
    elif [ "$STACKSET_CALL_AS" = "DELEGATED_ADMIN" ]; then
      # 从 linked account 部署（2026-09-08 起支持）。本账号已被管理账号注册为 StackSets
      # 委派管理员 ⇒ 下面每一个 stack-set 调用都带 `$SS_CALL_AS`，StackSet 实体本身仍然
      # 建在管理账号里（AWS 官方行为，不是我们的选择）。
      ORG_MODE=true
      echo "  $(t "✓ 当前账号 ${CURRENT_ACCOUNT} 是已注册的 StackSets 委派管理员(Org: ${ORG_ID}，管理账号 ${ORG_MGMT_ACCOUNT})。" "✓ This account (${CURRENT_ACCOUNT}) is a registered StackSets delegated administrator (Org: ${ORG_ID}, management account ${ORG_MGMT_ACCOUNT}).")"
      echo "    $(t "所有 StackSet 操作走 CallAs=DELEGATED_ADMIN；StackSet 实体仍然存放在管理账号里。" "All StackSet operations use CallAs=DELEGATED_ADMIN; the StackSet itself still lives in the management account.")"
      # 🔴 这条限制必须**在部署前**说，而不是等客户在管理页点了一键接入才发现：
      #    CloudFormation 不会把 stack 部署到管理账号（即使它在被 target 的 OU 里），
      #    而那个调用会**返回成功**、操作也会变 SUCCEEDED —— 是「假成功」不是报错。
      # 🔴 出路是**只走**「手动接入账号」。这里原来写的是「先手工部 member-account-onboarding.yaml
      #    再手动接入」—— 照做必回滚：手动接入的链接写死 `param_CreateCollectionRole=yes`
      #    （member_accounts.mjs::generateLaunchStackUrl），member-devops-agent.yaml 于是也建
      #    `notiops-idle-detection-role-<系统账号>`，与 onboarding 那份**同名** ⇒ 后部的那个
      #    EntityAlreadyExists、整栈回滚。两份的事件转发规则名字不同、不撞，但都建会把每个调查
      #    事件投两次（不报错）。所以已经部过 onboarding 那份的账号，quick-create 页上要把
      #    CreateCollectionRole 改成 no、DevOpsEventBusArn 清空 —— member-devops-agent.yaml 这两个
      #    参数的说明写的就是这件事。主体口径与 docs/DEPLOYMENT.md §0.1.2「硬性前置」那段 🔴 一致；
      #    DevOpsEventBusArn 那半句来自上述模板的参数说明（文档那段只写了 CreateCollectionRole）。
      echo "    $(t "⚠ 管理账号 ${ORG_MGMT_ACCOUNT} 自己无法通过 StackSet 上车（CloudFormation 不会把栈部署到管理账号）。" "⚠ The management account ${ORG_MGMT_ACCOUNT} itself cannot be onboarded via StackSets (CloudFormation never deploys a stack to the management account).")"
      echo "      $(t "要让 NotiOps 查它：只用 Web Chat「更多 → 管理」→「账户」→「手动接入账号」—— 生成链接、用管理账号登录部署那个栈、回填 Stack Outputs，采集角色由那个栈一并建好。" "To query it, use \"Manual onboarding\" alone (Web Chat \"More → Admin\" → \"Accounts\"): generate the link, deploy that stack while signed in to the management account, and paste the Stack Outputs back; that stack creates the collection role too.")"
      echo "      $(t "别再手工部 infra/member-account-onboarding.yaml：两个栈建同名采集角色，后部的那个 EntityAlreadyExists、整栈回滚。已经部过的话，在 quick-create 页把 CreateCollectionRole 改成 no；那个栈建了事件转发的话，DevOpsEventBusArn 也清空（否则每个调查事件投两次）。" "Do not also deploy infra/member-account-onboarding.yaml by hand: both stacks create a collection role with the same name, so the second one fails with EntityAlreadyExists and rolls back. If it is already deployed there, set CreateCollectionRole to no on the quick-create page; if that stack forwards events, also clear DevOpsEventBusArn (otherwise every investigation event is delivered twice).")"
    else
      # 🔴 这里**不问**「你是委派管理员吗?」—— 上面 `detect_stackset_call_as` 已经用
      #    `list-delegated-administrators` 查过了。让客户声明身份 = 把一个可以 100% 确定
      #    的事实变成一个可以填错的输入，历史上正因如此白花过十几分钟（答 y 一路跑到
      #    create-stack-set 才吃 AccessDenied）。
      echo "  $(t "⚠ 当前账号 " "⚠ Current account ")${CURRENT_ACCOUNT}$(t " 既不是组织管理账号(" " is neither the Org management account (")${ORG_MGMT_ACCOUNT})$(t "，也不是已注册的 StackSets 委派管理员。" ") nor a registered StackSets delegated administrator.")"
      echo ""
      echo "  $(t "出路（三条，都不用等到部署失败）：" "Three ways forward (none requires waiting for a failed deploy):")"
      echo "    1. $(t "让管理账号 ${ORG_MGMT_ACCOUNT} 把本账号注册成 StackSets 委派管理员（一条命令），然后重跑本脚本：" "have the management account ${ORG_MGMT_ACCOUNT} register this account as a StackSets delegated administrator (one command), then re-run this script:")"
      echo "       aws organizations register-delegated-administrator \\"
      echo "         --service-principal ${STACKSETS_SERVICE_PRINCIPAL} --account-id ${CURRENT_ACCOUNT}"
      echo "       $(t "注意：委派管理员对组织内**任何**账号都有完整部署权限，管理账号无法把它收窄到某个 OU。" "Note: a delegated administrator has full deployment permissions to EVERY account in the org; the management account cannot scope it to specific OUs.")"
      echo "    2. $(t "换到管理账号 ${ORG_MGMT_ACCOUNT} 上跑 ./setup.sh --multi-account" "run ./setup.sh --multi-account in the management account ${ORG_MGMT_ACCOUNT}")"
      echo "    3. $(t "去掉 --multi-account 按单账号部署 —— 成员账号仍可用管理页的「手动接入账号」逐个接入" "drop --multi-account and deploy single-account -- member accounts can still be onboarded one by one via \"Manual onboarding\" in the Admin page")"
      echo ""
      echo "  $(t "✗ 这里就停下，不静默按单账号继续：你明确要了 --multi-account，而这个账号现在做不到。" "✗ Stopping here instead of silently continuing single-account: you explicitly asked for --multi-account and this account cannot do it yet.")"
      exit 1
    fi
  else
    echo "  $(t "ℹ 无法读取 Organizations 信息(非组织成员或缺少权限)。" "ℹ Cannot read Organizations info (not an org member or lacking permission).")"
  fi
  if [ "$ORG_MODE" = true ]; then
    # 🔴 `stackSetCallAs` / `orgManagementAccountId` 必须一起传进 CDK：BFF 的一键接入
    #    在**运行时**也要带 CallAs（`member_accounts.mjs`），而管理账号号是它拦
    #    「一键接入管理账号」的判据（那个调用会假成功，见上面那段 ⚠）。
    #    漏传的表现：委派管理员部署出来的 web 一键接入整片 StackSetNotFound ——
    #    而那个错长得像「部署时没带 --multi-account」，会把人引去重装。
    ORG_FLAG="-c organizationId=$ORG_ID -c stackSetCallAs=$STACKSET_CALL_AS -c orgManagementAccountId=$ORG_MGMT_ACCOUNT"
    # OAM Sink 复用发现（每账号每 Region 限 1 个；已有则复用，避免 CREATE_FAILED）
    EXISTING_OAM_SINK=$(aws oam list-sinks --region "$DEPLOY_REGION"       --query 'Items[0].Arn' --output text 2>/dev/null || echo "")
    if [ -n "$EXISTING_OAM_SINK" ] && [ "$EXISTING_OAM_SINK" != "None" ]; then
      ORG_FLAG="$ORG_FLAG -c oamSinkArn=$EXISTING_OAM_SINK"
      echo "  $(t "✓ 复用既有 OAM Sink: " "✓ Reusing existing OAM Sink: ")$EXISTING_OAM_SINK"
    fi
    echo "  $(t "✓ Organizations 模式启用: 允许清单交互跳过, 改用 aws:PrincipalOrgID 整组放行。" "✓ Organizations mode enabled: allowlist prompt skipped, using aws:PrincipalOrgID to allow the whole org.")"
    echo "    $(t "部署完成后将引导通过 StackSets 一键下发成员账号资源。" "After deployment, you will be guided to roll out member-account resources via StackSets.")"
  else
    echo "  $(t "ℹ 退回逐账号允许清单模式。成员账号需手动部署:" "ℹ Falling back to per-account allowlist mode. Member accounts must be deployed manually:")"
    echo "    $(t "infra/member-account-onboarding.yaml(只读角色 + DevOps/PHD 事件转发)" "infra/member-account-onboarding.yaml (read-only role + DevOps/PHD event forwarding)")"
    # ⚠️ 这一句必须跟着：部署完成后的「新增业务账户流程」会把这类部署（非 org 模式）的账号指去
    #    「手动接入账号」，而它的链接写死 CreateCollectionRole=yes —— 与上面这份模板建同名采集角色，
    #    两个都部 ⇒ EntityAlreadyExists、整栈回滚；两份都建转发规则 ⇒ 每个调查事件投两次。
    echo "    $(t "部过它的账号以后再走「手动接入账号」时:quick-create 页把 CreateCollectionRole 改成 no(否则同名采集角色撞名、整栈回滚);它建了事件转发的话 DevOpsEventBusArn 也清空(否则每个调查事件投两次)" "If such an account later also goes through \"Manual onboarding\": set CreateCollectionRole to no on the quick-create page (otherwise the same-named collection role clashes and the stack rolls back); if that stack forwards events, also clear DevOpsEventBusArn (otherwise every investigation event is delivered twice)")"
  fi
fi

if [ "$ENABLE_PHD" = "false" ]; then
  echo "  $(t "跳过 PHD 事件转发功能" "Skipping PHD event forwarding")"
  SKIP_PHD_FLAG="-c skipPhd=true"
  PHD_ACCOUNTS_FLAG=""
else
  # 默认开 —— 但要说清楚它是什么、以及怎么关，不能让客户在账单/资源列表里
  # 看到 phd-events 才发现有这么个东西（那就是静默行为）。
  echo "  $(t "✓ 将部署 AWS Health 事件转发(默认启用)" "✓ Will deploy AWS Health event forwarding (on by default)")"
  echo "    $(t "作用:把 Health 事件额外经 Bedrock 摘要后推到飞书群。没配飞书就不推,也不调 Bedrock。" "What it does: pushes Health events to your Feishu group with a Bedrock summary. With no Feishu configured it pushes nothing and never calls Bedrock.")"
  echo "    $(t "与 Web Chat 通知收件箱无关 —— Health 事件本来就会进收件箱,不受此项影响。" "Unrelated to the Web Chat notification inbox — Health events land there regardless.")"
  echo "    $(t "不想要:ENABLE_PHD=false ./setup.sh" "To opt out: ENABLE_PHD=false ./setup.sh")"
  SKIP_PHD_FLAG=""

  # 询问是否需要接收其他账号的 Health 事件
  # 本期跨账号 disabled,默认跳过。--multi-account 时才进入。
  PHD_LINKED_ACCOUNTS="${PHD_LINKED_ACCOUNTS:-}"
  if [ "$ORG_MODE" = true ]; then
    # Organizations 模式: SNS Topic Policy 由 aws:PrincipalOrgID 整组放行(CDK orgMode 分支),
    # 无需逐账号允许清单;成员账号转发规则由 StackSets 统一下发。
    echo "  $(t "ℹ Organizations 模式: PHD 跨账号允许清单交互跳过(OrgID 整组放行)" "ℹ Organizations mode: PHD cross-account allowlist prompt skipped (OrgID allows the whole org)")"
    PHD_ACCOUNTS_FLAG=""
  elif [ "$MULTI_ACCOUNT_MODE" = false ]; then
    PHD_ACCOUNTS_FLAG=""
  else
  if [ -z "$PHD_LINKED_ACCOUNTS" ]; then
    # 尝试从现有 SNS Topic Policy 读取已配置的账号列表
    CURRENT_PHD_ACCOUNTS=""
    # PHD_EXISTING 可能未定义(环境变量预设 ENABLE_PHD 时), 需独立检测
    if [ -z "${PHD_EXISTING:-}" ]; then
      PHD_EXISTING=$(aws cloudformation list-stack-resources \
        --stack-name NotiOpsBackendStack --region "$DEPLOY_REGION" \
        --query "StackResourceSummaries[?starts_with(LogicalResourceId,'PhdEventsTopic')].ResourceStatus | [0]" \
        --output text 2>/dev/null || echo "")
    fi
    if [ -n "$PHD_EXISTING" ] && [ "$PHD_EXISTING" != "None" ]; then
      PHD_TOPIC_ARN=$(aws cloudformation describe-stacks --stack-name NotiOpsBackendStack --region "$DEPLOY_REGION" \
        --query "Stacks[0].Outputs[?OutputKey=='PhdSnsTopicArn'].OutputValue | [0]" --output text 2>/dev/null || echo "")
      if [ -n "$PHD_TOPIC_ARN" ] && [ "$PHD_TOPIC_ARN" != "None" ]; then
        CURRENT_PHD_ACCOUNTS=$(aws sns get-topic-attributes --topic-arn "$PHD_TOPIC_ARN" --region "$DEPLOY_REGION" \
          --query 'Attributes.Policy' --output text 2>/dev/null | \
          python3 -c "
import sys,json,re
try:
    p=json.loads(sys.stdin.read())
    arns=[]
    for s in p.get('Statement',[]):
        if s.get('Sid')=='AllowLinkedAccountRolePublish':
            pr=s.get('Principal',{}).get('AWS',[])
            if isinstance(pr,str): pr=[pr]
            arns.extend(pr)
    accts=sorted(set(re.findall(r'::(\d{12}):', ' '.join(arns))))
    print(','.join(accts))
except Exception: pass
" 2>/dev/null || echo "")
        if [ -z "$CURRENT_PHD_ACCOUNTS" ] && [ -n "$PHD_TOPIC_ARN" ]; then
          echo "  $(t "⚠ 无法读取现有 SNS Topic Policy, 请手动输入 Linked Account IDs" "⚠ Cannot read existing SNS Topic Policy, please enter Linked Account IDs manually")"
        fi
      fi
    fi

    echo ""
    echo "  $(t "是否需要接收其他 AWS 账号的 Health 事件？" "Receive Health events from other AWS accounts?")"
    echo "  $(t "如果只监控当前账号, 直接回车跳过. " "To monitor only the current account, press Enter to skip.")"
    echo "  $(t "如果需要, 请输入 Linked Account ID(逗号分隔, 如: 444455556666,111122223333)" "If needed, enter Linked Account IDs (comma-separated, e.g. 444455556666,111122223333)")"
    echo "  $(t "(填入后, 还需在对应账号中运行 ./setup.sh --phd 完成转发配置)" "(After entering, also run ./setup.sh --phd in each account to complete forwarding setup)")"
    if [ -n "$CURRENT_PHD_ACCOUNTS" ]; then
      echo ""
      echo "  $(t "当前已配置: " "Currently configured: ")$CURRENT_PHD_ACCOUNTS"
      echo "  $(t "直接回车保留当前配置, 或输入新的完整列表. " "Press Enter to keep current config, or enter a new full list.")"
    fi
    echo ""
    read -p "  Linked Account IDs: " PHD_LINKED_ACCOUNTS

    # 用户直接回车 → 保留已有配置
    if [ -z "$PHD_LINKED_ACCOUNTS" ] && [ -n "$CURRENT_PHD_ACCOUNTS" ]; then
      PHD_LINKED_ACCOUNTS="$CURRENT_PHD_ACCOUNTS"
    fi
  fi

  if [ -n "$PHD_LINKED_ACCOUNTS" ]; then
    # 统一分隔符(支持逗号、分号、空格)+ 去除多余分隔符
    PHD_LINKED_ACCOUNTS=$(echo "$PHD_LINKED_ACCOUNTS" | tr ';' ',' | tr ' ' ',' | tr -s ',' | sed 's/^,//;s/,$//')

    # 校验每个 Account ID 格式(12 位数字)
    VALID=true
    IFS=',' read -ra ACCT_ARRAY <<< "$PHD_LINKED_ACCOUNTS"
    for acct in "${ACCT_ARRAY[@]}"; do
      if ! [[ "$acct" =~ ^[0-9]{12}$ ]]; then
        echo "  $(t "❌ 无效的 Account ID: " "❌ Invalid Account ID: ")$acct$(t "(必须为 12 位数字)" " (must be 12 digits)")"
        VALID=false
      fi
    done
    if [ "$VALID" = false ]; then
      echo "  $(t "请检查输入后重新运行 setup.sh" "Please check your input and re-run setup.sh")"
      exit 1
    fi

    echo "  $(t "✓ 跨账号转发: " "✓ Cross-account forwarding: ")$PHD_LINKED_ACCOUNTS"
    PHD_ACCOUNTS_FLAG="-c phdLinkedAccounts=$PHD_LINKED_ACCOUNTS"
  else
    echo "  $(t "仅监控当前账号" "Monitoring current account only")"
    PHD_ACCOUNTS_FLAG=""
  fi
  fi  # end MULTI_ACCOUNT_MODE else (PHD linked accounts)
fi

# ─── Custom Event Bus 的跨账号判据（改动② 之后不再需要允许清单交互）───
#
# 🔴 **原来这里有约 190 行交互**：读现有资源策略里的 `aws:PrincipalAccount` 列表 →
#    提示运维输入新允许清单 → diff + 确认 → 用 `-c devopsAgentBusinessAccounts=`
#    传给 CDK。整块已删，因为策略的判据换成了与账号无关的形状：
#
#      ArnLike aws:PrincipalArn arn:<partition>:iam::*:role/notiops-devops-forwarder-role-*
#      AND events:source = "aws.aidevops"
#
#    加一个子账号**零部署** —— 客户的栈建出那个名字的转发角色就能投递。
#
# 🔴 **不删的后果是静默毁掉策略**：那段回读认的 key 是
#    `Condition.StringEquals["aws:PrincipalAccount"]`，新策略里没有这个 key →
#    读出空 → 提示变成「留空(首次部署 / 暂无业务账户接入)」→ 运维回车 →
#    `DEVOPS_AGENT_ACCOUNTS_FLAG=""` → 旧 CDK 那个 `length > 0` 门控不成立 →
#    **CfnEventBusPolicy 被删** → 全部成员账号 PutEvents AccessDenied。
#    而 setup.sh 打出来的是一条看起来完全正常的提示。
#
# ⚠️ 这个 flag 仍然保留成空串传给 cdk synth（第 1109 行那条命令行里有它）——
#    留着是为了不动那条命令行的形状；CDK 侧已经不读这个 context 了。
DEVOPS_AGENT_ACCOUNTS_FLAG=""

echo ""
echo "  $(t "ℹ Custom Event Bus 跨账号判据: 转发角色名 + events:source" "ℹ Custom Event Bus cross-account judgement: forwarder role name + events:source")"
echo "    $(t "  ArnLike aws:PrincipalArn .../notiops-devops-forwarder-role-*" "  ArnLike aws:PrincipalArn .../notiops-devops-forwarder-role-*")"
echo "    $(t "  AND events:source = aws.aidevops" "  AND events:source = aws.aidevops")"
echo "    $(t "新增业务账户无需重新部署本栈(不再维护账号允许清单)" "Onboarding a business account no longer requires redeploying this stack (no account allowlist to maintain)")"

# 存量部署上如果还挂着老的允许清单语句，说明一句它会被替换掉（本次部署的正常结果）
LEGACY_BUS_POLICY=$(aws events describe-event-bus \
  --name notiops-devops-events --region "$DEPLOY_REGION" \
  --query 'Policy' --output text 2>/dev/null || echo "")
if [ -n "$LEGACY_BUS_POLICY" ] && [ "$LEGACY_BUS_POLICY" != "None" ] \
   && echo "$LEGACY_BUS_POLICY" | grep -q "aws:PrincipalAccount"; then
  echo ""
  echo "  $(t "⚠️ 检测到旧的账号允许清单语句，本次部署会用上面那条判据替换它。" "⚠️ A legacy account-allowlist statement was found; this deploy replaces it with the judgement above.")"
  echo "     $(t "影响: 允许清单里的账号仍然能投递(它们用的就是那个角色名)；" "Effect: accounts in the allowlist keep working (they use that same role name);")"
  echo "     $(t "      不在允许清单但部署过我们模板的账号，从此也能投递。" "      accounts not in the allowlist but running our template can now also forward.")"
fi
echo ""

PROJECT_ROOT="$(cd "$(dirname "$0")" && pwd)"

# ─── 现网状态回读：三态，不许两态 ───
#
# 🔴 本脚本有一整类既有缺陷长同一个样：某个能力只从**环境变量**读，环境变量没设就
#    当"从来没配过"。可 CDK 的 context 不是"合并进已部署的栈"，而是每次 synth 从零
#    重算 —— 于是我们自己在文档里教的升级动作（git pull + 重跑 ./setup.sh）会把上一次
#    配好的能力静默清掉：客户看到一次**成功**的部署 + 一个悄悄少掉的功能，
#    没有任何一行报错。
#
# 修法是回读现网。但回读**必须是三态的**：
#   ① 读到了值    → 可以沿用（环境变量若也给了，环境变量赢：显式 > 探测）
#   ② 资源不存在  → 首装 / 该功能本来就没装，没有历史值可沿用，静默是对的
#   ③ 读不到      → AccessDenied / 凭证过期 / Throttling / 栈在奇怪状态
#
# ⚠️ 全仓到处都是的 `2>/dev/null || echo ""` 只有两态：它把 ② 和 ③ 压成同一个空串。
#    压完的后果恰好是最坏的那个 —— 一次权限抖动被当成"客户没配过"，然后把人家配好的
#    东西清掉。所以下面两个 helper 把 stderr 收下来自己分辨，③ 一律交回调用方**大声说**，
#    本脚本任何一处都不许把 ③ 当 ② 处理。
LIVE_READ_VALUE=""
LIVE_READ_ERR=""

# read_live_stack_output <栈名> <输出键>
#   → 0 = 读到了（值在 LIVE_READ_VALUE，可能为空 = 栈在但没这个输出）
#     1 = 栈不存在（含 DELETE_COMPLETE）
#     2 = 读不到（原因在 LIVE_READ_ERR）
read_live_stack_output() {
  local _err="${TMPDIR:-/tmp}/notiops-live-read.err"
  LIVE_READ_VALUE=""
  LIVE_READ_ERR=""
  rm -f "$_err"
  if LIVE_READ_VALUE=$(aws cloudformation describe-stacks \
       --stack-name "$1" --region "$DEPLOY_REGION" \
       --query "Stacks[0].Outputs[?OutputKey=='$2'].OutputValue | [0]" \
       --output text 2>"$_err"); then
    # JMESPath 没命中时 --output text 打的是字面量 None,不是空串
    [ "$LIVE_READ_VALUE" = "None" ] && LIVE_READ_VALUE=""
    return 0
  fi
  # 只按 "does not exist" 认"栈不存在"。不按 ValidationError 一刀切 ——
  # 区域写错之类同样是 ValidationError，那属于 ③（读不到），不是"没有"。
  if grep -q "does not exist" "$_err" 2>/dev/null; then
    return 1
  fi
  LIVE_READ_ERR="$(tr '\n' ' ' < "$_err" 2>/dev/null | cut -c1-200)"
  [ -n "$LIVE_READ_ERR" ] || LIVE_READ_ERR="aws cli exited non-zero with no stderr"
  return 2
}

# read_live_lambda_env <函数名> <env 名> → 同上三态（1 = 函数不存在）
read_live_lambda_env() {
  local _err="${TMPDIR:-/tmp}/notiops-live-read.err"
  LIVE_READ_VALUE=""
  LIVE_READ_ERR=""
  rm -f "$_err"
  if LIVE_READ_VALUE=$(aws lambda get-function-configuration \
       --function-name "$1" --region "$DEPLOY_REGION" \
       --query "Environment.Variables.$2" --output text 2>"$_err"); then
    [ "$LIVE_READ_VALUE" = "None" ] && LIVE_READ_VALUE=""
    return 0
  fi
  if grep -qE "ResourceNotFoundException|Function not found" "$_err" 2>/dev/null; then
    return 1
  fi
  LIVE_READ_ERR="$(tr '\n' ' ' < "$_err" 2>/dev/null | cut -c1-200)"
  [ -n "$LIVE_READ_ERR" ] || LIVE_READ_ERR="aws cli exited non-zero with no stderr"
  return 2
}

# read_live_ops_alert_email → 同上三态；0 时把现网**已部署**的运维告警邮箱放进
#   LIVE_READ_VALUE（空 = 栈在但上次部署没传 opsAlertEmail）。
#
# ⚠️ 为什么读**已部署的模板**、不读 SNS 的订阅列表：
#   · 本脚本自己在下面就写着「或事后订阅 notiops-inspection-ops-alerts」，所以那个
#     topic 上很可能有一条**客户手工加的**订阅。它和 CDK 建的那条在
#     `list-subscriptions-by-topic` 里长得一模一样 —— 认错了就会把客户手工建的订阅
#     写进 `-c opsAlertEmail=` 交给 CloudFormation 托管，从此哪次没传就被 CFN 删掉。
#     那是我们**新造**一个静默降级，比现在这个 bug 更难查。
#   · 邮箱订阅在确认前是 PendingConfirmation 状态，SNS 侧那一行的可见性跟确认链接的
#     生命周期绑在一起；模板里的 Endpoint 不受它影响。
#   判据要回答的问题是「上一次部署到底传了什么」，只有模板答得上。
read_live_ops_alert_email() {
  local _err="${TMPDIR:-/tmp}/notiops-live-read.err"
  local _tpl=""
  LIVE_READ_VALUE=""
  LIVE_READ_ERR=""
  rm -f "$_err"
  if ! _tpl=$(aws cloudformation get-template --stack-name NotiOpsBackendStack \
       --region "$DEPLOY_REGION" --template-stage Original \
       --query 'TemplateBody' --output json 2>"$_err"); then
    if grep -q "does not exist" "$_err" 2>/dev/null; then
      return 1
    fi
    LIVE_READ_ERR="$(tr '\n' ' ' < "$_err" 2>/dev/null | cut -c1-200)"
    [ -n "$LIVE_READ_ERR" ] || LIVE_READ_ERR="aws cli exited non-zero with no stderr"
    return 2
  fi
  # 全仓只有两条 SNS 订阅(另一条是 LambdaSubscription)，所以按 Protocol=email 筛是
  # 无歧义的 —— 见 infra/lib/notiops-backend-stack.ts 的 InspectionOpsAlertTopic。
  # 解析不了(比如模板不是 JSON)一律回 2 = 读不到，不许当"没配过"。
  if ! LIVE_READ_VALUE=$(printf '%s' "$_tpl" | python3 -c '
import json, sys
try:
    tpl = json.load(sys.stdin)
    if isinstance(tpl, str):
        tpl = json.loads(tpl)
    res_all = tpl["Resources"]
except Exception:
    raise SystemExit(3)
for res in res_all.values():
    if res.get("Type") != "AWS::SNS::Subscription":
        continue
    props = res.get("Properties") or {}
    if props.get("Protocol") == "email" and isinstance(props.get("Endpoint"), str):
        print(props["Endpoint"])
        break
' 2>"$_err"); then
    LIVE_READ_ERR="$(t "解析现网模板失败: " "failed to parse the deployed template: ")$(tr '\n' ' ' < "$_err" 2>/dev/null | cut -c1-160)"
    return 2
  fi
  return 0
}

# 回读失败（③）时的统一警告。判据是"说清丢的是什么、怎么保住"，而不是只说一句
# "读不到" —— 只说读不到的提示会被几百行部署输出刷过去，等于没说。
warn_live_read_failed() {   # $1/$2 = 能力名(中/英)  $3/$4 = 后果(中/英)  $5 = 保住它的办法(命令)
  echo ""
  echo "  $(t "⚠️ 读不到现网配置，无法确认这项能力之前配过没有: " "⚠️ Could not read the live configuration; cannot tell whether this was configured before: ")$(t "$1" "$2")"
  echo "     $(t "原因: " "Reason: ")${LIVE_READ_ERR}"
  echo "     $(t "如果现网配过、而本次没带上,后果: " "If it was configured and is not passed this run: ")$(t "$3" "$4")"
  echo "     $(t "保住它: " "To keep it: ")$5"
}

# ─── IM 平台选择 ───
# M2 之后 ImStack 只按 enabledPlatforms 建对应平台的 Webhook 路由,没选的平台
# 连 Lambda 都不建。
# 钉钉自 2026-09-08 起开放(与飞书/Slack 同一个 Lambda Webhook 形态)。
# 它与飞书/Slack 的能力差异是**真实存在**的(没有回调按钮、不能更新已发消息),
# 都写在 docs/IM_WEBHOOK_SETUP.md 的能力对比表里 —— 不要在这里含糊成"完全一样"。
#
# 🔴 这段提示原来是**无状态**的：不管现网有没有 IM，回车都等于 0 = enabledPlatforms=none。
#    而 none 的真实含义不是"删掉 IM"：infra/bin/app.ts 在 none 时**整个不实例化 ImStack**
#    ⇒ 它不在本次 assembly 里 ⇒ `cdk deploy --all` 一个字节都不碰它。现网那套
#    ingress/worker Lambda 继续收消息、继续计费，跑的却是**升级前**的代码，
#    而部署日志从头到尾报成功。我们教客户的升级动作就是"git pull + 重跑 ./setup.sh"，
#    于是每次升级都在这一个回车上踩一遍，而且没有任何信号。
#    所以改成：先回读现网 → 回车 = 原样保留 → 要少掉正在跑的平台必须再确认一次。
#    「保持现状」是零成本路径，「关掉一个在跑的平台」必须是一个刻意的动作
#    （与上面多账号降级守卫、PHD 移除确认同一条口径）。
IM_PLATFORM_CHOICE="${IM_PLATFORM_CHOICE:-}"   # 无人值守可预置: 0 / 1,3 / keep
IM_CHOICE_FROM_ENV=false
[ -n "$IM_PLATFORM_CHOICE" ] && IM_CHOICE_FROM_ENV=true

# 判据用 ImStack 的 ImEnabledPlatforms 输出：它**无条件**创建（infra/lib/im-stack.ts），
# 值就是逗号列表，可以直接当 `-c enabledPlatforms=` 的值原样传回去。各平台自己的
# WebhookUrl 输出只在对应平台开着时才有，拿来交叉核对没必要。
LIVE_IM_PLATFORMS=""
LIVE_IM_STATE="absent"    # absent = 现网没有 IM(首装) / live = 有 / unknown = 读不到
read_live_stack_output "ImStack" "ImEnabledPlatforms" && _im_probe_rc=0 || _im_probe_rc=$?
case "$_im_probe_rc" in
  0)
    LIVE_IM_PLATFORMS="$LIVE_READ_VALUE"
    if [ "$LIVE_IM_PLATFORMS" = "none" ]; then
      # 栈在、但一个平台 Lambda 都没建（enabledPlatforms 传了非法值时的形态）。
      # 没有正在服务的 IM 可丢 —— 等同于"现网没有 IM"。
      LIVE_IM_PLATFORMS=""
      LIVE_IM_STATE="absent"
    elif [ -n "$LIVE_IM_PLATFORMS" ]; then
      LIVE_IM_STATE="live"
    else
      # 栈在、却没有这个输出（很老的 ImStack / 半失败的栈）。这**不是** absent：
      # 栈明明在跑，按 none 继续就是静默停更它。所以当"读不到"处理。
      LIVE_IM_STATE="unknown"
      LIVE_READ_ERR="$(t "ImStack 在，但没有 ImEnabledPlatforms 输出（半失败或很老的栈）" "ImStack exists but has no ImEnabledPlatforms output (half-failed or very old stack)")"
    fi
    ;;
  1) LIVE_IM_STATE="absent" ;;
  *) LIVE_IM_STATE="unknown" ;;
esac
case "$LIVE_IM_PLATFORMS" in
  *[!a-z,]*)
    # 平台名里不该有的字符。这个值会被原样拼进 `-c enabledPlatforms=…` 再按空格切成
    # argv —— 宁可当"读不到"让人显式回答，也不要往 cdk 命令里塞不明内容。
    LIVE_READ_ERR="$(t "ImEnabledPlatforms 输出里有非预期字符: " "unexpected characters in the ImEnabledPlatforms output: ")${LIVE_IM_PLATFORMS}"
    LIVE_IM_PLATFORMS=""
    LIVE_IM_STATE="unknown"
    ;;
esac

echo ""
echo "$(t "── IM 平台选择（可选）──" "── IM Platform Selection (optional) ──")"
if [ "$IM_CHOICE_FROM_ENV" = true ]; then
  echo "  $(t "已由环境变量指定(不再询问): IM_PLATFORM_CHOICE=" "Specified via environment (not asking): IM_PLATFORM_CHOICE=")${IM_PLATFORM_CHOICE}"
else
  echo "  $(t "web 端默认部署。IM Bot 是可选的：你可以现在部署、或暂时不部署、" "The web UI is always deployed. IM bots are optional: deploy now, or skip and")"
  echo "  $(t "以后想起来再随时重跑本脚本启用（未选中的平台整个 ImStack 不实例化，零成本）。" "re-run this script anytime later (unselected platforms: the whole ImStack is not created — zero cost).")"
  echo "  0) $(t "暂不部署 IM（只部署 web 端，以后可随时再加）" "Skip IM for now (web UI only, can add later)")"
  echo "  1) $(t "飞书 (Feishu)" "Feishu")"
  echo "  2) Slack"
  echo "  3) $(t "钉钉 (DingTalk)" "DingTalk")"
  echo "     $(t "注: 钉钉机器人没有回调按钮、也不能更新已发出的消息，因此" "Note: DingTalk robots have no callback buttons and cannot edit a sent message, so")"
  echo "     $(t "     升级面板/案例表单改为命令式，进度是追加消息。详见 docs/IM_WEBHOOK_SETUP.md" "     the escalate panel / case form are command-driven and progress is appended. See docs/IM_WEBHOOK_SETUP.en.md")"
fi

# 现网状态必须**在提问之前**摆出来 —— 「回车会发生什么」取决于它。
case "$LIVE_IM_STATE" in
  live)
    echo ""
    echo "  $(t "▸ 现网已部署 IM: " "▸ Currently deployed IM: ")${LIVE_IM_PLATFORMS}"
    echo "    $(t "回车 = 原样保留（这些平台会随本次部署升级到新代码）。" "Enter = keep exactly these (they get upgraded to the new code by this run).")"
    echo "    $(t "输入 0 = 本次不部署 IM。⚠️ 那不是删除: 现网那套会留在原地跑旧代码," "Enter 0 = no IM this run. WARNING: that is not a deletion -- the live one stays, running the OLD code,")"
    echo "    $(t "所以会再确认一次。真要下掉请用 ./teardown.sh。" "so you will be asked to confirm. To actually remove it, use ./teardown.sh.")"
    ;;
  unknown)
    echo ""
    echo "  $(t "⚠️ 读不到现网 IM 状态 —— 无法判断这里有没有正在跑的 IM 平台。" "⚠️ Could not read the live IM state -- cannot tell whether IM platforms are running here.")"
    echo "     $(t "原因: " "Reason: ")${LIVE_READ_ERR}"
    echo "     $(t "这种情况**没有安全的默认值**: 默认 0 可能把现网正在跑的 IM 静默停更" "There is NO safe default here: defaulting to 0 could silently freeze live IM platforms")"
    echo "     $(t "（不会被删除，但也不会被升级）。所以请显式回答,或先修好权限/凭证再重跑。" "(not deleted, but not upgraded either). So answer explicitly, or fix permissions/credentials and re-run.")"
    echo "     $(t "自己核一眼: " "Check it yourself: ")aws cloudformation describe-stacks --stack-name ImStack --region ${DEPLOY_REGION}"
    ;;
esac

if [ "$IM_CHOICE_FROM_ENV" != true ]; then
  if [ "$LIVE_IM_STATE" = "live" ]; then
    _im_prompt="$(t "输入编号,多个用逗号分隔 [回车 = 保留现网 " "Enter number(s), comma-separated [Enter = keep live ")${LIVE_IM_PLATFORMS}]: "
  else
    _im_prompt="$(t "输入编号,多个用逗号分隔 [默认: 0 暂不部署]: " "Enter number(s), comma-separated [default: 0 skip]: ")"
  fi
  echo ""
  if [ -t 0 ]; then
    # || true: set -e 下 read 读到 EOF 会让整个部署脚本在这里退出
    read -p "  ${_im_prompt}" IM_PLATFORM_CHOICE || true
    # 回读失败时**不许**把回车当成 0 —— 那正是这一轮要修的 bug 本身。
    if [ "$LIVE_IM_STATE" = "unknown" ] && [ -z "$IM_PLATFORM_CHOICE" ]; then
      _im_retry=0
      while [ -z "$IM_PLATFORM_CHOICE" ] && [ "$_im_retry" -lt 2 ]; do
        _im_retry=$(( _im_retry + 1 ))
        echo "  $(t "这里没有安全的默认值,请显式输入(0 = 不部署 IM; 1/2/3 = 对应平台)。" "No safe default here -- please answer explicitly (0 = no IM; 1/2/3 = platforms).")"
        read -p "  ${_im_prompt}" IM_PLATFORM_CHOICE || true
      done
    fi
  fi
fi

if [ -z "$IM_PLATFORM_CHOICE" ]; then
  case "$LIVE_IM_STATE" in
    live)
      # 默认 = 不改变现网状态。
      IM_PLATFORM_CHOICE="keep"
      [ -t 0 ] || echo "  $(t "(非交互环境) 自动保留现网 IM 平台,避免静默停更。" "(Non-interactive) keeping the live IM platforms to avoid a silent freeze.")"
      ;;
    unknown)
      # 非交互 + 读不到：唯一诚实的做法是停下来。按默认值继续 = 有可能把现网
      # 正在服务的 IM 停更在旧代码上，而部署会报成功。
      echo ""
      echo "  $(t "❌ 读不到现网 IM 状态,而这里也没有 TTY 可问 —— 拒绝按默认值继续。" "❌ The live IM state could not be read and there is no TTY to ask -- refusing to continue on a default.")" >&2
      echo "     $(t "为什么不干脆默认关掉 IM: enabledPlatforms=none 不会删除现网 ImStack,只是让它" "Why not just default to no IM: enabledPlatforms=none does not delete the live ImStack; it")" >&2
      echo "     $(t "留在原地跑旧代码,而部署照样报成功 —— 静默停更比报错难查得多。" "leaves it in place running the old code while the deploy still reports success -- a silent freeze is far harder to find than an error.")" >&2
      echo "     $(t "显式声明后重跑(任选一条): " "Re-run with an explicit answer (pick one): ")" >&2
      echo "       IM_PLATFORM_CHOICE=keep ./setup.sh   # $(t "保留现网 IM 平台(需要回读能成功)" "keep the live IM platforms (needs the read-back to succeed)")" >&2
      echo "       IM_PLATFORM_CHOICE=1,3 ./setup.sh    # $(t "显式指定飞书 + 钉钉" "explicitly Feishu + DingTalk")" >&2
      echo "       IM_PLATFORM_CHOICE=0 ./setup.sh      # $(t "确认本次不部署 IM" "confirm no IM this run")" >&2
      exit 1
      ;;
    *)
      IM_PLATFORM_CHOICE="0"   # 首装：保持既有行为（默认不部署 IM）
      ;;
  esac
fi

if [ "$IM_PLATFORM_CHOICE" = "keep" ]; then
  if [ -z "$LIVE_IM_PLATFORMS" ]; then
    echo ""
    echo "  $(t "❌ IM_PLATFORM_CHOICE=keep,但读不出现网的 IM 平台清单 —— 没法「保留」一个读不到的值。" "❌ IM_PLATFORM_CHOICE=keep, but the live IM platform list could not be read -- cannot keep a value we cannot read.")" >&2
    echo "     $(t "原因: " "Reason: ")${LIVE_READ_ERR}" >&2
    echo "     $(t "改成显式指定(例: IM_PLATFORM_CHOICE=1,3)或修好权限后重跑。" "Specify it explicitly (e.g. IM_PLATFORM_CHOICE=1,3), or fix permissions and re-run.")" >&2
    exit 1
  fi
  ENABLED_PLATFORMS="$LIVE_IM_PLATFORMS"
else
  # 沿用宽松匹配（"1,3" / "13" / "1 3" 都认）—— 这里不值得为格式挑刺。
  ENABLED_PLATFORMS=""
  if echo "$IM_PLATFORM_CHOICE" | grep -q "1"; then
    ENABLED_PLATFORMS="${ENABLED_PLATFORMS}feishu,"
  fi
  if echo "$IM_PLATFORM_CHOICE" | grep -q "2"; then
    ENABLED_PLATFORMS="${ENABLED_PLATFORMS}slack,"
  fi
  if echo "$IM_PLATFORM_CHOICE" | grep -q "3"; then
    ENABLED_PLATFORMS="${ENABLED_PLATFORMS}dingtalk,"
  fi
  ENABLED_PLATFORMS="${ENABLED_PLATFORMS%,}"  # 去尾逗号(空 = 不启用任何 IM)
fi

# ─── 掉平台守卫：现网在跑、本次不带 = 停更，必须是刻意的 ───
# IM_DROPPED 一路带到文末的总结里（那边同样不许说成"本次未部署，以后可随时启用"）。
IM_DROPPED=""
if [ "$LIVE_IM_STATE" = "live" ]; then
  for _p in $(echo "$LIVE_IM_PLATFORMS" | tr ',' ' '); do
    case ",${ENABLED_PLATFORMS}," in
      *",${_p},"*) : ;;
      *) IM_DROPPED="${IM_DROPPED}${_p} " ;;
    esac
  done
  IM_DROPPED="${IM_DROPPED% }"
fi
if [ -n "$IM_DROPPED" ]; then
  _im_this_run="$ENABLED_PLATFORMS"
  [ -n "$_im_this_run" ] || _im_this_run="$(t "（一个都不部署）" "(none)")"
  echo ""
  echo "  ┌──────────────────────────────────────────────────────────────────┐"
  echo "  $(t "  │ ⚠️  本次会【停止维护】现网正在跑的 IM 平台!                     │" "  │ ⚠️  This run will STOP MAINTAINING live IM platforms!                   │")"
  echo "  └──────────────────────────────────────────────────────────────────┘"
  echo "  $(t "  现网在跑:   " "  Live now:    ")${LIVE_IM_PLATFORMS}"
  echo "  $(t "  本次会部署: " "  This run:    ")${_im_this_run}"
  echo "  $(t "  被留在原地: " "  Left behind: ")${IM_DROPPED}"
  echo ""
  echo "  $(t "  后果不是「删除」,是「停更」:" "  The consequence is not deletion, it is a FREEZE:")"
  echo "  $(t "   · enabledPlatforms 里少了它 ⇒ ImStack 不进本次 assembly ⇒ cdk deploy --all 完全不碰它。" "   - dropping it from enabledPlatforms means ImStack is not in this assembly, so cdk deploy --all never touches it.")"
  echo "  $(t "   · 它的 Webhook Lambda / API Gateway / Secret 全都还在,继续收消息、继续计费," "   - its webhook Lambda / API Gateway / secrets all remain, still receiving messages and still billing,")"
  echo "  $(t "     但跑的是**升级前**的代码 —— 本次的修复和新功能一个都不会生效。" "     but running the code from BEFORE this upgrade -- none of this release's fixes or features apply to it.")"
  echo "  $(t "   · 部署日志会从头到尾报成功。除了这一段,没有任何信号。" "   - the deployment log will report success end to end. Apart from this block, there is no signal at all.")"
  echo "  $(t "  真想下掉 IM: 用 ./teardown.sh（或在控制台删掉 ImStack）—— 那才是删除。" "  To actually remove IM: use ./teardown.sh (or delete ImStack in the console) -- that is a real deletion.")"
  echo ""
  if [ -t 0 ]; then
    read -p "  $(t "确认把上面这些平台留在原地跑旧代码？[y/N]: " "Confirm leaving those platforms behind on the old code? [y/N]: ")" _im_confirm_drop || true
    case "${_im_confirm_drop:-N}" in
      [yY]*)
        echo "  $(t "⚠ 按你的选择继续 —— 上面的后果会真实发生。" "⚠ Continuing as you chose -- the consequences above will really happen.")"
        ;;
      *)
        ENABLED_PLATFORMS="$LIVE_IM_PLATFORMS"
        IM_DROPPED=""
        echo "  $(t "✓ 已改回保留现网 IM 平台: " "✓ Reverted to keeping the live IM platforms: ")${LIVE_IM_PLATFORMS}"
        ;;
    esac
  elif [ "$IM_CHOICE_FROM_ENV" = true ]; then
    # 显式 > 探测：环境变量是一个刻意的动作，非交互下照它执行。
    # 但后果必须留在日志里 —— 上面那一整块已经打过了。
    echo "  $(t "(非交互环境) IM_PLATFORM_CHOICE 是显式设的,按它执行 —— 上面的后果会真实发生。" "(Non-interactive) IM_PLATFORM_CHOICE was set explicitly, honouring it -- the consequences above will really happen.")"
  else
    # 今天走不到（非交互且没显式设时，上面已经解析成 keep）。留着是为了万一上面的
    # 解析被改了形状，也不会退回"静默停更"。
    ENABLED_PLATFORMS="$LIVE_IM_PLATFORMS"
    IM_DROPPED=""
    echo "  $(t "(非交互环境) 自动保留现网 IM 平台,避免静默停更。真要下掉请显式设 IM_PLATFORM_CHOICE=0。" "(Non-interactive) keeping the live IM platforms to avoid a silent freeze. To really drop them set IM_PLATFORM_CHOICE=0.")"
  fi
fi

if [ -z "$ENABLED_PLATFORMS" ]; then
  # 不部署 IM：整个 ImStack 都不实例化（见 infra/bin/app.ts 的 enabledPlatforms 分支）。
  # 以后想启用：重跑本脚本选 1/2/3 即可，无需重建。
  if [ "$LIVE_IM_STATE" = "live" ]; then
    echo "  $(t "✓ 本次不部署 IM —— 现网的 " "✓ No IM this run -- the live ")${LIVE_IM_PLATFORMS}$(t " 留在原地跑旧代码(见上面的确认)。" " stays in place running the old code (see the confirmation above).")"
  else
    echo "  $(t "✓ 暂不部署 IM（web 端照常部署；以后重跑本脚本可随时启用 IM）" "✓ Skipping IM (web UI deploys as usual; re-run this script anytime to enable IM)")"
  fi
  PLATFORM_FLAG="-c enabledPlatforms=none"
else
  # 选了 IM 不再要求 Docker/Finch：M2 之后 IM 只有 Webhook + Lambda 一条路径，
  # 依赖打成 zip 层（scripts/build_im_layer.sh），没有任何容器镜像要构建。
  echo "  $(t "✓ 启用平台: " "✓ Enabled platforms: ")$ENABLED_PLATFORMS"
  PLATFORM_FLAG="-c enabledPlatforms=$ENABLED_PLATFORMS"
fi

# 1. 构建前端（web chat。老 idle 控制台已于 2026-09-04 退役，不再构建）
echo ""
echo "$(t "[1/4] 构建前端..." "[1/4] Building frontends...")"

# Web Chat 前端（WebChatStack 的 BucketDeployment 部署其 dist/）
cd "$PROJECT_ROOT/frontend/chat-app"
npm ci --loglevel=error   # ci: 严格按 package-lock.json 安装，保证可复现 + 不放宽 override floor（安全要求）
                          # loglevel=error 而非 --silent：--silent 连报错都吞，配合 set -e 会「一声不吭直接退出」
npm run build
echo "  $(t "✓ web chat 前端构建完成" "✓ Web Chat frontend built")"

# Web Chat BFF 依赖（node_modules 随 Lambda asset 打包；含 bedrock-agentcore 客户端）
cd "$PROJECT_ROOT/bff/web-chat"
# 能力清单单一真源在 config/，Lambda 只打包 bff/web-chat/，故部署前复制进来
# （运行时 capabilities.mjs 优先读同目录）
cp "$PROJECT_ROOT/config/capabilities.json" "$PROJECT_ROOT/bff/web-chat/capabilities.json"
echo "  $(t "✓ 能力清单 capabilities.json 已复制进 BFF" "✓ capabilities.json copied into BFF")"
cp "$PROJECT_ROOT/config/eol-dates.json" "$PROJECT_ROOT/bff/web-chat/eol-dates.json"
echo "  $(t "✓ EOL 兜底表 eol-dates.json 已复制进 BFF" "✓ eol-dates.json copied into BFF")"
npm ci --omit=dev --loglevel=error --no-audit --no-fund   # ci: 严格按 lockfile（安全要求）；loglevel=error 让失败可见
echo "  $(t "✓ web chat BFF 依赖安装完成" "✓ Web Chat BFF dependencies installed")"

# ── 客户自有 CUR 数据源（cost-agent MCP，可选加装项）──
# 这是**外部**依赖：客户自己部署的一个 Athena-over-CUR 的 MCP 服务器（Lambda Function URL，
# AuthType=AWS_IAM），NotiOps 只是去调它。所以两件事都必须成立：
#   · 不填 = 这项能力**按设计不存在**（不是"坏了"）：BFF 拿到空串 → capabilities.json 的
#     requiresEnv 把 4 个 nav:finops:cur-* 节点摘掉；agent 侧一个工具都不挂。费用问题照答
#     （走 CE / call_aws），只是口径是聚合而非行级。
#   · 填了但服务挂了 = 只有那 4 张表「暂时不可用」，对话仍然能答并**明说**换了数据源。
# 为什么要两个变量：Function URL 里不含函数 ARN，而 lambda:InvokeFunctionUrl 必须按资源
# 授权（docs/DEPLOYMENT.md §14）。只填一半会得到"看起来装好了、每次调用 403"的部署，
# 而 403 的根因只在 CloudTrail 里 —— 所以在这里就拦掉，别让它跑到最后。
# 账号号在这里就要解析出来：下面「自建成本 MCP」那段用它拼 `cur-athena-status#<账号>` 与
# 函数 ARN，而 CDK_ACCOUNT 原本要到 CDK bootstrap 那一节才赋值（2026-10-10 用户报告：那之前
# 拿到的是空串 → 查不到 CUR 记录 → `COST_MCP_SELF_HOST=true ./setup.sh` 必然 exit 1，函数 ARN
# 也缺账号段）。后面那一节照旧会再取一次，值相同。
# 一律以 STS 为准（后面 CDK 那一节也是无条件重取）：shell 里若残留一个别的账号号，这里沿用它会让 CUR
# 记录与函数 ARN 指向另一个账号，而 CDK 部署进的是当前凭证的账号。
CDK_ACCOUNT=$(aws sts get-caller-identity --query Account --output text 2>/dev/null || echo "")

COST_AGENT_MCP_URL="${COST_AGENT_MCP_URL:-}"
COST_AGENT_MCP_URL="${COST_AGENT_MCP_URL%/}"
COST_AGENT_FN_ARN="${COST_AGENT_FN_ARN:-}"
COST_AGENT_FLAG=""
COST_AGENT_SOURCE="env"   # env = 本次显式给的 / live = 从现网回读沿用的

# 🔴 回读现网（三态说明见文件上部 read_live_lambda_env）。不回读的后果是实打实的：
#    客户配好 CUR 数据源之后重跑 ./setup.sh 升级，只要这次终端里没带这两个环境变量，
#    -c costAgentMcpUrl 就不传 → capabilities.json 的 requiresEnv 把 4 个
#    nav:finops:cur-* 节点摘掉 → 客户的 4 张 CUR 报表**静默消失**，而部署报成功。
# ⚠️ 位置很要紧：必须在下面 scripts/deploy_agent.sh 那一步**之前**定完 ——
#    agent runtime 和它的执行角色也靠这两个变量接线，晚一步就会得到
#    「BFF 有、agent 没有」的半配置状态（每次调用 403，根因只在 CloudTrail 里）。
_cost_live_url=""
_cost_live_state="absent"   # absent = 现网没这个函数/没配过 / value = 配过 / unknown = 读不到
read_live_lambda_env "notiops-web-chat-bff" "COST_AGENT_MCP_URL" && _cost_rc=0 || _cost_rc=$?
case "$_cost_rc" in
  0)
    _cost_live_url="${LIVE_READ_VALUE%/}"
    [ -n "$_cost_live_url" ] && _cost_live_state="value"
    ;;
  1) _cost_live_state="absent" ;;   # BFF 还不存在 = 首装，没有历史值可沿用（静默是对的）
  *) _cost_live_state="unknown" ;;
esac

# 🔴 现网那个 URL 可能就是**我们自己**部的成本 MCP server（SelfHosted 态）。不认出来的话
#    （2026-10-10 发版前审查实测）：带 COST_MCP_SELF_HOST=true 重跑 → 撞上下面的「互斥」检查
#    exit 1；不带 → 当成 External 部署，CDK 把自建的 notiops-cost-mcp 删掉，BFF / agent 指向
#    一个已删掉的 URL。判据：WebChatStack 只在自建态才有 `CostMcpUrl` 输出，且它等于现网 BFF
#    里那个。读不到就**不猜**（猜错的两种后果都是静默坏掉），停下来让人说清楚。
_cost_selfhosted_live=false
if [ -z "$COST_AGENT_MCP_URL" ] && [ "$_cost_live_state" = "value" ]; then
  read_live_stack_output "WebChatStack" "CostMcpUrl" && _own_rc=0 || _own_rc=$?
  if [ "$_own_rc" = "0" ] && [ -n "$LIVE_READ_VALUE" ] && [ "${LIVE_READ_VALUE%/}" = "$_cost_live_url" ]; then
    _cost_selfhosted_live=true
  elif [ "$_own_rc" = "2" ]; then
    echo "" >&2
    echo "  $(t "❌ 现网配了成本 MCP server，但读不到 WebChatStack 的输出，分不清它是自建的还是你自带的 —— 拒绝继续。" "❌ The live deployment has a cost MCP server, but the WebChatStack outputs could not be read, so it is unclear whether NotiOps hosts it or you do -- refusing to continue.")" >&2
    echo "     $(t "原因: " "Reason: ")$LIVE_READ_ERR" >&2
    echo "     $(t "NotiOps 自建的: " "Hosted by NotiOps: ")COST_MCP_SELF_HOST=true ./setup.sh" >&2
    echo "     $(t "你自带的: " "Your own server:   ")COST_AGENT_MCP_URL=$_cost_live_url COST_AGENT_FN_ARN=<function ARN> ./setup.sh" >&2
    exit 1
  fi
fi

if [ -n "$COST_AGENT_MCP_URL" ]; then
  # 显式 > 探测。但跟现网不一样就得说一声 —— 否则"我以为只是重跑一次"会悄悄换掉数据源。
  if [ "$_cost_live_state" = "value" ] && [ "$_cost_live_url" != "$COST_AGENT_MCP_URL" ]; then
    echo "  $(t "ℹ 环境变量给的 CUR 数据源与现网不同,按环境变量走(显式 > 探测):" "ℹ The CUR data source given in the environment differs from the live one; the environment wins (explicit > detected):")"
    echo "    $(t "现网: " "live:     ")${_cost_live_url}"
    echo "    $(t "本次: " "this run: ")${COST_AGENT_MCP_URL}"
  fi
elif [ "$_cost_selfhosted_live" = "true" ]; then
  if [ "${COST_MCP_SELF_HOST:-}" = "false" ]; then
    echo "  $(t "⚠ COST_MCP_SELF_HOST=false：现网自建的成本 MCP server 会在这次部署里被删掉 —— 4 张 CUR 报表从侧栏摘掉，成本问答改用 Cost Explorer。" "⚠ COST_MCP_SELF_HOST=false: the live self-hosted cost MCP server will be removed by this deployment -- the 4 CUR sheets disappear from the sidebar and cost questions use Cost Explorer.")"
  else
    COST_MCP_SELF_HOST=true
    echo "  $(t "✓ 沿用现网的自建成本 MCP server（来源: WebChatStack 的 CostMcpUrl 输出与现网 BFF 一致）" "✓ Keeping the live self-hosted cost MCP server (source: the WebChatStack CostMcpUrl output matches the live BFF)")"
  fi
elif [ "$_cost_live_state" = "value" ]; then
  COST_AGENT_MCP_URL="$_cost_live_url"
  COST_AGENT_SOURCE="live"
  echo "  $(t "✓ 沿用现网已配的 CUR 数据源(来源: 现网 BFF Lambda 的 COST_AGENT_MCP_URL): " "✓ Preserved the live CUR data source (source: COST_AGENT_MCP_URL on the live BFF Lambda): ")${COST_AGENT_MCP_URL}"
elif [ "$_cost_live_state" = "unknown" ]; then
  warn_live_read_failed \
    "客户自有 CUR 数据源（cost-agent MCP）" "your own CUR data source (cost-agent MCP)" \
    "FinOps 的 4 张 CUR 报表（nav:finops:cur-*）会被静默摘掉" "the 4 FinOps CUR sheets (nav:finops:cur-*) get silently removed" \
    "COST_AGENT_MCP_URL=<Function URL> COST_AGENT_FN_ARN=<function ARN> ./setup.sh"
fi

# 函数 ARN 不在任何 env / 栈输出 / DDB 里 —— 它只作为 BFF 执行角色 inline policy 里
# lambda:InvokeFunctionUrl 那条语句的 Resource 存在。所以沿用现网 URL 时只能从那儿反推
# （与 scripts/fix_web_chat_echo.sh 同一手法，那边也是这么救的）。
# 反推不出来就**硬停**：只传 URL 不传 ARN 会部署出一个每次调用都 403 的数据源。
if [ -n "$COST_AGENT_MCP_URL" ] && [ -z "$COST_AGENT_FN_ARN" ] && [ "$COST_AGENT_SOURCE" = "live" ]; then
  _bff_role="$(aws lambda get-function-configuration --region "$DEPLOY_REGION" \
    --function-name notiops-web-chat-bff --query 'Role' --output text 2>/dev/null \
    | awk -F'/' '{print $NF}')"
  for _pol in $(aws iam list-role-policies --role-name "$_bff_role" \
                  --query 'PolicyNames[]' --output text 2>/dev/null); do
    COST_AGENT_FN_ARN="$(aws iam get-role-policy --role-name "$_bff_role" \
      --policy-name "$_pol" --output json 2>/dev/null | python3 -c '
import json, sys
doc = json.load(sys.stdin)["PolicyDocument"]
for st in doc.get("Statement", []):
    acts = st.get("Action", [])
    acts = [acts] if isinstance(acts, str) else acts
    if any(a == "lambda:InvokeFunctionUrl" for a in acts):
        res = st.get("Resource", [])
        res = [res] if isinstance(res, str) else res
        for r in res:
            if r.startswith("arn:") and ":function:" in r:
                print(r); raise SystemExit
' 2>/dev/null || true)"
    [ -n "$COST_AGENT_FN_ARN" ] && break
  done
  if [ -n "$COST_AGENT_FN_ARN" ]; then
    echo "    $(t "↳ 配套的函数 ARN 已从 BFF 执行角色的 inline policy 反推出来: " "-> the paired function ARN was recovered from the BFF role's inline policy: ")${COST_AGENT_FN_ARN}"
  else
    echo ""
    echo "  $(t "❌ 现网配了 CUR 数据源,但反推不出配套的函数 ARN —— 拒绝继续。" "❌ The live deployment has a CUR data source but the paired function ARN could not be recovered -- refusing to continue.")" >&2
    echo "     $(t "只传 URL 不传 ARN 会部署出一个每次调用都 403 的数据源；不传则客户的 4 张 CUR" "Passing the URL without the ARN deploys a data source that 403s on every call; passing neither silently drops")" >&2
    echo "     $(t "报表静默消失。两种都是静默降级,所以这里停下来。" "the customer's 4 CUR sheets. Both are silent degradations, so this stops here.")" >&2
    echo "     $(t "带上环境变量重跑: " "Re-run with: ")COST_AGENT_MCP_URL=$COST_AGENT_MCP_URL COST_AGENT_FN_ARN=<function ARN> ./setup.sh" >&2
    exit 1
  fi
fi

if [ -n "$COST_AGENT_MCP_URL" ]; then
  if [ -z "$COST_AGENT_FN_ARN" ]; then
    echo ""
    echo "  $(t "❌ 设了 COST_AGENT_MCP_URL 却没设 COST_AGENT_FN_ARN。" "❌ COST_AGENT_MCP_URL is set but COST_AGENT_FN_ARN is not.")" >&2
    echo "     $(t "Function URL 里不含函数 ARN，而 lambda:InvokeFunctionUrl 必须按资源授权 ——" "A Function URL does not contain the function ARN, and lambda:InvokeFunctionUrl must be granted per function --")" >&2
    echo "     $(t "只填一半会部署出一个每次调用都 403 的数据源。见 docs/DEPLOYMENT.md §14。" "filling in only half deploys a data source that 403s on every call. See docs/DEPLOYMENT.md section 14.")" >&2
    exit 1
  fi
  COST_AGENT_FLAG="-c costAgentMcpUrl=$COST_AGENT_MCP_URL -c costAgentFunctionArn=$COST_AGENT_FN_ARN"
  echo "  $(t "✓ 将接入客户自有 CUR 数据源（cost-agent MCP）" "✓ Will wire in your own CUR data source (cost-agent MCP)")"
fi

# ── 自建成本 MCP server（SelfHosted 态）────────────────────────────────────────
# 三态：Off（默认）/ External（上面那段，客户自带 server）/ SelfHosted（NotiOps 自己部）。
# 开关：COST_MCP_SELF_HOST=true ./setup.sh
#
# ⚠️ 与 External 互斥 —— 同时给两个是配置错误，web-chat-core.ts 会在 synth 期拦住。
#    这里提前拦一次，省掉一次 3 分钟的 synth。
#
# CUR 表**不让客户重填**：NotiOps 在这条路径上本来就 provision 了 CUR + Glue + Athena
# （见本文件「CUR + Athena FinOps 数据源」那一节），并把结果记在 notiops-config 的
# `cur-athena-status#<账号>` 里。这里直接读它 —— 确认或覆盖，不是空白填写。
if [ "${COST_MCP_SELF_HOST:-false}" = "true" ]; then
  if [ -n "$COST_AGENT_MCP_URL" ]; then
    echo ""
    echo "  $(t "❌ COST_MCP_SELF_HOST=true 与 COST_AGENT_MCP_URL 互斥。" "❌ COST_MCP_SELF_HOST=true and COST_AGENT_MCP_URL are mutually exclusive.")" >&2
    echo "     $(t "要么 NotiOps 自己部一个成本 MCP server，要么指向你已有的那个 —— 二选一。" "Either NotiOps runs the cost MCP server, or you point at your own -- pick one.")" >&2
    exit 1
  fi
  # ⚠️ 跨账号（CUR_ROLE_ARN）在自建态下**暂不支持**（2026-10-10 发版前审查实测）：server 用 assume
  #    来的凭证调 Athena，查询跑在 CUR 那个账号里，却带着只存在于 NotiOps 账号的 workgroup 名 ⇒
  #    45 个工具每次都 `WorkGroup does not exist`。修好要在 CUR 账号里另有一个带扫描上限的
  #    workgroup，这一版不做 —— 先在这里拦住，别部署出一个每次都失败的数据源。一键部署在模板里同样拦。
  if [ -n "${CUR_ROLE_ARN:-}" ]; then
    echo "" >&2
    echo "  $(t "❌ COST_MCP_SELF_HOST=true 暂不支持 CUR_ROLE_ARN（CUR 在另一个账号）。" "❌ COST_MCP_SELF_HOST=true does not support CUR_ROLE_ARN (a CUR in another account) yet.")" >&2
    echo "     $(t "两个办法：① 把 NotiOps 部署在 CUR 所在的账号；② 用你自己的成本 MCP server：" "Two options: (1) deploy NotiOps in the account that holds the CUR; (2) use your own cost MCP server: ")COST_AGENT_MCP_URL=<Function URL> COST_AGENT_FN_ARN=<function ARN> ./setup.sh" >&2
    exit 1
  fi
  if [ -z "$CDK_ACCOUNT" ]; then
    echo "  $(t "❌ 取不到当前账号号（aws sts get-caller-identity 失败）—— 自建成本 MCP 要用它定位 CUR 记录与函数 ARN。" "❌ Could not resolve the account id (aws sts get-caller-identity failed) -- the self-hosted cost MCP needs it for the CUR record and the function ARN.")" >&2
    exit 1
  fi
  echo ""
  echo "$(t "── 自建成本 MCP server（客户 CUR 查询）──" "── Self-hosted cost MCP server (customer CUR queries) ──")"

  # 重跑时沿用现网的可选旋钮（显式 > 现网 > 默认）。不回读的话，客户当初设过的 CUR_VERSION /
  # CUR_TAG_KEYS / 扫描上限，重跑一次就**静默**回到默认值。
  if [ "$_cost_selfhosted_live" = "true" ]; then
    for _knob in CUR_VERSION CUR_TAG_KEYS; do
      [ -n "${!_knob:-}" ] && continue
      read_live_lambda_env "notiops-cost-mcp" "$_knob" && _knob_rc=0 || _knob_rc=$?
      if [ "$_knob_rc" = "0" ] && [ -n "$LIVE_READ_VALUE" ]; then
        printf -v "$_knob" '%s' "$LIVE_READ_VALUE"
        echo "  $(t "✓ 沿用现网 " "✓ Keeping the live ")$_knob=$LIVE_READ_VALUE"
      elif [ "$_knob_rc" = "2" ]; then
        warn_live_read_failed "$_knob" "$_knob" "会回到默认值" "falls back to its default" "$_knob=<value> COST_MCP_SELF_HOST=true ./setup.sh"
      fi
    done
    if [ -z "${COST_MCP_BYTES_CUTOFF:-}" ]; then
      _wg_cut="$(aws athena get-work-group --region "$DEPLOY_REGION" --work-group notiops-cost-mcp \
        --query 'WorkGroup.Configuration.BytesScannedCutoffPerQuery' --output text 2>/dev/null || true)"
      if [ -n "$_wg_cut" ] && [ "$_wg_cut" != "None" ]; then
        COST_MCP_BYTES_CUTOFF="$_wg_cut"
        echo "  $(t "✓ 沿用现网扫描上限（字节/查询）: " "✓ Keeping the live scan cap (bytes per query): ")$COST_MCP_BYTES_CUTOFF"
      fi
    fi
  fi

  # ① 读 CUR/Athena 状态（阶段二完成后才有 athena_database / athena_table）
  _cur_status_json="$(aws dynamodb get-item --region "$DEPLOY_REGION" \
    --table-name notiops-config \
    --key "{\"PK\":{\"S\":\"cur-athena-status#$CDK_ACCOUNT\"},\"SK\":{\"S\":\"STATUS\"}}" \
    --output json 2>/dev/null || echo '{}')"
  # 记录不存在时 CLI **什么都不打**（0 字节，退出码 0）—— 不兜成 {} 的话，下一行的 json.load 在
  # `set -e` 下直接把整个脚本静默杀掉（新装必然走到这里）。
  [ -n "$_cur_status_json" ] || _cur_status_json='{}'
  _cur_state="$(echo "$_cur_status_json" | python3 -c 'import json,sys; d=json.load(sys.stdin).get("Item",{}); print(d.get("status",{}).get("S",""))' 2>/dev/null)"
  _cur_db="$(echo "$_cur_status_json" | python3 -c 'import json,sys; d=json.load(sys.stdin).get("Item",{}); print(d.get("athena_database",{}).get("S",""))' 2>/dev/null)"
  _cur_tbl="$(echo "$_cur_status_json" | python3 -c 'import json,sys; d=json.load(sys.stdin).get("Item",{}); print(d.get("athena_table",{}).get("S",""))' 2>/dev/null)"
  _cur_bkt="$(echo "$_cur_status_json" | python3 -c 'import json,sys; d=json.load(sys.stdin).get("Item",{}); print(d.get("bucket",{}).get("S",""))' 2>/dev/null)"
  _cur_ym="$(echo "$_cur_status_json" | python3 -c 'import json,sys; d=json.load(sys.stdin).get("Item",{}); print(str(d.get("year_month_partitioned",{}).get("BOOL",False)).lower())' 2>/dev/null)"

  # 显式环境变量优先（显式 > 探测，与本文件其他地方同一口径）
  CUR_TABLE="${CUR_TABLE:-}"
  if [ -z "$CUR_TABLE" ] && [ -n "$_cur_db" ] && [ -n "$_cur_tbl" ]; then
    CUR_TABLE="${_cur_db}.${_cur_tbl}"
    echo "  $(t "✓ 沿用 NotiOps 已建的 CUR 表（来源: notiops-config 的 cur-athena-status 记录）: " "✓ Reusing the CUR table NotiOps already created (source: the cur-athena-status record in notiops-config): ")${CUR_TABLE}"
  fi
  CUR_BUCKET_NAME="${CUR_BUCKET_NAME:-$_cur_bkt}"

  # 新装时这里**一定**还没有 cur-athena-status 记录：CUR 要到本脚本后面「CUR + Athena」那一步才建
  # （2026-10-10 发版前审查：原来这里直接报错退出，`COST_MCP_SELF_HOST=true` 在新装上一次都跑不通）。
  # 没记录、也没显式给表/桶时：账号里已有 NotiOps 上次留下的 notiops-cur-report（删除时刻意保留）
  # 就用它的桶；否则用后面那一步新建时的桶名 —— 两处是同一个公式。
  _selfhost_assumed_bucket=""
  if [ -z "$CUR_TABLE" ] && [ -z "$CUR_BUCKET_NAME" ]; then
    _kept_bkt="$(aws cur describe-report-definitions --region us-east-1 \
      --query "ReportDefinitions[?ReportName=='notiops-cur-report'] | [0].S3Bucket" --output text 2>/dev/null || true)"
    if [ -n "$_kept_bkt" ] && [ "$_kept_bkt" != "None" ]; then
      CUR_BUCKET_NAME="$_kept_bkt"
      echo "  $(t "✓ 找到 NotiOps 上次留下的 CUR 报告 notiops-cur-report（删除时刻意保留），用它的桶: " "✓ Found the notiops-cur-report CUR that NotiOps kept on delete; using its bucket: ")$CUR_BUCKET_NAME"
    else
      CUR_BUCKET_NAME="notiops-cur-${CDK_ACCOUNT}-${DEPLOY_REGION}"
      _selfhost_assumed_bucket="$CUR_BUCKET_NAME"
      echo "  $(t "ℹ 还没有 CUR —— 后面「CUR + Athena」那一步会直接新建它，自建 server 读的就是它: " "i No CUR yet -- the 'CUR + Athena' step below creates it; the self-hosted server reads that one: ")$CUR_BUCKET_NAME"
      echo "    $(t "那一步会直接新建它、不再询问；要改用你已有的 CUR，带上 CUR_TABLE=<库>.<表> CUR_BUCKET_NAME=<桶> 重跑。" "That step creates it without asking; to use an existing CUR instead, re-run with CUR_TABLE=<db>.<table> CUR_BUCKET_NAME=<bucket>.")"
    fi
  fi

  # ⚠️ 分区形态错了不会报错，只会**静默给错答案**（见 cost_mcp/athena.py::rate_window_filter）。
  # lambda6 的发现逻辑对「每月一张表」的官方布局会返回 year_month_partitioned=false，
  # 那种表上 flat 只能查到一个月 —— 所以这里**不猜**：非 true 时要求显式指定。
  if [ -z "${CUR_PARTITION_STYLE:-}" ]; then
    if [ "$_cur_ym" = "true" ]; then
      CUR_PARTITION_STYLE="year-month"
    else
      CUR_PARTITION_STYLE="flat"
      # 表名还没有（新装 / 还在等首次交付）时不提示：那种情况 server 在运行时从 cur-athena-status
      # 记录里一起解析表名与分区形态（cost_mcp/athena.py 的 year_month_partitioned），这里传的
      # flat 不会被用到；提示了反而让人以为要手动改。
      if [ -n "$CUR_TABLE" ]; then
        echo "  $(t "⚠ CUR 记录里 year_month_partitioned 不为 true，按 flat 处理。" "⚠ year_month_partitioned is not true in the CUR record; assuming flat.")"
        echo "    $(t "如果你的 CUR 是「每月一张表」的官方布局，flat 只能查到一个月 —— 用 CUR_PARTITION_STYLE=... 显式指定。" "If your CUR uses the official one-table-per-month layout, flat only sees a single month -- set CUR_PARTITION_STYLE=... explicitly.")"
      fi
    fi
  fi

  # 表名还没有 —— 这有两种完全不同的情况，不能一律当失败：
  #   ① NotiOps 已经替客户建了 CUR（记录存在、有桶名，只是还在等 AWS 首次交付）
  #      → **照常部署**。表名由 server 在运行时从 notiops-config 里读
  #      （cost_mcp/athena.py::_table_from_config_table，只认 READY），finalizer 翻 READY
  #      的那一刻自动接上，客户**不需要回来重跑一次**。
  #      以前这里是硬 exit + 「等 CUR 就绪后重跑本脚本」—— 而"过一天记得回来再跑一次"
  #      实际上等于不会跑，于是成本主题一直停在 Cost Explorer。
  #   ② 连记录都没有（客户自己没 CUR 也没让我们建）→ 这才是真的配不出来，照旧报错。
  if [ -z "$CUR_TABLE" ] && [ -n "$CUR_BUCKET_NAME" ]; then
    echo "  $(t "ℹ CUR 表还没建好（cur-athena-status: " "i The CUR table is not ready yet (cur-athena-status: ")${_cur_state:-none}$(t "）—— 照常部署。" ") -- deploying anyway.")"
    echo "    $(t "AWS 首次交付最长 24 小时；就绪后 server 会自动读到表名并切过去，你不用再跑一次本脚本。在那之前成本问题走 Cost Explorer。" "AWS takes up to 24h for the first delivery. Once it is ready the server picks the table up on its own and switches over -- you do not need to re-run this script. Until then cost questions use Cost Explorer.")"
  elif [ -z "$CUR_TABLE" ]; then
    echo "  $(t "❌ 取不到 CUR 表名，也取不到 CUR 数据桶名（cur-athena-status 状态: " "❌ Could not determine the CUR table or its data bucket (cur-athena-status status: ")${_cur_state:-none}）" >&2
    echo "     $(t "新建的 CUR 首次交付最长要 24 小时，阶段二（Glue/Athena 表）完成后本记录才会写入 athena_table。" "A new CUR takes up to 24h for first delivery; athena_table is only written after stage 2 (Glue/Athena table) completes.")" >&2
    echo "     $(t "两个办法：① 让本脚本替你建 CUR（后面「CUR + Athena」那一步选新建）；② 已有表就显式指定 CUR_TABLE=<库>.<表> CUR_BUCKET_NAME=<桶>。" "Two options: (1) let this script create the CUR for you (choose 'create' in the 'CUR + Athena' step later on); (2) if you already have a table, pass CUR_TABLE=<db>.<table> CUR_BUCKET_NAME=<bucket>.")" >&2
    exit 1
  fi
  if [ -z "$CUR_BUCKET_NAME" ] && [ -z "${CUR_ROLE_ARN:-}" ]; then
    echo "  $(t "❌ 取不到 CUR 数据桶名。" "❌ Could not determine the CUR data bucket.")" >&2
    echo "     $(t "读 CUR 必须知道桶名才能按资源授权（跨账号 CUR 暂不支持）：用 CUR_BUCKET_NAME=<桶> 指定。" "CUR access needs the bucket name to grant per-resource read (a CUR in another account is not supported yet): pass CUR_BUCKET_NAME=<bucket>.")" >&2
    exit 1
  fi

  # ② 依赖层（与 IM 层同一套做法：pip --platform manylinux2014_x86_64，不用容器）
  echo "  $(t "→ 构建成本 MCP 依赖层…" "→ Building the cost MCP dependency layer...")"
  # ⚠️ 必须用绝对路径：走到这里时当前目录是 bff/web-chat（上面 npm ci 那一节 cd 进去的），
  # 相对路径 `scripts/build_cost_layer.sh` 根本找不到（2026-10-10 发版前审查实测）。
  if ! bash "$PROJECT_ROOT/scripts/build_cost_layer.sh"; then
    echo "  $(t "❌ 依赖层构建失败 —— 不继续（空层会部署成功然后在 Lambda 上 import 崩）。" "❌ Layer build failed -- stopping (an empty layer deploys fine and then fails to import on Lambda).")" >&2
    exit 1
  fi

  # ⚠️ `curTable` 可以是空串（CUR 还在等首次交付，见上面那段）。**不要**因为它空就不传
  # 这个 flag —— `web-chat-stack.ts` 里 `|| undefined` 会把空串转成 undefined，而
  # `curProvisionedByNotiOps: true` 让构件允许这种状态（表名运行时从 DDB 解析）。
  COST_AGENT_FLAG="-c costMcpSelfHosted=true -c curTable=$CUR_TABLE -c curPartitionStyle=$CUR_PARTITION_STYLE"
  [ -n "$CUR_BUCKET_NAME" ] && COST_AGENT_FLAG="$COST_AGENT_FLAG -c curBucketName=$CUR_BUCKET_NAME"
  [ -n "${CUR_ROLE_ARN:-}" ] && COST_AGENT_FLAG="$COST_AGENT_FLAG -c curRoleArn=$CUR_ROLE_ARN"
  [ -n "${CUR_VERSION:-}" ] && COST_AGENT_FLAG="$COST_AGENT_FLAG -c curVersion=$CUR_VERSION"
  [ -n "${CUR_TAG_KEYS:-}" ] && COST_AGENT_FLAG="$COST_AGENT_FLAG -c curTagKeys=$CUR_TAG_KEYS"
  [ -n "${COST_MCP_BYTES_CUTOFF:-}" ] && COST_AGENT_FLAG="$COST_AGENT_FLAG -c costMcpBytesScannedCutoff=$COST_MCP_BYTES_CUTOFF"
  echo "  $(t "✓ 将自建成本 MCP server（表 " "✓ Will self-host the cost MCP server (table ")${CUR_TABLE:-$(t "待就绪后自动解析" "resolved automatically once ready")}$(t "，分区 " ", partition ")${CUR_PARTITION_STYLE}）"
  echo "    $(t "扫描量上限默认 100 GiB/查询（workgroup 级强制）—— CUR 很大时用 COST_MCP_BYTES_CUTOFF 调。" "Scan cap defaults to 100 GiB per query (enforced at the workgroup) -- tune with COST_MCP_BYTES_CUTOFF for large CURs.")"

  # ③ agent 侧的 IAM 授权：函数 ARN **部署前就能算**，因为自建态把函数名钉死成
  #    `notiops-cost-mcp`（web-chat-core.ts 里 `props.staticTemplate` 为假时的分支）。
  #    这一点很关键 —— agent 在本脚本更早处就部完了（$AGENT_RUNTIME_ARN 要先有，
  #    WebChatStack 才能注入），那时 Function URL 还不存在。把 ARN 先给 deploy_agent.sh
  #    做 `lambda:InvokeFunctionUrl` 授权（见 agentcore/cdk/lib/cdk-stack.ts 的
  #    `InvokeCostAgentMcp`），URL 留到 `cdk deploy --all` 之后回填。
  #    ⚠️ 顺序反了的症状是「授权到一个不存在的函数名」= 每次调用 403，而根因只在
  #    CloudTrail 里 —— 所以这两半必须成对，别只做一半。
  export COST_AGENT_FN_ARN="arn:aws:lambda:${DEPLOY_REGION}:${CDK_ACCOUNT}:function:notiops-cost-mcp"
fi

# ── Web Chat Agent（AgentCore Runtime）部署 ──
# 部署 Strands agent 到 AgentCore Runtime，并 provision web-search Gateway（仅 us-east-1）。
# 拿到 Runtime ARN 后，下面 CDK 部署 WebChatStack 时通过 -c agentRuntimeArn 注入，
# BFF 才会调真 agent（否则回退 echo）。agent 部署失败不阻断整体部署（web 端仍可用）。
# 跳过：SKIP_AGENT=true ./setup.sh（仅部署 web 端 + echo BFF）。
# 沿用：REUSE_AGENT_RUNTIME=true ./setup.sh（运维开关，默认关）—— 不构建、不校验依赖、不跑
#   deploy_agent.sh（省掉 agent 打包和上百 MB 的 CodeZip 上传），Runtime ARN 从现网
#   AgentCore-NotiOpsWebChat-default 栈的输出读。只适用于 agent 代码（agent/、agent-build/、
#   core/、skills/）和多账号模式、成本 MCP 设置自上次完整部署以来都没变的升级。
#   fail closed：读不到 ARN，或它不是本账号本区域的 AgentCore runtime ARN → 直接退出。
#   绝不带着空 ARN 走到 CDK —— 那就是下面说的「部署成功但只回显」。
#
# AGENT_STATUS 记下这一步的**结局**（deployed / reused / failed / no-arn / skipped / missing-dir）。
# 为什么需要它：不带 ARN 的部署会一路成功到最后，脚本照常打印 Chat URL，而客户一提问
# 只能拿到 echo 回显。那句 ⚠ 在几百行日志里翻不到 —— 所以结局要**带到最后的总结里**
# 大声说一次（见文末 "Agent 未就绪" 块）。这条链上历史上有两个分支**完全不打印**：
#   · agent 工程目录不存在（elif 只覆盖了 SKIP_AGENT=true）
#   · deploy_agent.sh 退出码 0 但 ARN 文件是空的
# 两者都直接落到 echo 模式,且没有任何一行输出提示过。现在每个分支都必须留下痕迹。
AGENT_RUNTIME_ARN=""
AGENT_ARN_FLAG=""
AGENT_STATUS="skipped"
if [ "${REUSE_AGENT_RUNTIME:-false}" = "true" ]; then
  echo ""
  echo "  $(t "── 沿用现网 Web Chat Agent（REUSE_AGENT_RUNTIME=true：不构建、不上传 agent 包）──" "── Reusing the live Web Chat Agent (REUSE_AGENT_RUNTIME=true: no agent build, no package upload) ──")"
  if [ "${SKIP_AGENT:-false}" = "true" ]; then
    echo "  $(t "❌ SKIP_AGENT=true 和 REUSE_AGENT_RUNTIME=true 互相矛盾（前者让 BFF 回退 echo，后者沿用现网 agent）—— 只留一个再重跑。" "❌ SKIP_AGENT=true contradicts REUSE_AGENT_RUNTIME=true (the first puts the BFF on echo, the second keeps the live agent) -- keep only one and re-run.")" >&2
    exit 1
  fi
  _reuse_stack="AgentCore-NotiOpsWebChat-default"
  _reuse_err="${TMPDIR:-/tmp}/notiops-agent-reuse.err"
  _reuse_arn=""
  _reuse_why=""
  rm -f "$_reuse_err"
  if ! _reuse_arn=$(aws cloudformation describe-stacks --stack-name "$_reuse_stack" \
         --region "$DEPLOY_REGION" \
         --query "Stacks[0].Outputs[?contains(OutputKey,'RuntimeArn')].OutputValue | [0]" \
         --output text 2>"$_reuse_err"); then
    _reuse_arn=""
    if grep -q "does not exist" "$_reuse_err" 2>/dev/null; then
      _reuse_why="$(t "栈 $_reuse_stack 在 $DEPLOY_REGION 不存在（首装没有可沿用的 agent）" "stack $_reuse_stack does not exist in $DEPLOY_REGION (a first install has no agent to reuse)")"
    else
      _reuse_why="$(t "读不到栈 ${_reuse_stack}：" "cannot read stack ${_reuse_stack}: ")$(tr '\n' ' ' < "$_reuse_err" 2>/dev/null | cut -c1-200)"
    fi
  fi
  rm -f "$_reuse_err"
  # JMESPath 没命中时 --output text 打的是字面量 None，不是空串。
  [ "$_reuse_arn" = "None" ] && _reuse_arn=""
  _reuse_re="^arn:aws(-[a-z]+)*:bedrock-agentcore:${DEPLOY_REGION}:${CDK_ACCOUNT}:runtime/[A-Za-z0-9_-]+$"
  if [ -n "$_reuse_why" ]; then
    :
  elif [ -z "$_reuse_arn" ]; then
    _reuse_why="$(t "栈 $_reuse_stack 没有 RuntimeArn 输出" "stack $_reuse_stack has no RuntimeArn output")"
  elif ! [[ "$CDK_ACCOUNT" =~ ^[0-9]{12}$ ]]; then
    _reuse_why="$(t "取不到部署账号（sts get-caller-identity 失败），无法核对 ARN 属于哪个账号" "could not resolve the deploy account (sts get-caller-identity failed), so the ARN's account cannot be checked")"
  elif ! [[ "$_reuse_arn" =~ $_reuse_re ]]; then
    _reuse_why="$(t "输出的值不是本账号（${CDK_ACCOUNT}）本区域（${DEPLOY_REGION}）的 AgentCore runtime ARN：" "the output is not an AgentCore runtime ARN in this account (${CDK_ACCOUNT}) and region (${DEPLOY_REGION}): ")$_reuse_arn"
  fi
  if [ -n "$_reuse_why" ]; then
    echo "  $(t "❌ REUSE_AGENT_RUNTIME=true，但拿不到可用的 agent Runtime ARN —— 已在部署前停下。" "❌ REUSE_AGENT_RUNTIME=true, but no usable agent Runtime ARN was found -- stopped before deploying.")" >&2
    echo "     $(t "原因: " "Reason: ")$_reuse_why" >&2
    echo "     $(t "不带 ARN 继续部署，Web Chat 会只回显你说的话，所以这里不继续。" "Deploying on without the ARN would leave Web Chat only echoing your message, so this run stops here.")" >&2
    echo "     $(t "去掉 REUSE_AGENT_RUNTIME 重跑 ./setup.sh，做一次完整的 agent 部署。" "Re-run ./setup.sh without REUSE_AGENT_RUNTIME to do a full agent deployment.")" >&2
    exit 1
  fi
  AGENT_RUNTIME_ARN="$_reuse_arn"
  AGENT_ARN_FLAG="-c agentRuntimeArn=$AGENT_RUNTIME_ARN"
  AGENT_STATUS="reused"
  echo "  $(t "✓ 沿用现网 agent runtime，将注入 WebChatStack：" "✓ Reusing the live agent runtime, injecting into WebChatStack: ")$AGENT_RUNTIME_ARN"
  echo "    $(t "agent 代码不会更新：只在 agent/、agent-build/、core/、skills/ 自上次完整部署以来没改过时用这个开关。" "The agent code is not updated: use this switch only when agent/, agent-build/, core/ and skills/ are unchanged since the last full deployment.")"
elif [ "${SKIP_AGENT:-false}" != "true" ] && [ -d "$PROJECT_ROOT/agent-build/NotiOpsWebChat" ]; then
  echo ""
  echo "  $(t "── 部署 Web Chat Agent（AgentCore Runtime，约 5-10 分钟）──" "── Deploying Web Chat Agent (AgentCore Runtime, ~5-10 min) ──")"
  AGENT_ARN_FILE="${TMPDIR:-/tmp}/notiops-agent-arn.txt"
  rm -f "$AGENT_ARN_FILE"
  if DEPLOY_REGION="$DEPLOY_REGION" PROJECT_ROOT="$PROJECT_ROOT" \
     ENABLE_WEBSEARCH="${ENABLE_WEBSEARCH:-true}" AGENT_ARN_OUT="$AGENT_ARN_FILE" \
     NOTIOPS_ALLOW_CROSS_ACCOUNT="$([ "$ORG_MODE" = true ] && echo 1 || echo "")" \
     COST_AGENT_MCP_URL="$COST_AGENT_MCP_URL" COST_AGENT_FN_ARN="$COST_AGENT_FN_ARN" \
     bash "$PROJECT_ROOT/scripts/deploy_agent.sh"; then
    AGENT_RUNTIME_ARN=$(cat "$AGENT_ARN_FILE" 2>/dev/null || echo "")
    if [ -n "$AGENT_RUNTIME_ARN" ]; then
      AGENT_ARN_FLAG="-c agentRuntimeArn=$AGENT_RUNTIME_ARN"
      AGENT_STATUS="deployed"
      echo "  $(t "✓ Agent 已部署，将注入 WebChatStack：" "✓ Agent deployed, injecting into WebChatStack: ")$AGENT_RUNTIME_ARN"
    else
      AGENT_STATUS="no-arn"
      echo "  $(t "⚠ agent 部署脚本返回成功，但没拿到 Runtime ARN（$AGENT_ARN_FILE 为空）——" "⚠ The agent deploy script succeeded but produced no Runtime ARN ($AGENT_ARN_FILE is empty) —")"
      echo "    $(t "BFF 只能回退 echo。请按文末提示单独重跑 agent 部署。" "the BFF can only fall back to echo. Re-run the agent deployment as shown at the end.")"
    fi
  else
    AGENT_STATUS="failed"
    echo "  $(t "⚠ Agent 部署失败 —— web 端仍会部署，但 BFF 暂回退 echo。" "⚠ Agent deployment failed — the web UI still deploys, but BFF falls back to echo for now.")"
    echo "    $(t "修复后可单独重跑：" "After fixing, re-run separately: ")DEPLOY_REGION=$DEPLOY_REGION bash scripts/deploy_agent.sh"
    # ⚠️ 这里**不给** `npx cdk deploy … -c agentRuntimeArn=<ARN>` 那条单栈命令：
    #    在脚本这个位置 $PLATFORM_FLAG / $ORG_FLAG / $INSPECTION_FLAGS 还没算完，
    #    照着只带一个 -c 的命令手工部会把其余 context 全部丢掉 —— 后果是静默的
    #    功能退化（IM 平台被关、org 模式失效、巡检深链变空）。文末的提示在所有
    #    flag 都算完之后打印，那里才给完整命令。
    echo "    $(t "然后重跑一次 setup.sh —— 它会把 ARN 连同其余 -c 一起注入。" "Then re-run setup.sh once -- it injects the ARN together with all the other -c flags.")"
  fi
elif [ "${SKIP_AGENT:-false}" = "true" ]; then
  echo "  $(t "（SKIP_AGENT=true：跳过 agent 部署，BFF 走 echo 回退。）" "(SKIP_AGENT=true: skipping agent deployment, BFF uses echo fallback.)")"
else
  AGENT_STATUS="missing-dir"
  echo ""
  echo "  $(t "⚠ 找不到 agent 工程目录 agent-build/NotiOpsWebChat —— 跳过 agent 部署，BFF 会回退 echo。" "⚠ Agent project dir agent-build/NotiOpsWebChat not found — skipping agent deployment; the BFF will fall back to echo.")"
  echo "    $(t "通常意味着仓库不完整（部分下载 / 只拷了子目录）。请完整 clone 后重跑。" "This usually means an incomplete repo (partial download / only a subdirectory copied). Re-clone in full and re-run.")"
fi

# 2. 安装 Lambda 依赖
echo ""
echo "$(t "[2/4] 安装 Lambda 依赖..." "[2/4] Installing Lambda dependencies...")"
cd "$PROJECT_ROOT"
# 清理旧包(避免 psycopg2 等已废弃包残留 + dist-info 堆积)
rm -rf lambda_layer/python/
mkdir -p lambda_layer/python/
# .venv 已存在时先判健康（客户现场合入的防护，2026-10；R3 review 后收窄）：
#   · 只在**解释器 minor 版本**与当前 python3 不一致时删除重建 —— `python3 -m venv` 不会换
#     解释器（实测 3.12 的 venv 被 3.14 覆盖后 bin/python 仍指向 3.12），而层里 wheel 的 ABI
#     跟着 .venv 走(下面 PLAT_ARGS 不带 --python-version，Lambda 运行时是 3.14)。
#   · **缺 pip 不删**：`python3 -m venv` 作用在已存在的 venv 上会把 pip 补上（实测），而 uv 建的
#     venv 默认就不带 pip —— 按「缺 pip = 坏了」删掉会把客户装好的包一起冲掉。
# 健康的不删：preflight / PREREQUISITES 的处方让客户事先在 .venv 里装 requirements.txt。
_VENV_PREEXIST=false
if [ -d .venv ]; then
  _VENV_PREEXIST=true
  _PY_MV=$(python3 -c 'import sys; print("%d.%d" % sys.version_info[:2])' 2>/dev/null || echo "")
  _VENV_MV=$(.venv/bin/python -c 'import sys; print("%d.%d" % sys.version_info[:2])' 2>/dev/null || echo "")
  if [ "$_VENV_MV" != "$_PY_MV" ]; then
    echo "  $(t "⚠ 现有 .venv 的解释器是 python ${_VENV_MV:-?}，当前 python3 是 ${_PY_MV:-?} —— 删除重建（依赖会在下面重装）" \
                "⚠ Existing .venv uses python ${_VENV_MV:-?} but python3 is ${_PY_MV:-?} -- recreating (dependencies are reinstalled below)")"
    rm -rf .venv
    _VENV_PREEXIST=false
  fi
fi
# ⚠️ 输出要接住而不是丢进 /dev/null：失败原因常常跟 `.venv` 这个具体路径有关（目录不可写、
#    `.venv` 是个坏软链 / 普通文件、磁盘满；Debian 系还会提示装 python3.X-venv）——
#    换个临时目录重跑一遍往往就成功了，只剩一段误导人的「Successfully installed pip」。
if ! _VENV_OUT=$(python3 -m venv .venv 2>&1) \
   || ! .venv/bin/python -m pip --version >/dev/null 2>&1; then
  # 不留自己建的半成品（下次重跑不会踩到）；客户原有的那个不动。
  [ "$_VENV_PREEXIST" = true ] || rm -rf .venv
  # 最常见的根因在开头已经拦过一次；这里再测一遍，兜住"跑到一半换了 python3"的情况。
  if ! _EXPAT_ERR=$(python3 -c 'import xml.parsers.expat' 2>&1); then
    notiops_expat_fail "$_EXPAT_ERR"
  fi
  echo ""
  echo "  $(t "❌ python3 -m venv .venv 失败（或建出来的 venv 里没有 pip）。原始输出：" "❌ python3 -m venv .venv failed (or the resulting venv has no pip). Raw output:")"
  printf '%s\n' "${_VENV_OUT:-<empty>}" | tail -15 | sed 's/^/     /'
  # venv 会吞掉 ensurepip 的 stderr，只剩 "returned non-zero exit status 1"。
  # 拆成 --without-pip + 手跑 ensurepip，把底层错误也打出来（补充诊断，不是替代上面那段）。
  echo "  $(t "补充诊断（在临时目录里拆开重跑一次）：" "Extra diagnosis (re-run step by step in a temp dir):")"
  _VT=$(mktemp -d)
  python3 -m venv --without-pip "$_VT/v" 2>&1 | tail -10 | sed 's/^/     /'
  [ -x "$_VT/v/bin/python" ] && "$_VT/v/bin/python" -m ensurepip --upgrade --default-pip 2>&1 | tail -15 | sed 's/^/     /'
  rm -rf "$_VT"
  echo "  $(t "修好后重跑 ./setup.sh(已部署的栈会走更新，不会重建)。也可先跑 bash scripts/preflight.sh 自检。" \
              "Fix it and re-run ./setup.sh (already-deployed stacks are updated, not recreated). You can also run bash scripts/preflight.sh first.")"
  exit 1
fi
source .venv/bin/activate
pip install --upgrade pip --quiet
# 🔴 本机依赖装进 .venv（R3 review）。收尾几个脚本（upload_inspection_skills.py /
#    backfill_finding_gsi.py / seed_llm_catalog.py）要本机 boto3；setup.sh 以前从不往 .venv
#    里装它，全靠客户照 PREREQUISITES 预装 —— 而 .venv 一旦被重建（换了 python 小版本、照
#    pyexpat 处方 rm -rf .venv）那批包就没了，收尾那几步静默降级。已装好时这一步是秒级 no-op。
# ⚠️ 失败不阻断：只影响收尾那几步，而且下面打层同样要联网，真断网会在那里报。
pip install -r requirements.txt --quiet \
  || echo "  $(t "⚠ 本机依赖(requirements.txt)没装成 —— 部署照常，但收尾的 skill 上传 / 数据回填可能跳过" "⚠ Local dependencies (requirements.txt) failed to install -- deploy continues, but the post-deploy skill upload / backfill may be skipped")"
# --platform 确保安装 Linux x86_64 二进制(Lambda 运行环境)；用单行命令, 避免 \ 续行被编辑器/换行/尾随空格破坏(更 robust)
PLAT_ARGS="--platform manylinux2014_x86_64 --implementation cp --only-binary=:all:"
# boto3/botocore 钉 1.43.65 —— **不许往下调**。Lambda 运行时自带的版本不可控，
# 层里的版本才是实际生效的。
#
# 下限有**两个独立来源**，都是运行时才炸、构建与部署全绿：
#
#   ① 服务模型存不存在。后端 Lambda（BFF 的「深度调查直连」）和 IM worker 都走
#      core/devops_agent.py，它 `boto3.client("devops-agent")`，靠 botocore 自带的
#      `botocore/data/devops-agent/` 目录。旧 botocore 里没有 → 构造客户端就
#      UnknownServiceError。
#   ② 模型里的 operation 够不够。Asset API（CreateAsset/UpdateAsset/ListAssets，
#      管 skill / custom_agent）与 Trigger API（CreateTrigger/ListTriggers，DA 原生
#      定时触发）是 1.43.2x 才进 service model 的。实测 1.43.19 只有 44 个
#      operation、这两组全缺，1.43.30 起是 62 个。缺了不报错，只在调用时抛
#      `object has no attribute 'create_trigger'`。
#
# 🔴 1.43.65 同时满足①②，2026-09-03 实测：62 个 operation，CreateAsset /
#    UpdateAsset / ListAssets / CreateTrigger / ListTriggers / CreateChat /
#    SendMessage / CreateBacklogTask / ListPendingMessages / ListAgentSpaces 全含。
#    （此前本分支钉的是 1.43.73，那只是"当时最新"、不是需求下限；合并时统一到 65
#     让下面那五处钉版本的地方一致。）
#
# 为什么必须钉、不能写 >=：CLI 漂版本会改写入库的 harness（见「依赖必钉版本」）。
#
# ⚠️ 一共**五处**钉同一个版本，改一处要全改，否则同一份 core/devops_agent.py
#    在一端能跑、另一端 UnknownServiceError，看起来像"某一端的 bug"：
#      setup.sh（本行）
#      scripts/build_im_layer.sh 的 BOTO_VERSION
#      platforms/{feishu,slack,dingtalk}/requirements.txt
#
# 🔴 一条命令装完 + `-c scripts/layer-constraints-main.txt`（待办 #37，2026-10-23）。以前是三条分开的
#    `pip install -t … --upgrade`：`-t` 目录不算「已安装」，每条都重新解析 —— 第二条 powertools 的
#    aws-sdk extra（`boto3>=1.34.32`）会把第一条钉的 1.43.65 **换成当天最新**（2026-10-22 重建实测
#    1.43.117），上面那段「不许往下调」的钉版本形同虚设；没钉的传递依赖也是哪天部署就哪天的最新版。
#    约束文件里是现网这一层逐个读 dist-info 得到的版本，改版本见那个文件头。
pip install -c "$PROJECT_ROOT/scripts/layer-constraints-main.txt" boto3==1.43.65 botocore==1.43.65 "aws-lambda-powertools[aws-sdk]>=3.0.0" "jinja2>=3.1.6" -t lambda_layer/python/ --quiet --upgrade $PLAT_ARGS
deactivate
echo "  $(t "✓ Lambda 依赖安装完成" "✓ Lambda dependencies installed")"

# 2.2 IM 依赖层（lambda_layer_im/）—— 只在选了 IM 平台时构建。
# ⚠️ 这一步**不是可选的**：ImStack 在 infra/bin/app.ts 的
# `enabledPlatforms !== "none"` 分支里实例化，而 im-stack.ts 在 synth 期就会检查层里
# 有没有 lark_oapi/slack_sdk/botocore。层没建 → 下面的 `cdk synth --all` 直接失败，
# 而不是"少部一个栈"（有意如此，见「不许静默降级」：宁可 synth 期停，也不要部上去
# 一个 import 就崩的 Lambda）。
# 为什么单独一层、为什么必须 manylinux2014_x86_64：见 scripts/build_im_layer.sh 文件头。
if [ -n "$ENABLED_PLATFORMS" ]; then
  echo ""
  echo "  $(t "构建 IM 依赖层 (lark-oapi + slack-sdk + boto3)..." "Building IM dependency layer (lark-oapi + slack-sdk + boto3)...")"
  if bash scripts/build_im_layer.sh; then
    echo "  $(t "✓ IM 依赖层构建完成" "✓ IM dependency layer built")"
  else
    echo ""
    echo "  $(t "❌ IM 依赖层构建失败（通常是访问 PyPI 失败）。" "❌ Failed to build the IM dependency layer (usually a PyPI connectivity failure).")"
    echo "     $(t "IM 的 Webhook Lambda 依赖这一层，缺了它 cdk synth 会直接失败。" "The IM webhook Lambdas need this layer; without it cdk synth fails outright.")"
    echo "     $(t "修好网络后重跑本脚本，或先单独跑: bash scripts/build_im_layer.sh" "Fix connectivity and re-run this script, or run it standalone: bash scripts/build_im_layer.sh")"
    echo "     $(t "如果只想先部署 web 端：重跑本脚本、IM 平台那一步选 0) 暂不部署 IM。" "To deploy the web side only: re-run this script and choose 0) skip IM at the platform step.")"
    exit 1
  fi
fi

# 2.5. 检查遗留旧 Secret(spec: devops-agent-per-account-architecture 已废弃)
# 旧架构用 notiops/devops-agent-config Secret 存 agent_space_id, 
# 新架构改为 DynamoDB config 表(account# 前缀). 
# 新 CDK 已不再创建此 Secret, 但升级用户的 Secrets Manager 里残留一个(30 天恢复期内仍计费). 
LEGACY_DEVOPS_SECRET_ARN=$(aws secretsmanager describe-secret \
  --secret-id notiops/devops-agent-config \
  --region "$DEPLOY_REGION" \
  --query 'ARN' --output text 2>/dev/null || echo "")
if [ -n "$LEGACY_DEVOPS_SECRET_ARN" ] && [ "$LEGACY_DEVOPS_SECRET_ARN" != "None" ]; then
  echo ""
  echo "  $(t "⚠ 检测到遗留 Secret: notiops/devops-agent-config" "⚠ Detected legacy Secret: notiops/devops-agent-config")"
  echo "     $(t "(新架构已改为 DynamoDB config 表(account# 前缀), 此 Secret 不再使用)" "(the new architecture uses the DynamoDB config table (account# prefix); this Secret is no longer used)")"
  echo "     $(t "手工清理命令(不影响本次部署):" "Manual cleanup command (does not affect this deployment):")"
  echo "       aws secretsmanager delete-secret \\"
  echo "         --secret-id notiops/devops-agent-config \\"
  echo "         --force-delete-without-recovery --region $DEPLOY_REGION"
fi

# 3. 安装 CDK 依赖 + 部署
echo ""
echo "$(t "[3/4] CDK 部署到 " "[3/4] CDK deploying to ")$DEPLOY_REGION$(t "(约 10-15 分钟)..." " (~10-15 min)...")"
cd "$PROJECT_ROOT/infra"
npm ci --loglevel=error   # ci: 严格按 lockfile，保证可复现 + 不放宽 override floor（安全要求）；loglevel=error 让失败可见

CDK_ACCOUNT=$(aws sts get-caller-identity --query Account --output text 2>/dev/null || echo "")

# ─── CDK Bootstrap（没有则 bootstrap，有则复用；但先校验健康度）───
# ⚠️ 关键教训：bootstrap「存在」≠「可用」。
# 曾遇到 CDKToolkit 栈还在、但它的 asset 仓库（container-assets ECR / file-assets S3）
# 被账外删除的情况，导致部署时「推镜像」或「传 Lambda 代码」失败，例如：
#   "No ECR repository named 'cdk-<qualifier>-container-assets-...'. Is this account bootstrapped?"
# 旧写法 `cdk bootstrap ... 2>/dev/null || true` 把这类失败全部吞掉，
# 直到很久之后真正用到该资源才爆，且报错极具误导性。
# 因此改为「有且健康则复用，没有或损坏则修」，并且不再静默吞错：
#   1. 没 bootstrap 过         → 执行 bootstrap（失败即 fail-fast，暴露权限/网络等真实原因）
#   2. bootstrap 过 + 资产齐全 → 直接复用，跳过 bootstrap（省 1-2 分钟）
#   3. bootstrap 过 + 资产缺失 → 补回资源后重跑 bootstrap 修复（普通 bootstrap 因栈 rollback 无法自愈）
#
# 通用性说明（对任意按本项目部署的用户都成立，而非仅当前账号）：
#   · region/account 全部动态取，无硬编码。
#   · qualifier 从项目 cdk.json 的 @aws-cdk/core:bootstrapQualifier 动态读取，
#     读不到才回退 CDK 默认值 hnb659fds（本项目即用默认值）。
#     ⚠ 若项目改用「app 代码里 new DefaultStackSynthesizer({ qualifier })」这种
#       非 cdk.json 的方式自定义 qualifier，需要在此同步来源。
_run_cdk_bootstrap() {
  local target="$1"
  local rc=0
  if [ -n "$target" ]; then
    echo "  $(t "执行 cdk bootstrap（" "Running cdk bootstrap (")$target$(t "）..." ")...")"
    npx cdk bootstrap "$target" || rc=$?
  else
    echo "  $(t "执行 cdk bootstrap（使用当前环境凭证/区域）..." "Running cdk bootstrap (using current environment credentials/region)...")"
    npx cdk bootstrap || rc=$?
  fi
  if [ "$rc" -ne 0 ]; then
    echo ""
    echo "  $(t "❌ cdk bootstrap 失败（退出码 " "❌ cdk bootstrap failed (exit code ")$rc$(t "），无法继续部署。" "), cannot continue deployment.")"
    echo "     $(t "常见原因：" "Common causes:")"
    echo "       $(t "· 当前身份缺少创建 bootstrap 资源（S3 / ECR / IAM Role / KMS）的权限" "· The current identity lacks permission to create bootstrap resources (S3 / ECR / IAM Role / KMS)")"
    echo "       $(t "· 网络不通 / 凭证过期" "· Network unreachable / credentials expired")"
    echo "       $(t "· CDKToolkit 栈卡在 ROLLBACK_COMPLETE（首次创建即失败，无法 update 修复），" "· The CDKToolkit stack is stuck in ROLLBACK_COMPLETE (failed on first create, cannot be fixed by update),")"
    echo "         $(t "需手动删除后重建：" "delete it manually and re-create:")"
    echo "           aws cloudformation delete-stack --stack-name CDKToolkit --region $DEPLOY_REGION"
    echo "     $(t "修复后重跑 setup.sh。" "Fix the issue and re-run setup.sh.")"
    exit 1
  fi
}

if [ -z "$CDK_ACCOUNT" ]; then
  # 拿不到账号 ID（凭证异常）——退回最朴素的 bootstrap，失败即退出。
  _run_cdk_bootstrap ""
else
  # qualifier：优先读项目 cdk.json 的自定义值，读不到才用 CDK 默认 hnb659fds。
  # （jq 是本脚本的强制依赖，开头已校验。）
  BOOTSTRAP_QUALIFIER=$(jq -r '.context["@aws-cdk/core:bootstrapQualifier"] // "hnb659fds"' \
    "$PROJECT_ROOT/infra/cdk.json" 2>/dev/null || echo "hnb659fds")
  [ -n "$BOOTSTRAP_QUALIFIER" ] && [ "$BOOTSTRAP_QUALIFIER" != "null" ] || BOOTSTRAP_QUALIFIER="hnb659fds"

  CONTAINER_ASSETS_REPO="cdk-${BOOTSTRAP_QUALIFIER}-container-assets-${CDK_ACCOUNT}-${DEPLOY_REGION}"
  FILE_ASSETS_BUCKET="cdk-${BOOTSTRAP_QUALIFIER}-assets-${CDK_ACCOUNT}-${DEPLOY_REGION}"
  BOOTSTRAP_TARGET="aws://$CDK_ACCOUNT/$DEPLOY_REGION"

  # bootstrap 版本参数存在 = 这个账号+区域 bootstrap 过
  BOOTSTRAP_VERSION=$(aws ssm get-parameter \
    --name "/cdk-bootstrap/${BOOTSTRAP_QUALIFIER}/version" \
    --region "$DEPLOY_REGION" \
    --query 'Parameter.Value' --output text 2>/dev/null || echo "")

  if [ -z "$BOOTSTRAP_VERSION" ]; then
    echo "  $(t "未检测到 CDK bootstrap（qualifier=" "CDK bootstrap not found (qualifier=")$BOOTSTRAP_QUALIFIER, region=$DEPLOY_REGION$(t "），首次初始化..." "), initializing for the first time...")"
    _run_cdk_bootstrap "$BOOTSTRAP_TARGET"
  else
    # 校验两个 asset 仓库是否都真实存在（推镜像用 ECR / 传 Lambda 代码用 S3）
    NEED_REPAIR=false
    if ! aws ecr describe-repositories --repository-names "$CONTAINER_ASSETS_REPO" \
           --region "$DEPLOY_REGION" >/dev/null 2>&1; then
      echo "  $(t "⚠ 容器镜像仓库缺失：" "⚠ Container image repository missing: ")$CONTAINER_ASSETS_REPO"
      NEED_REPAIR=true
    fi
    if ! aws s3api head-bucket --bucket "$FILE_ASSETS_BUCKET" >/dev/null 2>&1; then
      echo "  $(t "⚠ 文件资产桶缺失：" "⚠ File assets bucket missing: ")$FILE_ASSETS_BUCKET"
      NEED_REPAIR=true
    fi

    if [ "$NEED_REPAIR" = false ]; then
      echo "  $(t "✓ 检测到健康的 CDK bootstrap（qualifier=" "✓ Healthy CDK bootstrap detected (qualifier=")$BOOTSTRAP_QUALIFIER$(t ", 版本 " ", version ")$BOOTSTRAP_VERSION$(t "），复用现有环境（跳过 bootstrap）" "), reusing it (skipping bootstrap)")"
    else
      echo "    $(t "（通常是这些资源被账外删除，CDKToolkit 栈会因此卡在 rollback，普通 bootstrap 无法自愈）" "(usually these were deleted out-of-band, leaving CDKToolkit stuck in rollback that a plain bootstrap cannot self-heal)")"
      echo "    $(t "→ 先补回缺失资源（补回后 bootstrap 的属性引用才能解析），再重跑 bootstrap 修复..." "→ Recreating the missing resources first (so bootstrap property refs resolve), then re-running bootstrap to repair...")"
      # 补回 ECR（幂等；已存在则忽略）
      aws ecr describe-repositories --repository-names "$CONTAINER_ASSETS_REPO" --region "$DEPLOY_REGION" >/dev/null 2>&1 \
        || aws ecr create-repository --repository-name "$CONTAINER_ASSETS_REPO" --region "$DEPLOY_REGION" >/dev/null 2>&1 || true
      # 补回 S3（区分 us-east-1 与其他 region 的 LocationConstraint）；桶属性由随后的 bootstrap 补齐
      if ! aws s3api head-bucket --bucket "$FILE_ASSETS_BUCKET" >/dev/null 2>&1; then
        if [ "$DEPLOY_REGION" = "us-east-1" ]; then
          aws s3api create-bucket --bucket "$FILE_ASSETS_BUCKET" --region "$DEPLOY_REGION" >/dev/null 2>&1 || true
        else
          aws s3api create-bucket --bucket "$FILE_ASSETS_BUCKET" --region "$DEPLOY_REGION" \
            --create-bucket-configuration LocationConstraint="$DEPLOY_REGION" >/dev/null 2>&1 || true
        fi
      fi
      _run_cdk_bootstrap "$BOOTSTRAP_TARGET"
    fi
  fi
fi

# --- IAM Role 孤儿检测(固定 roleName 的 2 个 Role)---
# 如果 role 已存在但不在当前 Stack 管理中, CDK CREATE 会失败.
# 本次检查 2 个 Role:
#   - IdleDetectionRole(历史遗留, 跨账户数据采集用)
#   - notiops-lambda-execution-role(Lambda 执行角色)
#
# 固定 roleName 的 Role 在 Stack 回滚 / 变更 roleName 升级时容易变成孤儿,
# 下次 cdk deploy 会 CREATE_FAILED: already exists. 

check_orphan_role() {
  local role_name="$1"
  local stack_logical_prefix="$2"

  local role_exists
  role_exists=$(aws iam get-role --role-name "$role_name" --query 'Role.RoleName' --output text 2>/dev/null || echo "None")
  if [ "$role_exists" = "None" ]; then
    return 0
  fi

  local stack_role_id
  stack_role_id=$(aws cloudformation list-stack-resources --stack-name NotiOpsBackendStack --region "$DEPLOY_REGION" \
    --query "StackResourceSummaries[?ResourceType=='AWS::IAM::Role' && starts_with(LogicalResourceId,'${stack_logical_prefix}')].PhysicalResourceId | [0]" \
    --output json 2>/dev/null | python3 -c "import sys,json; v=json.load(sys.stdin) if sys.stdin.readable() else None; print(v if isinstance(v,str) else 'None')" 2>/dev/null || echo "None")

  # Stack 有管理这个 Role 且 PhysicalResourceId 匹配 → 不是孤儿
  if [ -n "$stack_role_id" ] && [ "$stack_role_id" != "None" ] && [ "$stack_role_id" = "$role_name" ]; then
    return 0
  fi

  echo "  $(t "⚠ 检测到孤儿 IAM Role: " "⚠ Orphan IAM Role detected: ")$role_name$(t "(不在 CloudFormation 管理中)" " (not managed by CloudFormation)")"
  echo "     $(t "这通常是 Stack 回滚后或 roleName 变更升级后残留的资源. " "This is usually a leftover from a stack rollback or a roleName change during upgrade.")"
  echo ""
  echo "     $(t "选项: " "Options:")"
  echo "       1) $(t "自动删除并由 CDK 重新创建(推荐)" "Auto-delete and let CDK recreate it (recommended)")"
  echo "       2) $(t "跳过, 手动处理" "Skip and handle manually")"
  echo ""
  read -p "     $(t "请选择 [1/2](默认 1): " "Choose [1/2] (default 1): ")" role_action
  # 使用 case 代替 ${var,,}, 兼容 bash 3.2(macOS 默认 bash)
  case "${role_action:-1}" in
    2)
      echo "     $(t "跳过. 如果 CDK 部署报 'already exists', 请手动删除: " "Skipped. If CDK deploy reports 'already exists', delete it manually:")"
      echo "       aws iam delete-role --role-name $role_name"
      ;;
    *)
      # 先删除 inline policies
      for policy in $(aws iam list-role-policies --role-name "$role_name" --query 'PolicyNames[]' --output text 2>/dev/null); do
        aws iam delete-role-policy --role-name "$role_name" --policy-name "$policy"
      done
      # 再删除 attached managed policies
      for arn in $(aws iam list-attached-role-policies --role-name "$role_name" --query 'AttachedPolicies[].PolicyArn' --output text 2>/dev/null); do
        aws iam detach-role-policy --role-name "$role_name" --policy-arn "$arn"
      done
      # 删除 instance profiles(如有)
      for ip in $(aws iam list-instance-profiles-for-role --role-name "$role_name" --query 'InstanceProfiles[].InstanceProfileName' --output text 2>/dev/null); do
        aws iam remove-role-from-instance-profile --instance-profile-name "$ip" --role-name "$role_name" 2>/dev/null || true
      done
      aws iam delete-role --role-name "$role_name"
      echo "     $(t "✓ 孤儿 Role " "✓ Orphan Role ")$role_name$(t " 已删除, CDK 将重新创建" " deleted, CDK will recreate it")"
      ;;
  esac
}

check_orphan_role "notiops-idle-detection-role" "IdleDetectionRole"
check_orphan_role "notiops-lambda-execution-role" "LambdaExecutionRole"

# ─── 资源巡检的四个部署参数（R11c.3 / R11c.7 / R11b.7 / R11b.10）───
#
# 🔴 这四个不传的后果**全部是静默的** —— 巡检照跑、看板有数据、run 记录
#    success，只是：告警没人收到 / 预算护栏关着 / 推送没有深链。
#    所以这里自动探测 + 显式打印，而不是让它们默默吃兜底值。
echo ""
echo "$(t "─── 资源巡检部署参数 ───" "─── Resource Inspection deployment parameters ───")"
INSPECTION_FLAGS=""

# ① 运维告警收件人。**独立于客户推送通道**（R11c.2：混进去客户会收到
#    我们的内部故障）。不填也会建 topic —— Alarm 必须有 action，否则它只在
#    控制台变红，而「没人看控制台」正是 R11c.3 存在的原因。
#
# 🔴 只从环境变量读的后果（本轮修的既有缺陷）：客户第一次带着 OPS_ALERT_EMAIL 跑通、
#    以后按我们文档教的升级动作（git pull + 重跑 ./setup.sh）再跑一次、这次忘了带 ——
#    CDK 就不再声明那条 email 订阅，CloudFormation 于是把它**删掉**。6 条告警回到
#    「只在控制台变红」，而部署打印的是 ✅ 成功。
#    所以先回读「上一次部署到底传了什么」，环境变量没给就沿用。
OPS_ALERT_EMAIL="${OPS_ALERT_EMAIL:-}"
_ops_live_email=""
_ops_live_state="absent"
read_live_ops_alert_email && _ops_rc=0 || _ops_rc=$?
case "$_ops_rc" in
  0)
    _ops_live_email="$LIVE_READ_VALUE"
    [ -n "$_ops_live_email" ] && _ops_live_state="value"
    ;;
  1) _ops_live_state="absent" ;;   # 主栈还没部署 = 首装，没有历史值
  *) _ops_live_state="unknown" ;;  # ③ 读不到，绝不许当成"没配过"
esac
if [ -z "$OPS_ALERT_EMAIL" ] && [ "$_ops_live_state" = "value" ]; then
  OPS_ALERT_EMAIL="$_ops_live_email"
  echo "  $(t "✓ 沿用现网已配的运维告警邮箱（来源: 现网 NotiOpsBackendStack 模板里那条 email 订阅）: " "✓ Preserved the live ops alert email (source: the email subscription in the deployed NotiOpsBackendStack template): ")${OPS_ALERT_EMAIL}"
elif [ -n "$OPS_ALERT_EMAIL" ] && [ "$_ops_live_state" = "value" ] && [ "$_ops_live_email" != "$OPS_ALERT_EMAIL" ]; then
  # 显式 > 探测。但差异要说出来 —— 悄悄换掉收件人 = 老地址从此收不到告警而没人知道。
  echo "  $(t "ℹ 运维告警邮箱与现网不同，按环境变量走（显式 > 探测）: 现网 " "ℹ The ops alert email differs from the live one; the environment variable wins (explicit > detected): live ")${_ops_live_email} -> ${OPS_ALERT_EMAIL}"
fi
if [ -n "$OPS_ALERT_EMAIL" ]; then
  INSPECTION_FLAGS="$INSPECTION_FLAGS -c opsAlertEmail=$OPS_ALERT_EMAIL"
  echo "  $(t "✓ 运维告警邮箱: " "✓ Ops alert email: ")$OPS_ALERT_EMAIL"
else
  if [ "$_ops_live_state" = "unknown" ]; then
    warn_live_read_failed \
      "运维告警收件邮箱（opsAlertEmail）" "the ops alert email recipient (opsAlertEmail)" \
      "CloudFormation 会删掉那条 email 订阅，6 条巡检告警重新变成只在控制台变红" \
      "CloudFormation deletes that email subscription and the 6 inspection alarms go back to only turning red in the console" \
      "OPS_ALERT_EMAIL=sre@example.com ./setup.sh"
  fi
  echo "  $(t "ℹ 未设 OPS_ALERT_EMAIL —— 6 条巡检告警只会在 CloudWatch 控制台变红。" "ℹ OPS_ALERT_EMAIL not set -- the 6 inspection alarms will only turn red in the console.")"
  echo "    $(t "补法: OPS_ALERT_EMAIL=sre@example.com ./setup.sh（或事后订阅 notiops-inspection-ops-alerts）" "Fix: OPS_ALERT_EMAIL=sre@example.com ./setup.sh (or subscribe to notiops-inspection-ops-alerts later)")"
fi

# ② DevOps Agent 月度额度上限（秒）。🔴 不设的话预算护栏**静默关闭**：
#    `_env(..., "-1")` 恒取兜底 → used_ratio 恒 0 → tier 恒 NORMAL。
#    按容量模型估算，满负荷月消耗
#    远超 Enterprise Support Basic 的额度，护栏关着等于第一个月烧光全年。
#
# 🔴 同一类缺陷：只读环境变量 ⇒ 重跑一次没带 ⇒ 护栏从"开着"变回"关着"，零信号，
#    而症状（额度一个月烧光）要等到月底才看得见。所以回读调度器上真实生效的值。
# ⚠️ 读回 -1 时**不能**当成"配过"沿用：那是 CDK 侧 `?? "-1"` 的兜底值，含义正是
#    "从来没配过"。沿用它会打印一条像配好了的 ✓，而护栏其实还是关着 —— 那比现在
#    这个 bug 更坏（现在至少还打了一行 ⚠ 警告）。
INSPECTION_MONTHLY_LIMIT_SECONDS="${INSPECTION_MONTHLY_LIMIT_SECONDS:-}"
_limit_live=""
_limit_live_state="absent"
read_live_lambda_env "notiops-inspection-scheduler" "MONTHLY_LIMIT_SECONDS" && _limit_rc=0 || _limit_rc=$?
case "$_limit_rc" in
  0)
    _limit_live="$LIVE_READ_VALUE"
    [ "$_limit_live" = "-1" ] && _limit_live=""
    [ -n "$_limit_live" ] && _limit_live_state="value"
    ;;
  1) _limit_live_state="absent" ;;
  *) _limit_live_state="unknown" ;;
esac
if [ -z "$INSPECTION_MONTHLY_LIMIT_SECONDS" ] && [ "$_limit_live_state" = "value" ]; then
  INSPECTION_MONTHLY_LIMIT_SECONDS="$_limit_live"
  echo "  $(t "✓ 沿用现网已配的 DA 月度额度上限（来源: 现网 notiops-inspection-scheduler 的 MONTHLY_LIMIT_SECONDS）: " "✓ Preserved the live DA monthly limit (source: MONTHLY_LIMIT_SECONDS on the live notiops-inspection-scheduler): ")${INSPECTION_MONTHLY_LIMIT_SECONDS}s"
elif [ -n "$INSPECTION_MONTHLY_LIMIT_SECONDS" ] && [ "$_limit_live_state" = "value" ] && [ "$_limit_live" != "$INSPECTION_MONTHLY_LIMIT_SECONDS" ]; then
  echo "  $(t "ℹ DA 月度额度上限与现网不同，按环境变量走（显式 > 探测）: 现网 " "ℹ The DA monthly limit differs from the live one; the environment variable wins (explicit > detected): live ")${_limit_live}s -> ${INSPECTION_MONTHLY_LIMIT_SECONDS}s"
fi
if [ -n "$INSPECTION_MONTHLY_LIMIT_SECONDS" ]; then
  INSPECTION_FLAGS="$INSPECTION_FLAGS -c monthlyLimitSeconds=$INSPECTION_MONTHLY_LIMIT_SECONDS"
  echo "  $(t "✓ DA 月度额度上限: " "✓ DA monthly limit: ")${INSPECTION_MONTHLY_LIMIT_SECONDS}s"
else
  if [ "$_limit_live_state" = "unknown" ]; then
    warn_live_read_failed \
      "DA 月度额度上限（monthlyLimitSeconds，= 预算护栏的开关）" \
      "the DA monthly limit (monthlyLimitSeconds -- i.e. the budget guardrail switch)" \
      "护栏会从「开着」变回「关着」: used_ratio 恒 0 → tier 恒 NORMAL，额度可能一个月烧光" \
      "the guardrail flips from ON back to OFF: used_ratio stays 0 -> tier stays NORMAL, and the quota can burn out in one month" \
      "INSPECTION_MONTHLY_LIMIT_SECONDS=<seconds> ./setup.sh"
  fi
  echo "  $(t "⚠ 未设 INSPECTION_MONTHLY_LIMIT_SECONDS —— 预算护栏关闭（P3 告警会停在 INSUFFICIENT_DATA 提示这一点）。" "⚠ INSPECTION_MONTHLY_LIMIT_SECONDS not set -- the budget guardrail is OFF (the P3 alarm stays INSUFFICIENT_DATA to surface this).")"
fi

# ③ 看板 base URL（推送正文里的「查看详情 / 查看全部」深链，R11b.7）。
#    ⚠️ 它是 **WebChatStack** 的 CloudFront 域名，而那个栈在本次部署里
#    可能还不存在（首次部署）。所以从**已有部署**的 CFN 输出里读 ——
#    首次部署拿不到（推送就没深链），重跑一次即补上。这正是
#    「用 setup.sh 更新现有资源」的场景。
#
# ⚠️ 这里也必须走三态：老写法是 `2>/dev/null || echo ""`，读不到（AccessDenied /
#    凭证过期 / region 写错）会打印「WebChatStack 尚未部署」——对着一个明明在跑的
#    部署说假话，同时静默丢掉 webBaseUrl。首装拿不到深链是**设计如此**，权限抖动
#    丢掉深链不是；两者必须能分开说。
EXISTING_CHAT_URL=""
read_live_stack_output "WebChatStack" "ChatUrl" && _chat_rc=0 || _chat_rc=$?
case "$_chat_rc" in
  0) EXISTING_CHAT_URL="$LIVE_READ_VALUE" ;;
  1) : ;;   # 首次部署，WebChatStack 还不存在
esac
if [ -n "$EXISTING_CHAT_URL" ]; then
  INSPECTION_FLAGS="$INSPECTION_FLAGS -c webBaseUrl=$EXISTING_CHAT_URL"
  echo "  $(t "✓ 推送深链 base URL: " "✓ Push deep-link base URL: ")$EXISTING_CHAT_URL"
elif [ "$_chat_rc" = "2" ]; then
  warn_live_read_failed \
    "推送深链 base URL（webBaseUrl）" "the push deep-link base URL (webBaseUrl)" \
    "推送正文里的「查看详情 / 查看全部」深链会变空 —— 通知照发，只是点不进来" \
    "the \"view details / view all\" deep links in push bodies go empty -- pushes still send, they just cannot be clicked through" \
    "$(t "修好凭证/权限后重跑 ./setup.sh（本项无环境变量，只能靠回读）" "fix credentials/permissions and re-run ./setup.sh (no env var for this one; it is read-back only)")"
else
  echo "  $(t "ℹ WebChatStack 尚未部署 —— 本轮推送正文没有深链，部署完重跑一次即补上。" "ℹ WebChatStack not deployed yet -- push bodies will have no deep links this round; re-run setup.sh once it exists.")"
fi

# ④ 判读正文语言（R11b.10）。默认 zh —— ⚠️ 不复用 DEFAULT_LOCALE，
#    那个在 report_delivery 里兜底 "en"，共用会把巡检报告拖成英文。
#
# 🔴 同上：客户用 `-c inspectionReportLocale=en` 跑成英文以后，重跑一次没带这个环境
#    变量，判读正文就静默变回中文 —— 报告还在、还是 success，只是语言换了，而
#    「谁把我的英文报告改成中文了」这种问题没人查得出来。所以回读 executor 上生效的值。
# ⚠️ 只在读回的值**不等于** CDK 默认（zh）时才沿用：默认就是 zh，读回 zh 分不出
#    「显式配了 zh」和「从来没配、吃的兜底」，而两者行为完全一样。为了那个分不出来的
#    情况打一行"已沿用"，等于对着从没配过这项的客户说了句假话。
INSPECTION_REPORT_LOCALE="${INSPECTION_REPORT_LOCALE:-}"
_locale_live=""
_locale_live_state="absent"
read_live_lambda_env "notiops-inspection-executor" "INSPECTION_REPORT_LOCALE" && _locale_rc=0 || _locale_rc=$?
case "$_locale_rc" in
  0)
    _locale_live="$LIVE_READ_VALUE"
    [ "$_locale_live" = "zh" ] && _locale_live=""
    [ -n "$_locale_live" ] && _locale_live_state="value"
    ;;
  1) _locale_live_state="absent" ;;
  *) _locale_live_state="unknown" ;;
esac
if [ -z "$INSPECTION_REPORT_LOCALE" ] && [ "$_locale_live_state" = "value" ]; then
  INSPECTION_REPORT_LOCALE="$_locale_live"
  echo "  $(t "✓ 沿用现网已配的判读正文语言（来源: 现网 notiops-inspection-executor 的 INSPECTION_REPORT_LOCALE）: " "✓ Preserved the live judgment body locale (source: INSPECTION_REPORT_LOCALE on the live notiops-inspection-executor): ")${INSPECTION_REPORT_LOCALE}"
elif [ -n "$INSPECTION_REPORT_LOCALE" ] && [ "$_locale_live_state" = "value" ] && [ "$_locale_live" != "$INSPECTION_REPORT_LOCALE" ]; then
  echo "  $(t "ℹ 判读正文语言与现网不同，按环境变量走（显式 > 探测）: 现网 " "ℹ The judgment body locale differs from the live one; the environment variable wins (explicit > detected): live ")${_locale_live} -> ${INSPECTION_REPORT_LOCALE}"
fi
if [ -n "$INSPECTION_REPORT_LOCALE" ]; then
  INSPECTION_FLAGS="$INSPECTION_FLAGS -c inspectionReportLocale=$INSPECTION_REPORT_LOCALE"
  echo "  $(t "✓ 判读正文语言: " "✓ Judgment body locale: ")$INSPECTION_REPORT_LOCALE"
elif [ "$_locale_live_state" = "unknown" ]; then
  warn_live_read_failed \
    "判读正文语言（inspectionReportLocale）" "the judgment body locale (inspectionReportLocale)" \
    "语言会静默退回默认的 zh —— 之前配成 en 的客户，报告正文这次开始变中文" \
    "the locale silently falls back to the zh default -- a customer who had set en starts getting Chinese report bodies" \
    "INSPECTION_REPORT_LOCALE=en ./setup.sh"
fi

# 3. CDK 部署
echo ""
cd "$PROJECT_ROOT/infra"

# 部署前 IAM 权限一致性检查
echo "  $(t "🔍 运行 IAM 权限一致性检查..." "🔍 Running IAM permission consistency check...")"
SYNTH_OK=true
# --output to a dir OUTSIDE the repo root: Lambda fromAsset("../") packages the
# repo root, so the CDK output dir must NOT live inside it (infra/cdk.out would
# self-reference recursively → ENAMETOOLONG). $CDK_OUT_DIR is under the system
# temp dir, fully outside ../.
# ⚠️ 目录名带上 repo 名。三个 clone（devops-assistant / NotiOps /
# sample-notiops）的 setup.sh 此前都写死 "notiops-cdk-out" —— 同一台机器上
# 并发部署两个 repo 会互相踩：一边正在被 asset 拷贝读，另一边的
# `rm -rf` 把它删了，表现是 ENOENT 或半个 asset 被打包上传。
CDK_OUT_DIR="${TMPDIR:-/tmp}/notiops-cdk-out-$(basename "$PROJECT_ROOT")"
rm -rf "$CDK_OUT_DIR"; mkdir -p "$CDK_OUT_DIR"


# ── 跑完就把 assembly 删掉（否则它一直占着盘，直到下次部署的 rm -rf）──
#
# 体积来源：`fromAsset("../")` 把 repo root 拷进每个 asset 目录，一次 synth
# 有 20~60 个 asset。`infra/bin/app.ts` 里那条「594s → 12s」的注释是同一个
# 根因的另一面 —— 那次治的是 hash 计算耗时，这里治的是留下来的拷贝。
#
# ⚠️ 只在**部署成功**时删。被 Ctrl-C 打断或部署失败时栈可能是半部署状态，
#    assembly 留着才能对照模板排查。
CDK_DEPLOY_DONE=0
_cdk_out_cleanup() {
  local rc=$?                     # 必须是第一句：下面任何命令都会覆盖 $?
  trap - EXIT INT TERM            # 自己别再触发自己
  if [ "$CDK_DEPLOY_DONE" = "1" ] && [ -d "$CDK_OUT_DIR" ]; then
    # ⚠️ 用 df 差值报体积，**不要** du -sh：这个目录有百万级文件，
    #    du 要跑好几分钟，会把部署的收尾卡住；df 是瞬时的。
    local before_k after_k freed_mb
    before_k=$(df -Pk "$CDK_OUT_DIR" 2>/dev/null | awk 'NR==2{print $4}')
    rm -rf "$CDK_OUT_DIR"
    after_k=$(df -Pk "$(dirname "$CDK_OUT_DIR")" 2>/dev/null | awk 'NR==2{print $4}')
    if [ -n "$before_k" ] && [ -n "$after_k" ] && [ "$after_k" -gt "$before_k" ]; then
      freed_mb=$(( (after_k - before_k) / 1024 ))
      echo "  $(t "已清理 CDK 构建产物，释放 ${freed_mb} MB" \
                  "Cleaned CDK assembly, freed ${freed_mb} MB")"
    else
      echo "  $(t "已清理 CDK 构建产物" "Cleaned CDK assembly")"
    fi
  elif [ -d "$CDK_OUT_DIR" ]; then
    echo "  $(t "保留 CDK 构建产物用于排查：" "Kept CDK assembly for debugging: ")$CDK_OUT_DIR"
  fi
  exit "$rc"                      # 原样传出，不改 set -e 的 fail-fast 语义
}
# ─── Web 登录两步验证（验证器 App，TOTP）三档：MFA_MODE=OFF | OPTIONAL | REQUIRED ───
#   OFF      只用密码（v1.0.33 及更早的样子）
#   OPTIONAL 默认。每个人可以在左下角菜单里自己开；「管理」页要求先开
#   REQUIRED 所有人下次登录时必须绑定
# 取值优先级：环境变量 MFA_MODE > 现网 NotiOpsBackendStack 的 WebMfaMode 输出（上次部署选的）> OPTIONAL。
# ⚠️ 不从用户池本身读「现网是哪一档」：v1.0.33 及更早建的用户池都是「关闭」，从它读会让所有升级上来的
#    部署永远停在 OFF、拿不到新默认值；WebMfaMode 输出只有选过的部署才有。
# 只有后端栈（用户池所在）吃这个值；BFF 从用户池现读，不需要它。
MFA_MODE="${MFA_MODE:-}"
if [ -z "$MFA_MODE" ]; then
  _live_mfa="$(aws cloudformation describe-stacks --stack-name NotiOpsBackendStack --region "$DEPLOY_REGION" \
    --query "Stacks[0].Outputs[?OutputKey=='WebMfaMode'].OutputValue | [0]" --output text 2>/dev/null || true)"
  case "$_live_mfa" in
    OFF|OPTIONAL|REQUIRED) MFA_MODE="$_live_mfa" ;;
    *) MFA_MODE="OPTIONAL" ;;
  esac
fi
MFA_MODE="$(printf '%s' "$MFA_MODE" | tr '[:lower:]' '[:upper:]')"
case "$MFA_MODE" in
  OFF|OPTIONAL|REQUIRED) ;;
  *)
    echo "  $(t "❌ MFA_MODE 只能是 OFF / OPTIONAL / REQUIRED，收到: " "❌ MFA_MODE must be OFF / OPTIONAL / REQUIRED, got: ")$MFA_MODE"
    exit 1 ;;
esac
MFA_FLAG="-c mfaMode=$MFA_MODE"
echo "  $(t "Web 登录两步验证: " "Web sign-in two-step verification: ")$MFA_MODE  $(t "（改用 MFA_MODE=OFF|OPTIONAL|REQUIRED ./setup.sh）" "(change with MFA_MODE=OFF|OPTIONAL|REQUIRED ./setup.sh)")"

# ─── 管理员 admin 的邮箱（2026-10-30 起，待办 #45）───
# 忘记密码时，登录页把验证码发到**已验证**邮箱；没有邮箱的 admin 只能用部署指南里的 CLI 命令重置。
# 所以新部署一定要给 admin 一个邮箱（「管理 → 用户」新建用户也是邮箱必填）：
#   · 环境变量 ADMIN_EMAIL 优先（非交互运行就用它）；
#   · 第一次部署（还没有 NotiOpsBackendStack）而且是在终端里跑：在这里问，直到给出像邮箱的地址；
#   · 升级（栈已存在）不问。已有的 admin 没有邮箱时，给了 ADMIN_EMAIL 就替它补上（不动密码），没给就在最后提示。
# 只在部署前问一次 —— 建 admin 是在 CDK 部署完之后，那时再问，人可能早走开了。
ADMIN_EMAIL="$(printf '%s' "${ADMIN_EMAIL:-}" | tr -d '[:space:]')"
_email_ok() { printf '%s' "$1" | grep -Eq '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'; }
if [ -n "$ADMIN_EMAIL" ] && ! _email_ok "$ADMIN_EMAIL"; then
  echo "  $(t "❌ ADMIN_EMAIL 不像一个邮箱地址: " "❌ ADMIN_EMAIL does not look like an email address: ")$ADMIN_EMAIL"
  exit 1
fi
if [ -z "$ADMIN_EMAIL" ]; then
  _backend_exists="$(aws cloudformation describe-stacks --stack-name NotiOpsBackendStack --region "$DEPLOY_REGION" \
    --query "Stacks[0].StackName" --output text 2>/dev/null || true)"
  if [ -z "$_backend_exists" ] || [ "$_backend_exists" = "None" ]; then
    if [ -t 0 ]; then
      echo ""
      echo "  $(t "管理员 admin 需要一个邮箱：忘记密码时，登录页把验证码发到这里。" "The admin user needs an email address: if the password is forgotten, the sign-in page sends a code there.")"
      while :; do
        read -p "  $(t "管理员 admin 的邮箱: " "Email for the admin user: ")" ADMIN_EMAIL || true
        ADMIN_EMAIL="$(printf '%s' "$ADMIN_EMAIL" | tr -d '[:space:]')"
        _email_ok "$ADMIN_EMAIL" && break
        echo "  $(t "  这不像一个邮箱地址，请重新输入。" "  That does not look like an email address, please try again.")"
      done
    else
      echo "  $(t "⚠ 没有给 ADMIN_EMAIL（非交互运行不提问）：admin 将没有邮箱，忘记密码只能用 CLI 重置。建议 ADMIN_EMAIL=you@example.com ./setup.sh" "⚠ ADMIN_EMAIL not set (no prompt in non-interactive runs): the admin user will have no email and a forgotten password can only be reset with the CLI. Prefer ADMIN_EMAIL=you@example.com ./setup.sh")"
    fi
  fi
fi
[ -n "$ADMIN_EMAIL" ] && echo "  $(t "管理员邮箱: " "Admin email: ")$ADMIN_EMAIL"

trap _cdk_out_cleanup EXIT INT TERM
npx cdk synth --quiet --all --output "$CDK_OUT_DIR" $SKIP_PHD_FLAG $PHD_ACCOUNTS_FLAG $DEVOPS_AGENT_ACCOUNTS_FLAG $PLATFORM_FLAG $AGENT_ARN_FLAG $ORG_FLAG $INSPECTION_FLAGS $COST_AGENT_FLAG $MFA_FLAG 2>cdk-synth-stderr.log || SYNTH_OK=false

if [ "$SYNTH_OK" = false ]; then
  echo ""
  echo "  $(t "❌ cdk synth 失败, 不能继续部署. 错误信息: " "❌ cdk synth failed, cannot continue. Error output:")"
  cat cdk-synth-stderr.log 2>/dev/null
  echo ""
  echo "  $(t "请修复 CDK 代码后重跑 setup.sh" "Fix the CDK code and re-run setup.sh")"
  rm -f cdk-synth-stderr.log
  exit 1
fi

# 检查 3（AgentCore Runtime 执行角色的关键权限）不能拿 Backend 模板跑 —— 那个角色在
# `agentcore deploy` 合成的 AgentCore-NotiOpsWebChat-default 栈里。以前一律拿 Backend 模板跑
# 全部 4 项，检查 3 永远只报一条「未找到 Runtime Role」的 warning，从没真正执行过。
# 现在拆成两次：Backend 模板跑 1/2/4；上面 deploy_agent.sh 刚合成的 AgentCore 模板跑 3
# （跳过 Runtime 部署、模板不存在时就不跑，并说明一声）。
AGENTCORE_TEMPLATE="$PROJECT_ROOT/agent-build/NotiOpsWebChat/agentcore/cdk/cdk.out/AgentCore-NotiOpsWebChat-default.template.json"
IAM_CHECK_OK=true
IAM_CHECK_TEMPLATE="$CDK_OUT_DIR/NotiOpsBackendStack.template.json" \
  python3 scripts/check-iam-consistency.py --check 1 --check 2 --check 4 || IAM_CHECK_OK=false
if [ -f "$AGENTCORE_TEMPLATE" ]; then
  IAM_CHECK_TEMPLATE="$AGENTCORE_TEMPLATE" \
    python3 scripts/check-iam-consistency.py --check 3 || IAM_CHECK_OK=false
else
  echo "  $(t "ℹ 未找到 AgentCore 栈模板，跳过 Runtime 角色权限检查：" "ℹ AgentCore stack template not found, skipping the runtime role check: ")$AGENTCORE_TEMPLATE"
fi
if [ "$IAM_CHECK_OK" = true ]; then
  echo "  $(t "✓ 权限检查通过" "✓ Permission check passed")"
else
  echo ""
  echo "  $(t "⚠️  IAM 一致性检查发现问题(见上方详情). " "⚠️  IAM consistency check found issues (see details above).")"
  echo "  $(t "这可能是\"脚本自身的 false positive\"或\"代码里的真 bug\". " "This may be a false positive in the checker, or a real bug in the code.")"
  echo "  $(t "是否继续部署？[y/N]" "Continue deployment? [y/N]")"
  read -r CONTINUE
  if [ "$CONTINUE" != "y" ] && [ "$CONTINUE" != "Y" ]; then
    echo "  $(t "部署已取消" "Deployment cancelled")"
    rm -f cdk-synth-stderr.log
    exit 1
  fi
fi

rm -f cdk-synth-stderr.log

# ── 升级预检：退役的 CFN Export 必须「消费者优先」 ─────────────────────────
#
# 🔴 这一段治的是一个**不可自愈**的升级失败，只在升级已装环境时出现：
#
#    CDK 的跨栈引用会在**生产者**（NotiOpsBackendStack）上自动生成一条 CFN
#    Export，消费者栈（WebChatStack / ImStack）里是 `Fn::ImportValue`。某一版
#    退役了这个引用 → HEAD 的主栈不再 export 它。而 `cdk deploy --all` 按
#    `addStackDependency`（`infra/bin/app.ts`）**先更主栈** —— 那一刻客户机器上
#    已装的**老**消费者栈还持有那个 import，CloudFormation 硬拒：
#
#        Export <name> cannot be deleted as it is in use by WebChatStack
#
#    结果：主栈 `UPDATE_ROLLBACK_COMPLETE`、后续栈全 SKIPPED、`set -e` 就地
#    中止。**而且平淡重跑永远撞同一堵墙** —— CDK CLI 把
#    `UPDATE_ROLLBACK_COMPLETE` 归为 `isRollbackSuccess`，不会 delete-and-recreate，
#    所以客户手上那套环境从此升不动，除非有人手工先部消费者栈。
#
# 解法就是把顺序倒过来：先单独部消费者栈（它的新模板已经没有那条 import），
# 引用一放开，主栈就能删掉 export。判据（要不要倒 / 倒哪些栈）在
# `scripts/export_retire_plan.py`，零 AWS 调用、可单测（见 §3.73）。
#
# ⚠️ **首装与绝大多数升级走 SKIP 分支，行为逐字节不变** —— 这里只加一次
#    read-only 的 `describe-stacks`。
MAIN_DESC=$(aws cloudformation describe-stacks --stack-name NotiOpsBackendStack \
  --region "$DEPLOY_REGION" --output json 2>/dev/null || echo '{"Stacks":[]}')
RETIRE_ERR="$CDK_OUT_DIR/export-retire-plan.err"
if ! RETIRE_PLAN=$(printf '%s' "$MAIN_DESC" \
      | python3 "$PROJECT_ROOT/scripts/export_retire_plan.py" \
          --outdir "$CDK_OUT_DIR" 2>"$RETIRE_ERR"); then
  # fail closed：判据自己坏了就**不许**继续部署 —— 猜"大概没事"正是上面那个
  # 死锁的来路。
  echo ""
  echo "  $(t "❌ 升级预检（CFN Export 退役检查）失败，已停在部署之前：" \
              "❌ Upgrade preflight (CFN export retirement check) failed, stopped before deploying:")"
  cat "$RETIRE_ERR" 2>/dev/null
  echo "  $(t "这是有意的保护 —— 请修好上面的问题后重跑 setup.sh。" \
              "This guard is intentional -- fix the above and re-run setup.sh.")"
  exit 1
fi

case "${RETIRE_PLAN%% *}" in
  SKIP)
    : # 常规路径，无事可做。原因（首装 / 本次不删 export）不值得刷屏。
    ;;
  WAIT)
    echo ""
    echo "  $(t "⏳ 主栈正在变更中（" "⏳ The main stack is mid-change (")${RETIRE_PLAN#WAIT }$(t "），现在部署一定失败。" "), deploying now would fail.")"
    echo "  $(t "请等 CloudFormation 收敛（控制台看 NotiOpsBackendStack 的事件）后重跑 setup.sh。" \
                "Wait for CloudFormation to settle (watch NotiOpsBackendStack events in the console), then re-run setup.sh.")"
    exit 1
    ;;
  REORDER)
    echo "  $(t "🔁 检测到有 CFN Export 要退役 —— 先单独部署消费者栈以放开引用：" \
                "🔁 A CFN export is being retired -- deploying consumer stacks first to release the reference:")${RETIRE_PLAN#REORDER }"
    for _retire_stack in ${RETIRE_PLAN#REORDER }; do
      echo "  $(t "  → 先部署 " "  -> deploying first: ")$_retire_stack"
      # 🔴 **绝不许在这里传 `--outputs-file`**：它是全量覆写，会把
      #    cdk-outputs.json 写成只含这一个栈的输出，后面读 ChatUrl / 各 ARN 的
      #    步骤就会静默拿到空值。输出文件只由下面那条 `--all` 负责。
      # ⚠️ `--exclusively` 是关键：不加它 CDK 会先去部依赖（也就是主栈），
      #    正好把要避开的顺序又走一遍。
      # ⚠️ `-c` 必须与下面 `--all` 那行**同一套**，否则两次 synth 出的模板不同。
      npx cdk deploy "$_retire_stack" --exclusively --require-approval never \
        --output "$CDK_OUT_DIR" \
        $SKIP_PHD_FLAG $PHD_ACCOUNTS_FLAG $DEVOPS_AGENT_ACCOUNTS_FLAG \
        $PLATFORM_FLAG $AGENT_ARN_FLAG $ORG_FLAG $INSPECTION_FLAGS $COST_AGENT_FLAG $MFA_FLAG
    done
    ;;
  FALLTHROUGH)
    # 同一版里既退役 export 又新增 export，且消费者要用新增的那条 —— 消费者优先
    # 在这种版本上**无解**（先部消费者会 `No export named … found`，同一个死锁
    # 换个方向复活）。照常规顺序部，但把话说清楚。真正拦这种组合的是 CI 上的
    # `scripts/check_cfn_exports.py` + `infra/exports.golden.json`。
    echo ""
    echo "  $(t "⚠️  升级预检：本版同时退役与新增 CFN Export，无法用「消费者优先」规避。" \
                "⚠️  Upgrade preflight: this version both retires and adds CFN exports; consumer-first cannot help.")"
    echo "  ${RETIRE_PLAN#FALLTHROUGH }"
    echo "  $(t "将按常规顺序部署。若主栈报 \"Export … cannot be deleted as it is in use\"，" \
                "Deploying in the normal order. If the main stack reports \"Export ... cannot be deleted as it is in use\",")"
    echo "  $(t "需要把这次发布拆成两步（先只加、后再删），见 docs/DEPLOYMENT.md「升级路径」。" \
                "split this release in two (add first, remove later) -- see docs/DEPLOYMENT.md \"Upgrade path\".")"
    ;;
  *)
    echo ""
    echo "  $(t "❌ 升级预检返回了无法识别的结论，已停在部署之前：" \
                "❌ Upgrade preflight returned an unrecognized verdict, stopped before deploying:")$RETIRE_PLAN"
    exit 1
    ;;
esac

echo "  $(t "执行完整部署..." "Running full deployment...")"
# Same --output outside repo root as synth above (avoids fromAsset recursion).
# $AGENT_ARN_FLAG（若 agent 部署成功）= "-c agentRuntimeArn=<ARN>"，让 WebChatStack 的 BFF
# 调真 agent；为空则 BFF 回退 echo。
# $COST_AGENT_FLAG（可选）= "-c costAgentMcpUrl=<url> -c costAgentFunctionArn=<arn>"：BFF 的
# 环境变量 + lambda:InvokeFunctionUrl + 缓存前缀授权 + 每日预热规则都由它决定（web-chat-core.ts）。
npx cdk deploy --all --require-approval never --output "$CDK_OUT_DIR" --outputs-file cdk-outputs.json $SKIP_PHD_FLAG $PHD_ACCOUNTS_FLAG $DEVOPS_AGENT_ACCOUNTS_FLAG $PLATFORM_FLAG $AGENT_ARN_FLAG $ORG_FLAG $INSPECTION_FLAGS $COST_AGENT_FLAG $MFA_FLAG
# 部署成功 → 收尾时可以删 assembly（见上面的 _cdk_out_cleanup）。
# 放在 deploy 之后：set -e 保证 deploy 非零就到不了这里。
CDK_DEPLOY_DONE=1
echo "  $(t "✓ CDK 部署完成" "✓ CDK deployment complete")"

# ── 部署后:把巡检判读 skill 同步到 Agent Space ────────────────────────────
#
# 🔴 **这一步此前不存在**,后果是静默的:改了仓库里的 GUARDRAILS 不等于改了
#    DA 手里那份。2026-08-24 实测巡检 space 里的判读 skill 是 8/22 的版本,
#    而 8/23 新加的三段(PI 方法论 / 内存双条件 / burstable)一直没生效 ——
#    DA 照样返回判读,只是用的是旧方法论,没有任何信号。
#
#    没有自动同步的原因:UI 的 Skills 页管的是 S3 里那 12 个预置
#    skill(有「发布到 DevOps Agent」按钮),而巡检这两份在仓库
#    inspection/skills/ 里,既没有 UI 入口,setup.sh 与 CDK 里也没有上传步骤。
#    scripts/sync_inspection_skills.py 只保证**仓库里**两份 SKILL.md 与共享段
#    逐字一致,管不到「有没有传上去」—— 所以那套 CI 检查一直是绿的。
#
# ⚠️ **best-effort,不阻断部署。** 传不上去的表现是判读不受约束(退化,不是
#    崩溃),而部署失败会让整套系统都用不上。失败时打一行醒目的提示 +
#    给出手动重跑的命令。
# ⚠️ 幂等:内容没变时 client_token 不变,服务端不产生新版本,asset_id 也稳定。
# 🔴 **`InspectionAgentSpaceId`，不是 `AgentSpaceId`。** 这套部署有两个
#    Agent Space（刻意拆开,见 notiops-backend-stack.ts 的 InspectionAgentSpace
#    那段）:AgentSpaceId 是排障/web chat 用的,InspectionAgentSpaceId 才是巡检。
#    skill 是 per agent space 的,而 executor 派发用 INSPECT_AGENT_SPACE_ID
#    (= 巡检那个)。传错 space 会两头都错:巡检侧仍加载不到 GUARDRAILS,
#    排障侧被判读 skill 污染。2026-08-24 第一版这里写的就是 AgentSpaceId。
DA_SPACE_FOR_SKILLS=$(jq -r '.NotiOpsBackendStack.InspectionAgentSpaceId // empty' \
  cdk-outputs.json 2>/dev/null || echo "")
if [ -n "$DA_SPACE_FOR_SKILLS" ]; then
  echo ""
  echo "$(t "[3.5/4] 同步巡检判读 skill 到 Agent Space..." "[3.5/4] Syncing inspection judgement skills to the Agent Space...")"
  # .venv 优先(项目自己的 boto3);没有就用系统 python3。
  SKILL_PY="$PROJECT_ROOT/.venv/bin/python"
  [ -x "$SKILL_PY" ] || SKILL_PY="python3"
  # 🔴 `--all-accounts`：传给**每个**已启用账号自己的巡检 space（per-account
  #    agent space 之后必须这样）。不加这个参数只会传部署账号那一个 ——
  #    成员账号的 space 里没有判读 skill → DA 用通用提示词自由发挥 →
  #    切不出 `## <finding_id>` → 全部 da_parse_status: parse_failed。
  #    判读的钱花了、结果全是废的。
  #
  # ⚠️ 仍然传 `--space`：它作为**部署账号那一个**的 env 兜底
  #    （多账号模式下部署账号自己也在列表里，走的是 env/CFN 那条路）。
  #
  # ⚠️ 部分失败**不阻断部署**（下面的 else 分支）—— 部署不该因为一个成员账号的
  #    assume 失败而停。但脚本会逐账号列出来并非零退出，那是运维唯一的信号。
  if AWS_REGION="$DEPLOY_REGION" PYTHONPATH="$PROJECT_ROOT" \
     "$SKILL_PY" "$PROJECT_ROOT/scripts/upload_inspection_skills.py" \
       --all-accounts --space "$DA_SPACE_FOR_SKILLS" --region "$DEPLOY_REGION"; then
    # 🔴 上传成功 ≠ DA 手里那份是仓库当前版本。三种情况都会让判读依据是旧的
    #    而**判读结果看起来完全正常**（它照样输出结论，只是基于旧阈值）:
    #      · 传进了错的 space(2026-08-24 真的发生过)
    #      · 仓库里两份 SKILL.md 的共享段没同步
    #      · 有人在控制台手改过
    #    所以传完立刻把内容拉回来逐字比一次。
    if AWS_REGION="$DEPLOY_REGION" PYTHONPATH="$PROJECT_ROOT" \
       "$SKILL_PY" "$PROJECT_ROOT/scripts/upload_inspection_skills.py" \
         --all-accounts --verify --space "$DA_SPACE_FOR_SKILLS" --region "$DEPLOY_REGION"; then
      :
    else
      echo "  $(t "⚠ 校验发现 space 里的 skill 与仓库不一致 —— DA 的判读依据不是当前规则(不阻断部署)。" "⚠ Verification found the space's skills differ from the repo — DA judgements are not using current rules (non-blocking).")"
    fi
  else
    # 🔴 这行文案必须点明「静默 / SILENT」这三个字。
    #    原文只写了 parse_failed + 不阻断,而那读起来像「会有个失败状态等着我」——
    #    实际不会:lambda_inspection_executor/handler.py:2109-2130 记着实测结论,
    #    space 里没判读 skill 时 DA **不报错**,它用通用提示词自由发挥 → 切不出
    #    `## <finding_id>` → 每条 finding 的 da_parse_status 都是 parse_failed,
    #    而**巡检照跑、报告照出、run 仍是 success、判读额度照花**。也就是说除了
    #    此刻这一行,后面再没有任何一处会提醒运维。所以「静默」本身是这行要传达
    #    的第一信息,而不是脚注 —— 中英两侧都要说,只写一侧的那半个客户看不到。
    echo "  $(t "⚠ 有账号的判读 skill 没传上去 —— 这是静默降级:巡检照跑、报告照出、run 仍是 success,只有那些账号的每条 finding 都会 parse_failed(判读额度照花,不阻断部署)。此刻这一行是唯一的信号。" "⚠ Some accounts did not get the judgement skills — this degrades SILENTLY: inspections still run, reports are still generated and the run still reports success; only those accounts' findings all come back parse_failed (judgement quota still spent, non-blocking). This line is the only signal you will get.")"
    echo "    $(t "上面那份逐账号清单指出了是哪些账号；常见原因是该账号还没回填巡检 space(管理页显示「待更新栈」)。" "The per-account list above shows which ones; the usual cause is a missing inspection space id (the admin page shows \"Stack update needed\").")"
    echo "    $(t "手动重跑: " "Retry manually: ")AWS_REGION=$DEPLOY_REGION PYTHONPATH=\$PWD .venv/bin/python scripts/upload_inspection_skills.py --all-accounts"
  fi
else
  echo "  $(t "ℹ 拿不到 AgentSpaceId,跳过判读 skill 同步(可事后跑 scripts/upload_inspection_skills.py)。" "ℹ No AgentSpaceId available; skipping judgement-skill sync (run scripts/upload_inspection_skills.py later).")"
fi

# ── 部署后回填:补齐【只有 NotiOpsBackendStack 部署完才拿得到】的两个 runtime env ──
# deploy_agent.sh 跑在本脚本早处(agent 必须先建,WebChatStack 才能注入其 ARN),那时
# NotiOpsBackendStack 尚未部署 → AgentSpaceId / ReportsCdnDomain 只能取到空串,退化成
# 运行时 ListAgentSpaces 自动发现 + reports 12h presigned。此刻两个栈都已就绪,读真值,
# merge-patch 回填到 runtime(只覆盖这两个 key,不动 deploy_agent.sh 已设的 gateway/桶)。
# 幂等、不阻断:失败仅告警,运行时兜底逻辑仍在。
if [ -n "$AGENT_RUNTIME_ARN" ]; then
  # STACK_NAME 变量在下面 [4/4] 段才赋值,这里用字面栈名(cdk-outputs.json 的顶层 key)。
  DA_SPACE_ID=$(jq -r '.NotiOpsBackendStack.AgentSpaceId // empty' cdk-outputs.json 2>/dev/null || echo "")
  RPT_CDN=$(jq -r '.NotiOpsBackendStack.ReportsCdnDomain // empty' cdk-outputs.json 2>/dev/null || echo "")
  # 自建成本 MCP 的 Function URL 同理：它是 WebChatStack 的产物，而 agent 在本脚本更早处
  # 就部完了（agent 必须先有，WebChatStack 才能注入它的 ARN）。所以 URL 只能事后回填。
  # ⚠️ 函数 **ARN** 不用回填 —— 自建态函数名钉死为 `notiops-cost-mcp`，ARN 部署前就能算，
  # 上面已经通过 COST_AGENT_FN_ARN 交给 deploy_agent.sh 做 IAM 授权了。
  # 没有 URL 的那一段时间里 agent 侧是**干净地缺席**（core/cost_agent_mcp.py 见 URL 为空
  # 就不挂任何工具），不是半配置状态。
  COST_MCP_URL_OUT=$(jq -r '.WebChatStack.CostMcpUrl // empty' cdk-outputs.json 2>/dev/null || echo "")
  if [ -n "$DA_SPACE_ID" ] || [ -n "$RPT_CDN" ] || [ -n "$COST_MCP_URL_OUT" ]; then
    echo "  $(t "回填部署后才可得的 runtime env(Agent Space / 报告 CDN / 成本 MCP URL)…" "Backfilling post-deploy runtime env (Agent Space / reports CDN / cost MCP URL)…")"
    _bf_args=("DEVOPS_AGENT_SPACE_ID=$DA_SPACE_ID" "REPORTS_CDN_DOMAIN=$RPT_CDN")
    # MERGE-PATCH 语义：只传我们确实拿到了的 key。URL 为空时**不传**这一项 ——
    # 传空串会把上一次装好的值显式清掉（见 backfill_runtime_env.sh 文件头「空值合法」）。
    [ -n "$COST_MCP_URL_OUT" ] && _bf_args+=("COST_AGENT_MCP_URL=${COST_MCP_URL_OUT%/}")
    # REUSE_AGENT_RUNTIME=true 时 deploy_agent.sh 没跑，跨账号闸门没人按本次的部署模式重写。
    # 在这里补写一次（规则同 deploy_agent.sh §5：多账号 → "1"，否则 → 空串），
    # 免得从多账号改回单账号时闸门一直开着。
    if [ "$AGENT_STATUS" = "reused" ]; then
      _bf_args+=("NOTIOPS_ALLOW_CROSS_ACCOUNT=$([ "$ORG_MODE" = true ] && echo 1 || echo "")")
    fi
    REGION="$DEPLOY_REGION" RT_ARN="$AGENT_RUNTIME_ARN" SET_IDLE="" UI_LANG="$UI_LANG" \
      bash "$PROJECT_ROOT/scripts/backfill_runtime_env.sh" "${_bf_args[@]}" \
      || echo "  $(t "⚠ 部署后 env 回填未完成(不阻断);运行时兜底仍生效,可稍后重跑 setup.sh。" "⚠ Post-deploy env backfill did not complete (non-blocking); runtime fallbacks still apply, you can re-run setup.sh later.")"
    if [ -n "$COST_MCP_URL_OUT" ]; then
      echo "  $(t "✓ agent 已拿到自建成本 MCP 的地址 —— 聊天里的成本问题可以走客户自己的 CUR 了" "✓ The agent now has the self-hosted cost MCP endpoint -- cost questions in chat can use the customer's own CUR")"
    fi
  fi
fi

# ── 巡检判读 skill 的上传在上面【已经做过了】──
#
# 🔴 这里原本有**第二个**上传块，而它从来没成功过：传的参数是
#    `--space-id` / `--account-id`，而 `upload_inspection_skills.py` 的 argparse
#    只认 `--space` / `--region` / `--dry-run` / `--verify`。
#
#    ```
#    $ python3 scripts/upload_inspection_skills.py --space-id abc --account-id 1234...
#    error: unrecognized arguments: --space-id abc --account-id 123456789012
#    exit 2
#    ```
#
#    exit 2 → 走 else 分支 → 打一行 ⚠ 警告（不阻断），而那行警告给出的
#    「请手动重跑」命令**用的还是同一套错参数**。所以它是一个必然失败、
#    且失败提示会把人引到同一个错误上的块。
#
# ⚠️ 而且它取的 space 与上面那块**完全一样**（都是
#    `.NotiOpsBackendStack.InspectionAgentSpaceId`）—— 也就是说即使参数改对，
#    它也只是把同一份 skill 往同一个 space 传第二遍。上面那块参数正确、
#    还带 `--verify` 回读校验，所以这里直接删掉，不是修参数。
#
#    （2026-08-29 三方交叉 review 发现。实跑复现过。）

# ── 部署后:给存量 finding 补 GSI1 索引键(跨账号统一视图) ──
# 2026-08-27 起巡检看板是【跨全部可见账号的统一视图】,数据层走 notiops-inspection
# 表新加的 GSI1。而 DynamoDB 的 GSI 只收带索引键的行:加索引那一刻起新写入的进索引,
# 【存量行不会】—— 它们在主表里好好的,只是统一视图查不到。
#
# 🔴 不做这一步的后果是【静默的】:查询成功、返回 200、只是少了行。客户看到的是
#    「升级之后昨天那些风险不见了」,而 CloudWatch 里什么都没有。所以放进部署流程,
#    不指望人记住。
#
# 幂等:条件写 attribute_not_exists(GSI1PK),已经有的不动 —— 重复部署是空跑。
# 只 SET 两个索引属性,不碰任何业务字段。
# 不阻断:失败只影响统一视图的存量部分,新 finding 照常进索引。
# 🔴 收尾这几步要本机 boto3，必须用 .venv 的解释器。上面打层之后已经 `deactivate`，此后裸
#    `python3` 是系统 / Homebrew 那个 —— 多半没装 boto3（2026-10-13 实测：Homebrew 3.14，回填与
#    模型目录 seed 两步都 `ModuleNotFoundError: boto3`，每次部署都静默跳过；目录 seed 跳过意味着
#    generation==0 的栈永远收不到出厂目录的补齐）。判读 skill 同步那一步早就这么做了，这里对齐。
POSTDEPLOY_PY="$PROJECT_ROOT/.venv/bin/python"
[ -x "$POSTDEPLOY_PY" ] || POSTDEPLOY_PY="python3"
echo "  $(t "回填存量 finding 的跨账号索引键…" "Backfilling cross-account index keys on existing findings…")"
if AWS_REGION="$DEPLOY_REGION" "$POSTDEPLOY_PY" "$PROJECT_ROOT/scripts/backfill_finding_gsi.py" --apply; then
  :
else
  echo "  $(t "⚠ 索引键回填未完成(不阻断)。后果:巡检页看不到【升级前】的 finding(新的不受影响)。手动重跑:" "⚠ Index-key backfill did not complete (non-blocking). Impact: findings created BEFORE this upgrade will not show on the inspection page (new ones are fine). Re-run manually:")"
  echo "      AWS_REGION=$DEPLOY_REGION .venv/bin/python scripts/backfill_finding_gsi.py --apply"
fi

# 4. 部署摘要
echo ""
echo "$(t "[4/4] 提取部署信息..." "[4/4] Extracting deployment info...")"

cd "$PROJECT_ROOT/infra"
# Several stacks are deployed (NotiOpsBackendStack + ImStack + WebChatStack),
# so `keys[0]` is not deterministic. All outputs below come from
# NotiOpsBackendStack; hardcode it.
STACK_NAME="NotiOpsBackendStack"

# CloudFrontUrl / ApiUrl 已随老控制台退役（2026-09-04）——容错读取，老栈升级时可能还有
CLOUDFRONT_URL=$(jq -r ".[\"$STACK_NAME\"].CloudFrontUrl" cdk-outputs.json 2>/dev/null || echo "N/A")
USER_POOL_ID=$(jq -r ".[\"$STACK_NAME\"].UserPoolId" cdk-outputs.json)
API_URL=$(jq -r ".[\"$STACK_NAME\"].ApiUrl" cdk-outputs.json 2>/dev/null || echo "N/A")
DATA_BUCKET=$(jq -r ".[\"$STACK_NAME\"].DataBucketName" cdk-outputs.json 2>/dev/null || echo "N/A")
FEISHU_SECRET=$(jq -r ".[\"$STACK_NAME\"].FeishuSecretArn" cdk-outputs.json 2>/dev/null || echo "N/A")
DINGTALK_SECRET=$(jq -r ".[\"$STACK_NAME\"].DingtalkSecretArn" cdk-outputs.json 2>/dev/null || echo "N/A")
SLACK_BOT_TOKEN_SECRET=$(jq -r ".[\"$STACK_NAME\"].SlackBotTokenSecretArn" cdk-outputs.json 2>/dev/null || echo "N/A")
SLACK_APP_TOKEN_SECRET=$(jq -r ".[\"$STACK_NAME\"].SlackAppTokenSecretArn" cdk-outputs.json 2>/dev/null || echo "N/A")
BEDROCK_API_KEY_SECRET=$(jq -r ".[\"$STACK_NAME\"].BedrockApiKeySecretArn" cdk-outputs.json 2>/dev/null || echo "${BEDROCK_API_KEY_SECRET_ARN:-N/A}")
PHD_SNS_TOPIC=$(jq -r ".[\"$STACK_NAME\"].PhdSnsTopicArn" cdk-outputs.json 2>/dev/null || echo "N/A")

# WebChatStack 输出（独立栈，key 不在 NotiOpsBackendStack 下）。WebChatStack 可能
# 没部署成功/被跳过（agent 部署失败时仍会部署 web 端，但极端情况下整栈失败），
# 缺失时给 N/A 而不是让整个脚本在这里因 jq null 报错退出。
CHAT_URL=$(jq -r ".WebChatStack.ChatUrl" cdk-outputs.json 2>/dev/null || echo "N/A")
CHAT_BFF_URL=$(jq -r ".WebChatStack.ChatBffUrl" cdk-outputs.json 2>/dev/null || echo "N/A")
[ "$CHAT_URL" = "null" ] && CHAT_URL="N/A"
[ "$CHAT_BFF_URL" = "null" ] && CHAT_BFF_URL="N/A"

# ImStack 输出（M2 之后 IM 走 Webhook + Lambda）。这两个 URL 是**客户必须拿到的东西**：
# 要粘进飞书开放平台的「请求地址」/ Slack 的 Request URL，不打印出来客户就得自己去
# CloudFormation 控制台翻 —— 那一步一卡住，IM 这条链路等于没交付。
FEISHU_WEBHOOK_URL=$(jq -r ".ImStack.FeishuWebhookUrl" cdk-outputs.json 2>/dev/null || echo "N/A")
SLACK_WEBHOOK_URL=$(jq -r ".ImStack.SlackWebhookUrl" cdk-outputs.json 2>/dev/null || echo "N/A")
# 钉钉填的是「机器人 → 消息接收模式 → HTTP 模式」的请求网址，同一条 URL 兼收
# 消息事件（钉钉机器人没有独立的回调按钮通道，所以只有这一个地址要填）。
DINGTALK_WEBHOOK_URL=$(jq -r ".ImStack.DingtalkWebhookUrl" cdk-outputs.json 2>/dev/null || echo "N/A")
[ "$FEISHU_WEBHOOK_URL" = "null" ] && FEISHU_WEBHOOK_URL="N/A"
[ "$SLACK_WEBHOOK_URL" = "null" ] && SLACK_WEBHOOK_URL="N/A"
[ "$DINGTALK_WEBHOOK_URL" = "null" ] && DINGTALK_WEBHOOK_URL="N/A"
CUR_FINALIZER_FN_ARN=$(jq -r ".[\"$STACK_NAME\"].CurFinalizerFunctionArn" cdk-outputs.json 2>/dev/null || echo "")
CUR_FINALIZER_SCHEDULER_ROLE_ARN=$(jq -r ".[\"$STACK_NAME\"].CurFinalizerSchedulerRoleArn" cdk-outputs.json 2>/dev/null || echo "")

# ─── CUR + Athena FinOps 数据源（检测 / 复用 / 新建）───
# 背景：FinOps 仪表盘的 "DevOps Agent 调用成本" 卡片（product_product_name=
# 'AWSDevOpsAgent'）需要 CUR 明细（Cost Explorer 聚合层查不到这个维度），
# 必须走 Athena 查 CUR 表。AWS 官方流程分两阶段、中间有 ~24h 硬性延迟
# （见 docs/DEPLOYMENT.md §CUR/Athena FinOps 数据源），此处只负责阶段一
# （创建 CUR + 调度阶段二）；阶段二由 lambda6_cur_finalizer 在 T+25h 自动完成。
echo ""
echo "$(t "── CUR + Athena FinOps 数据源 ──" "── CUR + Athena FinOps Data Source ──")"
CUR_DDB_STATUS=""
if [ -n "$CDK_ACCOUNT" ]; then
  CUR_DDB_STATUS=$(aws dynamodb get-item --table-name notiops-config \
    --key "{\"PK\":{\"S\":\"cur-athena-status#$CDK_ACCOUNT\"},\"SK\":{\"S\":\"STATUS\"}}" \
    --region "$DEPLOY_REGION" --query "Item.status.S" --output text 2>/dev/null || echo "")
  [ "$CUR_DDB_STATUS" = "None" ] && CUR_DDB_STATUS=""
fi

if [ -n "$CUR_DDB_STATUS" ]; then
  echo "  $(t "✓ 已有 NotiOps 管理的 CUR/Athena 记录，状态: " "✓ NotiOps-managed CUR/Athena record already exists, status: ")$CUR_DDB_STATUS$(t "（跳过创建；如需重建请先手动清理 DDB 记录）" " (skipping creation; to rebuild, clear the DDB record manually first)")"
else
  # 检测账号里是否已有符合条件（HOURLY + RESOURCES + Athena 集成）的既有 CUR 报告，
  # 让用户选择复用还是新建专用的（AWS 官方强烈建议 Athena 集成用专用报告/桶）。
  EXISTING_CUR_JSON=$(aws cur describe-report-definitions --region us-east-1 \
    --query "ReportDefinitions[?TimeUnit=='HOURLY' && contains(AdditionalSchemaElements, 'RESOURCES') && ReportVersioning!=null]" \
    --output json 2>/dev/null || echo "[]")
  EXISTING_CUR_COUNT=$(echo "$EXISTING_CUR_JSON" | jq 'length' 2>/dev/null || echo "0")

  # 🔴 先认 NotiOps 自己留下的那份（2026-10-10 发版前审查补）：删除 NotiOps 时 CUR 报告与桶**刻意保留**，
  #    状态记录却随 notiops-config 一起删了 ⇒ 重装正好走到这里。原来下面默认「0 新建」会再 put 一个
  #    **已存在**的 notiops-cur-report → 重名失败 → CUR 静默不接（而文档承诺的是「重装直接复用」）。
  #    账号里已有这份报告就直接复用它，不问。CLI 自己会翻页，不会漏掉第二页上的报告。
  CUR_CHOICE="0"
  _own_cur_json="$(aws cur describe-report-definitions --region us-east-1 \
    --query "ReportDefinitions[?ReportName=='notiops-cur-report']" --output json 2>/dev/null || echo "[]")"
  if [ "$(echo "$_own_cur_json" | jq 'length' 2>/dev/null || echo 0)" -gt 0 ] 2>/dev/null; then
    echo "  $(t "✓ 找到 NotiOps 上次留下的 CUR 报告 notiops-cur-report（删除时刻意保留）—— 直接复用，不再新建。" "✓ Found the notiops-cur-report CUR that NotiOps kept on delete -- reusing it instead of creating a new one.")"
    EXISTING_CUR_JSON="$_own_cur_json"
    EXISTING_CUR_COUNT=1
    CUR_CHOICE="1"
  elif [ -n "${_selfhost_assumed_bucket:-}" ]; then
    # 自建成本 MCP 刚才已按「NotiOps 新建的 CUR」授权（桶 $_selfhost_assumed_bucket）。这一步再让人选
    # 复用另一份 CUR，server 就读不到它（授权的是另一个桶）—— 所以不问，直接新建。
    echo "  $(t "ℹ 自建成本 MCP 已按 NotiOps 新建的 CUR 授权 —— 这一步直接新建。要改用你已有的 CUR，带上 CUR_TABLE=<库>.<表> CUR_BUCKET_NAME=<桶> 重跑。" "i The self-hosted cost MCP is set up for the CUR NotiOps creates -- creating it now. To use an existing CUR instead, re-run with CUR_TABLE=<db>.<table> CUR_BUCKET_NAME=<bucket>.")"
    CUR_CHOICE="0"
  elif [ "$EXISTING_CUR_COUNT" -gt 0 ] 2>/dev/null; then
    echo "  $(t "发现 " "Found ")$EXISTING_CUR_COUNT$(t " 个符合条件的既有 CUR 报告（Hourly + Resource IDs）：" " eligible existing CUR report(s) (Hourly + Resource IDs):")"
    echo "$EXISTING_CUR_JSON" | jq -r '.[] | "    - \(.ReportName)  (bucket: \(.S3Bucket))"'
    echo ""
    echo "  0) $(t "新建专用 CUR + S3 桶（AWS 官方推荐，Athena 集成不建议复用已有报告/桶）" "Create a dedicated CUR + S3 bucket (AWS-recommended; reusing existing reports/buckets for Athena is discouraged)")"
    echo "  1) $(t "复用第一个既有报告: " "Reuse the first existing report: ")$(echo "$EXISTING_CUR_JSON" | jq -r '.[0].ReportName')"
    read -p "  $(t "输入编号 [默认: 0 新建]: " "Enter number [default: 0 create new]: ")" CUR_CHOICE
    CUR_CHOICE="${CUR_CHOICE:-0}"
  fi

  if [ "$CUR_CHOICE" = "1" ] && [ "$EXISTING_CUR_COUNT" -gt 0 ] 2>/dev/null; then
    CUR_BUCKET=$(echo "$EXISTING_CUR_JSON" | jq -r '.[0].S3Bucket')
    CUR_REPORT_NAME=$(echo "$EXISTING_CUR_JSON" | jq -r '.[0].ReportName')
    CUR_PREFIX=$(echo "$EXISTING_CUR_JSON" | jq -r '.[0].S3Prefix')
    echo "  $(t "✓ 复用既有 CUR: " "✓ Reusing existing CUR: ")$CUR_REPORT_NAME (bucket: $CUR_BUCKET)"
    # 复用既有 CUR：数据已交付，直接【同步】调用 lambda6_cur_finalizer——它会动态发现该
    # 报告对应的 Glue db/table（既有就复用，没有就部署官方 Athena 集成模板 + 跑 crawler），
    # 并写入完整 READY 记录（含 athena_database/athena_table/分区标记）。不盲写、不猜库表名，
    # 任意客户环境通用。
    if [ -n "$CUR_FINALIZER_FN_ARN" ] && [ -n "$CDK_ACCOUNT" ]; then
      FINALIZER_PAYLOAD=$(printf '{"account_id":"%s","bucket":"%s","report_name":"%s","prefix":"%s","region":"%s"}' \
        "$CDK_ACCOUNT" "$CUR_BUCKET" "$CUR_REPORT_NAME" "$CUR_PREFIX" "$DEPLOY_REGION")
      echo "  $(t "→ 同步调用 CUR finalizer 发现/建 Athena 表（既有表秒回；需建 crawler 可能等几分钟）…" "→ Synchronously invoking the CUR finalizer to discover/create the Athena table (instant if it exists; may take minutes if a crawler is needed)…")"
      if aws lambda invoke --function-name "$CUR_FINALIZER_FN_ARN" --region "$DEPLOY_REGION" \
           --cli-read-timeout 900 --cli-connect-timeout 60 \
           --cli-binary-format raw-in-base64-out --payload "$FINALIZER_PAYLOAD" \
           /tmp/notiops-cur-finalizer-out.json >/dev/null 2>&1; then
        echo "    $(t "finalizer 结果: " "finalizer result: ")$(cat /tmp/notiops-cur-finalizer-out.json 2>/dev/null)"
      else
        echo "    $(t "⚠ finalizer 调用失败（可稍后重跑 setup.sh 收尾）" "⚠ finalizer invocation failed (you can re-run setup.sh later to finish)")"
      fi
      rm -f /tmp/notiops-cur-finalizer-out.json
    else
      echo "    $(t "⚠ 未取到 CUR finalizer 函数 ARN（检查 cdk-outputs.json 的 CurFinalizerFunctionArn），跳过" "⚠ Could not get the CUR finalizer function ARN (check CurFinalizerFunctionArn in cdk-outputs.json), skipping")"
    fi
  else
    CUR_BUCKET="notiops-cur-${CDK_ACCOUNT:-unknown}-${DEPLOY_REGION}"
    CUR_REPORT_NAME="notiops-cur-report"
    CUR_PREFIX="cur"
    echo "  $(t "→ 新建专用 S3 桶: " "→ Creating dedicated S3 bucket: ")$CUR_BUCKET"
    if aws s3api head-bucket --bucket "$CUR_BUCKET" --region "$DEPLOY_REGION" >/dev/null 2>&1; then
      echo "    $(t "(桶已存在，复用)" "(bucket already exists, reusing)")"
    else
      if [ "$DEPLOY_REGION" = "us-east-1" ]; then
        aws s3api create-bucket --bucket "$CUR_BUCKET" --region "$DEPLOY_REGION" >/dev/null
      else
        aws s3api create-bucket --bucket "$CUR_BUCKET" --region "$DEPLOY_REGION" \
          --create-bucket-configuration LocationConstraint="$DEPLOY_REGION" >/dev/null
      fi
      # CUR 交付要求桶策略允许 billingreports.amazonaws.com 写入（官方固定策略）。
      # ⚠️ 策略形状**不在这里拼** —— 唯一真源是 `cur_provisioner/spec.py`，方式 A 的
      # custom resource 用的是同一份。以前这里是内联 JSON，于是"方式 A 和方式 B 建出来的
      # CUR 不一样"变成一个只能靠人两边都记得改的隐患。
      # ⚠️ 必须带 PYTHONPATH：走到这里时当前目录是 infra/（CDK 部署那一节 cd 进去的），venv 也已退出 ——
      # 不带就是 ModuleNotFoundError，在 `set -e` 下新装直接死在这一步（2026-10-10 发版前审查实测；
      # 这两行是 09-20 改成调 cur_provisioner.spec 时引入的，v1.0.29 没有这个问题）。
      PYTHONPATH="$PROJECT_ROOT" python3 -m cur_provisioner.spec bucket-policy "$CUR_BUCKET" "$CDK_ACCOUNT" \
        > /tmp/notiops-cur-bucket-policy.json
      aws s3api put-bucket-policy --bucket "$CUR_BUCKET" --policy file:///tmp/notiops-cur-bucket-policy.json >/dev/null
      rm -f /tmp/notiops-cur-bucket-policy.json
      # 该桶由 boto3 直建（不经 CDK），手动补上与 CDK 资源一致的项目标签。
      aws s3api put-bucket-tagging --bucket "$CUR_BUCKET" --region "$DEPLOY_REGION" \
        --tagging 'TagSet=[{Key=auto-delete,Value=no},{Key=project,Value=notiops}]' >/dev/null 2>&1 || true
    fi

    echo "  $(t "→ 创建 CUR ReportDefinition: " "→ Creating CUR ReportDefinition: ")$CUR_REPORT_NAME$(t "（Hourly + Resource IDs + Athena/Parquet）" " (Hourly + Resource IDs + Athena/Parquet)")"
    # cur:PutReportDefinition 仅支持 us-east-1 endpoint（CUR 是全局服务，API 端点固定）。
    # ⚠️ 报告定义**不在这里拼** —— 唯一真源是 `cur_provisioner/spec.py`（方式 A 的
    # custom resource 用同一份）。每个字段为什么是这个值，那个文件里逐条写了。
    if aws cur put-report-definition --region us-east-1 --report-definition \
         "$(PYTHONPATH="$PROJECT_ROOT" python3 -m cur_provisioner.spec report-definition \
              "$CUR_BUCKET" "$DEPLOY_REGION" "$CUR_REPORT_NAME" "$CUR_PREFIX")" \
         >/dev/null 2>/tmp/notiops-cur-create-err.log; then
      echo "  $(t "✓ CUR 报告已创建，AWS 需要最长 24 小时首次交付" "✓ CUR report created; AWS takes up to 24h for first delivery")"
    else
      echo "  $(t "⚠ CUR 报告创建失败（可能已存在同名报告，或权限不足），详情：" "⚠ CUR report creation failed (a report with the same name may exist, or insufficient permissions); details:")"
      cat /tmp/notiops-cur-create-err.log 2>/dev/null | head -5
      CUR_REPORT_NAME=""  # 失败则不写 DDB / 不调度 finalizer
    fi
    rm -f /tmp/notiops-cur-create-err.log

    if [ -n "$CUR_REPORT_NAME" ] && [ -n "$CDK_ACCOUNT" ]; then
      NOW_ISO=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
      # ⚠️ 必须带 `prefix`(2026-10-10 补)。常驻自愈规则只传 account_id,桶名/报告名/前缀
      # 都从这条记录里读;原来这里不写 prefix ⇒ 自愈时拿空串去找 crawler-cfn.yml ⇒ 永远找不到。
      # 方式 A 的 cur_provisioner 一直是写了的,两边现在一致。
      aws dynamodb put-item --table-name notiops-config --region "$DEPLOY_REGION" \
        --item "{\"PK\":{\"S\":\"cur-athena-status#$CDK_ACCOUNT\"},\"SK\":{\"S\":\"STATUS\"},\"status\":{\"S\":\"PENDING\"},\"bucket\":{\"S\":\"$CUR_BUCKET\"},\"report_name\":{\"S\":\"$CUR_REPORT_NAME\"},\"prefix\":{\"S\":\"$CUR_PREFIX\"},\"region\":{\"S\":\"$DEPLOY_REGION\"},\"created_at\":{\"S\":\"$NOW_ISO\"}}" \
        >/dev/null 2>&1 || true

      # 调度 T+25h 一次性 EventBridge Scheduler → lambda6_cur_finalizer
      if [ -n "$CUR_FINALIZER_FN_ARN" ] && [ -n "$CUR_FINALIZER_SCHEDULER_ROLE_ARN" ]; then
        SCHEDULE_AT=$(date -u -v+25H +"%Y-%m-%dT%H:%M:%S" 2>/dev/null || date -u -d "+25 hours" +"%Y-%m-%dT%H:%M:%S")
        SCHEDULE_NAME="notiops-cur-finalizer-${CDK_ACCOUNT}"
        aws scheduler create-schedule --region "$DEPLOY_REGION" \
          --name "$SCHEDULE_NAME" \
          --schedule-expression "at($SCHEDULE_AT)" \
          --flexible-time-window "{\"Mode\":\"OFF\"}" \
          --target "{\"Arn\":\"$CUR_FINALIZER_FN_ARN\",\"RoleArn\":\"$CUR_FINALIZER_SCHEDULER_ROLE_ARN\",\"Input\":\"{\\\"account_id\\\":\\\"$CDK_ACCOUNT\\\",\\\"bucket\\\":\\\"$CUR_BUCKET\\\",\\\"report_name\\\":\\\"$CUR_REPORT_NAME\\\",\\\"prefix\\\":\\\"$CUR_PREFIX\\\",\\\"region\\\":\\\"$DEPLOY_REGION\\\"}\"}" \
          --action-after-completion "DELETE" \
          >/dev/null 2>&1 && \
          echo "  $(t "✓ 已调度：" "✓ Scheduled: ")$SCHEDULE_AT$(t " UTC 自动检测并部署 Athena 集成（一次性，完成后自动清理）" " UTC to auto-detect and deploy the Athena integration (one-time, self-cleaning)")" || \
          echo "  $(t "⚠ EventBridge Scheduler 调度失败（可能缺少 scheduler:CreateSchedule 权限），需手动创建或重跑本脚本" "⚠ EventBridge Scheduler scheduling failed (may lack scheduler:CreateSchedule permission); create manually or re-run this script")"
      else
        echo "  $(t "⚠ 未拿到 CurFinalizer Lambda/Role 输出，跳过自动调度（CDK 输出缺失，检查 notiops-backend-stack.ts 是否已包含 Lambda6）" "⚠ CurFinalizer Lambda/Role outputs not found, skipping auto-scheduling (missing CDK outputs; check that notiops-backend-stack.ts includes Lambda6)")"
      fi
      echo "  $(t "ℹ FinOps 仪表盘在数据就绪前会显示「数据初始化中」占位卡片" "ℹ The FinOps dashboard shows a \"initializing data\" placeholder card until data is ready")"
    fi
  fi
fi

# ─── Athena FinOps 保存查询 + workgroup 输出位置（CUR 就绪后自动配好，用户零手动）───
# 读 DDB 里 lambda6/复用写入的【真实】Athena 库/表名（动态发现，不 hardcode），若 READY 则
# 同步调用 lambda6_cur_finalizer 的 provision-only 模式，幂等下发 6 条 FinOps 保存查询
# （Cost Deep Dive 后端）+ 设 primary workgroup 结果输出位置。查询定义收敛在
# lambda6_cur_finalizer/athena_saved_queries.py（单一事实来源，避免 shell / Lambda 两份 SQL 漂移）。
# 历史坑：这些查询原来在此内联 shell 创建，但全新部署时 CUR 首次交付要 ~24h、跑到这里还是
# PENDING → 整块跳过 → 一条都没建；T+25h 的 finalizer 只翻 READY 不建查询 → Cost Deep Dive 永远
# 报 no_named_queries。现在 finalizer 翻 READY 的同一时刻就自动下发，此处仅作幂等兜底/更新。
if [ -n "$CDK_ACCOUNT" ] && command -v jq >/dev/null 2>&1; then
  CUR_STATUS_JSON=$(aws dynamodb get-item --table-name notiops-config --region "$DEPLOY_REGION" \
    --key "{\"PK\":{\"S\":\"cur-athena-status#$CDK_ACCOUNT\"},\"SK\":{\"S\":\"STATUS\"}}" \
    --query "Item" --output json 2>/dev/null || echo "")
  ATHENA_DB=$(echo "$CUR_STATUS_JSON" | jq -r '.athena_database.S // empty' 2>/dev/null)
  ATHENA_TABLE=$(echo "$CUR_STATUS_JSON" | jq -r '.athena_table.S // empty' 2>/dev/null)
  CUR_STATUS_VAL=$(echo "$CUR_STATUS_JSON" | jq -r '.status.S // empty' 2>/dev/null)
  if [ "$CUR_STATUS_VAL" = "READY" ] && [ -n "$ATHENA_DB" ] && [ -n "$ATHENA_TABLE" ]; then
    echo "$(t "── Athena FinOps 保存查询（库: " "── Athena FinOps Saved Queries (db: ")$ATHENA_DB$(t " / 表: " " / table: ")$ATHENA_TABLE)──"
    if [ -n "$CUR_FINALIZER_FN_ARN" ]; then
      PROVISION_PAYLOAD=$(printf '{"mode":"provision_saved_queries","region":"%s","database":"%s","table":"%s"}' \
        "$DEPLOY_REGION" "$ATHENA_DB" "$ATHENA_TABLE")
      echo "  $(t "→ 同步调用 finalizer 幂等下发 FinOps 保存查询（Cost Deep Dive 后端）…" "→ Invoking finalizer to idempotently provision FinOps saved queries (Cost Deep Dive backend)…")"
      if aws lambda invoke --function-name "$CUR_FINALIZER_FN_ARN" --region "$DEPLOY_REGION" \
           --cli-read-timeout 120 --cli-connect-timeout 60 \
           --cli-binary-format raw-in-base64-out --payload "$PROVISION_PAYLOAD" \
           /tmp/notiops-nq-out.json >/dev/null 2>&1; then
        echo "  $(t "✓ 保存查询结果: " "✓ Saved-query result: ")$(cat /tmp/notiops-nq-out.json 2>/dev/null)"
      else
        echo "  $(t "⚠ 保存查询下发失败（可稍后重跑 setup.sh；检查 lambda6 的 athena 权限）" "⚠ Saved-query provisioning failed (re-run setup.sh later; check lambda6 athena permissions)")"
      fi
      rm -f /tmp/notiops-nq-out.json
    else
      echo "  $(t "⚠ 未取到 CUR finalizer 函数 ARN，跳过保存查询下发" "⚠ CUR finalizer function ARN not found, skipping saved-query provisioning")"
    fi
  else
    echo "$(t "── Athena FinOps 保存查询：CUR 尚未 READY（新建 CUR 需 ~24h 首次交付），就绪后重跑 setup.sh 会自动创建 ──" "── Athena FinOps saved queries: CUR not READY yet (new CUR needs ~24h for first delivery); re-run setup.sh once ready to auto-create ──")"
  fi
fi

# ─── LLM 模型目录 seed（DDB PK=llmcfg / SK=meta）───
# 幂等：写入条件是 attribute_not_exists(PK)，所以重跑部署绝不覆盖管理员在控制台里
# 配好的目录。不 seed 也能聊（各端都有内置兜底目录），但 Admin 的「模型」页会是空表，
# 而管理员只能添加**能被枚举并连通性测试通过**的模型 —— 于是第一次保存很难做成。
# 详见 scripts/seed_llm_catalog.py 的文件头。
echo ""
echo "$(t "── LLM 模型目录 ──" "── LLM model catalogue ──")"
if [ -x "$POSTDEPLOY_PY" ] || command -v python3 >/dev/null 2>&1; then
  # 用 $PROJECT_ROOT 而不是 $(dirname "$0")：执行到这里时已经 cd 进 infra/，
  # 相对 $0 的路径会解析成 infra/./scripts/... → No such file，seed 静默失败
  # 解释器用 $POSTDEPLOY_PY（.venv 优先），理由见上面索引键回填那一步。
  if AWS_REGION="$DEPLOY_REGION" "$POSTDEPLOY_PY" "$PROJECT_ROOT/scripts/seed_llm_catalog.py" \
       --table notiops-config --region "$DEPLOY_REGION" 2>/tmp/notiops-llmcfg-seed-err.log; then
    :
  else
    echo "  $(t "⚠ 模型目录 seed 失败（各端会使用内置兜底目录，对话不受影响；Admin「模型」页将为空表）。详情：" "⚠ Model catalogue seed failed (every surface falls back to its builtin catalogue, chat is unaffected; the Admin \"Models\" tab will be empty). Details:")"
    head -5 /tmp/notiops-llmcfg-seed-err.log 2>/dev/null
    echo "  $(t "  修好后可单独重跑：.venv/bin/python scripts/seed_llm_catalog.py --region " "  Re-run on its own once fixed: .venv/bin/python scripts/seed_llm_catalog.py --region ")$DEPLOY_REGION"
  fi
  rm -f /tmp/notiops-llmcfg-seed-err.log
else
  echo "  $(t "⚠ 未找到 python3，跳过模型目录 seed。稍后手动执行：python3 scripts/seed_llm_catalog.py --region " "⚠ python3 not found, skipping the model catalogue seed. Run manually later: python3 scripts/seed_llm_catalog.py --region ")$DEPLOY_REGION"
fi

# ─── 首次部署时创建 admin 用户 ───
ADMIN_USER_EXISTS=$(aws cognito-idp list-users \
  --user-pool-id "$USER_POOL_ID" --region "$DEPLOY_REGION" \
  --filter "username = \"admin\"" \
  --query "Users[0].Username" --output text 2>/dev/null || echo "None")

ADMIN_PASSWORD_MSG=""
ADMIN_EMAIL_NOTE=""
if [ "$ADMIN_USER_EXISTS" = "None" ] || [ -z "$ADMIN_USER_EXISTS" ]; then
  INIT_PASSWORD="Aa1$(openssl rand -hex 5)!"
  # 邮箱直接标已验证（与「管理 → 用户」新建用户同一口径）；SUPPRESS = 不发邀请邮件，临时密码印在下面的总结里
  if [ -n "$ADMIN_EMAIL" ]; then
    aws cognito-idp admin-create-user \
      --user-pool-id "$USER_POOL_ID" \
      --username admin \
      --temporary-password "$INIT_PASSWORD" \
      --user-attributes "Name=email,Value=$ADMIN_EMAIL" "Name=email_verified,Value=true" \
      --message-action SUPPRESS \
      --region "$DEPLOY_REGION" >/dev/null
  else
    aws cognito-idp admin-create-user \
      --user-pool-id "$USER_POOL_ID" \
      --username admin \
      --temporary-password "$INIT_PASSWORD" \
      --message-action SUPPRESS \
      --region "$DEPLOY_REGION" >/dev/null
    ADMIN_EMAIL_NOTE="missing"
  fi
  ADMIN_PASSWORD_MSG="$INIT_PASSWORD  (临时密码, 首次登录需修改)"
else
  ADMIN_PASSWORD_MSG="(用户已存在, 密码未变更)"
  # 老部署的 admin 多半没有邮箱（2026-10-30 之前 setup.sh 不收）：给了 ADMIN_EMAIL 就补上，不动密码和两步验证
  _admin_email="$(aws cognito-idp admin-get-user --user-pool-id "$USER_POOL_ID" --username admin --region "$DEPLOY_REGION" \
    --query "UserAttributes[?Name=='email'].Value | [0]" --output text 2>/dev/null || true)"
  if [ -z "$_admin_email" ] || [ "$_admin_email" = "None" ]; then
    if [ -n "$ADMIN_EMAIL" ]; then
      if aws cognito-idp admin-update-user-attributes --user-pool-id "$USER_POOL_ID" --username admin --region "$DEPLOY_REGION" \
           --user-attributes "Name=email,Value=$ADMIN_EMAIL" "Name=email_verified,Value=true" >/dev/null 2>&1; then
        ADMIN_EMAIL_NOTE="added"
      else
        ADMIN_EMAIL_NOTE="failed"   # 多半是这个邮箱已经是别的用户的登录别名
      fi
    else
      ADMIN_EMAIL_NOTE="missing"
    fi
  fi
fi

# 把 admin 用户加入 admin group（幂等）。Web Chat 授权体系据此给予全部权限：
# authz.effective() 对"无 userperm 记录 + 属 cognito admin group"的用户兜底为 "*"。
# 预置角色 role:finops/
# support/viewer 由 BFF 内存 PRESET_ROLES 提供并在 Admin 列表中合并，无需 DDB seed。
aws cognito-idp admin-add-user-to-group \
  --user-pool-id "$USER_POOL_ID" \
  --username admin \
  --group-name admin \
  --region "$DEPLOY_REGION" >/dev/null 2>&1 || true

echo ""
echo "============================================"
echo "  $(t "部署完成！" "Deployment complete!")"
echo "============================================"
echo ""
echo "$(t "部署 Region:      " "Deploy Region:    ")$DEPLOY_REGION"
echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "  $(t "👉 从这里开始 —— 打开 Web Chat（唯一主入口）" "👉 START HERE — open Web Chat (the single main entry)")"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "  🌐 Web Chat: $CHAT_URL"
if [ "$CHAT_URL" = "N/A" ]; then
  echo "   $(t "⚠ 未拿到 Web Chat 地址 —— 可能 WebChatStack 部署失败/被跳过，检查上面的 CDK 部署日志" "⚠ Web Chat URL not found — WebChatStack may have failed/been skipped; check the CDK deploy log above")"
fi
echo ""
echo "  $(t "👤 登录:  admin / " "👤 Login:  admin / ")$ADMIN_PASSWORD_MSG"
case "$ADMIN_EMAIL_NOTE" in
  added)   echo "  $(t "📧 已给 admin 绑定邮箱 " "📧 Added this email to the admin user: ")$ADMIN_EMAIL$(t "（忘记密码时可在登录页自助找回）" " (a forgotten password can now be reset on the sign-in page)")" ;;
  failed)  echo "  $(t "⚠ 没能给 admin 绑定邮箱 " "⚠ Could not add this email to the admin user: ")$ADMIN_EMAIL$(t "（可能已被别的用户使用）。登录后在左下角菜单「账户与密码」里绑定。" " (it may already belong to another user). Add one under Account & password in the menu at the bottom left.")" ;;
  missing) echo "  $(t "⚠ admin 还没有邮箱：忘记密码只能用部署指南里的 CLI 命令重置。登录后在左下角菜单「账户与密码」绑定，或重跑时加 ADMIN_EMAIL=you@example.com。" "⚠ The admin user has no email: a forgotten password can only be reset with the CLI command in the deployment guide. Add one under Account & password in the menu at the bottom left, or re-run with ADMIN_EMAIL=you@example.com.")" ;;
esac
echo ""
echo "  $(t "Web Chat 就是你和终端用户的全部入口 —— 聊天 / 故障调查 / FinOps 成本 /" "Web Chat is the single entry for you and your end users — chat / investigation / cost /")"
echo "  $(t "Support 案例 / 通知 / 巡检看板 / 管理配置(阈值·账号·Skills)，都在站内。" "Support cases / notifications / inspection dashboards / admin config (thresholds, accounts, skills) — all in-app.")"
echo ""
echo "$(t "── 其它地址(排查 / 高级用途,平时不用管)──" "── Other URLs (troubleshooting / advanced, usually ignore) ──")"
echo "  $(t "· Web Chat BFF Function URL(排查用):              " "· Web Chat BFF Function URL (troubleshooting):   ")$CHAT_BFF_URL"
# ⚠️ 这里原来还印两行老 idle-detector 时代的角色（IdleDetectionRole / LambdaExecutionRole
#    「← 跨账户信任策略填这个」）。那是给已删除的老控制台「目标账户管理」手工接入用的；
#    现在成员账号走「管理 → 账户」一键接入，模板信任的是系统账号 root，不需要客户抄任何 ARN。
#    印出来只会让客户照着去手工建角色（2026-10 客户现场就照做了）。
echo ""
if [ -n "$ENABLED_PLATFORMS" ]; then
  echo "$(t "── IM Bot(Webhook + Lambda）── 本次启用: " "── IM Bot (webhook + Lambda) ── enabled: ")$ENABLED_PLATFORMS"
  echo "$(t "飞书 Secret:       " "Feishu Secret:     ")$FEISHU_SECRET"
  echo "Slack Bot Token:   $SLACK_BOT_TOKEN_SECRET"
  # Slack App Token(xapp-)只有 socket mode 用得上。M2 之后正常路径是 Webhook +
  # 签名校验(notiops/slack-signing-secret),这个 Secret 平时留空即可 —— 把它跟
  # 必填项并排打印会让客户以为不填 bot 就不工作,白等一场。
  echo "$(t "Slack App Token:   " "Slack App Token:   ")$SLACK_APP_TOKEN_SECRET  $(t "← 仅回滚到长连接(socket mode)时才需要填,正常留空" "← only needed if you roll back to socket mode; leave empty otherwise")"
  # 钉钉只有一个 Secret（JSON 里 app_key / app_secret,与飞书同构),没有 Slack 那种
  # 「签名密钥另存一个」的分裂 —— 钉钉的验签用的就是 app_secret 本身。
  echo "$(t "钉钉 Secret:       " "DingTalk Secret:   ")$DINGTALK_SECRET"
elif [ "$LIVE_IM_STATE" = "live" ]; then
  # 🔴 这里以前无条件说「本次未部署」。可现网 ImStack 还在跑的时候，那句话是**假信息**：
  #    `enabledPlatforms=none` 让 ImStack 压根不进 assembly，`cdk deploy --all` 因此
  #    根本不碰它 —— 它既没被删、也没被更新，就那样冻在上一次部署的代码上继续收消息。
  #    客户读到"未部署"会以为 IM 已经下线，于是既不去升级它、也不去删它。
  echo "$(t "── IM Bot ── 本次没部署，但现网那套【还在】: " "── IM Bot ── not deployed this run, but the live one is STILL THERE: ")${LIVE_IM_PLATFORMS}"
  echo "  $(t "它继续收消息、继续计费，跑的是**升级前**的代码 —— 本次的 IM 相关修复对它不生效。" "It keeps receiving messages and incurring cost, running the code from BEFORE this upgrade -- none of this run's IM fixes apply to it.")"
  echo "  $(t "让它跟着升级: 重跑 ./setup.sh，在「IM 平台」那一步直接回车（默认就是保留现网平台）。" "To upgrade it: re-run ./setup.sh and just press Enter at the IM platform step (the default keeps the live platforms).")"
  echo "  $(t "真正下掉它: ./teardown.sh，或在 CloudFormation 控制台删掉 ImStack —— 只有这两个才是删除。" "To really remove it: ./teardown.sh, or delete the ImStack stack in the CloudFormation console -- only those are a deletion.")"
elif [ "$LIVE_IM_STATE" = "unknown" ]; then
  # 读不到现网状态时不许替客户下结论说"没有 IM 在跑"—— 那正是本轮在修的那类假信息。
  echo "$(t "── IM Bot ── 本次未部署。⚠️ 部署前读不到现网 IM 状态，所以这里**不能**断言现网没有 IM 在跑。" "── IM Bot ── not deployed this run. WARNING: the live IM state could not be read before deploying, so we cannot claim there is no live IM.")"
  echo "  $(t "自己核一眼: " "Check it yourself: ")aws cloudformation describe-stacks --stack-name ImStack --region ${DEPLOY_REGION}"
else
  echo "$(t "── IM Bot ── 本次未部署（web 端已就绪）" "── IM Bot ── not deployed this run (web UI is ready)")"
  echo "  $(t "以后想启用：重跑 ./setup.sh 选 1) 飞书 / 2) Slack / 3) 钉钉 即可，无需重建其余资源。" "To enable later: re-run ./setup.sh and pick 1) Feishu / 2) Slack / 3) DingTalk — no need to rebuild anything else.")"
fi
echo "Bedrock API Key:   $BEDROCK_API_KEY_SECRET"
echo "Data Bucket:       $DATA_BUCKET"
echo ""
# ─── Agent 未就绪:必须在总结里大声说 ───
# 没有 Runtime ARN 的部署,web 端一切正常、Chat URL 照常打印,但 BFF 只会**回显**用户
# 说的话("收到 —— 你说的是：…")。这是客户侧最贵的一种失败:看起来部署成功了,
# 产品的全部价值(问答/调查/成本/案例)其实都不在。所以这里不是一行 ⚠,是一整块,
# 并且给出可直接粘贴的两条修复命令。
#
# 钉住的 CLI 版本的**唯一权威**是 scripts/deploy_agent.sh；这里只是把它读出来印给客户,
# 而不是在第二个文件里再写一遍版本号(那必然会漏改其中一处)。读不到才回退字面量,
# 且 scripts/test_setup_agent_gate.py 会断言这个回退值与权威值一致。
AGENTCORE_CLI_VERSION_EXPECTED="$(grep -oE 'AGENTCORE_CLI_VERSION:-[0-9]+\.[0-9]+\.[0-9]+' \
  "$PROJECT_ROOT/scripts/deploy_agent.sh" 2>/dev/null | head -1 | cut -d- -f2- || true)"
[ -n "$AGENTCORE_CLI_VERSION_EXPECTED" ] || AGENTCORE_CLI_VERSION_EXPECTED="0.24.2"
# reused = REUSE_AGENT_RUNTIME=true 沿用了现网 runtime（ARN 已核对过），和 deployed 一样算就绪。
if [ "$AGENT_STATUS" != "deployed" ] && [ "$AGENT_STATUS" != "reused" ]; then
  echo "  ┌──────────────────────────────────────────────────────────────────┐"
  echo "  $(t "  │ ⚠️  Agent 未就绪 —— Web Chat 现在只会【回显你说的话】!          │" "  │ ⚠️  AGENT NOT READY — Web Chat will only ECHO YOUR MESSAGE back!       │")"
  echo "  └──────────────────────────────────────────────────────────────────┘"
  case "$AGENT_STATUS" in
    failed)  echo "  $(t "  原因: agent 部署失败(往上翻找 deploy_agent.sh 的报错)。" "  Cause: the agent deployment failed (scroll up for the deploy_agent.sh error).")" ;;
    no-arn)  echo "  $(t "  原因: agent 部署脚本没产出 Runtime ARN。" "  Cause: the agent deploy script produced no Runtime ARN.")" ;;
    skipped) echo "  $(t "  原因: SKIP_AGENT=true,本次有意跳过了 agent 部署。" "  Cause: SKIP_AGENT=true — the agent deployment was intentionally skipped.")" ;;
    *)       echo "  $(t "  原因: 找不到 agent 工程目录 agent-build/NotiOpsWebChat(仓库不完整)。" "  Cause: the agent project dir agent-build/NotiOpsWebChat is missing (incomplete repo).")" ;;
  esac
  echo "  $(t "  症状: 任何提问都只会得到「收到 —— 你说的是：…」这种回显,不是真回答。" "  Symptom: every question comes back as \"Got it — you said: ...\" instead of a real answer.")"
  echo ""
  echo "  $(t "  真正的报错在 agentcore CLI 自己的日志里(终端上往往只剩一句概括):" "  The real error is in the agentcore CLI's own log (the terminal usually shows only a summary):")"
  echo "      tail -80 \"\$(ls -t agent-build/NotiOpsWebChat/agentcore/.cli/logs/deploy/*.log | head -1)\""
  echo ""
  echo "  $(t "  最省事的修法 —— 一条命令(先只读体检、给出结论,动手前会让你确认):" "  Easiest fix — one command (read-only diagnosis first; asks before changing anything):")"
  echo "      UI_LANG=$UI_LANG bash scripts/fix_web_chat_echo.sh --region $DEPLOY_REGION"
  echo ""
  echo "  $(t "  它查/修的就是已知的两个原因(也可以照下面手工做):" "  It checks/fixes the two known causes (you can also do it by hand):")"
  echo "  $(t "   ① 缺 uv(agentcore 打 Python 包必须):" "   (1) missing uv (required to package the agent's Python deps):")"
  echo "      curl -LsSf https://astral.sh/uv/install.sh | sh"
  echo "  $(t "   ② agentcore CLI 版本不是 $AGENTCORE_CLI_VERSION_EXPECTED(更新的版本会改写入库的 CDK harness → tsc 失败):" "   (2) the agentcore CLI is not $AGENTCORE_CLI_VERSION_EXPECTED (a newer one rewrites the in-repo CDK harness → tsc fails):")"
  echo "      npm install -g @aws/agentcore@$AGENTCORE_CLI_VERSION_EXPECTED"
  echo "      git checkout -- agent-build/NotiOpsWebChat/agentcore/cdk/package.json agent-build/NotiOpsWebChat/agentcore/cdk/package-lock.json"
  echo "      rm -rf agent-build/NotiOpsWebChat/agentcore/cdk/node_modules"
  echo "  $(t "   然后重跑这两步(不必重建其余资源):" "   Then re-run these two steps (no need to rebuild anything else):")"
  echo "      DEPLOY_REGION=$DEPLOY_REGION bash scripts/deploy_agent.sh"
  echo "      $(t "# 上一步会打印 Runtime ARN,填到下面这条里" "# the step above prints the Runtime ARN; paste it below")"
  # 🔴 必须带**全套** -c，不能只带 agentRuntimeArn。少一个的后果都是静默的：
  #    少 -c enabledPlatforms → IM 平台被关（已配好的 bot 不再收消息）；
  #    少 $ORG_FLAG → org 模式失效（跨账号查询报 org_mode_disabled）；
  #    少 $INSPECTION_FLAGS → 推送深链变空、巡检预算护栏关掉。
  #    CDK 的 context 不是"合并进已部署的栈"，而是每次 synth 从零重算。
  echo "      cd infra && npx cdk deploy WebChatStack --exclusively --require-approval never -c agentRuntimeArn=<ARN> $SKIP_PHD_FLAG $PHD_ACCOUNTS_FLAG $DEVOPS_AGENT_ACCOUNTS_FLAG $PLATFORM_FLAG $ORG_FLAG $INSPECTION_FLAGS $COST_AGENT_FLAG $MFA_FLAG"
  echo "  $(t "   （上面这条已带本次部署用的全套 -c；少任何一个都会静默关掉对应功能。）" "   (The command above already carries the full -c set used by this deployment; dropping any one silently disables that feature.)")"
  echo ""
fi

echo "$(t "下一步（全部从 Web Chat 进,不用记别的地址）: " "Next steps (all from Web Chat, no other URL needed):")"
echo ""
echo "  $(t "1️⃣  打开 Web Chat(" "1️⃣  Open Web Chat (")$CHAT_URL$(t "),用 admin / 上述密码登录(首次登录需改密码)。" "), log in as admin with the password above (change it on first login).")"
echo ""
if [ "$AGENT_STATUS" = "deployed" ] || [ "$AGENT_STATUS" = "reused" ]; then
  echo "  $(t "✅ 登录后即可直接用 —— 问答 / 故障调查 / 成本分析 / Support 案例," "✅ Ready to use right after login — Q&A / investigation / cost analysis / Support cases,")"
  echo "     $(t "默认操作【部署账号】本身,无需任何额外配置。左侧菜单能看到" "operating on the [deploy account] itself by default, no extra config. The left menu shows")"
  echo "     $(t "通知 / 调查 / 成本 / 案例,以及「更多」里的 巡检 / 技能 / 管理(各自按权限显示)。" "Notifications / Investigation / Cost / Cases, plus Inspection / Skills / Admin under \"More\" (each shown per permission).")"
else
  # agent 没上线时这句"登录后即可直接用"是**假的** —— 别说。
  echo "  $(t "⚠ 上面的 Agent 问题修好之前,聊天只会回显,不要按下面的流程验收。" "⚠ Until the agent issue above is fixed, chat only echoes — do not sign off on the steps below yet.")"
fi
echo ""
# ─── 没装成本 MCP、但本账号已有就绪的 CUR:给一句定向提示(2026-10-13 用户建议) ───
# 方式 B 默认不装自建成本 MCP(COST_MCP_SELF_HOST=true 才装),交互流程也从不问;方式 A 的同一个
# 选择是开栈表单里的参数,用户必须划过它。于是「先用方式 A 试用 → 删掉(CUR 刻意保留)→ 再跑
# 方式 B」之后,「成本」页里那 4 张 CUR 报表悄悄消失,没有任何地方说为什么、怎么找回来
# (v1.0.31 在验证账号实测)。
# 🔴 只在三个条件**全中**时打印:没装自建、没接外部 server、且 cur-athena-status#<账号> 是 READY。
#    没有 CUR 的账号打这句就成了产品宣传 —— 噪音多了,真提示也没人看。
#    只读一次 DDB,读不到 / 没记录 / 不是 READY 一律不打印,也不影响部署结果。
if [ "${COST_MCP_SELF_HOST:-false}" != "true" ] && [ -z "$COST_AGENT_MCP_URL" ] && [ -n "$CDK_ACCOUNT" ]; then
  _hint_cur_json="$(aws dynamodb get-item --region "$DEPLOY_REGION" --table-name notiops-config \
    --key "{\"PK\":{\"S\":\"cur-athena-status#$CDK_ACCOUNT\"},\"SK\":{\"S\":\"STATUS\"}}" \
    --output json 2>/dev/null || true)"
  [ -n "$_hint_cur_json" ] || _hint_cur_json='{}'
  _hint_cur_state="$(echo "$_hint_cur_json" | python3 -c 'import json,sys; d=json.load(sys.stdin).get("Item",{}); print(d.get("status",{}).get("S",""))' 2>/dev/null || true)"
  _hint_cur_table="$(echo "$_hint_cur_json" | python3 -c 'import json,sys; d=json.load(sys.stdin).get("Item",{}); db=d.get("athena_database",{}).get("S",""); tb=d.get("athena_table",{}).get("S",""); print(f"{db}.{tb}" if db and tb else "")' 2>/dev/null || true)"
  if [ "$_hint_cur_state" = "READY" ]; then
    echo "  $(t "ℹ 本账号已有就绪的 CUR" "ℹ This account already has a ready CUR")${_hint_cur_table:+ ($(t "Athena 表 " "Athena table ")$_hint_cur_table)}$(t ",但这次没有部署查询它的成本 MCP server," ", but this run did not deploy the cost MCP server that queries it,")"
    echo "     $(t "所以「成本」页里没有那 4 张 CUR 报表(费用趋势 / Credit / 扩展支持 / Savings Plans),成本问题走 Cost Explorer 的聚合口径。" "so the Cost page has none of the 4 CUR reports (Cost Trend / Credits / Extended Support / Savings Plans); cost questions use Cost Explorer's aggregate view.")"
    echo "     $(t "要装就带上开关重跑(CUR 已就绪,不用再等 24 小时首次交付):" "To add it, re-run with the switch (the CUR is ready, so no 24-hour first-delivery wait):")"
    echo "       COST_MCP_SELF_HOST=true ./setup.sh"
    echo ""
  fi
fi
# ⚠ 这里必须单独说一句巡检看板在哪 —— 不说的话客户跑完 setup.sh 压根不知道有这个页面（入口
#    是 fail-CLOSED 的，只有拿到 nav:inspection 能力才显示；2026-10-10 起还收在默认收起的「更多」里），
#    于是整个 feature 交付了等于没交付。老的「巡检 & 报告」外链控制台已于 2026-09-04 退役，别再提它。
# ⚠ 目录名照 frontend/chat-app/src/components/InspectionDashboardBrowser.tsx 的 ENTRIES 抄，
#    并扣掉 api/inspection.ts::HIDDEN_KINDS 隐藏的那类（「配置检查」2026-08-31 起隐藏）。
#    「待处置」「巡检总览」只是老深链 id 的别名（LEGACY_TAB → 高负载），目录里没有这两页 ——
#    这里曾经列过它们，客户照着找不到，会以为部署没装全。
echo "  $(t "  📋 资源巡检看板(站内):" "  📋 Resource Inspection dashboard (in-app):")"
echo "     $(t "左侧「更多 → 巡检」→ 巡检发现(高负载 / 闲置与成本)· 配置(巡检范围 / 阈值与定时)。" "Left menu \"More → Inspection\" → Findings (High Load / Idle & Cost) · Settings (Scope / Thresholds & Schedule).")"
echo "     $(t "两类巡检默认都在每天 UTC 02:00(= 北京时间 10:00)跑;时刻可在「阈值与定时」页改。" "Both run types default to 02:00 UTC daily; change it on the \"Thresholds & Schedule\" page.")"
echo "     $(t "不想等:部署完直接在看板上点「跑高负载」/「跑闲置」,首轮结果跑完即可见。" "No need to wait: click \"Run high-load\" / \"Run idle\" on the dashboard right after deploying; the first results show once it finishes.")"
echo "     $(t "改排除清单 / 改执行时刻需要 action:inspection:scope / :schedule 权限(默认只有 admin 有)。" "Editing exclusions / schedule needs action:inspection:scope / :schedule (admin only by default).")"
echo "     $(t "出问题要立刻停:见 inspection/adapters/switches.py 顶部的 kill switch 命令(改 DDB 一行,不用重新部署)。" "To stop it immediately: see the kill switch commands atop inspection/adapters/switches.py (one DDB write, no redeploy).")"
echo ""
echo "  $(t "2️⃣  (可选)填 Bedrock API Key —— 跨账号调模型才需要:" "2️⃣  (Optional) Set a Bedrock API Key — only needed for cross-account model calls:")"
echo "      $(t "Web Chat 左侧「更多 → 管理」→「模型」→「凭证方式」选 Bedrock API Key,填入并保存。" "In Web Chat open \"More → Admin\" → \"Models\", set \"Credentials\" to Bedrock API key, paste it and save.")"
echo "      $(t "不填就保持默认的「IAM 角色」:Agent 用自己的运行时角色调本账号的 Bedrock 模型,不影响使用。" "Leave it on the default \"IAM role\": the Agent calls this account's Bedrock models with its own runtime role — works fine.")"
echo ""
if [ -n "$ENABLED_PLATFORMS" ]; then
  echo "  ┌──────────────────────────────────────────────────────────────────┐"
  echo "  $(t "  │ ⚠️  必做:填写 IM 机器人凭证(不填则 bot 完全无反应!)          │" "  │ ⚠️  REQUIRED: fill IM bot credentials (bot won't respond until you do!) │")"
  echo "  └──────────────────────────────────────────────────────────────────┘"
  echo "  $(t "  本次已部署 IM: " "  IM deployed this run: ")$ENABLED_PLATFORMS"
  echo "  $(t "  刚创建的凭证 Secret 是空的,必须填入你的机器人凭证,bot 才能连接。" "  The credential Secrets just created are EMPTY — you must fill in your bot credentials before the bot can connect.")"
  echo ""
  echo "  $(t "  【填法一】Web Chat 左侧「更多 → 管理」→「集成 IM」填入并保存。" "  [Option A] Web Chat left menu \"More → Admin\" → \"IM Integration\", fill in and save.")"
  # M2 之后没有可重启的 ECS 服务了:Webhook Lambda 每次冷启动都重新读 Secret,
  # 热容器最多带一个短 TTL 的缓存 —— 所以「填完等下一次调用」就是全部操作,
  # 不存在也不需要「重启服务」这一步。旧文案让客户去找一个不存在的 ECS 服务。
  echo "  $(t "  【填法二】直接更新 Secrets Manager(下方 Secret 名);Webhook Lambda 下次调用即生效,无需重启任何服务。" "  [Option B] Update Secrets Manager directly (secret names below); the webhook Lambda picks it up on its next invocation — nothing to restart.")"
  echo ""
  # 请求地址必须打印:客户下一步就是把它粘到飞书/Slack 控制台里。
  echo "  $(t "  ▸ 要粘进平台控制台的【请求地址 / Request URL】:" "  ▸ The Request URL to paste into the platform console:")"
  case "$ENABLED_PLATFORMS" in
    *feishu*) echo "  $(t "    · 飞书: " "    · Feishu: ")$FEISHU_WEBHOOK_URL" ;;
  esac
  case "$ENABLED_PLATFORMS" in
    *slack*)  echo "  $(t "    · Slack: " "    · Slack:  ")$SLACK_WEBHOOK_URL" ;;
  esac
  case "$ENABLED_PLATFORMS" in
    *dingtalk*)
      echo "  $(t "    · 钉钉: " "    · DingTalk: ")$DINGTALK_WEBHOOK_URL"
      echo "  $(t "      填在「机器人 → 消息接收模式 → 选 HTTP 模式 → 消息接收地址」。" "      Paste under \"Robot → Message receiving mode → pick HTTP mode → callback URL\".")"
      echo "  $(t "      钉钉**没有** URL challenge:保存时不会验证这个地址,填错了不会当场报错,只是机器人永远不回话。" "      DingTalk has NO URL challenge: saving does not verify the address, so a typo fails silently — the robot simply never replies.")" ;;
  esac
  echo ""
  case "$ENABLED_PLATFORMS" in
    *feishu*)
      echo "  $(t "  · 飞书 —— Secret: " "  · Feishu —— Secret: ")notiops/im-bot-feishu"
      echo "  $(t "      需填字段: app_id / app_secret(从飞书开放平台「凭证与基础信息」获取)。" "      Fields: app_id / app_secret (from Feishu Open Platform \"Credentials & Basic Info\").")"
      echo "  $(t "      Webhook 模式还要填 encrypt_key / verification_token(见下面的配置指南)。" "      Webhook mode also needs encrypt_key / verification_token (see the setup guide below).")" ;;
  esac
  case "$ENABLED_PLATFORMS" in
    *slack*)
      echo "  $(t "  · Slack —— Secret: " "  · Slack —— Secret: ")notiops/slack-bot-token $(t "和" "and") notiops/slack-signing-secret"
      echo "  $(t "      需填: Bot Token(OAuth & Permissions 页)和 Signing Secret(Basic Information 页)。" "      Fill: the Bot Token (OAuth & Permissions page) and the Signing Secret (Basic Information page).")"
      echo "  $(t "      ⚠️ 这两个 Secret 现在装的是 CDK 随机生成的值,不是空串 —— 忘了填不会报「为空」,而是报「密钥不对」。" "      ⚠️ Both secrets currently hold a CDK-generated random value, not an empty string — forgetting to fill them shows up as a wrong credential, not as an empty one.")" ;;
  esac
  case "$ENABLED_PLATFORMS" in
    *dingtalk*)
      echo "  $(t "  · 钉钉 —— Secret: " "  · DingTalk —— Secret: ")notiops/im-bot-dingtalk"
      echo "  $(t "      需填字段: app_key / app_secret(钉钉开放平台「应用开发 → 企业内部应用 → 凭证与基础信息」)。" "      Fields: app_key / app_secret (DingTalk Open Platform \"App development → Internal app → Credentials & Basic Info\").")"
      echo "  $(t "      验签用的就是 app_secret,不像 Slack 另有一个签名密钥 —— 只有这一个 Secret 要填。" "      The request signature is keyed with app_secret — unlike Slack there is no separate signing secret; this one secret is all you fill.")"
      echo "  $(t "      可选字段 webhook_url: 自定义机器人的推送地址,只给巡检广播 / 主动通知用(群里问答不需要)。" "      Optional field webhook_url: a custom-robot push address, used only for inspection broadcasts / proactive notifications (in-chat Q&A does not need it).")" ;;
  esac
  echo ""
  echo "  $(t "  ▸ 三个平台在控制台具体点哪几个开关、顺序为什么不能反、怎么回滚:" "  ▸ Which switches to flip in each platform's console, why the order matters, and how to roll back:")"
  echo "      $(t "docs/IM_WEBHOOK_SETUP.md" "docs/IM_WEBHOOK_SETUP.en.md")"
  echo "  $(t "    (飞书是「原地切换现有 App」,权限一条都不用加;Slack 和钉钉都是新建应用。" "    (Feishu is an in-place cutover of your existing app — no new scopes needed; Slack and DingTalk both need a new app.")"
  echo "  $(t "     飞书 / Slack 必须先把 Secret 填好,再去平台上保存请求地址 —— 反了 URL 校验必失败;" "     For Feishu / Slack, fill the secrets BEFORE saving the Request URL — the URL challenge fails otherwise;")"
  echo "  $(t "     钉钉没有 URL 校验这一步,但顺序反了同样白等 —— 机器人不报错,只是不回话。)" "     DingTalk has no URL challenge, but the wrong order still costs you a wait — the robot does not error, it just stays silent.)")"
elif [ "$LIVE_IM_STATE" = "live" ]; then
  # 上面那个「必做:填写 IM 机器人凭证」的框子是按 ENABLED_PLATFORMS 非空才打的,这是对的:
  # 本次没部署 IM 就没有新 bot 要填凭证。但**不能**顺着说成"未部署"—— 现网那套还在。
  echo "  $(t "3️⃣  ⚠️ IM 机器人 —— 本次没部署,但现网的 " "3️⃣  WARNING: IM bots — not deployed this run, but the live ")${LIVE_IM_PLATFORMS}$(t " 还在原地跑升级前的代码。" " is still in place, running pre-upgrade code.")"
  echo "      $(t "本次的 IM 修复对它不生效。要么重跑 ./setup.sh 在平台选择那步回车(让它跟着升级)," "None of this run's IM fixes apply to it. Either re-run ./setup.sh and press Enter at the platform step (so it gets upgraded),")"
  echo "      $(t "要么用 ./teardown.sh 真正删掉它 —— 别让它这么半挂着。" "or remove it for real with ./teardown.sh -- do not leave it half-hanging like this.")"
else
  echo "  $(t "3️⃣  (可选)IM 机器人 —— 本次未部署。" "3️⃣  (Optional) IM bots — not deployed this run.")"
  echo "      $(t "以后想加飞书 / Slack / 钉钉:重跑 ./setup.sh 选对应平台即可,无需重建其余资源。" "To add Feishu / Slack / DingTalk later: re-run ./setup.sh and pick the platform — no need to rebuild anything else.")"
fi
echo ""
# ⚠ 这一步原来教客户去老控制台「目标账户管理」手填 Role ARN、说「每天 00:00 UTC 扫描」。
#    老控制台（2026-09-04 退役）与那条 00:00 的采集（lambda1）都已随老 idle-detector 删除（efe1eec），
#    照做只会找不到入口。部署账号本身不需要任何配置，巡检默认就覆盖它。
echo "  $(t "4️⃣  (可选)接入其他 AWS 账号 —— 部署账号本身不用配,巡检 / 问答默认就覆盖它:" "4️⃣  (Optional) Onboard other AWS accounts — the deploy account itself needs nothing; inspection / chat cover it by default:")"
# ⚠ 两种模式能做的事不一样，不能一句话说完（R3 review）：单账号模式下 CDK 把
#    LOCKED_ACCOUNT_ID 写死成部署账号（web-chat-core.ts 的 orgSwitch），跨账号问答 /
#    调查 / 案例一律被拒；只有巡检刻意不走那道闸门。一键接入也只有 org 模式才有。
if [ "$ORG_MODE" = true ]; then
  echo "      $(t "Web Chat 左侧「更多 → 管理」→「账户」→「成员账号接入」一键接入(经 StackSets 下发成员账号的跨账号只读角色)。" "In Web Chat open \"More → Admin\" → \"Accounts\" → \"Member account onboarding\" for one-click onboarding (StackSets roll out the member cross-account read-only role).")"
  echo "      $(t "接入成功后,该账号自动进入每日巡检与跨账号问答 / 调查 / 案例,不用再回来改配置。" "Once onboarded, the account joins the daily inspection and cross-account chat / investigation / cases automatically.")"
else
  echo "      $(t "Web Chat 左侧「更多 → 管理」→「账户」→「手动接入账号」,生成 Launch Stack 链接,到成员账号里部署。" "In Web Chat open \"More → Admin\" → \"Accounts\" → \"Manual onboarding\": generate a Launch Stack link and deploy it in the member account.")"
  echo "      $(t "接入后该账号进入每日巡检,也能在 Web 上用「深度调查」/「DevOps 对话」去查。" "Once onboarded, the account joins the daily inspection and can be investigated on the web with \"Deep Dive\" / \"DevOps Chat\".")"
  echo "      $(t "IM、NotiOps 模型的对话、Support 案例和每日成本异常扫描要跨到它,需要多账号模式:" "Taking IM, NotiOps-model chat, Support cases and the daily cost-anomaly scan across to it needs multi-account mode:")"
  echo "      $(t "在组织管理账号(或 StackSets 委派管理员)上重跑 ./setup.sh --multi-account。" "re-run ./setup.sh --multi-account from the Organizations management account (or a StackSets delegated admin).")"
fi
echo "      $(t "不想扫的资源在「更多 → 巡检」→「巡检范围」里加排除。" "Exclude resources you don't want scanned under \"More → Inspection\" → \"Scope\".")"
echo ""
echo "  $(t "ℹ️  FinOps 的 DevOps Agent 调用成本卡需 CUR/Athena 数据源,首次部署后约 24h" "ℹ️  The FinOps DevOps Agent cost card needs the CUR/Athena data source; ~24h after first deploy")"
echo "      $(t "才有数据(占位卡片会先显示),其余 FinOps/Budget 数据即时可用。" "before data appears (a placeholder card shows first). All other FinOps/Budget data is available immediately.")"

echo ""
echo "  $(t "── ⚠️ Agent Space 重要提示 ──" "── ⚠️ Agent Space Important Note ──")"
echo "  $(t "CDK 在你账号下新建了一个 Agent Space:" "CDK created a new Agent Space in your account:")"
echo "    notiops-devops-${CDK_ACCOUNT:-<account>}"
echo "  $(t "bot 派发调查只用这一个 space, 与你账号下其他已有 space 完全隔离." "The bot dispatches investigations only to this space, fully isolated from any other spaces in your account.")"
echo ""
echo "  $(t "如果你之前在别的 Agent Space 配过:" "If you previously configured, in another Agent Space:")"
echo "    $(t "• 第三方 MCP server (Grafana / Datadog / PagerDuty / Slack / Jira / GitHub)" "• Third-party MCP servers (Grafana / Datadog / PagerDuty / Slack / Jira / GitHub)")"
echo "    $(t "• 自定义 Skill / Playbook" "• Custom Skills / Playbooks")"
echo "    $(t "• 扩展 IAM 数据源 (DB ReadOnly / S3 ReadOnly 等)" "• Extended IAM data sources (DB ReadOnly / S3 ReadOnly, etc.)")"
echo "    $(t "• 跨 region / 跨账号资源访问" "• Cross-region / cross-account resource access")"
echo "  $(t "这些配置 不会自动继承, 需要在新 space 里手动重配." "these are NOT inherited automatically — reconfigure them in the new space manually.")"
echo ""
echo "  $(t "详见 docs/DEPLOYMENT.md §5.3 部署后必读 — Agent Space 重新配置." "See docs/DEPLOYMENT.md §5.3 Post-deploy must-read — Agent Space reconfiguration.")"

echo ""
# 以前这里是「⚠️ 必做一步:去控制台 Configure web app」。现在 CDK 建 space 时就把
# Operator App(web app)开好了(notiops-backend-stack.ts 的 DevOpsAgentOperatorAppRole
# + operatorApp),所以这一步**不再需要客户手点**。留一句排错提示:老部署(本版本之前建的
# space)可能还没开过,症状就是下面那个报错。
echo "  $(t "── Web 应用(Operator App)已自动开好 ──" "── The web app (operator app) is enabled automatically ──")"
echo "  $(t "CDK 建 Agent Space 时已顺手开启 Operator App,你不需要再去控制台点 Configure web app." "CDK enables the operator app when it creates the agent space — you don't need to click Configure web app in the console.")"
echo "  $(t "如果发起调查时仍报 \"Invalid or unregistered domain\"(通常是本版本之前建的老 space):" "If starting an investigation still errors with \"Invalid or unregistered domain\" (usually a space created before this version):")"
echo "    $(t "进 DevOps Agent 控制台 → space(notiops-devops-${CDK_ACCOUNT:-<account>}) → Configure web app 点一次即可" "open the DevOps Agent console → space (notiops-devops-${CDK_ACCOUNT:-<account>}) → Configure web app, once")"
echo "        https://console.aws.amazon.com/aidevops/home#/agent-spaces"

echo ""
echo "  $(t "── DevOps Agent 多账户集成 ──" "── DevOps Agent Multi-Account Integration ──")"
DEVOPS_EVENT_BUS_ARN=$(jq -r ".[\"$STACK_NAME\"].DevOpsAgentEventBusArn" cdk-outputs.json 2>/dev/null || echo "N/A")
DEVOPS_BUS_JUDGEMENT=$(jq -r ".[\"$STACK_NAME\"].DevOpsAgentBusPolicyJudgement" cdk-outputs.json 2>/dev/null || echo "N/A")
ONBOARDING_BUCKET=$(jq -r ".[\"$STACK_NAME\"].DataBucketName" cdk-outputs.json 2>/dev/null || echo "N/A")
echo "  Custom Event Bus ARN:            $DEVOPS_EVENT_BUS_ARN"
echo "  $(t "总线跨账号判据:                  " "Bus cross-account judgement:           ")$DEVOPS_BUS_JUDGEMENT"
echo "  $(t "Onboarding 模板 S3 Bucket:       " "Onboarding template S3 Bucket:         ")$ONBOARDING_BUCKET"
echo ""
# 老的 Dashboard「DevOps Agent 账户配置」页已随老控制台于 2026-09-04 退役。现在这条路是 Web Chat
# 「管理 → 账户」卡片底部的「手动接入账号」（AdminPanel.tsx::CrossPayerSection）：回填的是
# member-devops-agent.yaml 的三个 Output（模板里没有叫 OnboardingPayload 的输出），按钮顺序是
# 「测试连接」在前、「保存并激活」在后（测试用的是输入框里的值，先测后存是成立的）。
#
# 🔴 分流**先说 org 规则，手动接入是「其余情况」**（与 docs/DEPLOYMENT.md §0.1.1 同一结构），
#    不能写成并列的「组织外 / 没有管理账号权限 / 非 --multi-account 时走手动接入」：委派管理员
#    部署的运维**字面上就没有**管理账号权限，按并列那句他会把组织内账号也拿去手动接入。
#    这段横幅不在 ORG_MODE 块里，--multi-account 也照打；而手动接入的链接写死
#    `param_CreateCollectionRole=yes`（member_accounts.mjs::generateLaunchStackUrl），会在
#    目标账号建 `notiops-idle-detection-role-<系统账号>` —— org 模式下同名角色已经由
#    member-account-onboarding.yaml（StackSet：OU auto-deployment / 一键接入）建过。
#    两边都建 ⇒ 后建的那个 EntityAlreadyExists、整栈回滚（member-devops-agent.yaml 里
#    CreateCollectionRole 的说明写着同一个警告）。
#    ⚠️ admin.xpayer.desc（i18n.ts）是手动接入那张卡片自己的说明，只列「组织外」和「同组织
#    但没有管理账号权限」两种，不是这里的分流依据 —— 这里照 DEPLOYMENT §0.1.1。
# 🔴 org 规则有一个例外：**组织管理账号本身**。委派管理员部署时它是列表里普通的一行，但
#    「一键接入」不渲染（AdminPanel.tsx 的 `!a.isOrgManagementAccount`；BFF 的
#    assertStackSetTargetable 也拒），只能走手动接入。不写这个例外，横幅就和上面 ORG 检测段
#    那条 ⚠（同一次运行里先打）给出相反的指令，而且横幅这条对它根本做不到。
#    从管理账号自己部署时没有这一行（它就是部署账号，列表里排除了），例外不适用也不冲突。
# ⚠️「一键关联」不是要点的一步：一键接入成功后 BFF 自动接着做第二步关联
#    （member_accounts.mjs::onboardStatus → associateDevopsAgent；列表加载的服务端对账也走这条），
#    按钮只在第二步徽标既不是「调查能力已启用」也不是「关联中」时出现，是重试入口。
#    写成「再点一键关联」会让人去找一个通常不在的按钮。
# ⚠️「详见」指 DEPLOYMENT §0.1.1，别指 USER_GUIDE §6.4：后者只有两句话、没有步骤，
#    还把读者转回部署文档。
echo "  $(t "新增业务账户流程: " "To onboard a new business account:")"
echo "    $(t "1. (不需要重新部署本栈 —— 判据与账号无关)" "1. (No redeploy of this stack needed - the judgement is account-agnostic)")"
echo "    $(t "2. 按 --multi-account 部署时,组织内账号在 Web Chat 左侧「更多 → 管理」→「账户」→「成员账号接入」点「一键接入」,成功后「第二步: DevOps Agent」关联会自动接着做(那一行出现「一键关联」时点它重试)。别对这些账号走手动接入 —— 它建的采集角色和 StackSets 下发的同名,撞名会整栈回滚" "2. In a --multi-account deployment, organization accounts use \"Onboard\" in Web Chat under \"More → Admin\" → \"Accounts\" → \"Member account onboarding\"; the \"Step 2: DevOps Agent\" association then runs by itself (if an \"Associate\" button shows up on that row, click it to retry). Do not use Manual onboarding for these accounts: its collection role has the same name as the one StackSets creates, and the clash rolls the whole stack back")"
echo "       $(t "例外是组织管理账号本身:委派管理员部署时它那一行没有「一键接入」,只能走第 3 步的手动接入(只走这一条,别再手工部 infra/member-account-onboarding.yaml)" "The exception is the organization's management account itself: in a delegated-admin deployment its row has no \"Onboard\", so it goes through Manual onboarding in step 3 (that alone; do not also deploy infra/member-account-onboarding.yaml by hand)")"
echo "    $(t "3. 其余情况(账号不在本组织、没有管理账号权限,或未按 --multi-account 部署):Web Chat 左侧「更多 → 管理」→「账户」→「手动接入账号」,输入账号 ID →「生成链接」,把 Launch Stack 链接发给客户" "3. In every other case (the account is outside this organization, you lack management-account access, or the deployment is not --multi-account): in Web Chat open \"More → Admin\" → \"Accounts\" → \"Manual onboarding\", enter the account ID → \"Generate link\", then send the Launch Stack link to the customer")"
echo "    $(t "4. 客户用该账号部署 CFN → 把 Stack Outputs 里的 AgentSpaceId / TriggerRoleArn / InspectionAgentSpaceId 回填到同一处 →「测试连接」→「保存并激活」" "4. The customer deploys the CFN in that account → you paste AgentSpaceId / TriggerRoleArn / InspectionAgentSpaceId from its Stack Outputs back into the same form → \"Test connection\" → \"Save & activate\"")"
echo "  $(t "详见 docs/DEPLOYMENT.md §0.1.1" "See docs/DEPLOYMENT.en.md §0.1.1")"

# ─── Organizations 模式: StackSets 批量下发成员账号资源 ───
# 一个 StackSet 同时完成: 只读采集角色 + DevOps Agent 事件转发 + (可选)PHD 事件转发。
# auto-deployment 开启后, 新账号加入目标 OU 会自动完成接入(仍需在 Web Chat
# 「管理 → 账户」页登记 regions 才会被采集;老控制台的「账户接入」页已于 2026-09-04 退役)。
if [ "$ORG_MODE" = true ]; then
  echo ""
  echo "$(t "─── Organizations 模式: 成员账号资源下发(StackSets) ───" "─── Organizations Mode: Member-Account Rollout (StackSets) ───")"
  MEMBER_TEMPLATE="$PROJECT_ROOT/infra/member-account-onboarding.yaml"
  STACKSET_NAME="notiops-member-onboarding"

  # 🔴 **这两行赋值必须在参数数组之前。** bash 数组在赋值那一刻就展开 ——
  #    引用一个还没赋值的变量**不报错**（本脚本有 `set -e` 但没有 `set -u`），
  #    静默变空串。
  #
  #    2026-08-30 就是这么错过一次：参数数组按 `STACKSET_NAME=` 这个锚点插在
  #    它下面，而这两行赋值在**更下面** ⇒ `DevOpsEventBusArn` 传空串。
  #    而模板里那个参数**无 Default 且有 AllowedPattern**（空串不匹配）⇒
  #      · CFN 在 `create-stack-set` 就拒 → `set -e` 让脚本**停在这里**，
  #        后面 DA 的 StackSet 与 OU 下发全都不跑 ⇒「一键接入」与
  #        「一键关联」两步都失败（各报找不到 StackSet）
  #      · 或 CFN 推迟到 `create-stack-instances` 才校验 → StackSet 建成、
  #        脚本打印「✓ 已创建」，而每个成员账号的实例异步失败，
  #        脚本那时打的是「✓ 已提交(异步执行)」
  #
  #    ⚠️ `bash -n` 抓不到（语法合法）。真正钉住它的是
  #      `tests/test_member_template_inspection_space.py::
  #       test_StackSet_参数展开后不能有空值` —— 它把这一段**真跑一遍**
  #      再查展开后的值。
  MEMBER_BUS_ARN="arn:aws:events:${DEPLOY_REGION}:${CDK_ACCOUNT}:event-bus/notiops-devops-events"
  MEMBER_PHD_ARN=""
  if [ "$ENABLE_PHD" != "false" ]; then
    MEMBER_PHD_ARN="arn:aws:sns:${DEPLOY_REGION}:${CDK_ACCOUNT}:phd-events"
  fi

  # ⚠️ 这道守卫**抓不到上面那个顺序问题**（它跑的时候变量已经赋值了，空串
  #    早就烙进数组）—— 我实测确认过。它管的是另一类：变量真的算出来是空的
  #    （比如 `CDK_ACCOUNT` 没解析出来）。留着是因为那种情况的失败位置
  #    （第 2 步的 stack instance）离原因很远。
  for _v in DEPLOY_REGION CDK_ACCOUNT ORG_ID MEMBER_BUS_ARN; do
    eval "_val=\$$_v"
    [ -n "$_val" ] || { echo "  BUG: $_v 为空，拒绝创建 StackSet（空参数会让成员账号接入静默失败）" >&2; exit 1; }
  done

  # ─── 这个 StackSet 的参数 ───
  #
  # 🔴 **PrimaryRegion 此前从不传**（2026-08-30 补）。
  #
  #    模板的 Default 是 `us-east-1`，而 `IsPrimaryRegion` 控制两件事：
  #      · IAM 角色只在主区建一次（IAM 是全局资源）
  #      · `DevOpsEventsForwardRole`（转发角色）
  #    而转发**规则** `DevOpsEventsForwardRule` **没有**这个条件。
  #
  #    ⇒ 客户的 regions 不含 us-east-1 时：角色不建、规则照建、
  #      规则的 RoleArn 是手拼字符串、指向一个不存在的角色
  #      ⇒ 转发静默失败。只有 EventBridge 的 FailedInvocations 指标，
  #        我们这侧零信号 —— 表现是「那个账号的判读一直空着」。
  #
  # ⚠️ 手动接入那条路（`member_accounts.mjs` 的 `generateCollectionStackUrl`）
  #    一直是传 `param_PrimaryRegion` 的 —— **只有 StackSet 这条漏了**。
  ONBOARD_SS_PARAMS=(
    "ParameterKey=SystemAccountId,ParameterValue=$CDK_ACCOUNT"
    "ParameterKey=DevOpsEventBusArn,ParameterValue=$MEMBER_BUS_ARN"
    "ParameterKey=PhdSnsTopicArn,ParameterValue=$MEMBER_PHD_ARN"
    "ParameterKey=OrganizationId,ParameterValue=$ORG_ID"
    "ParameterKey=PrimaryRegion,ParameterValue=$DEPLOY_REGION"
  )

  # 1. 开启 StackSets 与 Organizations 的可信访问。
  #
  # 🔴 **这里有两个独立的开关，只开一个不够**（2026-08-31 实测踩到）：
  #
  #    ```
  #    Organizations 侧   enable-aws-service-access
  #                       --service-principal member.org.stacksets.cloudformation.amazonaws.com
  #    CloudFormation 侧  cloudformation activate-organizations-access   ← 此前漏了
  #    ```
  #
  #    只开第一个时 `describe-organizations-access` 仍然是 **DISABLED**，
  #    而 `create-stack-set --permission-model SERVICE_MANAGED` 报
  #      ValidationError: You must enable organizations access to operate
  #                       a service managed stack set
  #    ⇒ `set -e` 让脚本**停在这里**，后面 DA 的 StackSet 与 OU 下发都不跑。
  #
  #    实测现场最误导的一点：Organizations 侧的列表里
  #    member.org.stacksets… **已经在了**（第一条调用成功了），而 CFN 侧是
  #    DISABLED —— 所以只看第一条会以为没问题。
  #
  # ⚠️ 两条都**只有管理账号能调** —— 所以委派管理员模式下**直接跳过**，不是"调了忽略
  #    错误"。原因不是省一次调用，而是别让现场以为"脚本已经帮我开好了"：委派管理员
  #    这条路上可信访问**必须**由管理账号预先开好（注册委派管理员本身就要求它已开），
  #    真没开时唯一正确的动作是回管理账号跑那两条命令，而不是在当前账号重试。
  #    与 `infra/lambda/preflight/index.py::_activate_org_access` 同一口径。
  #
  #    校验仍然照做（`describe-organizations-access` 委派管理员可调，带 --call-as）：
  #    真的没开时下面 create-stack-set 会报上面那个 ValidationError，而那句话**不提**
  #    该调 activate-organizations-access。所以这里把状态与补救命令打出来。
  #
  # ⚠️ API 形状已查官方文档核实：`activate-organizations-access` **无参数**
  #    （boto3 `activate_organizations_access()`）。
  if [ "$STACKSET_CALL_AS" = "SELF" ]; then
    aws organizations enable-aws-service-access \
      --service-principal member.org.stacksets.cloudformation.amazonaws.com 2>/dev/null || true
    aws cloudformation activate-organizations-access --region "$DEPLOY_REGION" 2>/dev/null || true
  fi

  _ORG_ACCESS=$(aws cloudformation describe-organizations-access $SS_CALL_AS \
    --region "$DEPLOY_REGION" --query Status --output text 2>/dev/null || echo UNKNOWN)
  if [ "$_ORG_ACCESS" = "ENABLED" ]; then
    echo "  $(t "✓ StackSets 与 Organizations 的可信访问已激活" "✓ Trusted access between StackSets and Organizations is active")"
  else
    echo "  $(t "⚠ StackSets 的 Organizations 可信访问状态: " "⚠ StackSets Organizations access status: ")$_ORG_ACCESS"
    echo "    $(t "下一步 create-stack-set 大概率会报 'You must enable organizations access'。" "The next create-stack-set will likely fail with 'You must enable organizations access'.")"
    echo "    $(t "请用**组织管理账号**执行下面两条，然后重跑本脚本:" "Run these from the **organization management account**, then re-run this script:")"
    echo "      aws cloudformation activate-organizations-access --region $DEPLOY_REGION"
    echo "      aws organizations enable-aws-service-access \\"
    echo "        --service-principal member.org.stacksets.cloudformation.amazonaws.com"
  fi

  # 2. 创建或更新 StackSet(SERVICE_MANAGED + auto-deployment)
  if aws cloudformation describe-stack-set --stack-set-name "$STACKSET_NAME" $SS_CALL_AS \
       --region "$DEPLOY_REGION" >/dev/null 2>&1; then
    echo "  $(t "检测到已有 StackSet, 更新模板/参数..." "Existing StackSet detected, updating template/parameters...")"
    # 🔴 **继承客户自己改过的 `EnableSupportCaseWrite`**（案例多账号，2026-09-07）。
    #
    #    `update-stack-set --parameters` 传的是**完整**列表，列表里没有的参数
    #    **回落到模板 Default**（不是"保持原值"）。这个参数的 Default 是 `true`，
    #    所以一个把它改成 `false` 的客户，只要我们下次升级就会被静默改回 `true`
    #    —— 客户做过的安全决定被产品升级推翻，而现场没有任何提示。
    #
    #    也不能用 `UsePreviousValue=true`：从老模板升上来的那一次，这个参数在既有
    #    StackSet 里压根不存在，CFN 直接 ValidationError("has no previous value")，
    #    第一次升级就整块失败。所以只能 describe 一次、**存在才继承**。
    #    与 `infra/lambda/stager/index.py::_PRESERVE_MEMBER_PARAMS` 同一口径。
    _prev_scw=$(aws cloudformation describe-stack-set --stack-set-name "$STACKSET_NAME" $SS_CALL_AS \
      --region "$DEPLOY_REGION" \
      --query "StackSet.Parameters[?ParameterKey=='EnableSupportCaseWrite']|[0].ParameterValue" \
      --output text 2>/dev/null || true)
    if [ -n "$_prev_scw" ] && [ "$_prev_scw" != "None" ]; then
      ONBOARD_SS_PARAMS+=("ParameterKey=EnableSupportCaseWrite,ParameterValue=$_prev_scw")
      echo "  $(t "保留既有 EnableSupportCaseWrite=" "Keeping existing EnableSupportCaseWrite=")$_prev_scw"
    fi
    # 🔴 `--operation-preferences`（2026-11-05 多账号审查 C-7）：不带的话是 AWS 默认的
    #    FailureToleranceCount=0 / MaxConcurrentCount=1 —— 一个成员实例升级失败，这个 Region
    #    后面的成员全停在旧模板，脚本照样打「✓ 已更新」，新权限按账号随机缺失。与
    #    create-stack-instances（下面）和 stager（一键部署那条路）同一组值。
    _ss_op=$(aws cloudformation update-stack-set \
      --stack-set-name "$STACKSET_NAME" $SS_CALL_AS \
      --template-body "file://$MEMBER_TEMPLATE" \
      --parameters "${ONBOARD_SS_PARAMS[@]}" \
      --capabilities CAPABILITY_NAMED_IAM \
      --operation-preferences FailureTolerancePercentage=100,MaxConcurrentPercentage=100,RegionConcurrencyType=PARALLEL \
      --region "$DEPLOY_REGION" --query OperationId --output text) \
      && { echo "  $(t "✓ StackSet 已更新(既有实例将随 operation 滚动更新)" "✓ StackSet updated (existing instances roll out with the operation)")"
           echo "    $(t "查看每个成员的结果: " "Per-member results: ")aws cloudformation list-stack-set-operation-results --stack-set-name $STACKSET_NAME --operation-id $_ss_op $SS_CALL_AS --region $DEPLOY_REGION"; } \
      || echo "  $(t "⚠ StackSet 更新失败(可能有进行中的 operation, 稍后重跑 setup.sh 即可)" "⚠ StackSet update failed (an operation may be in progress; just re-run setup.sh later)")"
  else
    echo "  $(t "创建 StackSet: " "Creating StackSet: ")$STACKSET_NAME"
    aws cloudformation create-stack-set \
      --stack-set-name "$STACKSET_NAME" $SS_CALL_AS \
      --description "NotiOps member account onboarding (readonly role + event forwarding)" \
      --template-body "file://$MEMBER_TEMPLATE" \
      --parameters "${ONBOARD_SS_PARAMS[@]}" \
      --capabilities CAPABILITY_NAMED_IAM \
      --permission-model SERVICE_MANAGED \
      --auto-deployment Enabled=true,RetainStacksOnAccountRemoval=false \
      --region "$DEPLOY_REGION" >/dev/null
    echo "  $(t "✓ StackSet 已创建" "✓ StackSet created")"
  fi

  # 2b. DevOps Agent 关联 StackSet(Phase 2)：成员账号独立 Agent Space + Trigger Role。
  #     不开 auto-deployment、不批量下发 —— space 有独立成本/配置，按账号做第二步关联时才
  #     创建实例：Web Chat「管理 → 账户」页一键接入成功后 BFF 自动接着做
  #     （member_accounts.mjs::onboardStatus → associateDevopsAgent），那一行的「一键关联」
  #     只是没成功时的重试入口。
  DA_TEMPLATE="$PROJECT_ROOT/infra/member-devops-agent.yaml"
  DA_STACKSET_NAME="notiops-member-devops-agent"

  # ─── 这个 StackSet 的参数 ───
  #
  # 🔴 **CreateCollectionRole 必须显式传 no**（2026-08-30 补）。
  #
  #    模板的 Default 是 `"yes"`，而 org 这条路上采集角色
  #    `notiops-cross-account-role-<系统账号>` 由**另一份**模板
  #    （上面那个 `notiops-member-onboarding` StackSet）负责建。
  #
  #    两份都建 → `EntityAlreadyExists`（IAM 角色是全局资源，而那个名字里只有
  #    **系统**账号、不含成员账号）→ 第二步「一键关联」**整栈 rollback**
  #      ⇒ `devopsAgentAssocStatus` 写 `onboarding_status="failed"`
  #      ⇒ `accounts._is_active` 把 failed 排除 ⇒ 那个账号**永不进**
  #        `enabled_accounts()` ⇒ 巡检侧零信号
  #      ⇒ 唯一的线索是管理页第二步显示 failed
  #
  # ⚠️ `member-devops-agent.yaml` 的注释把责任推给「客户在控制台选 no」——
  #    而 StackSet 这条路**没有人去选**，走的是模板 Default。
  #
  # ⚠️ `DevOpsEventBusArn` 刻意**不传**（模板 Default 是空串）：org 账号的
  #    转发规则由 onboarding 那份建，两份都建会让同一批事件被投两次
  #    （callback 跑两遍、双份 Bedrock 摘要，且不报错）。
  DA_SS_PARAMS=(
    "ParameterKey=SystemAccountId,ParameterValue=$CDK_ACCOUNT"
    "ParameterKey=OrganizationId,ParameterValue=$ORG_ID"
    "ParameterKey=CreateCollectionRole,ParameterValue=no"
  )

  if aws cloudformation describe-stack-set --stack-set-name "$DA_STACKSET_NAME" $SS_CALL_AS \
       --region "$DEPLOY_REGION" >/dev/null 2>&1; then
    # `--operation-preferences`：同上（审查 C-7）。
    _da_op=$(aws cloudformation update-stack-set \
      --stack-set-name "$DA_STACKSET_NAME" $SS_CALL_AS \
      --template-body "file://$DA_TEMPLATE" \
      --parameters "${DA_SS_PARAMS[@]}" \
      --capabilities CAPABILITY_NAMED_IAM \
      --operation-preferences FailureTolerancePercentage=100,MaxConcurrentPercentage=100,RegionConcurrencyType=PARALLEL \
      --region "$DEPLOY_REGION" --query OperationId --output text) \
      && { echo "  $(t "✓ DevOps Agent StackSet 已更新" "✓ DevOps Agent StackSet updated")"
           echo "    $(t "查看每个成员的结果: " "Per-member results: ")aws cloudformation list-stack-set-operation-results --stack-set-name $DA_STACKSET_NAME --operation-id $_da_op $SS_CALL_AS --region $DEPLOY_REGION"; } \
      || echo "  $(t "⚠ DevOps Agent StackSet 更新失败(可能有进行中的 operation)" "⚠ DevOps Agent StackSet update failed (an operation may be in progress)")"
  else
    aws cloudformation create-stack-set \
      --stack-set-name "$DA_STACKSET_NAME" $SS_CALL_AS \
      --description "NotiOps member DevOps Agent onboarding (agent space + trigger role)" \
      --template-body "file://$DA_TEMPLATE" \
      --parameters "${DA_SS_PARAMS[@]}" \
      --capabilities CAPABILITY_NAMED_IAM \
      --permission-model SERVICE_MANAGED \
      --auto-deployment Enabled=false \
      --region "$DEPLOY_REGION" >/dev/null
    echo "  $(t "✓ DevOps Agent StackSet 已创建(之后在 Web Chat「更多 → 管理」→「账户」对账号点「一键接入」,成功后「第二步: DevOps Agent」关联自动接着做;那一行出现「一键关联」时点它重试)" "✓ DevOps Agent StackSet created (later, once \"Onboard\" succeeds for an account under Web Chat \"More → Admin\" → \"Accounts\", the \"Step 2: DevOps Agent\" association follows by itself; if an \"Associate\" button shows up on that row, click it to retry)")"
  fi

  # 3. 选择部署目标 OU(留空 = 跳过批量下发, 之后在 Web Chat「管理 → 账户」页逐账号接入)
  ORG_TARGET_OUS="${ORG_TARGET_OUS:-}"
  if [ -z "$ORG_TARGET_OUS" ]; then
    echo ""
    echo "  $(t "输入要批量接入的 OU ID(如 ou-abcd-12345678; 根 r-abcd = 全组织; 逗号分隔)。" "Enter OU IDs to onboard in bulk (e.g. ou-abcd-12345678; root r-abcd = entire org; comma-separated).")"
    echo "  $(t "留空跳过 —— 之后可在 Web Chat「更多 → 管理」→「账户」→「成员账号接入」逐账号一键接入。" "Leave empty to skip — you can onboard accounts one-by-one later in Web Chat under \"More → Admin\" → \"Accounts\" → \"Member account onboarding\".")"
    read -p "  Target OU IDs: " ORG_TARGET_OUS
  fi
  if [ -n "$ORG_TARGET_OUS" ]; then
    ORG_TARGET_OUS=$(echo "$ORG_TARGET_OUS" | tr ';' ',' | tr ' ' ',' | tr -s ',' | sed 's/^,//;s/,$//')
    echo "  $(t "下发 Stack Instances 到: " "Deploying Stack Instances to: ")$ORG_TARGET_OUS(region: $DEPLOY_REGION)"
    OU_JSON=$(echo "$ORG_TARGET_OUS" | awk -F',' '{printf "["; for(i=1;i<=NF;i++){printf "%s\"%s\"", (i>1?",":""), $i}; printf "]"}')
    # 🔴 委派管理员部署（工具账号 ≠ 管理账号）时，Target OU / 根会包含部署账号自己 ——
    #    onboarding 栈落在部署账号上，它的两条转发规则让部署账号的每次调查出两张报告卡、
    #    每个 Health 事件推两条（2026-11-05 多账号审查 C-8）。管理账号部署不受影响
    #    （SERVICE_MANAGED 从不下发到管理账号），所以只在 DELEGATED_ADMIN 时排除。
    #    模板里另有一道 `NotSystemAccount` 条件兜底。
    TARGETS_JSON="{\"OrganizationalUnitIds\":$OU_JSON}"
    if [ -n "$SS_CALL_AS" ] && [ -n "$CDK_ACCOUNT" ]; then
      TARGETS_JSON="{\"OrganizationalUnitIds\":$OU_JSON,\"AccountFilterType\":\"DIFFERENCE\",\"Accounts\":[\"$CDK_ACCOUNT\"]}"
      echo "  $(t "（排除部署账号自己: " "(excluding the deployment account itself: ")$CDK_ACCOUNT)"
    fi
    aws cloudformation create-stack-instances \
      --stack-set-name "$STACKSET_NAME" $SS_CALL_AS \
      --deployment-targets "$TARGETS_JSON" \
      --regions "$DEPLOY_REGION" \
      --operation-preferences FailureTolerancePercentage=100,MaxConcurrentPercentage=100,RegionConcurrencyType=PARALLEL \
      --region "$DEPLOY_REGION" >/dev/null \
      && echo "  $(t "✓ 已提交(异步执行, 可在 CloudFormation StackSets 控制台查看进度)" "✓ Submitted (runs asynchronously; track progress in the CloudFormation StackSets console)")" \
      || echo "  $(t "⚠ 提交失败(常见原因: 目标 OU 已有实例或有进行中的 operation)" "⚠ Submission failed (common causes: target OU already has instances, or an operation is in progress)")"
    echo "  $(t "⚠ 注意: StackSet 只创建账号内资源;各账号仍需在 Web Chat「更多 → 管理」→「账户」→「成员账号接入」" "⚠ Note: StackSet only creates in-account resources; each account still needs to be registered in Web Chat under \"More → Admin\" → \"Accounts\" → \"Member account onboarding\"")"
    echo "     $(t "登记(选择采集 region)后才会进入巡检/成本采集范围。" "(choosing the collection region) before it enters the inspection/cost-collection scope.")"
  else
    echo "  $(t "跳过批量下发。之后可在 Web Chat「更多 → 管理」→「账户」→「成员账号接入」逐账号一键接入。" "Skipping bulk rollout. Onboard accounts one-by-one later in Web Chat under \"More → Admin\" → \"Accounts\" → \"Member account onboarding\".")"
  fi

  # 4. (可选) Security Hub 组织聚合 —— 把部署账号设为 Security Hub 委派管理员并创建
  #    Finding Aggregator(ALL_REGIONS)。之后安全态势看板在部署账号一次 GetFindings
  #    即可看到全组织发现(优于逐账号 AssumeRole 扇出);逐账号 ?account= 视角仍可用于下钻。
  SH_ORG_AGG="${SH_ORG_AGG:-}"
  if [ -z "$SH_ORG_AGG" ]; then
    echo ""
    read -p "  $(t "启用 Security Hub 组织聚合(委派管理员=部署账号)? [y/N]: " "Enable Security Hub org aggregation (delegated admin = deploy account)? [y/N]: ")" SH_ORG_AGG
  fi
  case "$SH_ORG_AGG" in
    [yY]*)
      aws organizations enable-aws-service-access \
        --service-principal securityhub.amazonaws.com 2>/dev/null || true
      if aws securityhub enable-organization-admin-account \
           --admin-account-id "$CDK_ACCOUNT" --region "$DEPLOY_REGION" 2>/dev/null; then
        echo "  $(t "✓ 部署账号已设为 Security Hub 委派管理员" "✓ Deploy account set as Security Hub delegated administrator")"
      else
        echo "  $(t "⚠ 设置委派管理员未成功(可能已设置 / 缺权限 / SH 未开通), 跳过" "⚠ Could not set delegated administrator (may already be set / lacking permission / SH not enabled), skipping")"
      fi
      if aws securityhub create-finding-aggregator \
           --region-linking-mode ALL_REGIONS --region "$DEPLOY_REGION" >/dev/null 2>&1; then
        echo "  $(t "✓ Finding Aggregator 已创建(ALL_REGIONS)" "✓ Finding Aggregator created (ALL_REGIONS)")"
      else
        echo "  $(t "ℹ Finding Aggregator 已存在或创建失败, 跳过" "ℹ Finding Aggregator already exists or creation failed, skipping")"
      fi
      ;;
    *) echo "  $(t "跳过 Security Hub 组织聚合(安全态势看板走逐账号 ?account= 视角)" "Skipping Security Hub org aggregation (the Security posture dashboard uses per-account ?account= views)")" ;;
  esac
fi

# ─── 两个接入模板同步到数据桶（**不在 ORG_MODE 块里**）────────────────────
#
# 🔴 2026-08-30 把这段从 `if [ "$ORG_MODE" = true ]` 块里**挪了出来**。
#
#    它原本在块内，而它自己的注释写着：「那条路径恰恰是 partner-resold /
#    **非 org** 客户唯一的接入方式」—— 也就是说它**修在了自己点名的那个场景
#    永远进不去的地方**。非 org 部署（或忘了 `--multi-account`）时模板压根不
#    同步，点「生成部署链接」报 `config_error: template not found`。
#
#    BFF 的「手动接入账号」流程（`generateLaunchStackUrl` /
#    `generateCollectionStackUrl`）会先试从 Lambda 包里读模板，读不到就从这里
#    拿 —— 而 Lambda 包只打 `bff/web-chat`，**不含 `infra/`**，所以 S3 这份是
#    唯一来源。手动接入与 org 模式无关，同步也不该有关。
#
# ⚠️ 此前没有任何自动化：DA 模板是 2026-08-21 手工传上去的，采集模板压根
#    没传过。
#
# ⚠️ 桶的生命周期规则删的是 `onboarding/` 前缀（规则名虽然叫
#    expire-onboarding-templates-7d），`onboarding-templates/` 不受影响。
if [ -n "${DATA_BUCKET:-}" ] || DATA_BUCKET="notiops-data-${CDK_ACCOUNT}-${DEPLOY_REGION}"; then
  for _tmpl in member-devops-agent.yaml member-account-onboarding.yaml; do
    if aws s3 cp "$PROJECT_ROOT/infra/$_tmpl" \
         "s3://$DATA_BUCKET/onboarding-templates/$_tmpl" \
         --content-type "text/yaml; charset=utf-8" \
         --region "$DEPLOY_REGION" >/dev/null 2>&1; then
      echo "  $(t "✓ 接入模板已同步: $_tmpl" "✓ Onboarding template synced: $_tmpl")"
    else
      echo "  $(t "⚠ 接入模板同步失败: $_tmpl —— 「手动接入账号」的生成链接会报 template not found" "⚠ Failed to sync onboarding template: $_tmpl — Manual onboarding's link generation will report template not found")"
    fi
  done
fi

if [ "$ENABLE_PHD" != "false" ]; then
echo ""
echo "  $(t "── PHD 事件跨账号转发 ──" "── PHD Cross-Account Event Forwarding ──")"
echo "  PHD SNS Topic: $PHD_SNS_TOPIC"
if [ -n "$PHD_LINKED_ACCOUNTS" ]; then
echo "  $(t "跨账号监控:    " "Cross-account monitoring: ")$PHD_LINKED_ACCOUNTS"
fi
echo "  $(t "在 Linked Account 中部署 PHD 事件转发: " "Deploy PHD event forwarding in each Linked Account:")"
echo "    ./setup.sh --phd"
echo "  $(t "或指定 ARN 非交互部署: " "Or deploy non-interactively with an explicit ARN:")"
echo "    PHD_SNS_TOPIC_ARN=$PHD_SNS_TOPIC ./setup.sh --phd"
fi
echo ""
