#!/usr/bin/env python3
# Append an Android bootconfig section to an initrd so first-stage init reads
# androidboot.* from /proc/bootconfig (the kernel cmdline carries the
# `bootconfig` flag, so init prefers bootconfig over /proc/cmdline).
# Footer layout (kernel init/main.c get_boot_config_from_initrd):
#   [initramfs][bootconfig_data(size)][size:u32 LE][csum:u32 LE]["#BOOTCONFIG\n"]
# csum = sum of bootconfig_data bytes (u32).
import sys, struct

inrd, outrd = sys.argv[1], sys.argv[2]
bc = (
    'androidboot.hardware = "aether"\n'
    'androidboot.android_dt_dir = "/sys/firmware/devicetree/base/firmware/android"\n'
    'androidboot.force_normal_boot = "1"\n'
    'androidboot.selinux = "enforcing"\n'
    'androidboot.verifiedbootstate = "green"\n'
    'androidboot.slot_suffix = "_a"\n'
).encode("ascii")

data = open(inrd, "rb").read()
# 4-byte align the boundary between initramfs and bootconfig data.
pad = (-len(data)) % 4
data += b"\x00" * pad
size = len(bc)
csum = sum(bc) & 0xFFFFFFFF
MAGIC = b"#BOOTCONFIG\n"
out = data + bc + struct.pack("<II", size, csum) + MAGIC
open(outrd, "wb").write(out)
print(f"bootconfig size={size} csum={csum:#x} pad={pad} initrd {len(data)-pad}->{len(out)}")
