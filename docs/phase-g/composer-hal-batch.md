# Composer/Gralloc HAL batch — apply at NEXT reboot (SF-frame blocker B2)

Status: PREPARED 2026-06-26. Build + stage at the next boot stop (not during a live boot —
AOSP `m` contends for CPU with QEMU, and staging writes vendor.raw which a live boot uses).

## Root cause (agent-confirmed, read-only)
Image HAS: SurfaceFlinger, all graphics type-libs (composer@2.x/allocator@4.0/mapper@4.0),
SwiftShader (`vulkan.pastel.so`), libdrm/libgbm, and the correct SELinux exec labels.
Image MISSING (never in device.mk PRODUCT_PACKAGES): composer HAL, allocator service, mapper impl.
device.mk only pulls the empty `gralloc.aether` stub + non-resolving proprietary `*_adreno` names.
→ SF has no composer/allocator → never presents a frame.

## Batch (do all in ONE reboot)

### 1. device.mk — `/root/aosp/device/aether/aether_arm64/device.mk` lines 65-69
REMOVE the adreno block:
```
PRODUCT_PACKAGES += \
    libEGL_adreno \
    libGLESv2_adreno \
    vulkan.adreno \
    gralloc.aether
```
REPLACE with:
```
PRODUCT_PACKAGES += \
    hwcomposer.drm \
    android.hardware.graphics.allocator-service.minigbm \
    mapper.minigbm \
    gralloc.minigbm
```
(keep `vulkan.pastel` at line 195 — SwiftShader, already staged & working)

### 2. BoardConfig.mk — keep TARGET_USES_HWC2/BOARD_USES_DRM_HWCOMPOSER (already true);
add minigbm backend. If generic `gralloc.minigbm` has no dumb-buffer path for simpledrm,
switch items in (1) to the `*_arcvm` variants (VM/virtual-display tuned, closest to our
simpledrm-under-QEMU reality): `android.hardware.graphics.allocator@4.0-service.minigbm_arcvm`
+ `mapper@4.0-impl.minigbm_arcvm`.

### 3. VINTF — AUTO (no manual fragment). allocator ships allocator.xml, mapper ships
mapper.minigbm.xml as vintf_fragments. HWC2 modules are dlopen'd, not VINTF-declared.
PRODUCT_ENFORCE_VINTF_MANIFEST_OVERRIDE already false → no checkvintf risk.

### 4. sepolicy — `/root/aosp/device/aether/aether_arm64/sepolicy/file_contexts` add 4 lines
(existing contexts already cover `-V[1-2]-service` names; minigbm AIDL name has no `-V` infix):
```
/vendor/bin/hw/android\.hardware\.graphics\.allocator-service\.minigbm   u:object_r:hal_graphics_allocator_default_exec:s0
/vendor/lib(64)?/hw/hwcomposer\.drm\.so                                  u:object_r:same_process_hal_file:s0
/vendor/lib(64)?/hw/gralloc\.minigbm\.so                                 u:object_r:same_process_hal_file:s0
/vendor/lib(64)?/hw/mapper\.minigbm\.so                                  u:object_r:same_process_hal_file:s0
```
allocator .rc ships with the module; `hal_graphics_allocator_default` is a standard
auto-transition domain → NO explicit seclabel needed (unlike custom keymint).

### 5. Build (incremental — out/ exists) then stage
```
cd /root/aosp && source build/envsetup.sh && lunch aether_arm64-userdebug  # confirm exact lunch combo
m hwcomposer.drm android.hardware.graphics.allocator-service.minigbm mapper.minigbm gralloc.minigbm
# then rebuild vendor.img + restage into qemu/images/vendor.raw via the existing _stage_images.sh flow
```
Lands: `/vendor/lib64/hw/hwcomposer.drm.so`, `/vendor/bin/hw/android.hardware.graphics.allocator-service.minigbm`,
`/vendor/lib64/hw/mapper.minigbm.so` (+xml), `/vendor/lib64/hw/gralloc.minigbm.so`, + auto allocator.rc/xml.

### 6. Runtime gate (after reboot)
`/dev/dri/card0` exists; `lshal | grep -E 'allocator|composer'` registered; logcat SF shows
"DisplayDevice"/composition with NO "Failed to load HWC"/"ComposerClient" error.

## Fallback E — if simpledrm lacks usable KMS planes (drm_hwcomposer logs "No connectors"/
"Failed to find a compatible plane"): DROP `hwcomposer.drm` → SF uses in-process software
composition (RenderEngine on SwiftShader) presenting to /dev/fb0 (Gap-1 fb0→GOP copy already
works). Keep allocator/mapper (use `*_arcvm` dumb-buffer variant). Add props to device.mk:
`debug.sf.disable_hwc_vds=1 debug.hwui.renderer=skiagl`. Ensure `/dev/fb0`=graphics_device,
`/dev/dma_heap/system`=dmabuf_system_heap_device in file_contexts.
