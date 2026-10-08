OD=/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-objdump
VM=/root/gki-src/out/vmlinux
SM=/root/gki-src/out/System.map
grep -iE 'tramp_map|tramp_exit|tramp_vectors|__entry_tramp|swapper_pg_dir|tramp_pg_dir|reserved_pg_dir' $SM | head
echo "--- tramp_vectors disasm (TTBR1 add/msr) ---"
A=$(grep -iE ' tramp_vectors$' $SM | awk '{print $1}')
echo "tramp_vectors @ 0x$A"
"$OD" -d --start-address=$((0x$A)) --stop-address=$((0x$A + 0x100)) "$VM" 2>/dev/null | grep -E '^ffff' | head -40
