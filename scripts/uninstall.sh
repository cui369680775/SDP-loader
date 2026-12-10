#!/usr/bin/env bash
# ==============================================================================
# SDP 性能压测平台卸载与清理脚本
#
# Agent 支持两种安装形态（与 install-agent.sh 保持一致）：
#   - root 安装     : /opt/quic-remote + /etc/sdp-perf-agent + systemd 服务
#   - --user-mode 安装: $HOME/quic-remote（纯当前用户，无 systemd，无需管理员）
# Linux Web Manager 默认安装为：/opt/sdp-perf（含 config/manager.env）+ systemd 服务。
#
# 非 root 运行时会自动清理当前用户的 user-mode 安装；只有系统级残留
# （systemd 单元、安装目录、环境文件、防火墙规则、netns）才提示需要 sudo。
# ==============================================================================
set -uo pipefail

usage() {
  cat <<'USAGE'
用法: ./uninstall.sh [选项]

  --agent              只清理 Agent（默认）
  --manager            只清理 Linux Web Manager
  --all                同时清理 Manager 和 Agent（包根目录 uninstall-linux.sh 默认）
  --user-mode          只清理当前用户的 Agent user-mode 安装（$HOME/quic-remote）
  --install-dir <dir>  清理指定 Agent 安装目录（可重复传入）
  --manager-dir <dir>  清理指定 Manager 安装目录（默认 /opt/sdp-perf，优先从 systemd 单元识别）
  --all-users          root 专用：清理 /home 下所有用户的 quic-remote 安装
  --keep-config        保留 Agent 配置目录
  --keep-data          保留 Manager 的 manager-data（许可证、历史、登录配置和证书）
  --keep-tuning        保留内核调优文件（/etc/sysctl.d、limits.d）
  -h, --help           显示本帮助

直接运行 dist 内脚本时，不带参数只清 Agent；sudo bash uninstall-linux.sh 会清 Manager 和 Agent。
USAGE
}

ROOT_INSTALL_DIR="/opt/quic-remote"
ROOT_CONFIG_DIR="/etc/sdp-perf-agent"
SERVICE_UNIT="/etc/systemd/system/sdp-perf-agent.service"
MANAGER_APP_NAME="sdp-perf-manager"
MANAGER_INSTALL_DIR="/opt/sdp-perf"
MANAGER_CONFIG_FILE="/opt/sdp-perf/config/manager.env"
MANAGER_LEGACY_CONFIG_FILE="/etc/sdp-perf-manager.env"
MANAGER_SERVICE_UNIT="/etc/systemd/system/sdp-perf-manager.service"
AGENT_MODE=1
MANAGER_MODE=0
MANAGER_DIR_EXPLICIT=0
USER_MODE=0
ALL_USERS=0
KEEP_CONFIG=0
KEEP_DATA=0
KEEP_TUNING=0
declare -a TARGET_DIRS=()
declare -a EXTRA_DIRS=()

while [ "$#" -gt 0 ]; do
  case "$1" in
    --agent) AGENT_MODE=1; MANAGER_MODE=0; shift ;;
    --manager) AGENT_MODE=0; MANAGER_MODE=1; shift ;;
    --all) AGENT_MODE=1; MANAGER_MODE=1; shift ;;
    --user-mode) USER_MODE=1; shift ;;
    --install-dir) EXTRA_DIRS+=("${2:-}"); shift 2 ;;
    --manager-dir) MANAGER_INSTALL_DIR="${2:-}"; MANAGER_DIR_EXPLICIT=1; shift 2 ;;
    --all-users) ALL_USERS=1; shift ;;
    --keep-config) KEEP_CONFIG=1; shift ;;
    --keep-data) KEEP_DATA=1; shift ;;
    --keep-tuning) KEEP_TUNING=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知选项: $1" >&2; usage >&2; exit 4 ;;
  esac
done

IS_ROOT=0
[ "$(id -u)" -eq 0 ] && IS_ROOT=1

echo "=================================================="
echo "    SDP 性能压测平台卸载与清理"
echo "=================================================="

# 目录安全防护：拒绝删除关键系统目录和用户主目录本身
is_safe_dir() {
  case "$1" in
    ""|"/"|"/opt"|"/usr"|"/usr/local"|"/etc"|"/var"|"/run"|"/home"|"/root") return 1 ;;
    "$HOME") return 1 ;;
  esac
  return 0
}

looks_like_install_dir() {
  [ -d "$1" ] || return 1
  [ -f "$1/quic-remote-agent" ] || [ -f "$1/quic-remote-agent.exe" ] || [ -f "$1/manifest.json" ] || [ -f "$1/agent.yaml" ] || [ -f "$1/agent.pid" ]
}

stop_agent_process() {
  local dir="$1"
  if [ -f "$dir/agent.pid" ]; then
    local pid
    pid="$(cat "$dir/agent.pid" 2>/dev/null || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      sleep 1
      kill -9 "$pid" 2>/dev/null || true
      echo "   已停止进程 pid=$pid"
    fi
    rm -f "$dir/agent.pid"
  fi
  # user-mode 是 nohup 起的，没有 systemd 兜底，按目录匹配收尾（含 Categraf 等子进程）。
  stop_processes_under_dir "$dir"
  sleep 1
  stop_processes_under_dir "$dir" KILL
}

stop_processes_under_dir() {
  local dir="$1"
  local signal="${2:-TERM}"
  local pid
  local pids
  pids="$(pgrep -f -- "${dir%/}/" 2>/dev/null || true)"
  for pid in $pids; do
    [ -n "$pid" ] || continue
    [ "$pid" = "$$" ] && continue
    [ "$pid" = "${PPID:-}" ] && continue
    kill "-$signal" "$pid" 2>/dev/null || true
  done
}

looks_like_manager_install_dir() {
  [ -d "$1" ] || return 1
  [ -f "$1/quic-agent-manager" ] || [ -f "$1/install-manager.sh" ] || [ -f "$1/web/index.html" ]
}

remove_manager_firewall_rule() {
  local port="${SDP_MANAGER_PORT:-}"
  if [ -f "$MANAGER_CONFIG_FILE" ]; then
    local configured
    configured="$(sed -n 's/^SDP_MANAGER_PORT=//p' "$MANAGER_CONFIG_FILE" | head -n 1)"
    [ -n "$configured" ] && port="$configured"
  fi
  case "$port" in
    ""|*[!0-9]*) return 0 ;;
  esac
  if command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
    firewall-cmd --permanent --remove-port="${port}/tcp" >/dev/null 2>&1 || true
    firewall-cmd --reload >/dev/null 2>&1 || true
    echo "   已移除 firewalld 端口规则: ${port}/tcp"
  elif command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    ufw delete allow "${port}/tcp" >/dev/null 2>&1 || true
    echo "   已移除 ufw 端口规则: ${port}/tcp"
  fi
}

uninstall_manager() {
  if [ "$MANAGER_DIR_EXPLICIT" = 0 ] && [ -f "$MANAGER_SERVICE_UNIT" ]; then
    local manager_bin
    manager_bin="$(sed -n 's/^ExecStart=\([^[:space:]]*\).*/\1/p' "$MANAGER_SERVICE_UNIT" | head -n 1)"
    case "$manager_bin" in
      *quic-agent-manager)
        MANAGER_INSTALL_DIR="$(dirname "$manager_bin")"
        ;;
    esac
  fi
  MANAGER_CONFIG_FILE="$MANAGER_INSTALL_DIR/config/manager.env"
  if ! is_safe_dir "$MANAGER_INSTALL_DIR"; then
    echo "   [跳过] Manager 路径不安全: $MANAGER_INSTALL_DIR"
    return 0
  fi

  echo ">> 正在停止并禁用 $MANAGER_APP_NAME 服务..."
  systemctl stop "$MANAGER_APP_NAME" 2>/dev/null || true
  systemctl disable "$MANAGER_APP_NAME" 2>/dev/null || true
  stop_processes_under_dir "$MANAGER_INSTALL_DIR"
  sleep 1
  stop_processes_under_dir "$MANAGER_INSTALL_DIR" KILL

  remove_manager_firewall_rule
  rm -f "$MANAGER_SERVICE_UNIT" "$MANAGER_CONFIG_FILE" "$MANAGER_LEGACY_CONFIG_FILE"

  if [ -d "$MANAGER_INSTALL_DIR" ] && looks_like_manager_install_dir "$MANAGER_INSTALL_DIR"; then
    echo "   清理 Manager 安装目录: $MANAGER_INSTALL_DIR"
    if [ "$KEEP_DATA" = 1 ] && [ -d "$MANAGER_INSTALL_DIR/manager-data" ]; then
      find "$MANAGER_INSTALL_DIR" -mindepth 1 -maxdepth 1 ! -name 'manager-data' -exec rm -rf {} + 2>/dev/null || true
      echo "   已保留 Manager 数据目录: $MANAGER_INSTALL_DIR/manager-data"
    else
      rm -rf "$MANAGER_INSTALL_DIR"
    fi
  else
    echo "   [跳过] 不是 Manager 安装目录（不存在或已清理）: $MANAGER_INSTALL_DIR"
  fi
  systemctl daemon-reload 2>/dev/null || true
}

remove_install_dir() {
  local dir="$1"
  if ! is_safe_dir "$dir"; then
    echo "   [跳过] 路径不安全: $dir"
    return 0
  fi
  # 进程清理不能被"目录看起来不像安装目录"挡掉：标记文件可能已被手工删除或被上次
  # 卸载的残留，而 Agent/iperf3 进程还在跑。按目录匹配先停干净，再判断是否删目录。
  stop_agent_process "$dir"
  if ! looks_like_install_dir "$dir"; then
    echo "   [跳过] 不是 Agent 安装目录（不存在或已清理）: $dir"
    return 0
  fi
  echo "   清理安装目录: $dir"
  if [ "$KEEP_CONFIG" = 1 ] && [ -f "$dir/agent.yaml" ]; then
    find "$dir" -mindepth 1 -maxdepth 1 ! -name 'agent.yaml' -exec rm -rf {} + 2>/dev/null || true
    echo "   已保留配置: $dir/agent.yaml"
    return 0
  fi
  rm -rf "$dir"
}

if [ "$AGENT_MODE" = 1 ] && [ "$USER_MODE" = 0 ]; then
  TARGET_DIRS+=("$ROOT_INSTALL_DIR")
  if [ "$IS_ROOT" = 1 ] && [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ]; then
    SUDO_HOME="$(getent passwd "$SUDO_USER" 2>/dev/null | cut -d: -f6 || true)"
    [ -n "$SUDO_HOME" ] && TARGET_DIRS+=("$SUDO_HOME/quic-remote")
  fi
fi
TARGET_DIRS+=("$HOME/quic-remote")
if [ "$AGENT_MODE" = 1 ] && [ "$ALL_USERS" = 1 ]; then
  if [ "$IS_ROOT" = 1 ]; then
    for home in /home/*; do
      [ -d "$home" ] && TARGET_DIRS+=("$home/quic-remote")
    done
  else
    echo "[提示] --all-users 需要 root 权限，已忽略。"
  fi
fi
for dir in "${EXTRA_DIRS[@]:-}"; do
  [ -n "$dir" ] && TARGET_DIRS+=("$dir")
done

if [ "$AGENT_MODE" = 1 ]; then
  echo ">> 正在清理 Agent 安装文件..."
  for dir in "${TARGET_DIRS[@]}"; do
    [ -n "$dir" ] && remove_install_dir "$dir"
  done
fi


# ---------------------------------------------------------------------------
# 内核调优回滚
#
# install-agent.sh / the Agent itself persist two files:
#   /etc/sysctl.d/zz-sdp-perf-agent.conf   (older installs: 99-sdp-perf-agent.conf)
#   /etc/security/limits.d/99-sdp-agent.conf
# Both are applied at boot and both outlive an uninstall, so a recycled host
# keeps a lowered fs.nr_open and can fail to mount /boot and /home on its next
# reboot (SDP node 192.168.91.202, 2026-10-25).
#
# The removal is deliberately conservative, because the same knobs may have
# been tuned by the software under test:
#   * only the well-known paths above are touched
#   * the file must carry our marker, otherwise it is somebody else's and is
#     left alone
#   * no attempt is made to "restore" old values. We never recorded them, and a
#     guessed rollback is worse than leaving a raised limit in place. Dropping
#     our file returns the knob to the kernel default, which is always >= our
#     floor.
#   * /etc/sysctl.conf, /etc/sysctl.d/* other than ours, /usr/lib/sysctl.d and
#     the test program's own config are never read or modified
# ---------------------------------------------------------------------------
remove_kernel_tuning() {
  # Both names are ours: "zz-" is current (it has to sort after the vendor's
  # kylin.conf, see install-agent.sh) and "99-" is what older installs wrote.
  local sysctl_file="/etc/sysctl.d/zz-sdp-perf-agent.conf"
  local legacy_sysctl_file="/etc/sysctl.d/99-sdp-perf-agent.conf"
  local limits_file="/etc/security/limits.d/99-sdp-agent.conf"
  local removed=0

  if [ "$KEEP_TUNING" = 1 ]; then
    echo "   已按 --keep-tuning 保留内核调优文件"
    return 0
  fi

  for candidate in "$sysctl_file" "$legacy_sysctl_file"; do
    [ -f "$candidate" ] || continue
    # Marker check: a file at this path that we did not write is not ours.
    if grep -q "SDP Performance.*Agent" "$candidate" 2>/dev/null; then
      rm -f "$candidate" && echo "   已删除调优文件: $candidate"
      removed=1
    else
      echo "   [跳过] 文件无 SDP 标记，可能是其他程序写入: $candidate"
    fi
  done

  if [ -f "$limits_file" ]; then
    # limits.d entries carry no marker; recognise our exact body instead.
    if grep -qx "\* soft nofile 1048576" "$limits_file" 2>/dev/null &&
       grep -qx "root hard nproc 512000" "$limits_file" 2>/dev/null; then
      rm -f "$limits_file" && echo "   已删除调优文件: $limits_file"
      removed=1
    else
      echo "   [跳过] 文件内容不是 SDP Agent 写入的: $limits_file"
    fi
  fi

  if [ "$removed" = 1 ]; then
    # Re-read the remaining configuration so the running kernel drops our
    # lowered ceilings immediately (fs.nr_open and friends).
    sysctl --system >/dev/null 2>&1 || true
    echo "   已重载 sysctl 配置，当前 fs.nr_open=$(cat /proc/sys/fs/nr_open 2>/dev/null)"
  fi
}

if [ "$IS_ROOT" = 1 ]; then
  if [ "$MANAGER_MODE" = 1 ]; then
    uninstall_manager
  fi

  if [ "$AGENT_MODE" = 1 ]; then
    echo ">> 正在停止并禁用 sdp-perf-agent 服务..."
    systemctl stop sdp-perf-agent 2>/dev/null || true
    systemctl disable sdp-perf-agent 2>/dev/null || true
    rm -f "$SERVICE_UNIT"
    systemctl daemon-reload 2>/dev/null || true
  fi

  if [ "$AGENT_MODE" = 1 ] && [ "$KEEP_CONFIG" = 0 ] && [ -d "$ROOT_CONFIG_DIR" ]; then
    echo ">> 正在清理配置目录: $ROOT_CONFIG_DIR"
    rm -rf "$ROOT_CONFIG_DIR"
  fi

  echo ">> 正在回滚内核调优配置..."
  remove_kernel_tuning

  echo ">> 正在检查并清理可能残留的虚拟网络命名空间..."
  if command -v ip >/dev/null 2>&1; then
    for ns in $(ip netns list 2>/dev/null | awk '$1 ~ /^sdp-client-/ {print $1}'); do
      echo "   清理命名空间: $ns"
      ip netns delete "$ns" 2>/dev/null || true
    done
  fi
else
  echo "[提示] 当前不是 root：系统级残留（systemd 服务、安装目录、环境文件、防火墙规则、netns 命名空间、内核调优文件）未清理。"
  if [ -e "$ROOT_INSTALL_DIR" ] || [ -e "$SERVICE_UNIT" ] || [ -d "$ROOT_CONFIG_DIR" ] || [ -e "$MANAGER_INSTALL_DIR" ] || [ -e "$MANAGER_SERVICE_UNIT" ] || [ -e "$MANAGER_CONFIG_FILE" ] || [ -e "$MANAGER_LEGACY_CONFIG_FILE" ]; then
    echo "       检测到系统级安装痕迹，请改用: sudo ./uninstall.sh"
  else
    echo "       本次已清理当前用户（$(id -un)）的 user-mode 安装。"
  fi
fi

echo ""
echo "=================================================="
echo "    [完成] SDP 性能压测平台卸载清理结束"
echo "=================================================="
