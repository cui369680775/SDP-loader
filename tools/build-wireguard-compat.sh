#!/usr/bin/env bash
set -Eeuo pipefail
ROOT=${1:-/tmp/sdp-wireguard-build}
ARCHIVE=${ROOT}/wireguard-linux-compat-1.0.20220627.tar.xz
[ -f "$ARCHIVE" ] || ARCHIVE=/tmp/wireguard-linux-compat-1.0.20220627.tar.xz
LOG=${ROOT}/build.log
exec > >(tee -a "$LOG") 2>&1
KERNEL=$(uname -r)
BUILD=/lib/modules/$KERNEL/build
if [ ! -d "$BUILD" ]; then echo "ERROR: missing $BUILD; install exact kernel-devel/headers first"; exit 20; fi
for tool in gcc make perl tar xz; do command -v "$tool" >/dev/null || { echo "ERROR: missing $tool"; exit 21; }; done
mkdir -p "$ROOT/src"
tar -xJf "$ARCHIVE" -C "$ROOT/src"
SRC="$ROOT/src/wireguard-linux-compat-1.0.20220627/src"
[ -d "$SRC" ] || { echo "ERROR: source extraction failed"; exit 22; }
make -C "$BUILD" M="$SRC" modules
if [ "${INSTALL_MODULE:-1}" = 1 ]; then
  if [ "$(id -u)" -eq 0 ]; then SUDO=; else SUDO=sudo; fi
  $SUDO make -C "$BUILD" M="$SRC" modules_install
  $SUDO depmod -a "$KERNEL"
  $SUDO modprobe wireguard
fi
if ip link add wg-build-probe0 type wireguard; then ip link delete wg-build-probe0; echo "WIREGUARD_PROBE=ok"; else echo "WIREGUARD_PROBE=failed"; exit 23; fi
echo "WIREGUARD_BUILD=ok kernel=$KERNEL"
