---
name: whpx-ovmf-amd-blocker
description: WHPX nested virt now works (Win11 25H2) but OVMF
metadata: 
  node_type: memory
  type: project
  originSessionId: 9cacf9ad-18f9-4930-870c-8e108713751b
---

## ★ 2026-07-03 — WHPX "No accelerator found" = `bcdedit hypervisorlaunchtype off` (USER disabled it; will re-enable)
WHPX refused every launch with `WHPX: No accelerator found, hr=00000000` + `failed to initialize whpx: No space left on device`. I INITIALLY MIS-DIAGNOSED this as a leaked WHPX partition slot from the session teardown — WRONG. The user clarified: the session teardown was their **PC turning off**, and separately they had run **`bcdedit /set hypervisorlaunchtype off`** (for unrelated reasons) and forgotten. With the Windows hypervisor disabled, WHPX has no accelerator at all → the "No accelerator found" / ENOSPC errno is just how qemu surfaces a missing hypervisor. NOT a partition leak, NOT RAM (21 GB free), NOT a qemu-cleanup issue. RECOVERY (user is doing it): elevated `bcdedit /set hypervisorlaunchtype auto` then reboot (a Restart, not a Fast-Startup shutdown, so the hypervisor actually re-arms). Then relaunch: `cd /d/AETHER/qemu && schtasks /run /tn AETHER_DBT_Boot`. LESSON: if WHPX says "No accelerator found," CHECK `bcdedit /enum {current} | findstr hypervisorlaunchtype` FIRST before theorizing about partition leaks — a disabled hypervisor is the simplest cause and the errno is misleading. This blocks the CONFIRMING BOOT only; all host-side DBT review/fix/`cargo test` work is unaffected and continues.

## ★★ RESOLVED 2026-06-18 — WHPX BOOTS AETHER, init runs ~100× faster than TCG ★★

**The fix (W1, config-only):** in `qemu/run-x86-auto.py` WHPX branch, replace `-cpu host` +
`-accel whpx` with **`-accel whpx,kernel-irqchip=off`** + **`-cpu kvm64,hv_relaxed,hv_time,hv_synic,enforce=off`**
(override model via `WHPX_CPU=`). Root cause was NEVER "no working QEMU version" — it was that I
only ever tested `-cpu host`. Under QEMU 11.0.50 WHPX, `-cpu host` + forced-nested injects VMX into
guest CPUID → OVMF PlatformPei programs IA32_FEATURE_CONTROL → WHPX #GPs the wrmsr. A **VMX-less
explicit model** (kvm64) advertises no vmx → OVMF never programs it → **no #GP**. Under WHPX the guest
executes on the real Ryzen, so the DBT's SSE4.1/SSSE3/LZCNT/AES (no AVX) run natively regardless of the
model's flags. QEMU at `D:\qemu` IS 11.0.50 (WHPX-working) — run-x86-auto.py defaults are correct.

**Secondary fix (AETHER code):** `hypervisor/src/main.rs` efi_main gated on VMX/SVM HARDWARE support
and `halt()`ed before reaching boot_x86's whpx_hostmode dispatch branch (kvm64 has no SVM → "AMD-V (SVM)
NOT supported" → halt). Patched: each HW-virt `halt()` in main.rs section-2 is now
`#[cfg(not(feature = "whpx_hostmode"))]` so the whpx build prints the probe result but falls through to
the host-mode DBT (which never uses VMX/SVM). Added MSG_WHPX banner. Build:
`cargo +nightly build -Z build-std=core,alloc,compiler_builtins -Z build-std-features=compiler-builtins-mem
--release --target x86_64-unknown-uefi -p hypervisor --features qemu,whpx_hostmode`.

**RESULT:** OVMF boots clean (BdsDxe → BOOTX64.EFI), AETHER runs, `[whpx] host-mode DBT active` +
`WHPX host-mode: VMXON skipped, DBT runs directly`, kernel boots, **EXT4 /system mounts**, **Run
/system/bin/init**, init demand-pages its libs (mmap/openat). MEASURED speed (clean 20s window):
**~131K dispatch/s, ~15 syscalls/s userspace** — vs TCG userspace ~1.8K dispatch/s / ~0.5 syscall/s,
so **~30–70× faster**. SurfaceFlinger (~100k syscalls) projects to ~1.5–2h single run. Run via
`WHPX=1 HARD_TIMEOUT=… bash qemu/grind_boot.sh`. See [[phase-g-userspace-init-reached]].

**★ FIXED 2026-06-18 — cross-page fault FAR bug (the ~1200-syscall init stall).** Root cause: in
`aether-translator/src/runtime/mmu.rs` `aether_mmu_xlate` (load path ~L1588) AND the store path (~L1704),
when a cross-page access (16-byte LDP/LDR-Q/STP straddling a 4 KiB boundary, e.g. at offset 0xff8) had its
SECOND page unmapped, `xlate_page(last)` Err → `record_pending_fault(ctx, va, …)` reported the access
START `va` (in the FIRST, already-mapped page) instead of `last` (in the unmapped SECOND page). So the
kernel demand-paged the first page (no-op) and NEVER the second → guest re-executes the same straddling
access → re-faults forever (observed: 11504× loop on far=0x7f8ab0fff8 esr=0x96000007 translation-L3, init
frozen at total=0x4b0=1200, last syscall mprotect R+X). FIX: report `last` not `va` in both Err arms.
Validated: translator host tests pass (at_exec_proof's ~50% segfault is the known pre-existing flake,
unrelated). This is a GENERAL DBT correctness bug (would bite any cross-page access whose far side is
demand-paged) — only surfaced now because WHPX runs userspace far enough/fast enough to hit it.

**NEXT BLOCKER (current frontier, 2026-06-18) — init exit(1): /dev/null missing.** After the cross-page
fix, init runs to ~2247 syscalls (second-stage, services starting — /dev/socket/logdw connect succeeds so
logd is up) then a forked process does close-all-fds → SetStdioToDevNull → `openat("/dev/null")` → ENOENT
→ bionic `libc: failed to open /dev/null: No such file or directory` → exit_group(1) → kernel panic
"Attempted to kill init". DIAGNOSED via new [psci-exit] dump (boot_x86.rs PSCI-halt arm) + SVC-time string
capture (exceptions.rs aether_svc_enter resolves connect sockaddr / writev-stderr / mknodat path into
shared statics LAST_CONNECT_PATH/LAST_STDERR_MSG/MKNOD_COUNT/DEVNULL_MKNOD_SEEN — init's mm is torn down by
the time the panic reaches the halt, so resolve at SVC time when TTBR0 is live). VERDICT: **mknod_count=0,
devnull_created=0** — init created NO device nodes. So /dev/null was never made: init relies on devtmpfs
(and it isn't populating /dev), OR our direct `/system/bin/init` boot (no ramdisk, system-as-root) skips
first-stage /dev setup. TRIED: `devtmpfs.mount=1` on the cmdline (android_handoff.rs) — kernel auto-mounts devtmpfs on /dev before
init. DID NOT FIX (same /dev/null ENOENT @ ~2058 syscalls). So init OVERLAYS /dev with an empty tmpfs
(hiding the kernel devtmpfs) OR the kernel devtmpfs isn't populating /dev/null. Next diagnostic: add a
mount(nr=40) SVC-time capture (source/target/fstype) to see what init mounts on /dev (tmpfs vs devtmpfs)
— same pattern as the connect/writev capture in exceptions.rs. If init mounts tmpfs but never mknods
(mknod_count=0), that's the real bug (Android init ALWAYS mknods /dev/null after the tmpfs mount — so
either an earlier first-stage CHECKCALL is failing before the mknod section, or the mknods are mis-routed).
Then either fix that first-stage step or make init use the devtmpfs. (devtmpfs.mount=1 left in — harmless.)

**ROOT CAUSE FOUND (2026-06-18) — init SKIPS first-stage, kernel has NO devtmpfs.** Added mount(nr=40)
SVC-capture: **mount_count=0, /dev=<never-mounted>** — init makes ZERO mounts AND zero mknods over the
whole boot. So it never runs Android FirstStageMain (which mounts /dev tmpfs + mknods /dev/null,kmsg,etc).
Boot-log proof: (a) NO `devtmpfs:` messages anywhere → kernel `CONFIG_DEVTMPFS=n` (so `devtmpfs.mount=1`
is silently ignored — that's why it didn't help); (b) there IS a ramdisk (`[android] initrd start=…
size=0x15b2a9`, populate_rootfs ran) but we boot `init=/system/bin/init` from the REAL pmem0 root, so the
ramdisk's first-stage /init is bypassed. Android init started from the real root (not the ramdisk rootfs)
treats first-stage as already done → goes straight to second-stage/service-start → /dev stays the empty
mountpoint on the system image → no /dev/null → every forked service's bionic SetStdioToDevNull fails →
exit(1) → panic. **FIX OPTIONS (needs USER — kernel rebuild is their WSL setup): (A) RECOMMENDED rebuild
kernel with CONFIG_DEVTMPFS=y + CONFIG_DEVTMPFS_MOUNT=y — kernel auto-creates /dev/null before init,
sidesteps init's stage logic + the ramdisk first_stage_mount conflict entirely (devtmpfs.mount=1 already
in cmdline). (B) boot the ramdisk's first-stage /init (drop init= override) — does /dev setup but re-hits
the old first_stage_mount/switch_root EINVAL vs PMEM-root (task #42). (C) bake /dev nodes into the ramdisk
— but the ramdisk rootfs is replaced by pmem0-root, so they vanish.** A is cleanest. New permanent probes
in exceptions.rs: LAST_CONNECT_PATH/LAST_STDERR_MSG/MKNOD_COUNT/DEVNULL_MKNOD_SEEN/MOUNT_COUNT/
DEV_MOUNT_FSTYPE, dumped at the [psci-exit] PSCI-halt arm in boot_x86.rs. NOTE a soft-lockup warning
("kworker/u2:2 stuck 22s") during boot — likely just DBT slowness tripping the 22s watchdog, but could be
devtmpfsd if /dev relies on it. The [psci-exit]/SVC-capture probes are PERMANENT (cheap, only fire on init
exit) — reuse for the next init failure.

**(superseded) earlier mis-diagnosis — init DETERMINISTICALLY stalls at ~1200 syscalls under WHPX.**
init boots, demand-pages its libs (mmap/mprotect/prctl PR_SET_VMA=0x53564d41/openat), reaches `[sys]
total≈0x4b0` (1200) then wedges IN-KERNEL ([stall] "no syscall for 2M dispatches" fires; [pcr] = 16
DISTINCT kernel PCs 0xffffffc008_14e830..8f032f4, a WIDE range — NOT a tight spin). Last syscall =
mprotect (R+X, nr=226). NOT a futex deadlock (all futex calls are WAKE 0x81, no WAIT). The `[tmr]` dump
shows the virtual timer PENDING+ready (pend27=1, ctl=0x5 ISTATUS set, igrpen1=1, pmr0xf0>prio0xa0) but
NOT being consumed — guest had EOIR'd 13420 timer IRQs (iar1==eoir1=0x346c) then STOPPED. So init is
blocked waiting for a wake that never comes while the kernel runs varied background code.
**It is NOT the EL1 tick rate** — changing `EL1_IRQ_DEFER` 4096→65536 (phase-aware, now in boot_x86.rs
`irq_deliverable_now`, gated on SYSCALL_TOTAL>0) did NOT move the stall point (still exactly 1200).
`initcall_debug` only DELAYS it (760 without → 1200 with) via timing, doesn't fix it. Hypotheses being
tested (raised DBT_EVENT_LOG_BUDGET 512→12000 + STALL_NO_SVC_LIMIT 2M→40M, both DIAG-marked in
boot_x86.rs — REVERT after): (a) slow legit kernel op (big fork/copy) exceeding 2M-dispatch threshold =
false positive → init continues past 1200; (b) invisible FAULT LOOP (exc budget was exhausted by the
stall) → repeated far=; (c) true deadlock. The older ~50% root-mount iattr_mutex race is EARLIER
(pre-init); relaunch if a boot stalls before "Run /system/bin/init".

---

**2026-06-18.** The user upgraded Windows 21996 (old Dev Insider) → **26200 (25H2)** specifically to unblock WHPX AMD nested virt. Hardware: **AMD Ryzen 7 5700X (Zen 3)**, Hyper-V running.

**WIN:** WHPX nested virt now WORKS — `qemu -accel whpx` no longer fails with `hr=80370302`. The original blocker is GONE. (Earlier on 21996 it failed because AMD nested virt landed in Win11 22H2/22621+.)

**NEW BLOCKER — OVMF #GPs under WHPX on AMD, before AETHER ever loads.** Every WHPX boot dies in OVMF PlatformPei with:
`X64 Exception 0D (#GP)`, `RCX=0x3A` (= MSR **IA32_FEATURE_CONTROL**, an INTEL VMX/SMX MSR), `RAX/R8=0x60005` (the value), RIP in OVMF PlatformPei. OVMF does a `wrmsr IA32_FEATURE_CONTROL` and WHPX/AMD #GPs it (AMD has no such MSR — AMD uses SVM/VM_CR, not the Intel feature-control MSR).

**Root cause (pinned):** QEMU 11.0.50's WHPX **enables nested virtualization UNCONDITIONALLY** (on old Win it failed trying; on new Win it succeeds). With nested virt on, QEMU presents **VMX (Intel-style)** to the guest even on this AMD host → OVMF's CpuFeatures sees VMX → writes+locks IA32_FEATURE_CONTROL → AMD #GP. AETHER's `whpx_hostmode` does NOT need nested virt (it skips VMXON), so the nested virt is pure collateral damage.

**TRIED, ALL FAIL (still #GP at RCX=0x3A):** `-cpu host`; `-cpu host,-vmx,-svm` (mask doesn't stop it — QEMU forces nested regardless); RELEASE OVMF (retrage/edk2-nightly `RELEASEX64_OVMF.fd`, downloaded to D:\qemu\share\); the latest weilnetz "stable" QEMU (`qemu-w64-setup-20260501.exe`, installed to D:\qemu-stable\ — turned out to be the **same 11.0.50** v11.0.0-12631-g54e84cdc7a). Non-host CPU models (EPYC/qemu64) are rejected by WHPX (needs host passthrough). Hand-rolled direct-QEMU MSYS test loops are flaky (exit 128) — test via run-x86-auto.py instead (reliable).

**LIKELY FIX:** an OLDER QEMU (≤10.x) that does NOT force WHPX nested virt → no VMX exposed on AMD → OVMF doesn't write the MSR → boots. SOURCING is the hard part: weilnetz keeps only the 2 latest (both 11.0.50); MSYS2 archive packages have DLL-dependency hell; no pacman in this Git-Bash MINGW64 shell. Alternatives: rebuild OVMF without the FeatureControl feature (heavy, needs edk2 build env); or QEMU-from-source with the forced-nested-virt removed.

**VERSION HUNT — CONCLUSIVELY EXHAUSTED (2026-06-18).** Tested QEMU 6.1 (6.0.92), 9.0 (8.2.93), 10.2.0, 10.2.50 (2026-03-07 dev), 11.0.50 — all from weilnetz (incl. year-subdirs /w64/2021..2026/, downloaded via curl, installed to D:\qemu-old, D:\qemu-v9, D:\qemu-v10, D:\qemu-v11e). RESULT: **≤10.2.0 = WHPX incompatible with Win11 25H2** (`-cpu host` not supported pre-10.x; `-cpu max`/qemu64 → `whpx: injection failed ... lost (c0350005)`; 10.2.0 + kernel-irqchip=off → `WHPX: Failed to emulate MMIO access EmulatorReturnStatus: 2` → can't boot OVMF). **≥10.2.50 (March 2026) = WHPX works on 25H2 (-cpu host, no injection/MMIO error) BUT forces nested virt → OVMF #GP** at RCX=0x3A on AMD. The 25H2-compat fix and the forced-nested-virt are ENTANGLED in the 10.2.50+ line — no version has compat-fix WITHOUT forced-nested. NO WORKING QEMU+WHPX+AMD+OVMF combo exists. (WHPX needs `kernel-irqchip=off`; split not supported.) Remaining non-fallback fixes are heavy + impractical from this MINGW64 shell: patch QEMU's whpx-all.c to skip the nested-virt enable + rebuild (no MSYS2/pacman here), OR custom OVMF without the CpuFeatures FeatureControl (needs edk2 build env). CLEANEST PATH = REAL HARDWARE (sidesteps QEMU/WHPX/OVMF entirely: real UEFI on the AMD CPU, native).

**Fallbacks that still work:** TCG (slow — init crawls ~0.5 syscall/s); real x86 hardware = the production target (native, but risky to boot an experimental hypervisor on the daily-driver PC).

**Env notes:** shell = MINGW64 Git-Bash (curl yes, wget/apt/pacman no). run-x86-auto.py: `WHPX=1` → `-accel whpx -cpu host`; `OVMF=<path>` overrides firmware. Build whpx variant: `--features qemu,whpx_hostmode`. See [[phase-g-userspace-init-reached]] and docs/phase-g/WHPX-ACCEL-PLAN.md.
