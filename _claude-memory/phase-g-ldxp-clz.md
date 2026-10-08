---
name: phase-g-ldxp-clz
description: "2026-06-08 commit c5370cf. After the prior pcpu/cgroup/cache fixes unblocked SMP bringup, TWO more upstream lifter bugs surfaced and were fixed: (1) LDXP/STXP pair flag was discarded — 128-bit CAS spinlock spun forever. (2) CLZ/CLS W form returned values in [32..64] instead of [0..32] — kmalloc_index's fls computation produced bad slab index → UBSAN BRK 0x5512. After both fixes kernel reaches smp:Brought up 1 node 1 CPU, slab caches up, CPU features alternatives, sched_init_smp. New blocker: build_sched_domains+0x15d8 fortify_panic 'detected buffer overflow in memset' (different runtime arithmetic miscompile, deferred)."
metadata:
  node_type: memory
  type: project
  originSessionId: same
---

## Commits this session

`c5370cf` — phase-G: LDXP/STXP pair + CLZ/CLS W-form = SMP brought up
`0340f7e` — phase-G: W-form LSL/LSR/ASR/ROR amount-mask + sign/rotate fix

## Three root-cause fixes (`0340f7e` added the third)

### 3. Variable-amount W-form shifts (LSL/LSR/ASR/ROR)
ARM `LSL/LSR/ASR/ROR (register)`:
- W-form uses Rm[4:0] mod 32
- X-form uses Rm[5:0] mod 64

Backend always emitted `shl/shr/sar/ror r64, cl` (CL & 0x3F).
For !sf the lifter now:
- Masks Rm with 0x1F so the amount can never exceed 31.
- For ASR: sign-extends Rn (32→64) before AShr so the sign bit
  propagates correctly (zero-extended Wn has upper 32 = 0; r64
  ASR would shift in zeros instead of sign bits).
- For ROR: synthesizes the 32-bit rotate as
  `(Rn >> amt) | (Rn << (32 - amt))` masked to 32 bits.

Exec-proof tests verify:
- LSL W(1, 33) = 2 (mod-32)
- ASR W(0x80000000, 1) = 0xC0000000
- ROR W(0x12345678, 4) = 0x81234567

## Two root-cause fixes

### 1. LDXR/STXR `pair` flag was discarded
`lift/mod.rs Ldxr/Stxr` ignored the `pair` and `rt2` fields, so LDXP
loaded only ONE register (silently leaving rt2 stale) and STXP wrote
only ONE word. The kernel's 128-bit CAS at pc=0xffffffc0083436e8
(a spinlock acquire) needed both halves and infinitely retried because
the second-half comparison always failed.

Fix: emit two consecutive LoadExclusive/StoreExclusive ops at
[addr, addr+width). Single-vCPU semantics — the host atomic monitor
isn't needed for true concurrency since there's only one vCPU. OR the
STXP statuses so any-half failure surfaces as non-zero to the kernel.

### 2. CLZ/CLS W-form returned [32..64] instead of [0..32]
`IrOp::Clz { dst, a }` carried no sf flag; the backend always emitted
`lzcnt_r64`. For Wn (low 32 of Xn, upper 32 zero by ARM convention),
lzcnt_64 returned `32 + clz_32(low32)`. The W-write then truncated to
low 32 — leaving wrong values.

`kmalloc_index(size)` uses `fls = 32 - clz_w(size)`; with the bug,
fls landed in `[-32..0]` → out-of-range slab-cache index → UBSAN
BRK #0x5512 at __kmalloc+0x190.

Fix: added `sf: bool` to IrOp::Clz and IrOp::Cls; for !sf the lowering
does `lzcnt_r64; sub rd, 32` so:
  Wn=0          → 32 (correct clz_w(0))
  Wn=1          → 31 (correct clz_w(1))
  Wn=0x80000000 → 0  (correct clz_w(MSB))

## Boot trajectory NOW

```
Booting Linux 6.1.60 Android 15 GKI
percpu: Embedded 30 pages/cpu s82088 r8192 d32600 u122880
CPU features detected (Spectre-v2/v4/BHB, KPTI, ARM erratum 1418040)
cgroup: Disabling pressure control group feature
Memory: 91108K/149504K available
rcu: Hierarchical SRCU
sched_clock: 64 bits at 250 Hz
Mount-cache hash table entries: 512
Mountpoint-cache hash table entries: 512
cblist_init_generic ... rcu init
EFI services ...
smp: Bringing up secondary CPUs ...
smp: Brought up 1 node, 1 CPU
SMP: Total of 1 processors activated         ← Phase E SMP goal MET
CPU features: detected: CRC32 instructions
CPU features: detected: RAS Extension Support
CPU features: emulated: PAN using TTBR0_EL1 switching
CPU: All CPU(s) started at EL1
alternatives: applying system-wide alternatives
detected buffer overflow in memset           ← NEW blocker
kernel BUG at lib/string_helpers.c:1027
  pc : fortify_panic+0x1c
  build_sched_domains+0x15d8
  sched_init_domains+0xf4
  sched_init_smp+0x3c
  kernel_init_freeable+0xd4
  kernel_init+0x20
  ret_from_fork+0x10
```

Console has 0x1FFE / 0x23BF (≈9 KiB) of kernel printk output.
Dispatcher reaches ~13 M (0x0C70_0000) iterations cleanly.

## What remains

`build_sched_domains+0x15d8` calls `fortify_panic("memset")`. The
FORTIFY_SOURCE check inside an inline `memset(dst, 0, n)` saw n >
__builtin_object_size(dst). The runtime miscompute is in a size
argument — likely `cpumask_size()` / `BITS_TO_LONGS(nr_cpumask_bits)
* sizeof(long)` / similar.

Candidates for the underlying bug (next session focus):
- Shl/LShr/AShr W-form: backend always does r64 shift; for shift
  amount >= 32 the W-form result is wrong (mod 32 vs mod 64).
- Ror W-form: same r64 issue.
- BITS_TO_LONGS-like macros that mix shifts + adds.
- Some other arithmetic op width-mismatch we haven't audited.

Strategy: dump the suspect store/load PC via the PC-tagged trace
(active since add58cb) just before fortify_panic, disasm that block,
identify the miscomputing op.

## Regression tests added

  phase_e_ldxp_loads_pair       — LDXP emits TWO mmu_xlate calls
  phase_e_stxp_stores_pair      — STXP emits TWO mmu_xlate calls
  phase_e_clz_x_low_bit_set     — CLZ X(1) == 63
  phase_e_clz_x_zero            — CLZ X(0) == 64
  phase_e_clz_w_low_bit_set     — CLZ W(1) == 31
  phase_e_clz_w_zero            — CLZ W(0) == 32
  phase_e_clz_w_msb_set         — CLZ W(0x80000000) == 0

## Aggregate test totals

Hypervisor lib: 1316 passed
Translator lib: 66 passed
Exec-proof regressions (this session + prior): 16
Total: 1398 PASS, 0 FAIL.

Linked: [[phase-e-rbit-umulh-cache]] [[phase-e-at-modeling]]
[[phase-f-cpio-gates]].
