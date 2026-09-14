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
ROLES=()
LABELS=()

while [ "$#" -gt 0 ]; do
  case "$1" in
    --manager-url) MANAGER_URL="${2:-}"; shift 2 ;;
    --mode) MODE="${2:-}"; shift 2 ;;
    --name) AGENT_NAME="${2:-}"; shift 2 ;;
    --role) ROLES+=("${2:-}"); shift 2 ;;
    --label) LABELS+=("${2:-}"); shift 2 ;;
    --install-dir) INSTALL_DIR="${2:-}"; shift 2 ;;
    --config) CONFIG_PATH="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 4 ;;
  esac
done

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
else
  echo "sha256sum is required to verify the offline Agent bundle" >&2
  exit 5
fi

install_network_tools() {
  command -v ip >/dev/null 2>&1 && command -v wg >/dev/null 2>&1 && return 0
  if command -v apt-get >/dev/null 2>&1; then
    apt-get update && apt-get install -y iproute2 wireguard-tools || true
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y iproute wireguard-tools || true
  elif command -v yum >/dev/null 2>&1; then
    yum install -y iproute wireguard-tools || true
  else
    echo "No supported package manager found; install iproute/iproute2 and wireguard-tools manually."
  fi
}
install_network_tools

mkdir -p "$INSTALL_DIR" "$(dirname "$CONFIG_PATH")" "$INSTALL_DIR/remote-jobs"
systemctl stop sdp-perf-agent 2>/dev/null || true
systemctl stop quic-remote-agent 2>/dev/null || true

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
    printf 'listen: ":18080"\n'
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

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable sdp-perf-agent
systemctl restart sdp-perf-agent

echo "Agent service restarted; waiting for local health..."
agent_healthy=false
for attempt in $(seq 1 20); do
  if "$INSTALL_DIR/agentctl" -config "$CONFIG_PATH" status 2>/dev/null | grep -q '^Local health:   ok'; then
    agent_healthy=true
    break
  fi
  sleep 1
done

if [ "$agent_healthy" != true ]; then
  echo "Agent service did not become healthy within 20 seconds." >&2
  systemctl --no-pager --full status sdp-perf-agent >&2 || true
  journalctl -u sdp-perf-agent -n 50 --no-pager >&2 || true
  exit 6
fi

echo "Agent installed and healthy."
"$INSTALL_DIR/agentctl" -config "$CONFIG_PATH" status
