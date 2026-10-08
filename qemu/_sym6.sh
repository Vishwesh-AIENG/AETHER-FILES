OD=/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-objdump
VM=/root/gki-src/out/vmlinux
echo "=== full ret_to_user + the work path (0x80120c0..0x80121c0) ==="
"$OD" -d --start-address=$((0xffffffc0080120c0)) --stop-address=$((0xffffffc0080121c0)) "$VM" 2>/dev/null | grep -E '^ffff'
echo "=== 0x8012190 target (after the b) ==="
"$OD" -d --start-address=$((0xffffffc008012190)) --stop-address=$((0xffffffc0080121f0)) "$VM" 2>/dev/null | grep -E '^ffff'
