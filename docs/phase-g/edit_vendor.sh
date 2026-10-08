#!/bin/bash
set -e
VEN=/mnt/d/AETHER/qemu/images/vendor.raw
MNT=/mnt/ven
NEW=/mnt/d/AETHER/docs/phase-g/fstab.aether.new

sudo mkdir -p "$MNT"
# clean any stale mount
sudo umount "$MNT" 2>/dev/null || true
sudo mount -o loop,rw "$VEN" "$MNT"
echo "=== mounted ==="
mount | grep "$MNT"

# save orig if not already saved
if [ ! -f /mnt/d/AETHER/docs/phase-g/fstab.aether.orig ]; then
  sudo cp "$MNT/etc/fstab.aether" /mnt/d/AETHER/docs/phase-g/fstab.aether.orig
fi

# write new fstab
sudo cp "$NEW" "$MNT/etc/fstab.aether"
sudo chmod 644 "$MNT/etc/fstab.aether"
echo "=== NEW fstab.aether ==="
cat "$MNT/etc/fstab.aether"

# crypto props check (document)
echo "=== ro.crypto in vendor build.prop ==="
grep -rnE "ro\.crypto" "$MNT"/build.prop "$MNT"/odm/etc/build.prop "$MNT"/vendor_dlkm/etc/build.prop 2>/dev/null || echo "NONE FOUND"

# sync + unmount
sync
sudo umount "$MNT"
echo "=== unmounted ==="

# verify via read-only remount
sudo mount -o loop,ro "$VEN" "$MNT"
echo "=== VERIFY (ro remount) ==="
cat "$MNT/etc/fstab.aether"
echo "=== encryption tokens remaining (should be empty) ==="
grep -nE "logical|slotselect|avb|fileencryption|keydirectory|metadata_encryption|userdata" "$MNT/etc/fstab.aether" || echo "CLEAN: none"
sync
sudo umount "$MNT"
echo "=== final file check ==="
file "$VEN"
ls -la --time-style=full-iso "$VEN"
