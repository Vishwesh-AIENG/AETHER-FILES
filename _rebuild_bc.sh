#!/bin/bash
set -e
cd /tmp/bx
# new_ramdisk.gz already has the patched fstab.aether (from _rebuild_bootimg.sh).
ls -l new_ramdisk.gz
python3 /mnt/d/AETHER/_append_bootconfig.py new_ramdisk.gz new_ramdisk_bc.gz
python3 /mnt/d/AETHER/_repack_boot.py boot.img new_ramdisk_bc.gz boot_bc.img
cp boot_bc.img /mnt/d/AETHER/qemu/efi-x86/EFI/AETHER/boot.img
echo "REBUILD_BC_DONE size=$(stat -c%s boot_bc.img)"
