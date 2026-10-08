import struct
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
for w in [0x9eaf0121, 0x9eae0121, 0x9eaf0020, 0x9eae0020]:
    b = struct.pack("<I", w)
    out = [(i.mnemonic, i.op_str) for i in md.disasm(b, 0)]
    print("%#010x -> %s" % (w, out if out else "UNDECODABLE"))
