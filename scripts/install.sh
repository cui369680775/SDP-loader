#!/usr/bin/env bash
# ==============================================================================
# SDP 性能压测 Agent 离线一键部署脚本
# ==============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"

echo "=================================================="
echo "    SDP 性能压测 Agent 离线一键部署"
echo "=================================================="

# 默认控制中心地址（打包时自动注入当前主控机 IP:60443；执行时留空将自动使用此地址）
# Web 模式默认启用自签名 TLS，因此使用 https；Manager 以 -web-insecure 启动时请改 http。
DEFAULT_MANAGER_URL="https://172.11.3.16:60443"

# 默认预设安全 Token（Manager 与 Agent 约定一致，开箱即通，永不失效）
DEFAULT_TOKEN="sdp-perf-token-2026"

MANAGER_URL=""
TOKEN=""
MODE="reverse"
AGENT_NAME=""
INSTALL_DIR=""
CONFIG_PATH=""
LISTEN=""
USER_MODE=0
EXTRA_ARGS=()

usage_cn() {
  cat <<'EOF'
SDP 性能压测 Agent 离线一键部署脚本

用法:
  sudo ./install.sh [选项] [MANAGER_URL] [TOKEN]

常用示例:
  # 全自动接入本机（推荐，需要 sudo）
  sudo ./install.sh

  # 指定控制中心地址
  sudo ./install.sh https://192.168.91.50:60443

  # 无 sudo 的个人账号（监控/mock 节点专用，装到家目录）
  ./install.sh --manager-url https://172.11.3.16:60443 --user-mode --name srv-monitor-01

可用参数:
  --manager-url <地址>   控制中心地址，例如 https://172.11.3.16:60443
                         也可用位置参数直接写地址。
  --token <凭证>         接入凭证。缺省用内置默认值 sdp-perf-token-2026，
                         也可用环境变量 SDP_AGENT_ENROLLMENT_TOKEN / SDP_AGENT_TOKEN 覆盖。
  --mode <模式>          连接模式：reverse（默认，反向连接，目标机无需开入向端口）
                         或 direct（直连）。
  --name <名称>          Agent 显示名，缺省用本机 hostname。
  --role <用途>          允许用途，可重复传，例如 --role monitor_collector。
                         缺省：load_generator network_client network_server。
  --label <键=值>        Agent 标签，可重复传，例如 --label zone=shanghai-a。
  --install-dir <目录>   二进制安装目录。sudo 模式缺省 /opt/quic-remote；
                         用户态缺省 $HOME/quic-remote。
  --config <文件>        配置文件路径。sudo 模式缺省 /etc/sdp-perf-agent/agent.yaml；
                         用户态缺省 <安装目录>/agent.yaml。
  --listen <地址>        Agent 监听地址，缺省 :60442。同一台机器装多个 Agent
                         时必须错开，例如 --listen 127.0.0.1:18081。
  --user-mode            用户态安装（免 sudo）：二进制与配置全部放在安装
                         目录内，用 nohup 后台运行代替 systemd，不做内核调优
                         与系统包安装。适合只有个人账号的监控/mock 节点。
                         注意：用户态不支持 WireGuard 命名空间客户端池与
                         内核调优，发压节点仍需 sudo 安装。
  -h, --help             显示本帮助并退出。

环境变量:
  SDP_MANAGER_URL              等价于 --manager-url。
  SDP_AGENT_ENROLLMENT_TOKEN   首次接入凭证，优先级高于 --token。
  SDP_AGENT_TOKEN              已有 Agent 凭证，优先级低于 ENROLLMENT_TOKEN。
  SDP_AGENT_MODE               等价于 --mode（仅 install-agent.sh 直接调用时）。
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --manager-url) MANAGER_URL="${2:-}"; shift 2 ;;
    --token) TOKEN="${2:-}"; shift 2 ;;
    --mode) MODE="${2:-}"; shift 2 ;;
    --name) AGENT_NAME="${2:-}"; EXTRA_ARGS+=("--name" "${2:-}"); shift 2 ;;
    --role) EXTRA_ARGS+=("--role" "${2:-}"); shift 2 ;;
    --label) EXTRA_ARGS+=("--label" "${2:-}"); shift 2 ;;
    --install-dir) INSTALL_DIR="${2:-}"; EXTRA_ARGS+=("--install-dir" "${2:-}"); shift 2 ;;
    --config) CONFIG_PATH="${2:-}"; EXTRA_ARGS+=("--config" "${2:-}"); shift 2 ;;
    --listen) LISTEN="${2:-}"; EXTRA_ARGS+=("--listen" "${2:-}"); shift 2 ;;
    --user-mode) USER_MODE=1; EXTRA_ARGS+=("--user-mode"); shift ;;
    -h|--help)
      usage_cn
      exit 0
      ;;
    http://*|https://*)
      MANAGER_URL="$1"; shift
      if [ "$#" -gt 0 ] && [[ "$1" != --* ]]; then
        TOKEN="$1"; shift
      fi
      ;;
    *)
      if [ -z "$MANAGER_URL" ]; then
        MANAGER_URL="$1"; shift
      else
        echo "未知参数: $1" >&2
        echo "可用参数请执行: ./install.sh -h" >&2
        exit 1
      fi
      ;;
  esac
done

if [ -z "$MANAGER_URL" ]; then
  MANAGER_URL="${SDP_MANAGER_URL:-$DEFAULT_MANAGER_URL}"
fi

if [ -z "$MANAGER_URL" ]; then
  read -r -p "请输入 Manager 控制中心地址 (例如 https://172.11.3.16:60443): " input_url
  MANAGER_URL="${input_url:-$DEFAULT_MANAGER_URL}"
fi

if [ -z "$MANAGER_URL" ]; then
  echo "[错误] 必须提供 Manager 地址才能完成注册。" >&2
  exit 1
fi

if [[ "$MANAGER_URL" != http://* && "$MANAGER_URL" != https://* ]]; then
  MANAGER_URL="http://$MANAGER_URL"
fi

if [ -z "$TOKEN" ]; then
  TOKEN="${SDP_AGENT_ENROLLMENT_TOKEN:-${SDP_AGENT_TOKEN:-$DEFAULT_TOKEN}}"
fi

echo ">> 控制中心: $MANAGER_URL"
echo ">> 连接模式: $MODE (反向连接无需目标机开入向端口)"
echo ">> 接入凭证: 已配置（值不输出）"
echo ""

export SDP_AGENT_ENROLLMENT_TOKEN="$TOKEN"
export SDP_AGENT_TOKEN="$TOKEN"

if [ -z "${BASH_SOURCE[0]:-}" ] || [ ! -f "$ROOT/install-agent.sh" ]; then
  BOOTSTRAP_BASE="${MANAGER_URL:-$DEFAULT_MANAGER_URL}"
  if [ -z "$BOOTSTRAP_BASE" ]; then
    echo "[错误] 脚本未携带控制中心地址，无法拉取离线包。" >&2
    echo "       请下载离线包后在解压目录内执行: sudo ./install.sh" >&2
    exit 1
  fi
  if ! command -v curl >/dev/null 2>&1; then
    echo "[错误] 未找到 curl，无法拉取离线包。" >&2
    echo "       请下载离线包后在解压目录内执行: sudo ./install.sh" >&2
    exit 1
  fi
  BOOTSTRAP_DIR="$(mktemp -d)"
  trap 'rm -rf "$BOOTSTRAP_DIR"' EXIT
  echo ">> 当前目录没有离线包，正在按组件检查更新: $BOOTSTRAP_BASE"
  # Manager 默认使用自签名证书：https 下载必须带 -k，否则连 bootstrap.sh 都拉不下来。
  CURL_TLS=()
  case "$BOOTSTRAP_BASE" in
    https://*) CURL_TLS=(-k) ;;
  esac
  if ! curl -fsSL "${CURL_TLS[@]}" "$BOOTSTRAP_BASE/api/bundle/bootstrap.sh" -o "$BOOTSTRAP_DIR/bootstrap.sh"; then
    echo "[错误] 拉取在线安装脚本失败: $BOOTSTRAP_BASE/api/bundle/bootstrap.sh" >&2
    exit 1
  fi
  bash "$BOOTSTRAP_DIR/bootstrap.sh" --manager-url "$MANAGER_URL" --mode "$MODE" "${EXTRA_ARGS[@]}"
  exit 0
fi

chmod +x "$ROOT/install-agent.sh" "$ROOT/quic-remote-agent" "$ROOT/agentctl" "$ROOT/quic-loader" "$ROOT/business-loader" "$ROOT/seed-loader" "$ROOT/wg-loader" 2>/dev/null || true
if [ -f "$ROOT/iperf3" ]; then
  chmod +x "$ROOT/iperf3" 2>/dev/null || true
fi

if [ -n "$AGENT_NAME" ]; then
  echo ">> 显示名: $AGENT_NAME"
fi
if [ -n "$INSTALL_DIR" ]; then
  echo ">> 安装目录: $INSTALL_DIR"
fi
if [ "$USER_MODE" = 1 ]; then
  echo ">> 安装模式: 用户态（免 sudo，监控/mock 节点）"
fi

"$ROOT/install-agent.sh" --manager-url "$MANAGER_URL" --mode "$MODE" "${EXTRA_ARGS[@]}"

echo ""
echo "=================================================="
echo "    [成功] SDP Agent 已完成安装并已成功连接 Manager！"
echo "=================================================="
