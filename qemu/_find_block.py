import struct, sys
from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN
data = open("_libcrypto.so", "rb").read()
# Block start signature: aese v2,v19 ; aesmc v2,v2 (0x4e284a62, 0x4e286842).
sig = struct.pack("<II", 0x4e284a62, 0x4e286842)
i = data.find(sig)
if i < 0:
    print("signature not found"); sys.exit(1)
print("found block start at file offset %#x" % i)
md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
# Disassemble forward until a backward branch (loop end) or ~70 insns.
end = i + 70 * 4
words = []
for off in range(i, min(end, len(data) - 3), 4):
    w = struct.unpack_from("<I", data, off)[0]
    words.append((off, w))
for idx, (off, w) in enumerate(words):
    b = struct.pack("<I", w)
    out = [(x.mnemonic, x.op_str) for x in md.disasm(b, off)]
    s = ("%s %s" % out[0]) if out else "<<UNDECODABLE>>"
    print("  [%2d] +%#06x 0x%08x  %s" % (idx, off - i, w, s))
    # stop after a terminating branch (b/ret/cbz/tbz with negative or any b.cc)
    if out and out[0][0] in ("ret", "b", "br", "cbnz", "cbz", "tbnz", "tbz") and idx > 20:
        break
# Emit the raw words as a Rust-array line for the pipeline test.
print("WORDS:", ",".join("0x%08x" % w for _, w in words))
