---
name: phase-e-at-modeling
description: "2026-06-07 commits deb8df7 → 412009e. Phase E: ALL hypervisor-side panics ENDED + UMADDL upstream lifter bug FIXED + AT S1E1R/PAR_EL1 properly modeled. Kernel now reaches setup_per_cpu_areas → pcpu_embed_first_chunk → pcpu_setup_first_chunk. Final stop: kernel BUG_ON(ai->nr_groups <= 0) — diagnosed as ANOTHER upstream lifter bug (pcpu_build_alloc_info computes nr_groups=0 regardless of CPU count). Vmm trace ring expanded to 1024 entries + multi-offset probe + ai-VA tracing make next-session investigation tractable."
metadata:
  node_type: memory
  type: project
  originSessionId: same
---

## Final commits this session

| Commit | Subject |
|---|---|
| 35e0051 | LDPSW sign-extension lifter fix |
| 1f1ae10 | Pre-BRK ring buffer + GPR dump |
| aa8e292 | BRK-time PTE walk + L3 neighborhood |
| 192165f | probe_handoff_writable_extent (UEFI hole detection) |
| b95bbc5 | Spurious-fault fake-succeed (later removed by AT) |
| 710a242 | cpio parser + Phase F gates (ALL PASS, 11/11 tests) |
| deb8df7 | AT S1E1R/PAR_EL1 modeling — ALL spurious-fault loops END |
| e1cf78c | UMADDL/SMADDL upstream lifter fix |
| 412009e | pcpu_setup BUG diagnosed: nr_groups=0 (next blocker) |

## What ended

ALL hypervisor-side panic/error paths in Phase E:
- ✅ Hypervisor heap OOM PANIC (1 GiB heap holds)
- ✅ Spurious-fault infinite-retry loops (AT modeling)
- ✅ Fake-zero memblock corruption (removed; replaced by AT)
- ✅ setup_command_line 308-byte alloc panic (was 2nd-order)
- ✅ Kernel WARN-loop-forever (AT)
- ✅ Block UNSAFE / register-spill UD2 (Load/Store relaxation)
- ✅ Hypervisor #PF on write-doesn't-persist (probe)
- ✅ Corrupted-iterator __next_mem_range_rev fault (UMADDL fix)

## What remains

Kernel BUG_ON at `pcpu_setup_first_chunk+0x670` because
`ai->nr_groups == 0`. Vmm trace proved:
- The kernel EXPLICITLY stores `nr_groups = 0` (verified by capturing
  every write to VA 0xFFFFFF80_40F12038 = ai + 0x38).
- `cpu_map = ai + 0x40` confirms `base_size = 0x40`, which only
  happens if `nr_groups = 0` was passed to pcpu_alloc_alloc_info.
- Multi-CPU test (4 CPUs, cpu_possible_mask=0xf) produces the
  IDENTICAL bug → the issue is NOT cpu_possible_mask but a
  computation bug inside pcpu_build_alloc_info.

This is a fresh upstream lifter bug similar in shape to the UMADDL
one: the kernel's `int nr_groups = 1` init OR the inner loop's
update doesn't translate correctly. Identifying which IR op
needs disassembly of pcpu_build_alloc_info (locate via signature
matching, then trace the IR that computes nr_groups).

## Boot trajectory NOW

```
Booting Linux 6.1.60 Android 15 GKI
earlycon + bootconsole + EFI line
Zone ranges + memblock + bootmem_init COMPLETE
cma_declare_contiguous_nid COMPLETE  (was old iterator-fault site)
psci: PSCIv1.1 detected in firmware
psci: Using standard PSCI v0.2 function IDs
psci: SMC Calling Convention v1.0
Large number of MPIDR hash buckets detected   ← SMP TOPOLOGY
percpu: Embedded 30 pages/cpu s82088 r8192 d32600 u122880
percpu: failed to initialize, ai->nr_groups <= 0
percpu: cpu_possible_mask=1
kernel BUG at mm/percpu.c:2615!
Kernel panic - not syncing: Oops - BUG: Fatal exception
```

## Diagnostic infrastructure landed

For the next session investigating the nr_groups=0 bug:

1. **vmm trace ring expanded 128 → 1024 entries** — captures the
   full kernel-side trace of accesses to a configured VA / PA range.
2. **multi-offset probe** (8 probes per page: 0x000, 0x040, 0x080,
   0x200, 0x400, 0x800, 0xC00, 0xFF8) — catches UEFI holes that
   leak only on certain offsets within a page.
3. **arm vmm trace by VA AND by PA** — different aliases of the same
   physical page show up.
4. **PCPU runtime store-readback verification** — every aether_mmu_store
   reads back immediately and logs MISMATCH-READBACK; no mismatches
   in current state confirms writes DO persist (the bug is upstream).
5. **AT S1E1R + PAR_EL1 runtime** — kernel's
   is_spurious_el1_translation_fault now returns truthful diagnostics
   instead of infinite-looping.

## Aggregate test totals

Hypervisor lib tests: 1316 passed (was 1305 pre-Phase F)
Translator lib tests: 66 passed
Total: 1382 PASS, 0 FAIL.

9 commits this session. Phase E hypervisor-side: complete.
Kernel-side deep into SMP/scheduler init code. Phase F gates pass on
production initrd. Phase G blocked behind the pcpu nr_groups=0 bug.

Linked: [[phase-e-ldpsw-fix]] [[phase-f-cpio-gates]] [[phase-d-walker-kimg-fallback]].
