#!/usr/bin/env bash
set -euo pipefail

# SDP 性能测试平台 - Manager（Web 模式）安装脚本
#
# 在解压后的 Linux 包目录里执行：
#   sudo bash ./install-manager.sh
#
# 常用参数：
#   --port <端口>       监听端口，默认 60443
#   --bind <地址>       监听地址，默认 0.0.0.0
#   --dir <目录>        安装目录，默认 /opt/sdp-perf
#   --license <文件>   许可证文件（可选；不传则登录后在页面导入）
#   --user <账号>       Web 登录账号，默认 admin
#   --secret <密码>     Web 登录密码（默认首次安装时随机生成并写入配置文件）
#   --no-auth           关闭登录（仅限受控隔离网络）
#   --no-firewall       不自动放行防火墙端口
#
# 安装完成后访问 https://<本机IP>:<端口>/ 。首次访问需在浏览器里确认自签名证书。

APP_NAME="sdp-perf-manager"
DEFAULT_PORT=60443
DEFAULT_DIR="/opt/sdp-perf"
SERVICE_FILE="/etc/systemd/system/${APP_NAME}.service"
LEGACY_ENV_FILE="/etc/${APP_NAME}.env"
ENV_FILE=""

PORT="${SDP_MANAGER_PORT:-$DEFAULT_PORT}"
BIND="${SDP_MANAGER_BIND:-0.0.0.0}"
INSTALL_DIR="${SDP_MANAGER_DIR:-$DEFAULT_DIR}"
LICENSE_SOURCE=""
WEB_USER="admin"
WEB_SECRET=""
WEB_SECRET_EXPLICIT=0
NO_AUTH=0
OPEN_FIREWALL=1

usage() {
  sed -n '3,20p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="${2:?missing value for --port}"; shift 2 ;;
    --bind) BIND="${2:?missing value for --bind}"; shift 2 ;;
    --dir) INSTALL_DIR="${2:?missing value for --dir}"; shift 2 ;;
    --license) LICENSE_SOURCE="${2:?missing value for --license}"; shift 2 ;;
    --user) WEB_USER="${2:?missing value for --user}"; shift 2 ;;
    --secret) WEB_SECRET="${2:?missing value for --secret}"; WEB_SECRET_EXPLICIT=1; shift 2 ;;
    --no-auth) NO_AUTH=1; shift ;;
    --no-firewall) OPEN_FIREWALL=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数：$1" >&2; usage >&2; exit 2 ;;
  esac
done

CONFIG_DIR="$INSTALL_DIR/config"
ENV_FILE="$CONFIG_DIR/manager.env"

if [ "$(id -u)" -ne 0 ]; then
  echo "请用 sudo 运行：sudo $0 $*" >&2
  exit 1
fi

SRC="$(cd "$(dirname "$0")" && pwd)"
for required in quic-agent-manager sdp-perf-mcp web/index.html; do
  if [ ! -e "$SRC/$required" ]; then
    echo "安装包不完整，缺少：$SRC/$required" >&2
    echo "请先解压完整的 tar.gz 包，并在解压目录里执行本脚本。" >&2
    exit 1
  fi
done

# 先停旧服务并把本机 Agent 一并收走，再覆盖正在运行的二进制。Linux 对已执行
# 文件做原地覆盖会返回 Text file busy；旧脚本先 cp 后 stop，现场升级必然失败。
if systemctl is-active --quiet "$APP_NAME" 2>/dev/null; then
  echo ">> 停止现有 $APP_NAME 服务以执行升级"
  systemctl stop "$APP_NAME"
  sleep 1
fi
if command -v ss >/dev/null 2>&1; then
  if ss -H -ltn "sport = :$PORT" 2>/dev/null | grep -q .; then
    echo "端口 $PORT 仍被占用，无法安全覆盖旧版本：" >&2
    ss -H -ltnp "sport = :$PORT" >&2 || true
    echo "请确认旧 Manager/本机 Agent 已停止，或改用 --port <其它端口>。" >&2
    exit 1
  fi
fi

mkdir -p "$INSTALL_DIR/manager-data" "$INSTALL_DIR/remote-jobs" "$CONFIG_DIR"

# 1. 许可证：可选。Web 模式允许先启动，登录后在页面导入。
LICENSE_PATH="$INSTALL_DIR/manager-data/license.dat"
if [ -n "$LICENSE_SOURCE" ]; then
  if [ ! -f "$LICENSE_SOURCE" ]; then
    echo "许可证不存在：$LICENSE_SOURCE" >&2
    exit 1
  fi
  install -m 0600 "$LICENSE_SOURCE" "$LICENSE_PATH"
fi

# 2. 复制安装包内容（保留已有的 manager-data）。
if [ "$SRC" != "$INSTALL_DIR" ]; then
  shopt -s dotglob
  for item in "$SRC"/*; do
    base="$(basename "$item")"
    [ "$base" = "manager-data" ] && continue
    cp -a "$item" "$INSTALL_DIR/"
  done
  shopt -u dotglob
fi

for executable in \
  quic-agent-manager sdp-perf-mcp quic-remote-agent quic-loader business-loader seed-loader \
  wg-loader wireguard-go iperf3 agentctl sdp-perf \
  run-manager.sh run-agent.sh install.sh install-agent.sh uninstall.sh; do
  [ -f "$INSTALL_DIR/$executable" ] && chmod 0755 "$INSTALL_DIR/$executable"
done
for metadata in manifest.json SHA256SUMS VERSION.txt README-AGENT.txt; do
  [ -f "$INSTALL_DIR/$metadata" ] && chmod 0644 "$INSTALL_DIR/$metadata"
done
for asset_dir in web assets samples wireguard-compat linux-rpms; do
  [ -d "$INSTALL_DIR/$asset_dir" ] && chmod -R u=rwX,go=rX "$INSTALL_DIR/$asset_dir"
done

# 3. 环境文件与 systemd 服务。
CREDENTIAL_FILE="$INSTALL_DIR/manager-data/web-auth.json"
# 凭证文件是登录密码的唯一真源；页面改过密码后，env 里的初始值已经过期。
# 只有显式 --secret 才重置它，重装不会把页面改过的密码冲掉。
if [ "$WEB_SECRET_EXPLICIT" = "1" ]; then
  rm -f "$CREDENTIAL_FILE"
  echo ">> 已按 --secret 重置登录凭证"
fi
if [ -z "$WEB_SECRET" ] && [ -f "$ENV_FILE" ]; then
  WEB_SECRET="$(sed -n 's/^SDP_WEB_SECRET=//p' "$ENV_FILE" | head -n 1)"
fi
if [ -z "$WEB_SECRET" ] && [ -f "$LEGACY_ENV_FILE" ]; then
  WEB_SECRET="$(sed -n 's/^SDP_WEB_SECRET=//p' "$LEGACY_ENV_FILE" | head -n 1)"
fi
if [ -z "$WEB_SECRET" ]; then
  WEB_SECRET="$(head -c 32 /dev/urandom | base64 | tr -d '=+/' | cut -c 1-20)"
fi
PASSWORD_HINT="$WEB_SECRET"
if [ -f "$CREDENTIAL_FILE" ]; then
  PASSWORD_HINT="沿用已保存的凭证（重置请加 --secret 或删除 manager-data/web-auth.json）"
fi
if [ "$NO_AUTH" = "1" ]; then
  PASSWORD_HINT="登录已关闭（--no-auth）"
fi
# 用 printf 而不是 heredoc：用户传入的密码若含 $ 或反引号，heredoc 会做二次展开。
printf 'SDP_MANAGER_PORT=%s\nSDP_MANAGER_BIND=%s\nSDP_WEB_INSECURE=0\nSDP_WEB_USER=%s\nSDP_WEB_SECRET=%s\n' \
  "$PORT" "$BIND" "$WEB_USER" "$WEB_SECRET" > "$ENV_FILE"
chmod 0600 "$ENV_FILE"

AUTH_ARGS=""
if [ "$NO_AUTH" = "1" ]; then
  AUTH_ARGS="-web-no-auth"
  echo "[WARN] 已关闭 Web 登录（--no-auth）；只适用于受控隔离网络。"
fi

cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=SDP Performance Manager (web UI)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
WorkingDirectory=$INSTALL_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$INSTALL_DIR/quic-agent-manager \\
  -port \${SDP_MANAGER_PORT} -bind \${SDP_MANAGER_BIND} \\
  -web -web-dir $INSTALL_DIR/web $AUTH_ARGS \\
  -license $LICENSE_PATH \\
  -bundle-dir $INSTALL_DIR \\
  -work-dir $INSTALL_DIR/manager-data \\
  -store $INSTALL_DIR/manager-data/agents.json \\
  -history-store $INSTALL_DIR/manager-data/run-history.json \\
  -local-agent-bin $INSTALL_DIR/quic-remote-agent \\
  -local-loader-bin $INSTALL_DIR/quic-loader \\
  -local-business-loader-bin $INSTALL_DIR/business-loader \\
  -local-seed-loader-bin $INSTALL_DIR/seed-loader \\
  -mcp-bin $INSTALL_DIR/sdp-perf-mcp \\
  -local-work-dir $INSTALL_DIR/remote-jobs
Restart=on-failure
RestartSec=3
LimitNOFILE=1048576
# systemd 默认 KillMode=control-group：停止或重启服务时会一并回收本机 Agent 等子进程。

[Install]
WantedBy=multi-user.target
EOF

# 4. 防火墙。
if [ "$OPEN_FIREWALL" = "1" ]; then
  if command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
    firewall-cmd --permanent --add-port="${PORT}/tcp" >/dev/null
    firewall-cmd --reload >/dev/null
    echo "[OK] firewalld 已放行 ${PORT}/tcp"
  elif command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    ufw allow "${PORT}/tcp" >/dev/null
    echo "[OK] ufw 已放行 ${PORT}/tcp"
  else
    echo "[WARN] 未检测到运行中的 firewalld/ufw；如还有其它防火墙，请手动放行 ${PORT}/tcp。"
  fi
fi

# 5. 启动服务。
systemctl daemon-reload
systemctl enable "$APP_NAME" >/dev/null
systemctl restart "$APP_NAME"
sleep 2

if ! systemctl is-active --quiet "$APP_NAME"; then
  echo "[FAIL] $APP_NAME 未能启动，最近日志：" >&2
  journalctl -u "$APP_NAME" -n 40 --no-pager >&2 || true
  exit 1
fi
rm -f "$LEGACY_ENV_FILE"

IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
[ -n "$IP" ] || IP="<本机IP>"

cat <<EOF

[OK] SDP Manager 已启动
  访问地址 : https://$IP:$PORT/
  登录账号 : $WEB_USER
  登录密码 : $PASSWORD_HINT
  安装目录 : $INSTALL_DIR
  配置文件 : $ENV_FILE
  日志     : journalctl -u $APP_NAME -f

说明：
  - 首次访问浏览器会提示自签名证书不受信任，确认继续即可；证书在 $INSTALL_DIR/manager-data/tls/。
  - 首次登录后请在「License授权」页面导入 license.dat（安装包不再要求命令行提供）。
  - 本机同时作为压测节点：页面“终端管理”里会出现“<主机名>（本机）”，压测/专项里可直接勾选。
  - 需要额外的压测机时，把本安装包复制到目标机器，执行：sudo ./install.sh https://$IP:$PORT
EOF
