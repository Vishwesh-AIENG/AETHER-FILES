---
name: phase-d-brk-injector-blocker
description: "2026-06-06 commit 53c8b69. BRK -> sync EL1 inject landed; kernel BUG handler runs. Boot reaches iter ~22M but stuck in do_data_abort -> die -> BUG loop on a high-VA linear-map probe (FAR=0xffffffc0_cc124f00, PA = ~4.2 GiB > 1 GiB DTB-advertised RAM). Next: widen HANDOFF_REGION_SIZE past 1 GiB, OR fix the kernel's stale probe."
metadata: 
  node_type: memory
  type: project
  originSessionId: same
---

## Status after ADR/ADRP fix + BRK injector

- **A. Jump-table dispatch** — CLOSED (commit 7fcefe6).
- **B. Pre-relocation head.S** — CLOSED (boot crosses MMU-enable + TTBR1 high-VA relocation cleanly).
- **C. High-VA TTBR1 relocation jump** — CLOSED (kernel at PC=0xffffffc008xxxxxx with VBAR_EL1=0xffffffc008010800 set).
- **D. start_kernel C entry** — PARTIAL. Kernel runs deep into early init (looping ~22M blocks), but never reaches console. PL011 MMIO write count stays 0.

## Current blocker — Deep do_data_abort/BUG loop

First live fault at iter ~7M:
- `block_pc = 0xffffffc0_086cb490` (image+0x6cb490)
- `first_insn = 0xd343fd8d` = `UBFM X13, X12, #3, #63` (= `LSR X13, X12, #3`)
- `FAR_EL1 = 0xffffffc0_cc124f00` -- HIGH VA, in the linear-map range above PAGE_OFFSET=0xFFFFFFC0_00000000
- `ESR_EL1 = 0x96000005` -- Data Abort, translation fault L1

After that fault: kernel goes do_data_abort -> die -> BUG() (BRK #0x800 at PC `0xffffffc0_0803fec4`). BRK injector (this commit) emits the sync EL1 exception so the kernel's BRK handler runs. Boot doesn't deadlock; it cycles ~57k blocks then re-faults the same VA and re-BUGs. Goes out to 22M+ blocks before the run wraps. Never reaches PL011 console.

## Why the linear-map fault

Linear-map base for VA_BITS=39 is `0xFFFFFFC0_00000000` = PAGE_OFFSET. The faulting VA's offset from PAGE_OFFSET = `0xCC124F00` ≈ 3.2 GiB. With PHYS_OFFSET = `0x40000000` (QEMU virt RAM base), the implied PA = `0x10C124F00` ≈ 4.2 GiB.

`HANDOFF_REGION_SIZE` in `hypervisor/src/android_handoff.rs` = exactly **1 GiB**. The DTB advertises 1 GiB of memory to the kernel via the `/memory@40000000 { reg = <0 0x40000000 0 0x40000000>; }` node. So Linux's linear map only covers `0x40000000..0x80000000` (PA), not the 4 GiB QEMU window. Any access to a linear-map VA past `PAGE_OFFSET + 0x40000000` fails — exactly what we see.

The KERNEL ought not be making such a probe if it believes RAM stops at 1 GiB; this might be:
1. **Memory_block / sparse-mem stride** -- kernel scans memory in MEMORY_BLOCK_SIZE chunks past advertised RAM looking for hot-plug regions. Common for x86, less so for arm64; needs verifying.
2. **Misreported memory** -- the dtb_cfg passes 1 GiB but maybe early-init's memstart_addr / arm64_dma_phys_limit computes a wider range from a different field.
3. **Stale dma_addr_t / linear-map of `kmemdup` returning a high address** -- a pointer that escapes its own region (kernel bug, unlikely to be unfixed in 6.x GKI).
4. **CMA region** -- kernel reserved a CMA range at a high PA based on some default, then accesses it.

## Two possible fixes

A. **Widen HANDOFF_REGION_SIZE to 4 GiB** so the DTB advertises 4 GiB of RAM and the kernel's linear map covers 0x40000000..0x140000000. The EPT/NPT identity map must match (might need additional PDPT slots). Trivial in concept, risky in detail (could expose other gaps).

B. **Find what kernel function is at `0xffffffc0_086cb490`** -- requires `aarch64-linux-gnu-objdump -d Image` (need to install the cross toolchain on the Windows host or copy the Image to a Linux machine). If it's `memblock_add` / `memblock_reserve` / `early_init_dt_scan_memory`, the bug is on our DTB side. If it's `kfree` / `kmalloc`, the bug is in the kernel itself responding to some prior input we gave it.

Recommended: A first (widen to 4 GiB and reboot), and only if that doesn't help, B (toolchain + disasm).

## BRK injector itself (this commit)

`hypervisor/src/boot_x86.rs` block-unsafe path now detects BRK (encoding mask `0xFFE0_001F == 0xD420_0000`) before failing, extracts imm16 from bits [20:5], synthesizes `ESR_EL1 = (0x3C << 26) | imm16`, and calls `aether_translator::runtime::exceptions::inject(Sync, esr, 0, set_far=false)`. The dispatcher's `continue` picks up `VBAR_EL1 + 0x200` (EL1h sync vector) next iter; the kernel's BRK handler runs as on real silicon.

Effect: prior boot halted at iter ~7M on the first BUG(). Now goes to 22M+ and counting. The boot doesn't HALT -- it just LOOPS forever in BUG-handler -> resume -> retry -> BUG (because the underlying fault isn't fixed).

## Files changed (commit 53c8b69)

- `hypervisor/src/boot_x86.rs` — BRK detect-and-inject in the block-UNSAFE path.

Linked: [[adr-adrp-per-insn-pc-fix]] [[phase-c-shift-spill-fix]] [[x86-jit-execution-engine-missing]].
