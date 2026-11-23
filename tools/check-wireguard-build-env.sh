#!/usr/bin/env bash
set +e
echo === identity ===
hostname
uname -a
echo === kernel ===
k=$(uname -r)
printf "kernel=%s\n" "$k"
for p in /lib/modules/$k/build /lib/modules/$k/source /usr/src/kernels; do
  if [ -e "$p" ]; then ls -ld "$p"; else echo MISSING:$p; fi
done
echo === tools ===
for x in gcc make perl ld tar dkms rpm dnf yum; do command -v "$x" || true; done
echo === packages ===
rpm -qa 2>/dev/null | grep -E "kernel-(devel|headers)|gcc|make|elfutils|dkms|wireguard" | sort || true
echo === tun ===
ls -l /dev/net/tun 2>&1 || true
echo === modules ===
lsmod 2>/dev/null | grep -i wireguard || true
modprobe -n -v wireguard 2>&1 || true
find /lib/modules/$k -maxdepth 3 -type f -name "*wireguard*" -ls 2>/dev/null || true
echo === repos ===
(dnf list available "*wireguard*" 2>&1 || yum list available "*wireguard*" 2>&1) | tail -40
