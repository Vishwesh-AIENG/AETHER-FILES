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
for t in 0xffffffc00801212c 0xffffffc00803b540 0xffffffc008011658 0xffffffc0080116f0 0xffffffc00801128c 0xffffffc0086d3b10 0xffffffc008ea9a00; do sym $t; done
echo "=== disasm around 0x801212c (sets sp_el0=user) ==="
"$OD" -d --start-address=$((0xffffffc008012100)) --stop-address=$((0xffffffc008012170)) "$VM" 2>/dev/null | grep -E '^ffff'
echo "=== disasm 0x803b500..0x803b560 ==="
"$OD" -d --start-address=$((0xffffffc00803b500)) --stop-address=$((0xffffffc00803b560)) "$VM" 2>/dev/null | grep -E '^ffff'
