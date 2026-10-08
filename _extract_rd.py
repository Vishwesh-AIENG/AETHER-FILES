import struct
d = open("boot.img", "rb").read()
assert d[:8] == b"ANDROID!", d[:8]
ks, rs, osv, hs = struct.unpack_from("<IIII", d, 8)
hver = struct.unpack_from("<I", d, 40)[0]
page = 4096
def au(x, a): return (x + a - 1) // a * a
ro = page + au(ks, page)
open("ramdisk.bin", "wb").write(d[ro:ro + rs])
print("hver", hver, "ks", ks, "rs", rs, "magic", d[ro:ro + 4].hex())
