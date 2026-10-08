#!/bin/bash
OD=/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-objdump
VM=/root/gki-src/out/vmlinux
SM=/root/gki-src/out/System.map
echo "=== stPC 0x82e7728 (the clearing store) — symbol + context ==="
python3 - 0xffffffc0082e7728 "$SM" <<'PY'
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
print("%s +0x%x" % (prev[1], t-prev[0]))
PY
"$OD" -d --start-address=$((0xffffffc0082e76f8)) --stop-address=$((0xffffffc0082e7760)) "$VM" 2>/dev/null | grep -E '^ffff'
echo "=== xlwPC 0x82e8830 (the inner-loop set) — context ==="
"$OD" -d --start-address=$((0xffffffc0082e8820)) --stop-address=$((0xffffffc0082e8870)) "$VM" 2>/dev/null | grep -E '^ffff'
