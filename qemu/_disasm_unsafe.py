import struct, sys
try:
    from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
except Exception as e:
    print("NO_CAPSTONE:", e); raise SystemExit(1)
md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
words = [0x4c407c31,0x4f07e433,0x4f795673,0x6e114223,0x6f410672,0x4e0c0631,
 0x6e134250,0x6f410472,0x4f210631,0x4e301e52,0x4f415463,0x6e124252,
 0x4e311e10,0x4eb21c63,0x6e301c74,0x4c9f7c14,0x6e144290,0x0ef4e280,
 0x6e341e10,0x4ef4e282,0x0ef0e201,0x6e024011,0x6e221c12,0x6e311c21]
base = 0x7fb84dd3c0
for i,w in enumerate(words):
    b = struct.pack("<I", w)
    got=False
    for insn in md.disasm(b, base + i*4):
        print("  [%2d] 0x%08x  %-9s %s" % (i, w, insn.mnemonic, insn.op_str)); got=True
    if not got:
        print("  [%2d] 0x%08x  <<< capstone UNDECODABLE >>>" % (i, w))
