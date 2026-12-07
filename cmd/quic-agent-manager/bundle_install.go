package main

import "strings"

func onlineInstallScript(managerURL string) string {
	// The built-in Manager certificate is self-signed, so https downloads need
	// -k; a deployment with a trusted certificate can edit the generated script.
	curlFlags := "-fL"
	if strings.HasPrefix(strings.TrimSpace(managerURL), "https://") {
		curlFlags = "-fLk"
	}
	return "#!/usr/bin/env bash\nset -euo pipefail\nMANAGER_URL=" + shellQuote(managerURL) + `
INSTALL_ARGS=("$@")
ORIGINAL_DIR="$PWD"
INSTALL_DIR="/opt/quic-remote"
INSTALL_DIR_EXPLICIT=0
USER_MODE=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --manager-url)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then
        echo "--manager-url requires a URL" >&2
        exit 4
      fi
      MANAGER_URL="${2%/}"; shift 2 ;;
    --install-dir)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then
        echo "--install-dir requires a path" >&2
        exit 4
      fi
      INSTALL_DIR="$2"; INSTALL_DIR_EXPLICIT=1; shift 2 ;;
    --user-mode) USER_MODE=1; shift ;;
    --mode|--name|--role|--label|--config|--listen)
      if [ "$#" -lt 2 ]; then
        echo "$1 requires a value" >&2
        exit 4
      fi
      shift 2 ;;
    *) shift ;;
  esac
done
if [ "$USER_MODE" = 1 ] && [ "$INSTALL_DIR_EXPLICIT" = 0 ]; then
  INSTALL_DIR="$HOME/quic-remote"
fi
case "$INSTALL_DIR" in
  /*|[A-Za-z]:/*) ;;
  *) INSTALL_DIR="$PWD/$INSTALL_DIR" ;;
esac
command -v sha256sum >/dev/null 2>&1 || { echo "sha256sum is required to verify the Agent update" >&2; exit 5; }
TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT
cd "$TMP_DIR"
CURL_FLAGS=(` + curlFlags + ` --retry 6 --retry-delay 2 --connect-timeout 20 --speed-time 60 --speed-limit 1024)
curl "${CURL_FLAGS[@]}" -C - "$MANAGER_URL/api/bundle/SHA256SUMS" -o SHA256SUMS
bundle_checksum() {
  awk -v target="$1" '$2 == target || $2 == "*" target { print tolower($1); exit }' SHA256SUMS
}
verify_file() {
  local file="$1" checksum
  checksum="$(bundle_checksum "$file")"
  if ! [[ "$checksum" =~ ^[[:xdigit:]]{64}$ ]]; then
    echo "SHA256SUMS is missing or invalid for Agent file: $file" >&2
    return 1
  fi
  printf '%s  %s\n' "$checksum" "$file" | sha256sum -c -
}
for file in manifest.json install-agent.sh; do
  curl "${CURL_FLAGS[@]}" -C - "$MANAGER_URL/api/bundle/$file" -o "$file"
  verify_file "$file"
done
DOWNLOADED_FILES=0
DOWNLOADED_BYTES=0
REUSED_FILES=0
stage_component() {
  local file="$1" checksum actual candidate
  checksum="$(bundle_checksum "$file")"
  if ! [[ "$checksum" =~ ^[[:xdigit:]]{64}$ ]]; then
    echo "SHA256SUMS is missing or invalid for Agent file: $file" >&2
    return 1
  fi
  mkdir -p "$(dirname "$file")"
  candidate="$INSTALL_DIR/$file"
  actual=""
  if [ -f "$candidate" ]; then
    actual="$(sha256sum "$candidate" | awk '{ print tolower($1) }')" || actual=""
  fi
  if [ "$actual" = "$checksum" ]; then
    cp "$candidate" "$file"
    REUSED_FILES=$((REUSED_FILES + 1))
    echo ">> reuse unchanged component: $file"
  else
    curl "${CURL_FLAGS[@]}" -C - "$MANAGER_URL/api/bundle/$file" -o "$file"
    DOWNLOADED_FILES=$((DOWNLOADED_FILES + 1))
    DOWNLOADED_BYTES=$((DOWNLOADED_BYTES + $(wc -c < "$file")))
    echo ">> downloaded changed or missing component: $file"
  fi
  verify_file "$file"
}
for file in quic-remote-agent agentctl quic-loader business-loader seed-loader wg-loader wireguard-go; do
  stage_component "$file"
done
for file in iperf3 samples/users_base_info.csv; do
  if [ -n "$(bundle_checksum "$file")" ]; then
    stage_component "$file"
  fi
done
for file in assets/wireguard-compat/wireguard-linux-compat-1.0.20220627.tar.xz assets/wireguard-compat/build-wireguard-compat.sh assets/wireguard-compat/check-wireguard-build-env.sh assets/wireguard-compat/WIREGUARD-COMPAT.md; do
  if [ -n "$(bundle_checksum "$file")" ]; then
    stage_component "$file"
  fi
done
if [ "$USER_MODE" = 0 ] && ! command -v wg >/dev/null 2>&1; then
  file="linux-rpms/wireguard-tools-1.0.20210914-1.el8.x86_64.rpm"
  if [ -n "$(bundle_checksum "$file")" ]; then
    stage_component "$file"
  fi
fi
echo ">> component transfer: downloaded $DOWNLOADED_FILES files ($DOWNLOADED_BYTES bytes); reused $REUSED_FILES unchanged files (metadata excluded)"
chmod +x install-agent.sh quic-remote-agent agentctl quic-loader business-loader seed-loader wg-loader wireguard-go
if [ -f iperf3 ]; then chmod +x iperf3; fi
cd "$ORIGINAL_DIR"
bash "$TMP_DIR/install-agent.sh" --manager-url "$MANAGER_URL" --mode "${SDP_AGENT_MODE:-reverse}" "${INSTALL_ARGS[@]}"
`
}
