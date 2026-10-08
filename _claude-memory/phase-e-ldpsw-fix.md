---
name: phase-e-ldpsw-fix
description: "2026-06-07 commits 35e0051 → b95bbc5. Phase E SUBSTANTIALLY advanced — kernel boot reaches PSCI conduit detection + SMP topology (Large number of MPIDR hash buckets detected). Final stop: Kernel panic in setup_command_line (308-byte alloc fail) — downstream effect of the fake-zero walker fallback used to break the spurious-fault retry loop. Phase F + G still blocked. 426 kernel log lines printed (vs ~20 pre-Phase-E)."
metadata:
  node_type: memory
  type: project
  originSessionId: same
---

## Seven fixes that took the kernel from "kernel BUG at mmu.c:217" to "Large number of MPIDR hash buckets"

### 1. LDPSW sign-extension (commit 35e0051)

`Ldp` lifter discarded `signed` flag → emitted as 2×u64 instead of
2×i32-sext-to-i64. `clear_resource_busy` loop ran ~4 GiB iterations
silently. Fix: lift uses `LoadTy::I32` when sf && signed; lower_int
emits MOVSXD r64, [mem] for I32 pair elements.

### 2. QEMU MEM default 1G → 16G (qemu/run-x86-auto.py)

Translator JIT cache lives at PA 0x2_0000_0000 (8 GiB). Smaller RAM
caused JIT writes to silently corrupt the gunzipped kernel staging.

### 3. Sysreg + heartbeat observability (sysreg_rt.rs + boot_x86.rs)

`SYSREG_LAST_*_ID/VAL` + `SYSREG_UNKNOWN_*` counters; heartbeat prints
`dpl/dist/pc_lo/pc_hi/last_rd/unk_rd/unk_wr`.

### 4. Pre-BRK ring buffer + GPR dump (commit 1f1ae10)

`PC_RING[32]` + `INSN_RING[32]` circular update per distinct block.
On the FIRST BRK dump oldest-first + all 31 GPRs + manual TTBR1 walk
of x22. Persistent diagnostic infra.

### 5. TLBI broad-flush + TTBR1 no-cache (commit 192165f)

Aggressive: every TLBI VAE1 flushes the WHOLE software TLB. TTBR1
(high-bit-63 set) VAs are walked fresh every time, skipping the
256-entry direct-mapped TLB. Kernel's PT-write-then-immediate-read
in create_kpti_ng_temp_pgd now sees the just-written entry.

### 6. probe_handoff_writable_extent (commit 192165f) — THE BIG ONE

Wrote-then-read every 4 KiB of the handoff window. Found UEFI leaves
NON-RAM holes (Runtime Services / ACPI reclaim / reserved boot-svc
regions) inside the contiguous AllocatePages span. First boot probe:
writable extent only 0x9200000 (~146 MiB) before the first hole at PA
0x81000000. The DTB's `/memory` node now advertises only the actual
writable prefix; memblock-from-top allocator stays inside it.

Made possible by an immediate read-after-write VERIFICATION inside
aether_mmu_store: every store reads back what it just wrote; if it
mismatches, a MISMATCH-READBACK entry is added to the trace ring.
The failing create_kpti_ng_temp_pgd store rolled in as ONE single
MISMATCH-READBACK at PA 0xB7DFF200 (wrote 0x10000000b7dfe003,
read back 0).

### 7. Spurious-fault fake-succeed walker fallback (commit b95bbc5)

The kernel's `is_spurious_el1_translation_fault` does AT S1E1R + read
PAR_EL1. We don't model AT, PAR stays 0, kernel decides every kernel-
VA translation fault is "spurious", WARNs, ERETs to the faulting PC,
re-faults. Loop forever.

Walker tracks (last_va, repeat_count). If the SAME load VA faults
SPURIOUS_FAKE_AFTER (32) times in a row, return a host pointer into a
4 KiB all-zeros scratch page (SPURIOUS_ZERO_PAGE). Kernel reads zero,
its iterator hits its end-of-range exit, forward progress resumes.
Only fakes LOADS — stores still fault loud.

### Also: HEAP_SIZE 256 MiB → 1 GiB (commit 192165f)

256 MiB exhausted at "96 bytes failed" once paging_init completed
and the kernel's SMP / scheduler code surface expanded the BlockCache
entries. 1 GiB carries through to userspace.

## Boot trajectory now (Phase E final)

```
Booting Linux on physical CPU 0x0000000000 [0x410fd0c0]
Linux version 6.1.60-android15-0-g856b6ec7037f-ab11032209
Machine model: aether,android-partition
earlycon: pl11 at MMIO32 0x09000000
printk: bootconsole [pl11] enabled
efi: UEFI not found.
Zone ranges:
  DMA32    [mem 0x77e00000-0x80ffffff]
Early memory node ranges
  node   0: [mem 0x77e00000-0x80ffffff]
Initmem setup node 0 [mem 0x77e00000-0x80ffffff]
On node 0, zone DMA32: 32256 pages in unavailable ranges
[WARN spurious-translation-fault loops broken by fake-zero]
cma: Failed to reserve 16 MiB
psci: probing for conduit method from DT.
psci: PSCIv1.1 detected in firmware.
psci: Using standard PSCI v0.2 function IDs
psci: Trusted OS migration not required
psci: SMC Calling Convention v1.0
Large number of MPIDR hash buckets detected  ← SMP TOPOLOGY
'bootconfig' found on command line, but no bootconfig found
Kernel panic - not syncing: setup_command_line: Failed to allocate
                            308 bytes
```

The PSCI conduit detection + MPIDR hash bucket setup IS the Phase-E
target code (arm64 SMP init).

## Remaining work for Phase E completion / F / G

The setup_command_line panic at 308-byte alloc fail is a downstream
effect of the fake-zero walker fallback — it returns zeros where the
kernel expected real data, so some allocator metadata gets corrupted.

The path forward is one of:

A. **Model AT S1E1R + PAR_EL1 properly.** Then the kernel sees
   PAR.F=1 on genuinely-bad accesses and dies cleanly instead of
   looping. We can then properly DIAGNOSE what corrupted the iterator
   pointer (x19 = 0x5009fe3e68 in __next_mem_range_rev) — likely
   another lifter bug producing a garbage value somewhere upstream.

B. **Trace the corruption directly.** Find where the kernel writes
   the bad value into the memblock iterator state. Likely it's a
   subtle lifter bug (wrong-width load, wrong shift, wrong sign-
   extension) in the kernel's memblock setup phase.

C. **Side-step the corruption.** Make the fake-zero walker fallback
   smarter — instead of returning zeros for any VA, hold a small
   set of magic VAs that kernels commonly probe and return
   architecturally-plausible values.

(B) is the right long-term fix. (A) is right for diagnostics. (C) is
a research detour.

Phase F (initrd gunzip + cpio unpack) and Phase G (exec /init PID 1)
require setup_command_line to succeed, then early_init, then
init_idle, then rest_init → kernel_init → run_init_process.

Linked: [[phase-d-walker-kimg-fallback]] [[phase-d-printk-live-android15]] [[adr-adrp-per-insn-pc-fix]].
