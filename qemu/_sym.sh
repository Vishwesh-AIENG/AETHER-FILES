#!/bin/bash
SM=/root/gki-src/out/System.map
for t in 0xffffffc008eeb000 0xffffffc008eeb0d4 0xffffffc008ee9e50 0xffffffc008ee9f40 0xffffffc00801692c 0xffffffc008011230 0xffffffc00801128c; do
python3 - "$t" "$SM" <<PY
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
done
