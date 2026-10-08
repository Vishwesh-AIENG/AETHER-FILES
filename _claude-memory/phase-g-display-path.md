---
name: phase-g-display-path
description: "Display path to SurfaceFlinger — Gap 1 (simple-framebuffer) IMPLEMENTED in hypervisor (untested); Gaps 2/3 (SwiftShader EGL + gralloc) are IMAGE-side, cannot fix from hypervisor"
metadata:
  node_type: memory
  type: project
  originSessionId: 9cacf9ad-18f9-4930-870c-8e108713751b
---

2026-06-21. After clearing the DBT walls (CASP/LSE, FCVT, FCSEL, FMOV-imm), the path to a SurfaceFlinger FRAME has 3 known non-DBT gaps. Status:

**Gap 1 — simple-framebuffer — ✅ VERIFIED WORKING 2026-06-24.** Boot serial confirms: `[drm] Initialized simpledrm 1.0.0 ... for 7ec00000.framebuffer on minor 0` → `simple-framebuffer 7ec00000.framebuffer: [drm] fb0: simpledrmdrmfb frame buffer device` → `probe ... returned 0`. The hypervisor-carved FB node (at PA 0x7ec00000, top of guest RAM) binds and creates **fb0**. simpledrm display device now exists. Original (now-confirmed) implementation notes below:

**Gap 1 — simple-framebuffer (the real first display blocker) — IMPLEMENTED in the hypervisor.** Kernel IS `Image_simpledrm` and `simpledrm_platform_driver_init` runs (returns 0 @ t=89) but did NOT bind (no `fb0`, no "Console: switching to colour frame buffer") because the live DTB had NO `simple-framebuffer` node. WIRED IT:
- `kernel.rs`: `pub struct DtbFramebuffer{base,size,width,height,stride,bgr}` + `static DTB_FB` + `set_dtb_framebuffer()`/`dtb_framebuffer()`. `build_android_dtb` now emits (when DTB_FB set) a `/reserved-memory/framebuffer@<base>{reg; no-map}` carve-out + a top-level `framebuffer@<base>{compatible="simple-framebuffer"; reg; width; height; stride; format="a8r8g8b8"(bgr)/"a8b8g8r8"; status="okay"}`.
- `boot_x86.rs`: `pub fn host_framebuffer()` getter for the captured UEFI-GOP FB (FB_INFO, set pre-EBS from main.rs). Plus a **vblank copy** in the dispatch heartbeat (`if (iter & 0xF_FFFF)==0`): `copy_nonoverlapping(guest_fb.base → host_gop_fb.base, min(sizes))` — the guest FB IPA is host-backed (WIN identity map) so directly readable; same geometry/format → straight copy presents to the real screen.
- `android_handoff.rs prepare_android_handoff_at`: before `build_android_dtb`, carves the FB from the TOP of EPT/NPT guest RAM (`fb_base = stage_pa + region_size_out - fb_size`, 2 MiB-aligned, `fb_size = round2MiB(pitch_px*4*height)`), geometry from the host GOP FB, calls `set_dtb_framebuffer`. 83 exec-proofs pass; hypervisor builds clean. **VERIFY NEXT BOOT (early, t~89): does simpledrm bind? look for `fb0` / "Console: switching to colour frame buffer" / `/dev/dri/card0`.** Untested risks: FB top-of-RAM placement vs kernel use; format string vs actual GOP bpp; simpledrm probe requirements; node placement (top-level vs /chosen).

**Gap 3 — gralloc for the no-render-node path — KERNEL SIDE PRESENT, gralloc HAL is IMAGE-side.** simpledrm exposes NO render node (`/dev/dri/renderD128`), only dumb buffers. CONFIRMED the kernel HAS dma-heap: `dma_heap_init` returns 0 @ t=24 → `/dev/dma_heap/system` should exist for CPU-accessible GraphicBuffers. BUT the gralloc HAL selection (`ro.hardware.gralloc` in build.prop) + the HAL .so must be in the system/vendor image — CANNOT be set from the hypervisor (it's a `ro.` build.prop, not cmdline-overridable). The AETHER ch46/ch53 gralloc config targets `/dev/dri/renderD128` (GPU) which simpledrm lacks. IMAGE FIX NEEDED: gralloc HAL configured for dma-heap/system (e.g. AOSP `gralloc.default` or minigbm `dumb`-buffer mode).

**Gap 2 — software GLES RenderEngine — IMAGE-side, CANNOT fix from hypervisor.** SurfaceFlinger composites via a GLES RenderEngine (libEGL/libGLESv2). Under QEMU there is NO GPU; the AETHER vendor config targets HARDWARE Mesa (freedreno/NVK/RADV) which won't init without silicon. SF needs **SwiftShader** (software GLES: `libEGL_swiftshader.so` + `ro.hardware.egl=swiftshader` in build.prop) OR llvmpipe. `ro.hardware.egl` is a build.prop value, NOT cmdline-overridable → MUST be baked into the system image. Production config explicitly forbids software fallback (bring-up-vs-production tension, unresolved). IMAGE FIX NEEDED.

**Other known gaps (document):**
1. DBT instruction-coverage grind is NOT done — more UD2/TranslateFail walls likely before SF even launches (boot was at t~1053, SF is much further). Each is a fix-and-reboot (method: grep `[dbt] arm:` words → objdump → host-translate the real block to find the UD2 op).
2. drm_hwcomposer HAL must be in the image + configured for simpledrm (KMS modeset on a dumb display).
3. The vblank copy is naive (full-frame at heartbeat cadence ~0.1 Hz under emulation) — fine for the gate (a frame appears), not for smooth display.
4. SF/HWC need `/dev/dma_heap/system` device node created by ueventd (selinux + the heap registered) — verify the node appears.

**Bottom line:** "SF launches + initializes" → reachable once DBT coverage is done + Gap 1 binds. "SF composes + presents a real frame" → ALSO needs Gaps 2 (SwiftShader) + 3 (gralloc) in the IMAGE, which require an AOSP/build.prop rebuild this environment cannot do. See [[phase-g-ldpsw-scale-getmntent-gate]] for the DBT walls (3=CASP/LSE, 4=FCVT, 5=FCSEL, 6=FMOV-imm).

**2026-06-24 UPDATE — Gap 2 IS buildable: AOSP tree FOUND at WSL `/root/aosp` (android-14.0.0_r74, `external/swiftshader` present).** Earlier "cannot rebuild" was wrong — the user's prior AOSP builds (29 runs, see docs/aosp-build-history.md) left a warm tree. Doing the PROPER fix:
- `device/aether/aether_arm64/device.mk`: added `PRODUCT_PACKAGES += vulkan.pastel` (SwiftShader software Vulkan ICD = `/vendor/lib64/hw/vulkan.pastel.so`) + `PRODUCT_VENDOR_PROPERTIES += ro.hardware.egl=angle ro.hardware.vulkan=pastel`. ANGLE (libEGL_angle.so, already installed) translates GLES→Vulkan→SwiftShader.
- **Critical fix:** device.mk:148 had `ro.hardware.egl=adreno` in SYSTEM props which SHADOWS the vendor `angle` (ro. props: first-loaded/system wins). Changed 148 → `angle`.
- Build invocation gotchas (AOSP 14): lunch combo is `aether_arm64-ap2a-user` (release token `ap2a`, NOT bare `-user`); and `lunch … | tail` runs lunch in a SUBSHELL so TARGET_PRODUCT/RELEASE are lost → run lunch UN-piped. Build: `cd /root/aosp && source build/envsetup.sh && lunch aether_arm64-ap2a-user && m -j$(nproc)`. Incremental from run-29.
- Gap 3 RE-ASSESSED: `device/aether/aether_arm64/hal/gralloc/GrallocAllocator.cpp` is a STUB ("no IAllocator export → loader falls back to AOSP default gralloc-mapper passthrough"); real allocator = functional default + `gralloc.default.so` + dma-heap. Not a hard blocker.
- Post-build staging: `/root/aosp/_stage_images.sh` (simg2img system.img/vendor.img → `/mnt/d/AETHER/qemu/images/{system,vendor}.raw`, with .bak backups). simg2img at `/root/aosp/out/host/linux-x86/bin/simg2img`.
