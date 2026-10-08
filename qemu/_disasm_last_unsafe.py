#!/usr/bin/env python3
"""Disassemble the LAST `[dbt] block UNSAFE` block's ARM words from com1.log.
Usage: python _disasm_last_unsafe.py [com1.log]"""
import sys, struct, re
try:
    from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
except Exception as e:
    print("NO_CAPSTONE:", e); raise SystemExit(1)

log = sys.argv[1] if len(sys.argv) > 1 else "com1.log"
data = open(log, "rb").read().decode("latin1")

# Find all UNSAFE pc lines + the following `arm:` dump.
pcs = re.findall(r'block UNSAFE -> inject undef at pc=(0x[0-9a-f]+)', data)
arms = re.findall(r'\[dbt\]\s+arm:((?:\s+0x[0-9a-f]+)+)', data)
if not arms:
    print("no `[dbt] arm:` block found in", log); raise SystemExit(1)

# Last unique UNSAFE pc + its words.
last_pc = pcs[-1] if pcs else "0x0"
words = [int(w, 16) & 0xffffffff for w in re.findall(r'0x[0-9a-f]+', arms[-1])]
base = int(last_pc, 16)
print("UNSAFE pc=%s  (%d words)  distinct pcs=%s" % (
    last_pc, len(words), sorted(set(pcs))))

md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
for i, w in enumerate(words):
    b = struct.pack("<I", w)
    got = False
    for insn in md.disasm(b, base + i * 4):
        print("  [%2d] 0x%08x  %-9s %s" % (i, w, insn.mnemonic, insn.op_str)); got = True
    if not got:
        print("  [%2d] 0x%08x  <<< capstone UNDECODABLE >>>" % (i, w))
