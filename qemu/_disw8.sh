#!/bin/bash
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
echo "=== the 3 looping PCs ==="
sym 0xffffffc008010a00
sym 0xffffffc008010a10
sym 0xffffffc008011230
echo "=== disasm 0x8010a00 region (loop head) ==="
"$OD" -d --start-address=$((0xffffffc0080109e0)) --stop-address=$((0xffffffc008010a60)) "$VM" 2>/dev/null | grep -E '^ffff'
echo "=== disasm 0x8011230 region ==="
"$OD" -d --start-address=$((0xffffffc008011200)) --stop-address=$((0xffffffc008011280)) "$VM" 2>/dev/null | grep -E '^ffff'
