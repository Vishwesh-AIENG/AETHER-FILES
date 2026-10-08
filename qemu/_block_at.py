import struct, sys
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
# ASLR base discovered: runtime 0x7fb84da770 == file offset 0xda770.
BASE = 0x7fb8400000
data = open("_libcrypto.so", "rb").read()
pc = int(sys.argv[1], 16)
off = pc - BASE
print("pc %#x -> file offset %#x" % (pc, off))
md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
words = []
o = off
n = 0
while n < 90 and o + 4 <= len(data):
    w = struct.unpack_from("<I", data, o)[0]
    words.append(w)
    b = struct.pack("<I", w)
    out = [(x.mnemonic, x.op_str) for x in md.disasm(b, o)]
    s = ("%s %s" % out[0]) if out else "<<UNDECODABLE>>"
    print("  [%2d] +%#06x 0x%08x  %s" % (n, o - off, w, s))
    # stop at an unconditional terminator after a reasonable block.
    if out and out[0][0] in ("ret", "br", "blr") :
        break
    if out and out[0][0] == "b" and n > 8:
        break
    o += 4; n += 1
print("WORDS:", ",".join("0x%08x" % w for w in words))
