# WHPX Acceleration Plan — the realistic unlock for reaching the display gate

**Date:** 2026-06-18
**Status:** analysis complete, implementation NOT started (deliberate — see risks)

## The problem this solves

The x86-tier boot now reliably reaches Android `/system/bin/init` and init
**runs and progresses** (dynamic linker loading libraries — confirmed via the
`[sys]` syscall heartbeat: total climbs 88→1119, varied openat/mmap/mprotect/
mremap/prctl-PR_SET_VMA). But it **crawls at ~0.5 syscalls/sec**.

The crawl is **NOT an AETHER bug and NOT JIT thrashing** (enlarging the 16 MiB
JIT arena to 128 MiB REGRESSED ~3×, proving the working set fits 16 MiB). It is
the **QEMU-TCG double-emulation tax**: TCG software-emulates the x86 host CPU
that runs AETHER, which then DBT-translates ARM→x86. init is exception-heavy
(every few instructions: a syscall or a demand-paging fault → EL0⇄EL1 round-trip
→ many translated kernel blocks), and each of those blocks is re-emulated by TCG.

Reaching SurfaceFlinger (init second-stage → servicemanager → zygote → ART →
system_server → SurfaceFlinger) needs ~100k+ syscalls ⇒ **tens of hours** under
TCG. Not feasible in a single boot, and boot state does not persist.

**On real x86 hardware AETHER's translated code runs natively — fast.** The wall
is the *test harness*, not the product.

## Why WHPX is feasible (the key architectural fact)

`hypervisor/src/boot_x86.rs:1751-1758`: the LIVE DBT runs in **HOST MODE** —
`run_android_dispatch_loop(regs)` — and explicitly **does NOT VMLAUNCH**. It
CALLs RET-terminated translated x86 blocks (R15 = guest ctx) and resolves guest
memory through a **software MMU** (`aether_mmu_xlate`/`aether_mmu_store`), not
EPT. The VMLAUNCH/VMRUN paths are the *unarmed/dummy* case only.

So the guest (VMX non-root) is never actually used for the Android boot. The
only thing forcing hardware-virt is the `VMXON` + `init_vtx_foundation` /
`init_svm_foundation` setup that runs *before* the dispatch loop. `VMXON` by a
guest requires nested VMX, which **WHPX does not expose** → AETHER currently
cannot run under `-accel whpx`.

`-accel whpx` IS available in the user's QEMU (`qemu-system-x86_64 -accel help`
lists `tcg` and `whpx`). WHPX gives ~10–100× over TCG.

## The change (feature-flagged, baseline-preserving)

Add a Cargo feature (e.g. `whpx_hostmode`) that, when set:

1. **Skips `VMXON` / `init_vtx_foundation` / `init_svm_foundation`** and the EPT/
   NPT build (all VMX/SVM-specific). Under WHPX, AETHER runs as a plain ring-0
   UEFI app — no nested virt needed.
2. **Keeps**: the host page-table (host CR3) that identity-maps the guest-PA
   windows the software MMU dereferences — the handoff region (`STAGED_BOOT_IMG_PA`
   = 2 GiB, `HANDOFF_REGION_SIZE`), the PMEM `/system` window (12 GiB), and MMIO.
   See memory `phase-g` notes #39/#40 ("2nd MMU window for PMEM", "Host-CR3
   1 GiB-leaf map for high PMEM region"). VERIFY this host CR3 is built and made
   active independently of VMXON; if it is currently only established as part of
   the VMX host-state setup, hoist it out so it is active in the no-VMX path.
3. **Keeps**: the host IDT (`host_idt.rs`) that catches DBT faults — works in
   ring 0 without VMX.
4. Goes straight to `run_android_dispatch_loop(regs)` once the Android handoff
   is armed (`dbt_dispatch::is_armed()`), exactly as the armed branch already
   does, minus the VMXON before it.

### Open questions to resolve during implementation
- Is the active CR3 during `run_android_dispatch_loop` the VMX *host* CR3 (set by
  VMRESUME/VMLAUNCH host-state) or a CR3 AETHER loads with `mov cr3`? If the
  former, the no-VMX path must `mov cr3, <host_cr3>` itself before the loop.
- Does `build_guest_page_table` (the "guest_cr3") double as the page table the
  host-mode DBT executes under, or is it only the unused VMX-guest CR3? Trace
  which CR3 is live when a translated block dereferences a guest PA.
- `aether_mmu_xlate` returns a host PA; confirm that PA is reachable under the
  active CR3 in ring 0 (it must be — the DBT already works in VMX-root, which
  uses the same software walk; the question is only which CR3 is loaded).

## run-x86-auto.py change
- `-accel tcg,tb-size=512` → `-accel whpx`
- `-cpu max` may not be valid under WHPX; use `-cpu host` (or a WHPX-accepted
  model). Keep `-machine q35`, OVMF pflash, the `-device loader` for system.raw,
  and the serial/QMP wiring unchanged. QEMU+OVMF+WHPX is a common Windows-guest
  config, so UEFI boot under WHPX should work.

## Risks (why this wasn't done blind autonomously)
- WHPX may reject some OVMF/UEFI or q35 features → AETHER might not boot at all
  under WHPX (an OVMF/WHPX rabbit hole independent of AETHER).
- If the live host CR3 is entangled with VMX host-state setup, hoisting it out is
  non-trivial and could destabilize the working TCG path.
- It changes the *test methodology* significantly; worth a conscious decision.

## Fallback
If WHPX won't boot AETHER, the TCG path still WORKS — it's just slow. A multi-hour
TCG boot pushes init toward second-stage; use the `[sys]` heartbeat to track it.

## Validation
Boot under WHPX; expect the same `[sys]` heartbeat trajectory but the `total`
climbing 10–100× faster, init reaching `/dev/kmsg` (first `init:` kmsg lines) in
seconds-to-minutes instead of never, then second-stage → services → SurfaceFlinger.

## IMPLEMENTATION STATUS (2026-06-18) — DONE, but BLOCKED on this host

The code is **implemented and validated**:
- Cargo feature `whpx_hostmode` (hypervisor/Cargo.toml) gates the skip.
- boot_x86.rs vendor branch: when the feature is on and the handoff is armed, it
  identity-maps the JIT region into the host CR3, calls `translator_dbt_init`,
  installs the host IDT, and runs `run_android_dispatch_loop` directly — **no
  VMXON / EPT / VMLAUNCH**. (The first attempt exited after 1 dispatch because it
  forgot `translator_dbt_init`; added → fixed.)
- Built with `--features qemu,whpx_hostmode` and **validated under TCG**: the
  kernel boots normally (`Booting Linux ... 6.1.79`, iter 22.5M and climbing), so
  the VMXON-skip is correct.
- `qemu/run-x86-auto.py`: `WHPX=1` env switches to `-accel whpx -cpu host,-vmx,-svm`.

**BLOCKER — this host's WHPX rejects nested virtualization:**
`qemu-system-x86_64 -accel whpx` fails at init with
`WHPX: Failed to enable nested virtualization, hr=80370302` — and this QEMU build
enables nested virt UNCONDITIONALLY (the failure persists with no `-cpu`, with
`-cpu host,-vmx,-svm`, and with `vmx=off,svm=off`). hr=0x80370302 = the host's
Hyper-V/WHPX does not provide nested virt to the partition. This is a HOST
capability issue, not an AETHER or QEMU-flag issue, so WHPX cannot run here as-is.

**To unblock (host-side, for the user):**
1. Ensure the physical CPU exposes nested virt and Hyper-V is configured for it
   (modern Intel VT-x+EPT / AMD-V do; may need enabling in firmware + Windows
   features). Some hosts need `bcdedit /set hypervisorlaunchtype auto` + Hyper-V
   role + a Windows build that exposes nested virt to WHPX.
2. OR use a QEMU build whose WHPX path makes nested virt optional (doesn't force
   the partition property).
3. OR run AETHER on **real x86 hardware** (bare metal) — the DBT then runs natively
   with no emulation layer at all; this is the production target anyway.

Until then the test is **TCG-only** and the Android boot to SurfaceFlinger is
impractically slow (~tens of hours, no state persistence across boots).
