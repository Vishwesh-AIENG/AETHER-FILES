#!/bin/bash
OD=/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-objdump
VM=/root/gki-src/out/vmlinux
SM=/root/gki-src/out/System.map
# who is at 0x82e880c (x30 target) + disasm the move_page_tables clear region
echo "=== sym at 0xffffffc0082e880c ==="
awk -v t=$((0xffffffc0082e880c)) '$2 ~ /^[tT]$/ { a=strtonum("0x"$1); if (a<=t) {pa=a; pn=$3} else {print pn" +0x"sprintf("%x", t-pa); exit} }' "$SM"
echo "=== disasm move_page_tables 0x82e87e0..0x82e8860 ==="
"$OD" -d --start-address=$((0xffffffc0082e87e0)) --stop-address=$((0xffffffc0082e8860)) "$VM" 2>/dev/null | grep -E '^ffff|bl |b\.|^\s*ffff'
