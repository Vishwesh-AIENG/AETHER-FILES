# Phase 3 — Wire AOSP images so `/init` mounts `/system` (x86/DBT path)

## Goal
`/init` first-stage already runs end-to-end to `DoFirstStageMount` and exits because
there is no fstab + no backing block devices. Phase 3 provides both so `/init` mounts
`/system` (+ `/vendor`, `/product`, `/data`) and proceeds to second-stage init →
zygote → SurfaceFlinger.

## User decisions (2026-06-16)
- **Backend: on-demand block driver.** AETHER drives QEMU virtio-blk-pci disks and serves
  sectors live to the guest's virtio-mmio block device. (User open to a faster/optimized
  approach later; disk is read-mostly + page-cached, so it is NOT the FPS bottleneck —
  DBT throughput / ch66 is.)
- **Partition model: pragmatic bring-up.** Bypass dynamic-partitions (super/liblp), AVB,
  and A/B slotselect. Mount each image directly as `/dev/block/vdX` via a device-tree
  fstab node (`/init` reads DT fstab FIRST, so no ramdisk repack / re-sign needed).

## Images (staged on USB E:\EFI\AETHER, converted to raw at qemu/images/)
| image | sparse | raw | fs | mount |
|---|---|---|---|---|
| system.img  | 942 MB | 3.0 GB | ext4 | /system (ro) |
| vendor.img  | 33 MB  | 1.0 GB | ext4 | /vendor (ro) |
| product.img | 260 MB | 512 MB | ext4 | /product (ro) |
| userdata.img| 6 MB   | 478 MB | f2fs | /data (rw, latemount) |
| boot.img    | 64 MB  | —      | ANDROID! v4 | kernel+ramdisk (already loaded; ramdisk has /init + fstab.aether) |
| vbmeta*.img | —      | —      | AVB0 | NOT USED (AVB bypassed for bring-up) |

`tools/simg2raw.py` converts Android sparse → raw (magic 0xed26ff3a; RAW/FILL/DONTCARE/CRC
chunks). NOTE: userdata DONTCARE chunk OOM'd Python's `b'\0'*n` — fix to write zeros in
≤64 MiB blocks (or skip userdata initially; it is latemount).

## Architecture
```
QEMU q35:  -drive system.raw -device virtio-blk-pci  (+ vendor/product/userdata)
                    │  PCI bus 0, ECAM @ 0xB000_0000, vendor 0x1AF4 dev 0x1042 (modern)
                    ▼
AETHER (VMX-root):  virtio_blk_pci.rs  ← NEW host driver: enumerate, init, read_sectors(lba,cnt,dst)
                    │
                    ▼
AETHER:  virtio_blk.rs  ← device MODEL (virtio-mmio) the guest sees. read_sectors() source
                    │      becomes PciBlkBacked{disk_idx} → calls virtio_blk_pci read.
                    ▼  N devices @ VIRTIO_MMIO_BASE_IPA + i*0x200, INTID 48+i
Guest (ARM64 Android):  virtio_mmio driver → /dev/vda..vdd ; DT fstab mounts them.
```

## Work items
1. **`virtio_blk_pci.rs` (NEW) — host virtio-blk-pci read-only driver.**
   - q35 ECAM scan (base 0xB000_0000): for bus 0, dev 0..32, find vendor=0x1AF4 dev=0x1042.
     One device per disk (QEMU assigns successive BDFs).
   - Parse virtio PCI capability list (cap id 0x09 vendor-specific): cfg_type 1=common,
     2=notify, 3=isr, 4=device; each gives (bar, offset, length). Map BARs (they are host
     PAs; AETHER reads/writes them directly in VMX-root).
   - Init per virtio v1.1 §3.1: reset → ACK → DRIVER → read+ack features (require
     VIRTIO_F_VERSION_1 bit32; do NOT need VIRTIO_BLK_F_* for plain read) → FEATURES_OK →
     setup queue 0 (alloc desc[QSZ]/avail/used in AETHER RAM, write queue_desc/driver/device
     addrs + queue_size + queue_enable in common_cfg) → DRIVER_OK.
   - `read_sectors(lba, count, dst: *mut u8)`: build 3-desc chain in AETHER RAM —
     [0] RO header {type=0 VIRTIO_BLK_T_IN, reserved=0, sector=lba}, [1] WO data buffer
     (count*512, AETHER RAM), [2] WO status byte. Put head idx in avail.ring, bump
     avail.idx, MMIO-write notify (cap2 BAR+offset+queue*notify_off_multiplier), poll
     used.idx, check status==0, copy data buffer → dst.
   - Capacity = device_cfg.capacity (u64 sectors).
2. **`virtio_blk.rs` — multi-device + on-demand source.**
   - Add `enum BlkSource { Memory(MemoryBackedSource), Pci{disk_idx:u8, capacity_sectors:u64} }`.
   - `read_sectors`: for Pci, call `virtio_blk_pci::read(disk_idx, lba, count, buf)` into a
     bounce buffer, then `write_ipa`. (Reuse the existing chunked write loop.)
   - Backend store: array of N backends (or one parameterized by device index). mmio_emu
     routes by MMIO window → device index. INTID per device.
3. **`mmio_emu.rs` — route N virtio-mmio windows** (0x0A00_0000 + i*0x200) to device i.
4. **`kernel.rs` build_*_dtb / android_handoff DTB — add:**
   - N `virtio_mmio@<addr>` nodes (one per device; reg = window, interrupts = SPI 16+i).
   - `/firmware/android/{compatible="android,firmware"}/fstab` node with `compatible=
     "android,fstab"` and child nodes system/vendor/product/userdata: `dev=/dev/block/vdX`,
     `type=ext4|f2fs`, `mnt_flags="ro,barrier=1"`, `fsmgr_flags="wait,first_stage_mount"`
     (NO logical/avb/slotselect). /data: `fsmgr_flags="wait,latemount,formattable"`.
     `/init` ReadFstabFromDt reads this FIRST → ignores ramdisk fstab.aether.
   - NOTE: device order vda=system, vdb=vendor, vdc=product, vdd=userdata must match the
     QEMU -drive order and the per-device MMIO window assignment.
5. **boot_x86.rs — Phase 3 init:** after MMU/dispatcher setup, enumerate the PCI disks,
   init each virtio_blk_pci driver, register each as a Pci source on its virtio_blk device.
   Order matters (vda..vdd).
6. **qemu/run-x86-auto.py — attach drives:**
   `-drive file=qemu/images/system.raw,if=none,id=d0,format=raw -device virtio-blk-pci,drive=d0,disable-legacy=on`
   (× system/vendor/product/userdata). Keep them OFF the ESP FAT (host files, on-demand).
7. **Gate:** `/init` log shows `init: [libfstab] ... ` reading the DT fstab, the virtio-blk
   devices enumerate, `first_stage_mount` mounts `/system` (look for second-stage init /
   `init: Loading SELinux policy` / `init second stage started`).

## Risks / notes
- Kernel config: needs CONFIG_VIRTIO_MMIO=y, CONFIG_VIRTIO_BLK=y, CONFIG_EXT4_FS=y,
  CONFIG_F2FS_FS (for /data). GKI has these. Verify in the boot.img kernel.
- DBT may surface new instruction gaps in the ext4 mount path (kernel) and second-stage
  init (more userspace) — the boot→fix loop continues.
- f2fs /data is latemount + needs FBE (file-based encryption) keys — defer; mount /system
  first. May need to strip fileencryption from the /data fstab entry for bring-up.
- AVB bypass: the DT fstab has no `avb` flag, so `/init` skips vbmeta verification.
- Performance: serve large sequential reads (the ext4 mount reads metadata then files);
  a host-side read cache + multi-sector reads keep boot fast. FPS is ch66 (DBT), not disk.
```
