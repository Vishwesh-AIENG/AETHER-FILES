OD=/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-objdump
VM=/root/gki-src/out/vmlinux
echo "=== post_ttbr_update_workaround (does it clobber x28?) ==="
"$OD" -d --start-address=$((0xffffffc00803b540)) --stop-address=$((0xffffffc00803b5c0)) "$VM" 2>/dev/null | grep -E '^ffff'
