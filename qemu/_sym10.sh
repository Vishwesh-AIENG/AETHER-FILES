OD=/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-objdump
VM=/root/gki-src/out/vmlinux
echo "=== el0t_64_sync (0x80113e0) — does it msr sp_el0? ==="
"$OD" -d --start-address=$((0xffffffc0080113e0)) --stop-address=$((0xffffffc008011460)) "$VM" 2>/dev/null | grep -E '^ffff'
