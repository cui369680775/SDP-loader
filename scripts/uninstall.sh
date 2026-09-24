#!/usr/bin/env bash
# ==============================================================================
# SDP 性能压测 Agent 一键卸载与清理脚本
# ==============================================================================
set -euo pipefail

echo "=================================================="
echo "    SDP 性能压测 Agent 一键卸载与清理"
echo "=================================================="

if [ "$(id -u)" -ne 0 ]; then
  echo "[错误] 卸载需要 root 权限，请使用 sudo ./uninstall.sh 执行。" >&2
  exit 1
fi

echo ">> 正在停止并禁用 sdp-perf-agent 服务..."
systemctl stop sdp-perf-agent 2>/dev/null || true
systemctl disable sdp-perf-agent 2>/dev/null || true

rm -f /etc/systemd/system/sdp-perf-agent.service
systemctl daemon-reload 2>/dev/null || true

echo ">> 正在清理 Agent 安装目录..."
rm -rf /opt/quic-remote
rm -rf /etc/sdp-perf-agent

echo ">> 正在检查并清理可能残留的虚拟网络命名空间..."
if command -v ip >/dev/null 2>&1; then
  for ns in $(ip netns list 2>/dev/null | awk '$1 ~ /^sdp-client-/ {print $1}'); do
    echo "   清理命名空间: $ns"
    ip netns delete "$ns" 2>/dev/null || true
  done
fi

echo ""
echo "=================================================="
echo "    [成功] SDP Agent 已彻底卸载并清理完毕！"
echo "=================================================="
