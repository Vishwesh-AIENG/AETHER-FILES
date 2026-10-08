---
name: kernel-rebuild-recipe
description: How to rebuild the AETHER guest GKI 6.1.79 kernel (hypervisor-optimized) in WSL
metadata: 
  node_type: memory
  type: reference
  originSessionId: 9cacf9ad-18f9-4930-870c-8e108713751b
---

**2026-06-18.** One-shot hypervisor-optimized rebuild of the AETHER guest kernel (android-common GKI
**6.1.79**), to fix the `/dev/null` blocker (init never sets up /dev; kernel had `CONFIG_DEVTMPFS=n`) and
fold in every other kernel issue. See [[whpx-ovmf-amd-blocker]] for why.

**Environment (WSL Ubuntu-24.04, user=root):**
- Toolchain: `/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-` (Bootlin GCC, survived the Win update).
- Source: bare repo `D:\AETHER\gki-src.git` (branch `deprecated/android15-6.1`). Clone INTO WSL ext4
  (`git clone /mnt/d/AETHER/gki-src.git ~/gki-src` — long paths fail on the Windows drive). If `~/gki-src`
  exists but isn't a git repo (stale empty dir), `rm -rf` it first.
- Deps (apt, network OK now): `build-essential bc bison flex libelf-dev libssl-dev cpio gzip git rsync`.
- Base config: `D:\AETHER\qemu\kernel.config` (the real 208 KB .config — clang/full-preempt/no-devtmpfs).

**Build driver:** `D:\AETHER\qemu\_kbuild_step2.sh` (cp base config → `scripts/config` recipe →
olddefconfig + verify-and-refix loop → `make O=out -jN Image` → copy to `/mnt/d/AETHER/_kernel_new`). Run:
`wsl -d Ubuntu-24.04 -- bash -c 'tr -d "\r" < /mnt/d/AETHER/qemu/_kbuild_step2.sh | bash'` (tr strips CRLF).

**The config recipe (scripts/config --file out/.config), grouped:**
- **A. THE FIX:** `-e DEVTMPFS -e DEVTMPFS_MOUNT` (kernel auto-creates /dev/null before init).
- **B. Display:** `-e DRM -e DRM_KMS_HELPER -e DRM_SIMPLEDRM -e SYSFB -e SYSFB_SIMPLEFB -e FB -e FB_SIMPLE
  -e FRAMEBUFFER_CONSOLE -e DMABUF_HEAPS -e DMABUF_HEAPS_SYSTEM` (simpledrm leaf for SurfaceFlinger FB).
- **C. Hypervisor opt (CONSERVATIVE — do NOT touch PREEMPT or HZ):**
  `-d SOFTLOCKUP_DETECTOR -d HARDLOCKUP_DETECTOR -d DETECT_HUNG_TASK` (kill false "stuck 22s" panics) `;
  --set-val RCU_CPU_STALL_TIMEOUT 300 ; -d KPROBES -d KPROBE_EVENTS` (init_kprobe_trace hang).
  **★ DO NOT set PREEMPT_VOLUNTARY** — it changes `___slab_alloc`'s preempt/local_lock codegen into a
  form the DBT mis-executes → the SLUB slow-path CAS/lock loop spins forever (init wedges ~642 syscalls,
  [pcr] all in `___slab_alloc+0x100`, timer pending-not-consumed). Keep full `CONFIG_PREEMPT` (base value);
  the lost-wake race it would "fix" is already handled by `EL1_IRQ_DEFER` (boot_x86.rs). **★ Keep HZ_250**
  (base) — HZ_100 risks a mismatch vs the dispatch-count-based EL1_IRQ_DEFER timing. Lesson: only change
  configs that DON'T alter hot-path instruction codegen (watchdogs/kprobes/RCU-timeout are safe; PREEMPT/HZ
  are not).
- **F. DBT workaround (BPF):** `-d BPF_JIT_ALWAYS_ON -d BPF_JIT`. The DBT mis-translates bpf_convert_filter
  (cBPF→eBPF, malformed program); with the JIT the kernel returns -ENOTSUPP and `ptp_classifier_init`
  BUG_ON()s during sock_init (panic). The interpreter tolerates the malformed program (ptp/seccomp
  classification is irrelevant to boot). The old boot_x86.rs ptp-BUG hotpatch is keyed to the old layout
  and self-skips (it verifies bytes first) — harmless but no longer effective; BPF_JIT-off replaces it.
- **D. GCC + openssl-cert disables:** `-d LTO_CLANG -d LTO_CLANG_FULL -d LTO_CLANG_THIN -d CFI_CLANG
  -d SHADOW_CALL_STACK -d RUST -d UBSAN -d UBSAN_TRAP -d KASAN -d KCSAN -d MODULE_SIG -d MODULE_SIG_ALL
  -d MODULE_SIG_FORMAT -d SYSTEM_TRUSTED_KEYRING -d SYSTEM_DATA_VERIFICATION -d DM_VERITY -d FS_VERITY
  -d CFG80211_REQUIRE_SIGNED_REGDB`.
- **E. GKI make-build fixes (NOT obvious — a plain `make` lacks bazel artifacts):**
  `-d TRIM_UNUSED_KSYMS --set-str UNUSED_KSYMS_WHITELIST "" -d DEBUG_INFO_BTF -d DEBUG_INFO_BTF_MODULES`.
  Without E the build dies: TRIM_UNUSED_KSYMS wants the bazel `.../abi_symbollist.raw` whitelist
  (`autoksyms.h Error 1`); DEBUG_INFO_BTF needs `pahole`. Both are GKI ABI features irrelevant to our guest.
- **olddefconfig RE-ENABLE trap:** it re-enables `SYSTEM_TRUSTED_KEYRING` (+ cert chain) via deps — loop
  `-d` + olddefconfig until `grep ^CONFIG_<x>=y` is clean (the script does up to 3 passes).
- Verified config (this run): +DEVTMPFS +DEVTMPFS_MOUNT +DRM_SIMPLEDRM +PREEMPT_VOLUNTARY +HZ_100
  +OF_PMEM +EXT4_FS_SECURITY +SERIAL_AMBA_PL011_CONSOLE; -MODULE_SIG -SYSTEM_TRUSTED_KEYRING -KPROBES
  -SOFTLOCKUP_DETECTOR -DETECT_HUNG_TASK -PREEMPT -LTO_CLANG; RCU_CPU_STALL_TIMEOUT=300 HZ=100.

**Repack (Windows side):** the boot.img kernel is RAW ARM64 Image (magic `4d 5a`=MZ, NOT gzip;
kernel_size 27.3 MB, hdr v4). `cp boot.img boot.img.predevtmpfs.bak` then
`python tools/repack_bootimg.py qemu/efi-x86/EFI/AETHER/boot.img.simpledrm-gcc.bak _kernel_new
qemu/efi-x86/EFI/AETHER/boot.img 67108864` (donor supplies ramdisk+header; AETHER uses the DTB cmdline
from android_handoff.rs, not the boot.img cmdline). Test: `WHPX=1 bash qemu/grind_boot.sh` → expect
`devtmpfs: mounted` + init past the /dev/null panic.
