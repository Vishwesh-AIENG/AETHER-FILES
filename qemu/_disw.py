import struct, sys
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
for a in sys.argv[1:]:
    w = int(a, 16)
    out = [(i.mnemonic, i.op_str) for i in md.disasm(struct.pack("<I", w), 0)]
    print("0x%08x  %s" % (w, ("%s %s" % out[0]) if out else "<<UNDECODABLE>>"))
