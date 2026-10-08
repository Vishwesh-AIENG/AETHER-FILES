---
name: phase-d-printk-live-android15
description: "2026-06-06 commit d30223c. Linux 6.1.60 Android 15 GKI BOOTS via AETHER x86 DBT. printk via PL011 alive, kernel banner printed, machine model matched (aether,android-partition). Reached setup_arch -> arm64_memblock_init -> memblock_clear_nomap. New blocker: spurious-translation-fault loop on ffffffc00a200010 (kernel's AT-probe says spurious, but our walker re-faults on ERET retry). Need AT S1E1R + PAR_EL1 honoring OR walker fix for kernel image initmem region."
metadata: 
  node_type: memory
  type: project
  originSessionId: same
---

## What got us here (Phase D fixes)

Three small fixes turned the boot from "kernel hangs at iter 0x1bb" into "Linux kernel banner on PL011":

1. **AddSubExtReg full lift** (`aether-translator/src/lift/mod.rs`). The lifter previously had a TODO comment "Approximation: model as plain add/sub (extend/imm3 details refined in Phase B)". For real Linux kernel code this was lethal -- `add x17, x8, w17, uxtw #2` lifted as `add x17, x8, x17` (full 64-bit X17 instead of zero-extended W17, and dropping the *4 scale). The kernel's CRC32 inner loop uses this exact pattern on every byte. The fix:
   - Match on `extend` to derive `(rm_width, signed)`.
   - Read Rm as W or X based on rm_width.
   - Emit Zext/Sext to dest width if rm_width < dest_width.
   - Emit Shl by `imm3` if imm3 != 0.
   - Then Add/Sub.

2. **Spill-safe Sext/Zext/Trunc** in `lower_int.rs`. Bare `Self::gpr()` returns SCRATCH0=RAX for spilled values -- mandatory now that AddSubExtReg emits Zext+Shl chains in register-pressure-heavy blocks. Routed through `src_in`/`dest_work`.

3. **HEAP_SIZE 32 MiB -> 256 MiB** in `hypervisor/src/lib.rs`. With AddSubExtReg fixed, the boot advanced to iter ~8.8M before OOMing the bump arena ("memory allocation of 1536 bytes failed"). 256 MiB covers the JIT cache + BlockCache hash through Android userspace.

## Boot trajectory

iter 0x1bb (jump-table mis-dispatch) → ~22M (BRK loop on CRC fault) → ~8.8M (OOM) → **~31M with printk LIVE**.

Live kernel output (com1.log):

    [    0.000000][    T0] Booting Linux on physical CPU 0x0000000000 [0x410fd0c0]
    [    0.000000][    T0] Machine model: aether,android-partition
    [    0.000000][    T0] Stack Depot is disabled
    [    0.000000][    T0] KVM is not available. Ignoring kvm-arm.mode
    [    0.000000][    T0] earlycon: pl11 at MMIO32 0x0000000009000000 (options '')
    [    0.000000][    T0] printk: bootconsole [pl11] enabled
    [    0.000000][    T0] Enabling dynamic shadow call stack
    [    0.000000][    T0] efi: UEFI not found.

Kernel: `Linux 6.1.60-android15-0-g856b6ec7037f-ab11032209 #1` -- this is Android 15's GKI 6.1 kernel on ARM64, executing on x86 via our DBT.

Call trace at the WARNING:

    Ignoring spurious kernel translation fault at virtual address ffffffc00a200010
    WARNING: CPU: 0 PID: 0 at arch/arm64/mm/fault.c:379 __do_kernel_fault+0x150/0x284
    Call trace:
      __do_kernel_fault+0x150
      do_bad_area+0x30
      do_translation_fault+0x40
      do_mem_abort+0x58
      el1_abort+0x3c
      el1h_64_sync+0x68
      memblock_clear_nomap+0x60
      arm64_memblock_init+0x158
      setup_arch+0x154
      start_kernel+0x74
      __primary_switched+0xc8

So we are firmly inside `setup_arch` past `__primary_switched`. The kernel made it all the way to the memblock-walking phase of arch init.

## Current blocker -- spurious-fault retry loop

The VA `ffffffc00a200010` is the kernel image base (0xffffffc008000000) + 0x2200010. The kernel image is ~33 MiB (`kernel_size=0x1faca00`), so 0x2200010 is just PAST the image's loaded extent. This is .init.data or .meminit.data territory -- the memblock arrays.

The kernel's `is_spurious_el1_translation_fault` runs `AT S1E1R, x19` and checks PAR_EL1. If PAR.F=0 it WARNs and returns 0 (handled). On real hardware, the retry succeeds because the fault was a TLB race. On our DBT:

1. Kernel issues `AT S1E1R, X19` -- our translator does NOT model AT instructions. It probably ignores the MSR write or treats it as a no-op. PAR_EL1 stays at its prior value (likely 0).
2. Kernel reads PAR_EL1, sees F=0, decides spurious.
3. ERET to faulting PC.
4. Walker walks page tables for VA 0xffffffc00a200010, returns translation fault again.
5. Loop forever.

## Two paths forward

A. **Implement AT S1E1R + PAR_EL1 properly.** Decode the MSR write (sysreg S0_0_C7_C8_0), pass the GPR value through the walker as a probe, write PAR_EL1 accordingly. Catch: even if we report PAR.F=1 (fail), the kernel would then call die_kernel_fault and panic -- which doesn't fix the underlying issue. The kernel needs the LOAD to succeed.

B. **Fix the walker for kernel-image initmem region.** Find out why our walker translation fault fires on `ffffffc00a200010`. Possibilities:
   - Kernel page tables don't actually cover this VA (kernel's mapping logic).
   - Our walker mis-reads a valid page table entry kind (e.g., a block descriptor at level 2).
   - The corresponding PA (kernel_base_pa + 0x2200010 = 0x7e200010) is not in the NPT identity map. (Earlier traces confirm NPT covers 0x77e00000..0xb7e00000, so PA 0x7e200010 IS mapped.)

   So this is almost certainly a kernel-page-table-vs-walker mismatch. Need to dump the page table at offset corresponding to VA 0xffffffc00a200010 (TTBR1=0x7e047000) and follow the L0/L1/L2/L3 chain manually, compare against what the walker reads.

C. **Pragmatic ELR-bump on repeated identical fault.** When we see the same {ELR, FAR, ESR} triple fault 4+ times in a row, advance ELR by 4 to skip the offending load. Loses correctness on whatever the load was doing, but might let the boot continue past initmem init. Not recommended unless A/B fail.

## Files changed (commit d30223c)

- `aether-translator/src/lift/mod.rs` -- AddSubExtReg proper lift
- `aether-translator/src/backend/lower_int.rs` -- Sext/Zext/Trunc spill-safety  
- `hypervisor/src/lib.rs` -- HEAP_SIZE 32 MiB -> 256 MiB
- `hypervisor/src/boot_x86.rs` -- CRC diagnostic hooks (left in for next session)

Translator tests: 66/66 lib green.

Linked: [[adr-adrp-per-insn-pc-fix]] [[phase-d-brk-injector-blocker]] [[x86-jit-execution-engine-missing]].
