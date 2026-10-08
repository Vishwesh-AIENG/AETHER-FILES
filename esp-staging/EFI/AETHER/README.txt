AETHER ESP layout
=================

\EFI\BOOT\BOOTX64.EFI       Auto-boot entry (x86_64 hypervisor)
\EFI\AETHER\hypervisor.efi  x86_64 hypervisor (Intel/AMD/Ryzen)
\EFI\AETHER\hypervisor-aarch64.efi
                              ARM64 hypervisor (Snapdragon X Elite)

Android image set (AOSP android-14.0.0_r74, target aether_arm64-ap2a-user;
Run 29 outputs — staged from out/target/product/aether_arm64/):

\EFI\AETHER\boot.img          Android boot image (kernel + ramdisk)   64 MiB
\EFI\AETHER\vendor_boot.img   Vendor boot image                       80 KiB
\EFI\AETHER\system.img        /system partition                      ~943 MiB
\EFI\AETHER\vendor.img        /vendor partition                       33 MiB
\EFI\AETHER\product.img       /product partition                     ~261 MiB
\EFI\AETHER\userdata.img      /data partition (empty seed)           6.2 MiB
\EFI\AETHER\vbmeta.img        AVB top-level metadata (RSA-4096)       8 KiB
\EFI\AETHER\vbmeta_system.img AVB chain partition (system)            4 KiB
\EFI\AETHER\vbmeta_vendor.img AVB chain partition (vendor)            4 KiB

To install: copy the contents of this folder onto the FAT32 ESP of a
USB stick. The hypervisor will boot automatically on systems whose UEFI
firmware tries removable media. (FAT32 caps any single file at 4 GiB;
all images above are well under that.)
