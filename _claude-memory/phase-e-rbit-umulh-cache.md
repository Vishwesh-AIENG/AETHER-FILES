---
name: phase-e-rbit-umulh-cache
description: "2026-06-08 commits add58cb → 0493b1b. Phase E pcpu + cgroup early-init FULLY UNBLOCKED via FOUR upstream fixes: (1) PC-tagged vmm trace infra, (2) RBIT lowering (was stubbed NOP), (3) UMULH/SMULH lifter (was returning low 64 not high 64), (4) block_cache flush on code_buf reset (stale cache → zeroed bytes → false-positive UNSAFE storm). Boot now reaches Memory init / CPU features / dentry caches; next stop is a high-VA fault in a kernel late-init path (different code from pcpu/cgroup)."
metadata:
  node_type: memory
  type: project
  originSessionId: same
---

## Final commits this session

| Commit | Subject |
|---|---|
| add58cb | phase-E: vmm trace ring + PC tracking infrastructure |
| 22cfe53 | phase-E: RBIT + UMULH/SMULH lifter fixes — pcpu BUG ENDED |
| 7e23b86 | phase-E: UD2 sentinel = end cgroup_disable false-positive |
| 0493b1b | phase-E: block_cache flush on code_buf reset = real bug not gate FP |

## Four root-cause fixes (in dependency order)

### 1. PC tracking infrastructure (add58cb)
Backend emits 23-byte prologue at every translated block (`mov rax, entry_pc;
mov rcx, &LAST_GUEST_PC; mov [rcx], rax`). `vmm_trace_record()` snapshots
`LAST_GUEST_PC` into a parallel `VMM_TRACE_PC[CAP]` array. Dumper prints
`pc=<hex>` alongside `va/pa/val/size/kind`. This made every subsequent bug
self-locating.

### 2. RBIT lowering was a NOP (22cfe53)
`backend/lower_int.rs Rbit { dst, a }` emitted `BSWAP r64; NOP` — the
per-byte bit-reverse step was literally stubbed (comment: "stubbed as NOP
for AT-12 gate; full implementation in AT-13/14 helper"). So `RBIT(1)`
returned `0x0100_0000_0000_0000` (byte swap) instead of `0x8000_0000_0000_0000`
(bit reversal). `_find_first_bit` (lib/find_bit.c) uses `RBIT ; CLZ` to
find the first set bit; the bug made it return 7 instead of 0, so
`pcpu_build_alloc_info`'s `for (group = 0; !cpumask_empty(); group++)`
never entered the body for cpu 0 → nr_groups=0 → `kernel BUG at
mm/percpu.c:2615`. Fix: proper classic 64-bit reversal (3 swap rounds +
BSWAP) + `sf: bool` on IrOp::Rbit to handle the W-form (SHR by 32 after
the 64-bit reverse).

### 3. UMULH/SMULH lifted as Madd (22cfe53)
`lift/mod.rs MulHigh` produced the LOW 64 bits of a 64×64 product instead
of the high 64. The kernel reached
`umulh x8, x_, x_; cmp xzr, x8; csel x19, xzr, x_, ne` (the
pcpu_alloc_alloc_info overflow check). For nr_groups=1 the correct
UMULH(1, 24) = 0 should yield NE FALSE so x19 keeps `base_size = 0x58`;
the buggy low-bits result was 24 → NE TRUE → x19=0 → cpu_map collapsed
onto ai->static_size → `kernel BUG at percpu.c:2617` (!ai->static_size).
Fixed lifter to emit MulHU/MulHS IR (the backend already had x86 MUL/IMUL
r/m64 lowerings — just unreached). Also fixed those lowerings: previously
used `Self::gpr` (returns RAX for spilled, silent miscompile) and
clobbered RDX without preservation. Now uses src_in/dest_work and
push/pop RDX around the MUL.

### 4. UD2 sentinel byte-scan false positive (7e23b86)
After (2)+(3), kernel reached cgroup_disable+0x48 and panicked with
`Undefined instruction ESR=0x02000000`. Traced to `block_bytes_are_safe`
scanning for plain `0F 0B` (UD2). `add x20, x20, #0xB0F` lowered to
`mov r/m64, imm32 = 0x0000_0B0F` whose little-endian bytes spell
`49 C7 C5 0F 0B 00 00` — the `0F 0B` pair appears INSIDE the immediate.
Block was wrongly rejected, hypervisor injected Unknown EC undef.
Fix: prepend a unique 4-byte NOP `0F 1F 40 00` to every emit_ud2 and
scan for the full 6-byte sentinel `0F 1F 40 00 0F 0B`. Probability of
appearing inside any real x86 instruction stream is effectively zero.

### 5. block_cache stale after code_buf.reset (0493b1b)
After (4), kernel reached cgroup-init then 32-hit UNSAFE storm at
PC 0xffffffc008f6251c. Diagnostic dump showed the cached bytes were ALL
ZEROS — i.e. the "UNSAFE" was `code.last() != Some(&0xC3)` (no RET), not
a UD2 emission. Root cause: `dbt.rs::translate_block` on OutOfCapacity
called `code_buf.reset()` (zeros the 16 MiB buf, clears blocks) BUT did
NOT flush `block_cache`. Every cache entry that survived `reset()` still
pointed at an offset inside the now-zeroed buf. Next dispatch hits cache
→ reads zeros → fails RET gate → hypervisor injects undef → kernel
panic loop. Fix: call `block_cache.flush_all()` immediately after
`code_buf.reset()`.

## What ended

ALL Phase E pcpu/cgroup blockers (`mm/percpu.c BUG_ON ai->nr_groups <= 0`
and `!ai->static_size`) AND the entire `block UNSAFE storm` class of
spurious gate failures. Kernel now executes ~47 M dispatch iterations
cleanly and reaches Memory init / CPU features detection / cgroup
disable / kernel cmdline parse / dentry+inode cache init.

## What remains (next blocker)

After cache-flush fix, the kernel enters a new spin loop at PCs around
0xffffffc008343xxx and 0xffffffc008f62548 with FAR=0x33_00000000
(very high VA write fault). This is a DIFFERENT code path from
pcpu/cgroup — likely a late-init scheduler or workqueue path that hits
an unmapped MMIO/VA region. Investigation deferred to next cycle.

## Boot trajectory now

```
Booting Linux 6.1.60 Android 15 GKI (full version banner)
earlycon pl11 + bootconsole + EFI line
percpu: Embedded 30 pages/cpu s82088 r8192 d32600 u122880  ← static_size > 0
CPU features: Spectre-v2 / v4 / BHB / KPTI / ARM 1418040
Detected RESERVED/UNKNOWN I-cache on CPU0
psci: PSCIv1.1 detected, SMC v1.0
Built 1 zonelists, mobility grouping on, Total pages: 36792
cgroup: Disabling pressure control group feature   ← was the prior stop
Kernel command line: <full cmdline parsed>
Dentry cache hash table entries: 32768
Inode-cache hash table entries: 16384
Memory: 91108K/149504K available
                                                    ← NEXT spin loop here
```

## Diagnostic infrastructure landed

1. **PC tracking in vmm trace** — backend writes `LAST_GUEST_PC` at every
   block prologue; trace ring records it; dumper prints `pc=<hex>`.
2. **6-byte UD2 sentinel** — `0F 1F 40 00 0F 0B` (NOP4+UD2). Eliminates
   the false-positive class where ARM immediates spell `0F 0B`.
3. **UNSAFE block dumper** — hypervisor prints host_va/len/first 64 bytes
   AND whether the sentinel is actually present. Made the stale-cache
   bug obvious immediately ("NO sentinel in cached bytes — false-positive?").
4. **kallsyms_extract.py** (tools/) — best-effort kallsyms extractor for
   the GKI Image. Locates the token_table cleanly; num_syms disambiguation
   is a follow-up for finer symbol-based investigation.

## Aggregate test totals

Hypervisor lib tests: 1316 passed
Translator lib tests: 66 passed
New regression tests (host VirtualAlloc + RWX exec via win64 ABI):
  - phase_e_rbit_x_low_bit_to_msb
  - phase_e_rbit_x_involution
  - phase_e_rbit_w_low_bit_to_bit31
  - phase_e_umulh_no_overflow_is_zero
  - phase_e_umulh_overflow_high_bit
  - phase_e_smulh_negative_no_overflow_is_zero
  - cgroup_disable_block_no_ud2
  - second_unsafe_block_no_ud2
  - second_unsafe_block_no_ud2_public_api
Total: 1391 PASS, 0 FAIL.

4 commits this session. Phase E pcpu+cgroup are CLOSED. The remaining
high-VA spin loop is a separate kernel path (post-Memory-init); the
PC-tracking + dumper infrastructure makes the next investigation cycle
mechanical.

Linked: [[phase-e-at-modeling]] [[phase-f-cpio-gates]]
[[phase-e-ldpsw-fix]] [[phase-d-walker-kimg-fallback]].
