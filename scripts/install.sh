#!/usr/bin/env bash
# ==============================================================================
# SDP 性能压测 Agent 离线一键部署脚本
# ==============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"

echo "=================================================="
echo "    SDP 性能压测 Agent 离线一键部署"
echo "=================================================="

# 默认控制中心地址（打包时自动注入当前主控机 IP:18081；执行时留空将自动使用此地址）
DEFAULT_MANAGER_URL="http://172.11.3.16:18081"

# 默认预设安全 Token（Manager 与 Agent 约定一致，开箱即通，永不失效）
DEFAULT_TOKEN="sdp-perf-token-2026"

MANAGER_URL=""
TOKEN=""
MODE="reverse"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --manager-url) MANAGER_URL="${2:-}"; shift 2 ;;
    --token) TOKEN="${2:-}"; shift 2 ;;
    --mode) MODE="${2:-}"; shift 2 ;;
    -h|--help)
      echo "用法: sudo ./install.sh [MANAGER_URL] [TOKEN]"
      echo "直接运行（推荐，全自动接入本机）: sudo ./install.sh"
      echo "指定其他控制中心地址:             sudo ./install.sh http://192.168.91.50:18081"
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
        echo "未知参数: $1" >&2; exit 1
      fi
      ;;
  esac
done

if [ -z "$MANAGER_URL" ]; then
  MANAGER_URL="${SDP_MANAGER_URL:-$DEFAULT_MANAGER_URL}"
fi

if [ -z "$MANAGER_URL" ]; then
  read -r -p "请输入 Manager 控制中心地址 (例如 http://172.11.3.16:18081): " input_url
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
echo ">> 接入凭证: $TOKEN"
echo ""

export SDP_AGENT_ENROLLMENT_TOKEN="$TOKEN"
export SDP_AGENT_TOKEN="$TOKEN"

chmod +x "$ROOT/install-agent.sh" "$ROOT/quic-remote-agent" "$ROOT/agentctl" "$ROOT/quic-loader" "$ROOT/business-loader" "$ROOT/seed-loader" "$ROOT/wg-loader" 2>/dev/null || true
if [ -f "$ROOT/iperf3" ]; then
  chmod +x "$ROOT/iperf3" 2>/dev/null || true
fi

"$ROOT/install-agent.sh" --manager-url "$MANAGER_URL" --mode "$MODE"

echo ""
echo "=================================================="
echo "    [成功] SDP Agent 已完成安装并已成功连接 Manager！"
echo "=================================================="
