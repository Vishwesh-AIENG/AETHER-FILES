import sys
target = int(sys.argv[1], 16)
syms = []
for line in open('/root/gki-src/out/System.map'):
    p = line.split()
    if len(p) < 3:
        continue
    try:
        a = int(p[0], 16)
    except ValueError:
        continue
    if p[1] in ('t', 'T'):
        syms.append((a, p[2]))
syms.sort()
# function containing target = last sym <= target
prev = None
for a, n in syms:
    if a <= target:
        prev = (a, n)
    else:
        nxt = (a, n)
        break
else:
    nxt = (0, '?')
print("func: %x %s (+0x%x)" % (prev[0], prev[1], target - prev[0]))
print("next: %x %s" % (nxt[0], nxt[1]))
