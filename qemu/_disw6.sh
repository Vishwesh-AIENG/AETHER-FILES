#!/bin/bash
OD=/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-objdump
VM=/root/gki-src/out/vmlinux
echo "=== inner move_ptes loop + outer loop-back (0x82e8840 - 0x82e8920) ==="
"$OD" -d --start-address=$((0xffffffc0082e8840)) --stop-address=$((0xffffffc0082e8920)) "$VM" 2>/dev/null | grep -E '^ffff'
echo "=== 0x82e88e8 region (outer advance candidate / b.none target) ==="
"$OD" -d --start-address=$((0xffffffc0082e88e8)) --stop-address=$((0xffffffc0082e89d0)) "$VM" 2>/dev/null | grep -E '^ffff'
