#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Install the SDP pressure-test Agent from an extracted offline bundle.

Usage:
  sudo ./install-agent.sh --manager-url <url> [options]

Options:
  --manager-url <url>    Manager public URL (required)
  --mode <mode>          reverse (default) or direct
  --name <name>          Agent display name; defaults to hostname
  --role <role>          Allowed role; may be repeated
  --label <key=value>    Agent label; may be repeated
  --install-dir <path>   Binary directory (default /opt/quic-remote)
  --config <path>        Config path (default /etc/sdp-perf-agent/agent.yaml)
  --listen <addr>        Agent listen address (default :18080).
                         User mode on a shared host should use a free port,
                         e.g. --listen 127.0.0.1:18081.
  --user-mode            Install without sudo: binaries + config under the
                         install dir, Agent started with nohup instead of
                         systemd. For monitor/mock nodes without sudo.
                         Implies --install-dir $HOME/quic-remote
                         --config $HOME/quic-remote/agent.yaml unless
                         overridden explicitly.
  -h, --help             Show this help

Environment:
  SDP_AGENT_TOKEN        Optional established Agent credential written to the protected config
  SDP_AGENT_ENROLLMENT_TOKEN  First-connect enrollment token; Manager exchanges it for an Agent token

Examples:
  sudo ./install-agent.sh --manager-url https://manager.example.com --mode reverse
  sudo ./install-agent.sh --manager-url https://manager.example.com --role monitor_collector --label zone=shanghai-a
EOF
}

MANAGER_URL=""
MODE="reverse"
AGENT_NAME="$(hostname 2>/dev/null || echo sdp-agent)"
INSTALL_DIR="/opt/quic-remote"
CONFIG_PATH="/etc/sdp-perf-agent/agent.yaml"
LISTEN=":18080"
USER_MODE=0
INSTALL_DIR_EXPLICIT=0
CONFIG_PATH_EXPLICIT=0
ROLES=()
LABELS=()

while [ "$#" -gt 0 ]; do
  case "$1" in
    --manager-url) MANAGER_URL="${2:-}"; shift 2 ;;
    --mode) MODE="${2:-}"; shift 2 ;;
    --name) AGENT_NAME="${2:-}"; shift 2 ;;
    --role) ROLES+=("${2:-}"); shift 2 ;;
    --label) LABELS+=("${2:-}"); shift 2 ;;
    --install-dir) INSTALL_DIR="${2:-}"; INSTALL_DIR_EXPLICIT=1; shift 2 ;;
    --config) CONFIG_PATH="${2:-}"; CONFIG_PATH_EXPLICIT=1; shift 2 ;;
    --listen) LISTEN="${2:-}"; shift 2 ;;
    --user-mode) USER_MODE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 4 ;;
  esac
done

# User mode: everything lives under the user's home directory, no sudo,
# no systemd, no system-wide sysctl/limits changes. Suitable for
# monitor/mock nodes where only a personal account is available.
# NOTE: user-mode Agents cannot create WireGuard namespaces or tune the
# kernel; they support monitor collection, mock server and business load.
if [ "$USER_MODE" = 1 ]; then
  if [ "$INSTALL_DIR_EXPLICIT" = 0 ]; then
    INSTALL_DIR="$HOME/quic-remote"
  fi
  if [ "$CONFIG_PATH_EXPLICIT" = 0 ]; then
    CONFIG_PATH="$INSTALL_DIR/agent.yaml"
  fi
fi

if [ -z "$MANAGER_URL" ]; then
  echo "--manager-url is required" >&2
  exit 4
fi
if [ "$MODE" != "reverse" ] && [ "$MODE" != "direct" ]; then
  echo "--mode must be reverse or direct" >&2
  exit 4
fi
if [ "${#ROLES[@]}" -eq 0 ]; then
  ROLES=(load_generator network_client network_server)
fi

ROOT="$(cd "$(dirname "$0")" && pwd)"
AGENT_BUNDLE_FILES=(quic-remote-agent agentctl quic-loader business-loader seed-loader wg-loader install-agent.sh manifest.json)
for file in "${AGENT_BUNDLE_FILES[@]}" SHA256SUMS; do
  if [ ! -f "$ROOT/$file" ]; then
    echo "Offline bundle is incomplete: missing $file" >&2
    exit 5
  fi
done
if command -v sha256sum >/dev/null 2>&1; then
  verify_bundle_file() {
    local file="$1"
    local checksum
    checksum="$(awk -v target="$file" '$2 == target || $2 == "*" target { print $1; exit }' "$ROOT/SHA256SUMS")"
    if [ -z "$checksum" ]; then
      echo "SHA256SUMS is missing required Agent file: $file" >&2
      return 1
    fi
    printf '%s  %s\n' "$checksum" "$file" | (cd "$ROOT" && sha256sum -c -)
  }
  for file in "${AGENT_BUNDLE_FILES[@]}"; do
    verify_bundle_file "$file"
  done
  if [ -f "$ROOT/iperf3" ]; then
    verify_bundle_file iperf3
  fi
  if [ -f "$ROOT/samples/users_base_info.csv" ]; then
    verify_bundle_file samples/users_base_info.csv
  fi
else
  echo "sha256sum is required to verify the offline Agent bundle" >&2
  exit 5
fi
# Pre-flight check for the Agent listen port. In reverse mode the Manager
# controls this Agent through the outbound tunnel (the manager.urls poll), so
# the listen port only serves the local health probe -- picking a different one
# never breaks Manager control. What it does break is startup: if the port is
# already taken the Agent cannot bind, the health probe fails, and the install
# dies with a confusing "did not become healthy". Detect it here and say who is
# holding the port and how to move it.
detect_listen_port() {
  local digits="${1##*:}"
  case "$digits" in
    ""|*[!0-9]*) echo ""; return 1 ;;
  esac
  echo "$digits"
}

LISTEN_PORT="$(detect_listen_port "$LISTEN")"
if [ -n "$LISTEN_PORT" ]; then
  port_holders=""
  if command -v ss >/dev/null 2>&1; then
    port_holders="$(ss -ltnp 2>/dev/null | grep -E "LISTEN[[:space:]]+.*[:.]$LISTEN_PORT[[:space:]]" || true)"
  fi
  if [ -z "$port_holders" ] && command -v netstat >/dev/null 2>&1; then
    port_holders="$(netstat -ltnp 2>/dev/null | grep -E "[:.]$LISTEN_PORT[[:space:]]" || true)"
  fi
  if [ -n "$port_holders" ]; then
    echo "" >&2
    echo "[WARN] Listen port $LISTEN_PORT is already in use before install:" >&2
    echo "$port_holders" | sed "s/^/       /" >&2
    if echo "$port_holders" | grep -qi "quic-remote-agent"; then
      echo "" >&2
      echo "       It is held by an existing SDP Agent (quic-remote-agent)." >&2
      echo "       Stop or uninstall it first (scripts/uninstall.sh), then re-run this installer." >&2
    else
      echo "" >&2
      echo "       This port belongs to another process. You can install on a different" >&2
      echo "       port, for example:" >&2
      echo "         sudo ./install-agent.sh --manager-url <url> --listen :18082" >&2
      echo "       In reverse mode this only changes the local health probe; the" >&2
      echo "       Manager controls the Agent over the outbound tunnel regardless of port." >&2
    fi
    echo "" >&2
  fi
fi

install_network_tools() {
  command -v ip >/dev/null 2>&1 && command -v wg >/dev/null 2>&1 && return 0
  if [ "$USER_MODE" = 1 ]; then
    echo "User mode: skipping system package install (no sudo). Monitoring and mock server work without ip/wg; WireGuard namespace clients require a sudo install."
    return 0
  fi
  if command -v apt-get >/dev/null 2>&1; then
    apt-get update && apt-get install -y iproute2 wireguard-tools || true
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y iproute wireguard-tools || true
  elif command -v yum >/dev/null 2>&1; then
    yum install -y iproute wireguard-tools || true
  else
    echo "No supported package manager found; install iproute/iproute2 and wireguard-tools manually."
  fi
  # 离线部署时仓库大概率不可用：仓库装不上就兜底解压包里的 rpm。
  if ! command -v wg >/dev/null 2>&1; then
    local_rpm="$(find "$ROOT" "$(dirname "$ROOT")" -maxdepth 4 -name 'wireguard-tools-*.rpm' 2>/dev/null | head -1)"
    if [ -n "$local_rpm" ]; then
      echo ">> 从离线包安装 WireGuard 工具: $local_rpm"
      rpm -Uvh --replacepkgs "$local_rpm" || true
    fi
  fi
}
install_network_tools

tune_kernel_parameters() {
  if [ "$USER_MODE" = 1 ]; then
    echo "User mode: skipping kernel tuning (requires sudo). Monitor/mock workloads do not need it."
    return 0
  fi
  echo "Applying Linux kernel network and high-concurrency tuning..."
  local sysctl_conf="/etc/sysctl.d/99-sdp-perf-agent.conf"
  mkdir -p /etc/sysctl.d /etc/security/limits.d

  cat > "$sysctl_conf" <<'EOF'
# SDP Performance Agent - High Concurrency & Network Namespace Tuning
# Network namespaces for client pools (10,000+ clients)
user.max_net_namespaces = 65536

# File descriptor and open file limits
fs.file-max = 2097152
fs.nr_open = 2097152

# Inotify watches for netns and job directories
fs.inotify.max_user_watches = 524288
fs.inotify.max_user_instances = 8192

# Connection tracking for tens of thousands of WireGuard / TCP / UDP connections
net.netfilter.nf_conntrack_max = 1048576
net.nf_conntrack_max = 1048576
net.netfilter.nf_conntrack_tcp_timeout_established = 600
net.netfilter.nf_conntrack_udp_timeout = 30
net.netfilter.nf_conntrack_udp_timeout_stream = 60

# Network socket buffers & queues
net.core.somaxconn = 65535
net.core.netdev_max_backlog = 65535
net.core.rmem_max = 67108864
net.core.wmem_max = 67108864
net.core.rmem_default = 16777216
net.core.wmem_default = 16777216

# TCP memory & connection handling
net.ipv4.tcp_max_syn_backlog = 65535
net.ipv4.ip_local_port_range = 1024 65535
net.ipv4.tcp_tw_reuse = 1
net.ipv4.tcp_fin_timeout = 15
net.ipv4.tcp_rmem = 4096 87380 33554432
net.ipv4.tcp_wmem = 4096 65536 33554432

# Virtual memory
vm.max_map_count = 262144
EOF

  if command -v sysctl >/dev/null 2>&1; then
    sysctl -p "$sysctl_conf" 2>/dev/null || sysctl --system 2>/dev/null || true
  fi

  for kv in \
    "user/max_net_namespaces:65536" \
    "fs/file-max:2097152" \
    "fs/nr_open:2097152" \
    "fs/inotify/max_user_watches:524288" \
    "fs/inotify/max_user_instances:8192" \
    "net/netfilter/nf_conntrack_max:1048576" \
    "net/core/somaxconn:65535" \
    "net/core/netdev_max_backlog:65535" \
    "net/core/rmem_max:67108864" \
    "net/core/wmem_max:67108864" \
    "net/ipv4/tcp_max_syn_backlog:65535" \
    "net/ipv4/ip_local_port_range:1024 65535" \
    "net/ipv4/tcp_tw_reuse:1" \
    "vm/max_map_count:262144"; do
    key="${kv%%:*}"
    val="${kv#*:}"
    if [ -w "/proc/sys/$key" ]; then
      echo "$val" > "/proc/sys/$key" 2>/dev/null || true
    fi
  done

  cat > /etc/security/limits.d/99-sdp-agent.conf <<'EOF'
* soft nofile 1048576
* hard nofile 1048576
* soft nproc 512000
* hard nproc 512000
root soft nofile 1048576
root hard nofile 1048576
root soft nproc 512000
root hard nproc 512000
EOF
}
tune_kernel_parameters

mkdir -p "$INSTALL_DIR" "$(dirname "$CONFIG_PATH")" "$INSTALL_DIR/remote-jobs"
if [ "$USER_MODE" = 1 ]; then
  # Stop a previous user-mode instance owned by this install dir, if any.
  if [ -f "$INSTALL_DIR/agent.pid" ]; then
    kill "$(cat "$INSTALL_DIR/agent.pid" 2>/dev/null)" 2>/dev/null || true
    sleep 1
    if kill -0 "$(cat "$INSTALL_DIR/agent.pid" 2>/dev/null)" 2>/dev/null; then
      kill -9 "$(cat "$INSTALL_DIR/agent.pid" 2>/dev/null)" 2>/dev/null || true
    fi
    rm -f "$INSTALL_DIR/agent.pid"
  fi
  pkill -f "$INSTALL_DIR/quic-remote-agent" 2>/dev/null || true
else
  systemctl stop sdp-perf-agent 2>/dev/null || true
  systemctl stop quic-remote-agent 2>/dev/null || true
fi

# Categraf is a temporary managed collector, but older Agent versions did not
# persist its PID and an interrupted deployment could leave it alive after the
# Agent service was reinstalled. Clean only the collector processes/dirs owned
# by this Agent work directory; do not use a broad process-name match.
cleanup_managed_categraf() {
  local root="$INSTALL_DIR/remote-jobs/categraf"
  [ -d "$root" ] || return 0
  local pid_file pid
  local pids=()
  is_managed_pid() {
    local candidate="$1"
    case "$candidate" in
      ''|*[!0-9]*) return 1 ;;
    esac
    local args
    args="$(ps -p "$candidate" -o args= 2>/dev/null || true)"
    case "$args" in
      *"$root/"*/conf*) return 0 ;;
      *) return 1 ;;
    esac
  }
  while IFS= read -r pid_file; do
    pid="$(cat "$pid_file" 2>/dev/null || true)"
    is_managed_pid "$pid" || continue
    pids+=("$pid")
    kill "$pid" 2>/dev/null || true
  done < <(find "$root" -mindepth 2 -maxdepth 2 -type f -name pid -print 2>/dev/null)
  # Cover old Agent builds that did not write pid files. The command-line
  # path is constrained to this Agent's managed collector directory.
  if command -v pgrep >/dev/null 2>&1; then
    while read -r pid; do
      case "$pid" in
        ''|*[!0-9]*) continue ;;
      esac
      pids+=("$pid")
      kill "$pid" 2>/dev/null || true
    done < <(pgrep -f -- "$root/[^ ]*/conf" 2>/dev/null || true)
  fi
  for _ in $(seq 1 10); do
    local alive=false
    for pid in "${pids[@]}"; do
      if kill -0 "$pid" 2>/dev/null; then alive=true; fi
    done
    [ "$alive" = false ] && break
    sleep 1
  done
  for pid in "${pids[@]}"; do
    if is_managed_pid "$pid"; then
      kill -9 "$pid" 2>/dev/null || true
    fi
  done
  rm -rf "$root"
}
cleanup_managed_categraf

for file in quic-remote-agent agentctl quic-loader business-loader seed-loader wg-loader manifest.json; do
  install -m "$( [ "$file" = manifest.json ] && echo 0644 || echo 0755 )" "$ROOT/$file" "$INSTALL_DIR/$file"
done
if [ -f "$ROOT/iperf3" ]; then
  install -m 0755 "$ROOT/iperf3" "$INSTALL_DIR/iperf3"
fi
# Default user pool lives beside the binary: the service WorkingDirectory is
# $INSTALL_DIR, so the GUI's default csv_path (samples/users_base_info.csv)
# resolves without any inline upload.
if [ -f "$ROOT/samples/users_base_info.csv" ]; then
  mkdir -p "$INSTALL_DIR/samples"
  install -m 0644 "$ROOT/samples/users_base_info.csv" "$INSTALL_DIR/samples/users_base_info.csv"
  echo ">> Default user pool installed at $INSTALL_DIR/samples/users_base_info.csv"
fi

if [ -f "$CONFIG_PATH" ]; then
  "$INSTALL_DIR/agentctl" -config "$CONFIG_PATH" manager set "$MANAGER_URL"
else
  TOKEN="${SDP_AGENT_TOKEN:-}"
  ENROLLMENT_TOKEN="${SDP_AGENT_ENROLLMENT_TOKEN:-}"
  TOKEN="${TOKEN//\'/\'\'}"
  ENROLLMENT_TOKEN="${ENROLLMENT_TOKEN//\'/\'\'}"
  {
    printf 'schema_version: sdp-agent/v1\n'
    printf 'agent_id: ""\n'
    printf 'display_name: "%s"\n' "${AGENT_NAME//\"/\\\"}"
    printf 'listen: "%s"\n' "$LISTEN"
    printf 'public_url: ""\n'
    printf 'work_dir: "%s/remote-jobs"\n' "$INSTALL_DIR"
    printf 'manager:\n  urls:\n    - "%s"\n  transport: "%s"\n  auth_token: '\''%s'\''\n  enrollment_token: '\''%s'\''\n' "$MANAGER_URL" "$MODE" "$TOKEN" "$ENROLLMENT_TOKEN"
    printf 'binaries:\n  loader: "%s/quic-loader"\n  business_loader: "%s/business-loader"\n  seed_loader: "%s/seed-loader"\n  wg_loader: "%s/wg-loader"\n  iperf3: "%s/iperf3"\n' "$INSTALL_DIR" "$INSTALL_DIR" "$INSTALL_DIR" "$INSTALL_DIR" "$INSTALL_DIR"
    printf 'allowed_roles:\n'
    for role in "${ROLES[@]}"; do printf '  - "%s"\n' "$role"; done
    printf 'labels:\n'
    for label in "${LABELS[@]}"; do
      key="${label%%=*}"; value="${label#*=}"
      printf '  "%s": "%s"\n' "$key" "${value//\"/\\\"}"
    done
  } > "$CONFIG_PATH"
  chmod 0600 "$CONFIG_PATH"
fi

# The offline bundle carries the Categraf collector package in assets/.
# Unpack it into the managed release directory now (package-<sha12>, the exact
# layout installCategrafArchiveBytes writes) so the first monitoring run does
# not have to pull ~55 MiB over the test link: the fingerprint probe will
# report the release as installed and the Manager skips the archive entirely.
# Pipe installs fetch no assets and simply fall back to the Manager-side
# deploy on the first monitoring run. A checksum failure never fails the
# Agent install itself.
preinstall_managed_categraf() {
  local arch raw_arch candidates asset sha work_dir cfg_work_dir release_dir stale
  raw_arch="$(uname -m 2>/dev/null || echo unknown)"
  case "$raw_arch" in
    x86_64|amd64) arch="amd64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) echo ">> Categraf preinstall skipped: unsupported architecture $raw_arch"; return 0 ;;
  esac
  candidates=("$ROOT"/assets/categraf-*-linux-"$arch".tar.gz)
  asset="${candidates[0]}"
  if [ ! -f "$asset" ]; then
    echo ">> Categraf offline package not found in $ROOT/assets; the Manager will deploy the collector on the first monitoring run"
    return 0
  fi
  if ! verify_bundle_file "${asset#"$ROOT/"}"; then
    echo ">> Categraf preinstall skipped: bundle checksum verification failed for $asset" >&2
    return 0
  fi
  sha="$(sha256sum "$asset" | awk '{ print $1 }')"
  work_dir="$INSTALL_DIR/remote-jobs"
  if [ -f "$CONFIG_PATH" ]; then
    cfg_work_dir="$(awk -F'"' '/^work_dir:/ { print $2; exit }' "$CONFIG_PATH" 2>/dev/null || true)"
    if [ -n "$cfg_work_dir" ]; then
      work_dir="$cfg_work_dir"
    fi
  fi
  release_dir="$work_dir/categraf-managed/package-${sha:0:12}"
  if find "$release_dir" -maxdepth 3 -type f -name categraf 2>/dev/null | grep -q .; then
    echo ">> Categraf collector already preinstalled at $release_dir"
    return 0
  fi
  # The Agent service is stopped and managed collectors were cleaned above, so
  # release directories from other bundle versions can go. Leaving them would
  # let the fingerprint probe pick a stale one first and silently pin the
  # node to an old collector release.
  if [ -d "$work_dir/categraf-managed" ]; then
    for stale in "$work_dir/categraf-managed/package-"*; do
      if [ -e "$stale" ] && [ "$stale" != "$release_dir" ]; then
        rm -rf "$stale"
      fi
    done
  fi
  if ! mkdir -p "$release_dir" || ! tar -xzf "$asset" -C "$release_dir"; then
    rm -rf "$release_dir"
    echo ">> Categraf preinstall failed; the Manager will deploy the collector on the first monitoring run" >&2
    return 0
  fi
  find "$release_dir" -maxdepth 3 -type f -name categraf -exec chmod 0750 {} + 2>/dev/null || true
  echo ">> Categraf collector preinstalled at $release_dir"
}
preinstall_managed_categraf || echo ">> Categraf preinstall skipped" >&2

if [ "$USER_MODE" = 1 ]; then
  # User mode: no systemd. Run the Agent in the background with nohup and
  # keep a pid file for upgrades. A user cron @reboot entry is printed below.
  nohup "$INSTALL_DIR/quic-remote-agent" -config "$CONFIG_PATH" > "$INSTALL_DIR/agent.log" 2>&1 &
  echo "$!" > "$INSTALL_DIR/agent.pid"
  cat > "$INSTALL_DIR/restart-agent.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
DIR="\$(cd "\$(dirname "\$0")" && pwd)"
if [ -f "\$DIR/agent.pid" ]; then
  kill "\$(cat "\$DIR/agent.pid")" 2>/dev/null || true
  sleep 1
fi
nohup "\$DIR/quic-remote-agent" -config "$CONFIG_PATH" > "\$DIR/agent.log" 2>&1 &
echo \$! > "\$DIR/agent.pid"
echo "Agent restarted, pid \$(cat "\$DIR/agent.pid")"
EOF
  chmod +x "$INSTALL_DIR/restart-agent.sh"
else
  cat > /etc/systemd/system/sdp-perf-agent.service <<EOF
[Unit]
Description=SDP Performance Test Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$INSTALL_DIR
ExecStart=$INSTALL_DIR/quic-remote-agent -config $CONFIG_PATH
# Categraf collectors started by this Agent are part of the service lifecycle.
KillMode=control-group
TimeoutStopSec=20
Restart=always
RestartSec=5
LimitNOFILE=1048576
LimitNPROC=512000
LimitMEMLOCK=infinity

[Install]
WantedBy=multi-user.target
EOF

  systemctl daemon-reload
  systemctl enable sdp-perf-agent
  systemctl restart sdp-perf-agent
fi

echo "Agent starting; waiting for local health..."
agent_healthy=false
for attempt in $(seq 1 20); do
  if "$INSTALL_DIR/agentctl" -config "$CONFIG_PATH" status 2>/dev/null | grep -q '^Local health:   ok'; then
    agent_healthy=true
    break
  fi
  sleep 1
done

if [ "$agent_healthy" != true ]; then
  echo "Agent did not become healthy within 20 seconds." >&2
  if [ "$USER_MODE" = 1 ]; then
    tail -n 50 "$INSTALL_DIR/agent.log" >&2 || true
  else
    systemctl --no-pager --full status sdp-perf-agent >&2 || true
    journalctl -u sdp-perf-agent -n 50 --no-pager >&2 || true
  fi
  exit 6
fi

echo "Agent installed and healthy."
"$INSTALL_DIR/agentctl" -config "$CONFIG_PATH" status
if [ "$USER_MODE" = 1 ]; then
  echo ""
  echo "User mode notes:"
  echo "  - Install dir : $INSTALL_DIR"
  echo "  - Config      : $CONFIG_PATH"
  echo "  - Restart     : $INSTALL_DIR/restart-agent.sh"
  echo "  - Logs        : $INSTALL_DIR/agent.log"
  echo "  - Auto-start on reboot (optional): (crontab -l 2>/dev/null; echo \"@reboot $INSTALL_DIR/restart-agent.sh\") | crontab -"
  echo "  - Capabilities: monitor + mock server + business load. WireGuard namespace clients and kernel tuning require a sudo install."
fi
