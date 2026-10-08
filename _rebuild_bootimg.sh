#!/bin/bash
# Patch ramdisk fstab.aether + repack boot.img for the generic-ramdisk flow.
set -e
cd /tmp/bx
# refresh extracted tree
rm -rf ex; mkdir ex; cd ex
cpio -idm < ../rd.cpio 2>/dev/null
# swap in the bring-up fstab (pmem0 /system, no A/B/super/AVB)
cp /mnt/d/AETHER/_fstab_aether_new fstab.aether
chmod 0640 fstab.aether
echo "--- new fstab.aether ---"; cat fstab.aether
# repack ramdisk: newc cpio + gzip (matches original 1f8b)
find . | sort | cpio -o -H newc 2>/dev/null | gzip -9 > ../new_ramdisk.gz
echo "--- new ramdisk size ---"; ls -l ../new_ramdisk.gz
# repack boot.img
cd /tmp/bx
python3 /mnt/d/AETHER/_repack_boot.py boot.img new_ramdisk.gz boot_new.img
cp boot_new.img /mnt/d/AETHER/qemu/efi-x86/EFI/AETHER/boot.img
echo "REBUILD_DONE size=$(stat -c%s boot_new.img)"
