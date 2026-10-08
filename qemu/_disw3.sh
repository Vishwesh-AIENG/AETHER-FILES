#!/bin/bash
OD=/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-objdump
VM=/root/gki-src/out/vmlinux
# Full move_page_tables inner loop: from the cmp at 0x82e8810 to the loop-tail.
"$OD" -d --start-address=$((0xffffffc0082e8840)) --stop-address=$((0xffffffc0082e8920)) "$VM" 2>/dev/null | grep -E '^ffff'
echo "--- and the b.ls target 0x82e88bc area (loop continue/advance) ---"
"$OD" -d --start-address=$((0xffffffc0082e88bc)) --stop-address=$((0xffffffc0082e8920)) "$VM" 2>/dev/null | grep -E '^ffff'
