OD=/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-objdump
VM=/root/gki-src/out/vmlinux
echo "=== __swpan_exit_el0 (does it write x28? is it mistranslatable?) ==="
"$OD" -d --start-address=$((0xffffffc008016994)) --stop-address=$((0xffffffc008016a40)) "$VM" 2>/dev/null | grep -E '^ffff'
