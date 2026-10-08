#!/bin/bash
OD=/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-objdump
VM=/root/gki-src/out/vmlinux
SM=/root/gki-src/out/System.map
for A in 0xffffffc0082e7728 0xffffffc0082e8830; do
  echo "=== $A ==="
  # symbol containing A (last symbol <= A)
  awk -v t=$((A)) '$2 ~ /^[tT]$/ { a=strtonum("0x"$1); if (a<=t) {pa=a; pn=$3} else {print pn" +0x"sprintf("%x", t-pa); exit} }' "$SM"
  "$OD" -d --start-address=$((A-16)) --stop-address=$((A+24)) "$VM" 2>/dev/null | grep -E '^ffff'
done
