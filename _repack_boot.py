#!/usr/bin/env python3
# Replace the ramdisk in an Android v3/v4 boot.img (page_size fixed 4096).
# Usage: _repack_boot.py <in_boot.img> <new_ramdisk> <out_boot.img>
import struct, sys

inb, newrd, outb = sys.argv[1], sys.argv[2], sys.argv[3]
d = bytearray(open(inb, "rb").read())
assert d[:8] == b"ANDROID!", d[:8]
ks, rs_old, osv, hs = struct.unpack_from("<IIII", d, 8)
hver = struct.unpack_from("<I", d, 40)[0]
PAGE = 4096
def au(x, a): return (x + a - 1) // a * a

kernel = bytes(d[PAGE:PAGE + ks])
new_rd = open(newrd, "rb").read()
rs_new = len(new_rd)

# Header: copy first PAGE bytes, patch ramdisk_size (off 12), zero signature_size
# (v4, off 44+1536=1580) so no vboot footer is expected.
hdr = bytearray(d[:PAGE])
struct.pack_into("<I", hdr, 12, rs_new)
if hver >= 4:
    struct.pack_into("<I", hdr, 1580, 0)

out = bytearray()
out += hdr                                   # header (1 page)
out += kernel + b"\x00" * (au(ks, PAGE) - ks)        # kernel, page-padded
out += new_rd + b"\x00" * (au(rs_new, PAGE) - rs_new)  # new ramdisk, page-padded

open(outb, "wb").write(out)
print(f"repacked hver={hver} kernel={ks} ramdisk {rs_old}->{rs_new} total={len(out)}")
