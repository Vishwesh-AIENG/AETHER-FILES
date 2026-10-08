---
name: phase-b-step1-symbolize
description: 2026-06-06 commit 2fb7d74 — Phase B steps 1+2+3. Park is setup_machine_fdt; kernel runs cleanly in current window; window+PHYS_OFFSET ruled out. Real bug is inside the DTB-scan path (fixmap_remap_fdt OR early_init_dt_scan).
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

## What Phase B established

### Step 1: park-spin symbolized
Image-offset `0x19e5758` is the enclosing function (paciasp prologue). Its disassembly matches **`setup_machine_fdt`** from `arch/arm64/kernel/setup.c` exactly:

```
0x19e57a8  bl  fixmap_remap_fdt(dt_phys, &size, PAGE_KERNEL)
0x19e57ac  mov x20, x0
0x19e57b0  cbz x0, 0x19e5824        ← PANIC PATH A: dt_virt == NULL
0x19e57b4  ldrsw x1, [sp, #0xc]
0x19e57b8  mov x0, x19              ; = dt_phys
0x19e57bc  bl  memblock_reserve(dt_phys, size)
0x19e57c0  mov x0, x20              ; = dt_virt
0x19e57c4  bl  early_init_dt_scan(dt_virt)
0x19e57c8  tbz w0, #0, 0x19e5824    ← PANIC PATH B: scan returned false
...
0x19e5824  adrp x0, "Error: invalid device tree blob at physical address %pa (virtual address 0x%px)"
0x19e5834  bl panic
0x19e5838  yield ; b .-4            ← park
```

So the kernel is hitting the textbook arm64 DTB-fail panic:
```c
if (!dt_virt || !early_init_dt_scan(dt_virt)) {
    pr_crit("Error: invalid device tree blob at physical address %pa (virtual address 0x%px)\n...");
    while (true) cpu_relax();
}
```

### Step 2: PHYS_OFFSET / KIMAGE_VADDR
- Image header: `text_offset=0`, `image_size=0x2050000`, `flags=0xa` (bit3=relocatable + 4K pages + LE).
- Kernel is **fully relocatable** (CONFIG_RELOCATABLE=y) — kimage_voffset is set at runtime from the actual load PA. We load at PA `0x7c000000`; no compiled-in mismatch.

### Step 3: window-widening / relocation decision = NEITHER
Heartbeat fault counts stay constant at `flt=0x41` across all 5.8M iterations of live dispatch. That means:
- The 65 faults all happened DURING the M3/M4 proofs (which intentionally trigger walker faults), BEFORE the live kernel starts.
- `MMU_FIRST_FAR=0x140040000` is a PROOF-side address, not anything the live kernel writes.
- The live kernel runs cleanly inside the pinned 1 GiB window with ZERO new MMU faults.

**Therefore widening HANDOFF_REGION_SIZE or relocating the staging PA would be pure waste.** The real bug is inside the DTB-validate path itself, not in memory layout.

## Why: how to apply (next session)

The panic is reached via one of two cbz/tbz branches. We can't yet tell which. Likely candidates:

**Path A (fixmap_remap_fdt → NULL):**
- `fixmap_remap_fdt` installs a TTBR1 fixmap PTE via `create_mapping_noalloc`, then re-reads `fdt_magic` at `dt_virt`. If our software MMU walker doesn't see the newly-installed PTE (e.g. the software TLB has a stale empty for that VA and we didn't catch the kernel's TLBI), the read returns 0xFFFFFFFF (unmapped slot) → magic mismatch → return NULL.
- Likely cause: kernel issues `TLBI VAE1, x` for the fixmap VA but our `aether_mmu_tlbi_va` either isn't hooked into the right MSR write or the VA hashes to a TLB slot we don't invalidate.

**Path B (early_init_dt_scan → false):**
- `early_init_dt_scan` calls `early_init_dt_verify` which calls `fdt_check_header`. Our header passes the 9-pt check (proven Phase A). So if this is the failing path, the failure is BEYOND `fdt_check_header` — likely in the structure-block walk (token validation, root-node `compatible` property check, /memory parse).

**Concrete next-session tooling:**
1. Add a one-shot dispatcher hook: when block PC == `0x19e57b0` (the cbz), capture `x0` (= dt_virt return from fixmap_remap_fdt). 0 = path A; non-zero = check path B. Log via `[dbg] setup_machine_fdt dt_virt=...`.
2. If path A: instrument `aether_mmu_tlbi_va` to log calls + the VAs invalidated near the kernel fixmap area. Cross-check against the kernel's expected `FIX_FDT` slot VA (top of kernel VA space).
3. If path B: add a similar PC hook for `early_init_dt_scan`'s return; if it succeeds, drill into `early_init_dt_scan_chosen` and `early_init_dt_scan_memory` next.

## Files changed this session

- `hypervisor/src/boot_x86.rs` — dropped the `live_flt_baseline` filter on `FIRST LIVE FAULT` print (still doesn't fire because no live faults exist).

Tests: hypervisor 1305/1305, translator 66/66.

Linked: [[phase-a-dtb-initrd-complete]] [[m4b6-fixmap-trace-findings]] [[x86-jit-execution-engine-missing]].
