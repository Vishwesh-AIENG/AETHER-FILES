OD=/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-objdump
VM=/root/gki-src/out/vmlinux
SM=/root/gki-src/out/System.map
sym() {
python3 - "$1" "$SM" <<PY
import sys
t=int(sys.argv[1],16); syms=[]
for l in open(sys.argv[2]):
    p=l.split()
    if len(p)>=3 and p[1] in 'tT':
        try: syms.append((int(p[0],16),p[2]))
        except: pass
syms.sort(); prev=syms[0]
for a,n in syms:
    if a<=t: prev=(a,n)
    else: break
print("  %s = %s +0x%x" % (sys.argv[1], prev[1], t-prev[0]))
PY
}
for t in 0xffffffc00837c648 0xffffffc00837d2cc 0xffffffc008eca284 0xffffffc008285628 0xffffffc008ed3d70 0xffffffc00837c000; do sym $t; done
echo "=== disasm 0x837c600..0x837c6a0 (around mrs sp_el0) ==="
"$OD" -d --start-address=$((0xffffffc00837c600)) --stop-address=$((0xffffffc00837c6a0)) "$VM" 2>/dev/null | grep -E '^ffff'
