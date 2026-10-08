#!/bin/bash
OD=/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-objdump
VM=/root/gki-src/out/vmlinux
SM=/root/gki-src/out/System.map
echo "=== move_page_tables symbol bounds ==="
grep -iE ' move_page_tables$' $SM
echo "=== full move_page_tables disasm (outer loop + old_addr advance + extent) ==="
"$OD" -d --start-address=$((0xffffffc0082e85a0)) --stop-address=$((0xffffffc0082e8920)) "$VM" 2>/dev/null | grep -E '^ffff'
