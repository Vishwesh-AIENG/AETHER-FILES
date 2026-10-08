---
name: phase-d-walker-kimg-fallback
description: "2026-06-06 commit 89ec7a4. Walker kernel-image VA->PA fallback + host PT handoff-RW = arm64_memblock_init runs clean. 0 live faults, 0 spurious WARNs. Linux 6.1.60 GKI prints full version banner and runs 8.9M blocks. Next: silent past 'efi: UEFI not found.'"
metadata: 
  node_type: memory
  type: project
  originSessionId: same
---

## What this commit fixed

The kernel's `arm64_memblock_init` was stuck in a spurious-translation-fault retry loop on VA `0xffffffc00a200010` (and later `0xc000010`). Linux's `is_spurious_el1_translation_fault` runs `AT S1E1R + read PAR_EL1`; we don't model AT so PAR stays 0, kernel decides "spurious", WARNs once and ERETs back to the faulting PC. Walker faults again. Loop forever.

Two complementary fixes broke the loop without needing to model AT:

### (1) Walker kernel-image VA->PA fallback (`aether-translator/src/runtime/mmu.rs`)

Linux's `__create_page_tables` in head.S maps ONLY `[_text, ALIGN(_end, 2 MiB))`. Anything past that is unmapped in TTBR1 — but the kernel still accesses some VAs in this range. The kernel's `phys_to_virt(pa)` early in boot returns a linear-map VA via `PAGE_OFFSET + (pa - PHYS_OFFSET)` formula; for our setup that hits VAs in `0xFFFFFFC0_0A000000..0xFFFFFFC0_0F000000`, JUST past the kernel image mapping. Real Linux is fine because paging_init eventually sets up the linear map; but we hit the access BEFORE paging_init.

New API (in `mmu.rs`):
```rust
pub extern "C" fn aether_mmu_set_kimg_fallback(va_base: u64, pa_base: u64, span: u64);
```

When the regular TTBR1 walk fails AND the VA is in `[va_base, va_base+span)`, the walker returns PA = `(VA - va_base) + pa_base` (confined to the handoff window). Configured at dispatch arm with a 1 GiB span covering the whole L1[256] kernel-VA region.

### (2) Host PT handoff-RW (`hypervisor/src/boot_x86.rs::host_pt_make_handoff_rw`)

OVMF's identity map sometimes leaves staged-RAM ranges as `PTE.W=0`. With the kimg fallback resolving accesses to staged PAs, lifted ARM64 stores into those PAs trigger HOST `#PF` (P=1 protection-violation, W=1 write attempt).

Walk host CR3 covering low 4 GiB and OR-in `PTE.W=1` on every present leaf (including 1 GiB / 2 MiB large pages). Bootstrap problem: the host PT pages themselves may also be `W=0`, so OR-ing W into the PT entry itself faults. Solution: transiently clear `CR0.WP` for the walk, then restore. WP stays =1 afterwards so buggy lifted stores can't corrupt hypervisor `.text` going forward.

```rust
unsafe fn host_pt_make_handoff_rw() {
    // saved_cr0 = read CR0;  CR0.WP = 0;
    // walk PML4 -> PDPT -> PD -> PT, OR-in W=1 on every present entry
    //   (large page: OR-in on entry itself; advance by page size)
    // CR3 reload to flush TLB
    // restore saved_cr0 (WP=1 again)
}
```

Called once post-ExitBootServices.

## Result

`arm64_memblock_init` runs clean:
- **0 live MMU faults** (`flt = baseline 0x41` stays constant)
- **0 spurious-translation-fault WARNs**
- Linux 6.1.60 GKI prints the full version banner string + `efi: UEFI not found.`
- Boot reaches `iter ~0x880000` = ~8.9 M translated blocks before the run is sampled

## Next blocker

After the 8th printk line ("efi: UEFI not found.") the kernel runs silently — no new console output, no fault. Likely paths:
- An unmodeled sysreg the kernel reads in a loop (e.g. ID_AAxxxxx feature MSRs that we return 0 for, causing the kernel to disable some path and loop on an alternative).
- An unsupported instruction sequence (NEON/atomic LDXR-STXR pair that our translator handles as UD2 path? -- but the run shows no UD2 / no BRK).
- An infinite memset/clear loop in paging_init that the AT-S1E1R-not-modeled would have surfaced.

Heartbeat at iter 0x88_0000 shows pc=0xffffffc0087f0840 in some function, with `last MMIO=0x09000000` (PL011). So MMIO is still active. The next investigative step is to run for longer and trace the dispatcher heartbeat, looking for a stuck-PC pattern or a specific sysreg read.

## Files changed (commit 89ec7a4)

- `aether-translator/src/runtime/mmu.rs` — kimg-fallback support + statics
- `hypervisor/src/boot_x86.rs` — host_pt_make_handoff_rw + kimg-fallback wiring + removal of SPURIOUS-LOOP hack (superseded by the fallback)

Linked: [[phase-d-printk-live-android15]] [[adr-adrp-per-insn-pc-fix]] [[x86-jit-execution-engine-missing]].
