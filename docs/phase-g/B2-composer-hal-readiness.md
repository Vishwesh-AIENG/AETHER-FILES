# B2 — Composer HAL for the SurfaceFlinger frame (readiness)

Status: STAGED, not yet applied. Apply + rebuild only AFTER B1 (init crash) is fixed
and init reaches zygote/system_server.

## Findings (2026-06-25, from /root/aosp)
- AOSP tree: `/root/aosp` (aether_arm64, android-14.0.0_r74). Last build Jun 23: system.img
  988 MB, vendor.img 62 MB.
- `device/aether/aether_arm64/BoardConfig.mk`: `BOARD_USES_DRM_HWCOMPOSER := true` ALREADY set.
- `external/drm_hwcomposer` source PRESENT. Modules: `hwcomposer.drm`, `hwcomposer.drm_minigbm`
  (HIDL passthrough), plus `hwcomposer.drm_defaults`.
- **GAP**: the composer HAL is NOT in `device.mk` PRODUCT_PACKAGES → the binary is absent from
  the image, so SurfaceFlinger has no composer to present a frame. Gralloc (`gralloc.aether`)
  + `vulkan.pastel` (SwiftShader) ARE present (lines 69, 195). fb0/simpledrm works (Gap 1).

## To apply (when B1 done)
1. `device/aether/aether_arm64/device.mk` — add to a PRODUCT_PACKAGES block:
   - `hwcomposer.drm`  (or the composer3 AIDL service if the drm_hwcomposer version provides
     `android.hardware.composer.hwc3-service.drm` — check `external/drm_hwcomposer/Android.bp`
     for an `hwc3-service` cc_binary first; prefer the AIDL hwc3 service on Android 14).
   - `android.hardware.graphics.composer3-service.ranchu` is the AOSP-emulator fallback if
     drm_hwcomposer's service is troublesome (software composer on /dev/fb0 — pairs with the
     Gap-1 vblank copy).
2. VINTF: declare `android.hardware.graphics.composer` AIDL v3 in the device manifest
   (`device/aether/aether_arm64/manifest.xml` or `vintf_fragments`).
3. sepolicy: `allow hal_graphics_composer_default { gpu_device dma_heap_device graphics_device }:chr_file rw_file_perms;`
   + label drm_hwcomposer domain. Ensure ueventd creates `/dev/dri/card0` (simpledrm) + the
   composer can open it.
4. Build: `cd /root/aosp && source build/envsetup.sh && lunch aether_arm64-ap2a-user && m -j$(nproc)`
   (un-piped lunch; release token `ap2a`). Incremental from the warm tree.
5. Restage: `/root/aosp/_stage_images.sh` → simg2img system.img/vendor.img →
   `/mnt/d/AETHER/qemu/images/{system,vendor}.raw`.

## RESOLVED: which composer module
drm_hwcomposer here is the **HWC2 passthrough** flavor (`hwcomposer.drm` .so, subdir
`hwc2_device`) — NOT an AIDL hwc3 service. So on Android 14 use the **HIDL composer@2.4
passthrough service** to load it:
- `device.mk`: `PRODUCT_PACKAGES += hwcomposer.drm android.hardware.graphics.composer@2.4-service`
- VINTF manifest: declare `android.hardware.graphics.composer` HIDL **@2.4** (instance "default").
- (If SF rejects HIDL on this AOSP rev, fall back to `android.hardware.graphics.composer3-service.ranchu`
  — the AOSP software composer — which presents to /dev/fb0 and pairs with the Gap-1 vblank copy.)

## NEEDS-SUPERVISOR
- None for B2 itself (tree is warm, no downloads). If `m` pulls a missing prebuilt that needs
  network, that step will be flagged here.
