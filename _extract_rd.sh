#!/bin/bash
set -e
cd /tmp; rm -rf bx; mkdir bx; cd bx
cp /mnt/d/AETHER/qemu/efi-x86/EFI/AETHER/boot.img .
python3 /mnt/d/AETHER/_extract_rd.py
F=ramdisk.bin
m4=$(head -c4 "$F" | xxd -p)
case "$m4" in
  1f8b*) gunzip -c "$F" > rd.cpio ;;
  28b52ffd) zstd -d -c "$F" > rd.cpio ;;
  04224d18|02214c18) lz4 -d -f "$F" rd.cpio ;;
  *) cp "$F" rd.cpio ;;
esac
OUT=/mnt/d/AETHER/_ramdisk_fstab.txt
{
  echo "magic=$m4"
  echo "=== fstab ==="
  cpio -t < rd.cpio 2>/dev/null | grep -iE fstab || echo none
  echo "=== etc / first_stage / snapuserd ==="
  cpio -t < rd.cpio 2>/dev/null | grep -iE "etc/|first_stage|^init|snapuserd" | head -30
  echo "=== total entries ==="
  cpio -t < rd.cpio 2>/dev/null | wc -l
} > "$OUT" 2>&1
echo "EXTRACT_DONE"
