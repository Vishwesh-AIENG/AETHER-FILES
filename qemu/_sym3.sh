OD=/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-objdump
VM=/root/gki-src/out/vmlinux
SM=/root/gki-src/out/System.map
echo "=== enter_from_kernel_mode+0x1c disasm (what user addr is it reading?) ==="
"$OD" -d --start-address=$((0xffffffc008ee9e50)) --stop-address=$((0xffffffc008ee9ea0)) "$VM" 2>/dev/null | grep -E '^ffff'
echo "=== pgd cluster symbols (what is PA 0x614fc000 = kimg VA 0xffffffc0094fc000?) ==="
grep -iE '0094f[a-f]000 ' $SM | head
grep -iE 'pg_dir|swapper|reserved|tramp|init_pg' $SM | head
