SM=/root/gki-src/out/System.map
python3 - 0xffffffc008efc144 "$SM" <<PY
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
print("0xefc144 = %s +0x%x" % (prev[1], t-prev[0]))
PY
