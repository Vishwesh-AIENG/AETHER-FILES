---
name: phase-g-tbnz-nzcv-preserve
description: "2026-06-08 commit 66cc629. The fortify_panic at build_sched_domains was NOT a checksum/arithmetic miscompute — it was the TBZ/TBNZ/CBZ/CBNZ lifters clobbering ARM NZCV between an architectural cmp and the architectural b.cond. The runtime fortify-hook revealed x2=8 (legal) at cmp time but b.hs still fired because TBNZ's internal Cmp+Csel sequence had overwritten NZCV with cmp(0,0) → C=1 (no borrow). Fix: bracket the internal Cmp+Csel with Mrs/Msr NzcvEl0 to save+restore NZCV around the lifter's selection pipeline. Architectural invariant: ARM TBZ/TBNZ/CBZ/CBNZ DO NOT modify flags (ARM ARM C6.2.342/C6.2.41). Kernel now boots past sched_init_smp into runtime init; next blocker is kernel BUG at net/core/ptp_classifier.c:227 (different code path)."
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

## Commits this session

`66cc629` — phase-G: TBZ/TBNZ/CBZ/CBNZ preserve ARM NZCV = past fortify_panic

## The bug

The lift path for TBZ / TBNZ / CBZ / CBNZ emits a Cmp + Csel + WritePc
sequence to materialise the branch's next-PC value. Cmp's x86 lowering
runs `build_nzcv` which writes the packed N|Z|C|V word to [R15+0x108]
(ARM NZCV memory slot). This corrupts the architectural NZCV that the
PREVIOUS instruction (an architectural cmp) committed there.

A real boot in build_sched_domains hit this pattern:

```
cmp x2, #9                ; arch NZCV.C = (x2 >= 9) — x2=8 → C=0
tbnz w9, #4, fortify_path ; LIFT: shr+and+cmp(0,0)+csel — corrupts NZCV
                          ;       cmp(0,0): ZF=1 C=1 (no borrow) → C=1
b.hs fortify_path         ; reads NZCV.C=1 → branches (WRONG)
                          ; fortify_panic with x2=8 < 9
```

`b.hs` correctly reads NZCV from memory (the Csel lowering used the
right pattern at lower_int.rs:1401). The issue was the LIFTER polluting
that memory between the architectural cmp and the architectural b.cond.

## Diagnostic

The a826398 runtime hook captured the smoking gun:

```
[fortify] thunk reached pc=0xffffffc008118c5c iter=0x0000000000c5c524
[fortify]   x2(cmp_src)=0x0000000000000008 x9=0x0000000000000009
[fortify]   x20=0xffffff8037ea3c00 x24=0x0000000000000001
```

x2=8 — legal. b.hs's source was correct; the comparison was correct;
but the flags it consumed were from a different cmp than the source code
expected. Took disasm of the surrounding instructions + understanding
that TBNZ → Cmp+Csel → build_nzcv to land the conclusion.

## Fix

In `aether-translator/src/lift/mod.rs` Cbz/Cbnz/Tbz/Tbnz, bracket the
existing Cmp+Csel with Mrs/Msr NzcvEl0:

```rust
let v_saved = cx.val(IrValueKind::I64);
cx.push(IrOp::Mrs { dst: v_saved, reg: SysReg::NzcvEl0 });   // save
cx.push(IrOp::Cmp { ... });        // corrupts NZCV (needed for Csel)
cx.push(IrOp::Csel { ... });       // reads corrupted NZCV (intended)
cx.push(IrOp::Msr { reg: SysReg::NzcvEl0, val: v_saved });  // restore
cx.push(IrOp::WritePc { src: v_next });
```

Mrs/Msr NzcvEl0 lower to a plain mov to/from [R15+0x108] (the same word
build_nzcv writes), so the framing is just one extra load + one extra
store. No new IR ops needed.

## Bonus fix

`lower_int.rs::CondBranch` was reading x86 EFLAGS via `emit_jcc_rel32` —
broken for the same reason (any neighbour IR op that calls a Win64 helper
or does shr/test clobbers EFLAGS, while ARM NZCV in memory is untouched).
Switched to the same `emit_mov_r64_mem(SCRATCH0, NZCV_DISP); emit_arm_
cond_to_bool; test; jcc NZ` pattern Csel/CCmp already use.

Not exercised by the kernel today (Bcond lifts to Csel+WritePc, not to
IrOp::CondBranch), but keeps the lowering correct for any future lifter
path that emits CondBranch directly.

## Boot trajectory

Before: blocked at build_sched_domains+0x15d8 fortify_panic('memset').
After: past sched_init_smp into runtime init. Console grew from 877 KB
to 917 KB before halting at:

```
[    0.000000][    T1] Failed to register regulator: -12
[    0.000000][    T1] kernel BUG at net/core/ptp_classifier.c:227!
```

ptp_classifier.c:227 is a different code path entirely — the BPF
program that classifies PTP packets is failing an init check. The
runtime hook for that bug is the next session.

## Regression test

`phase_g_bhs_after_tbnz_consumes_arm_nzcv` in tests/at_exec_proof.rs:

```
0x1000: MOVZ W2, #8        ; x2 = 8
0x1004: MOVZ W9, #9        ; x9 = 9 (bit 4 == 0)
0x1008: CMP X2, #9         ; ARM C=0 (8 < 9, borrow)
0x100C: TBNZ W9, #4, +0x10 ; fallthrough (w9 bit 4 == 0)
0x1010: B.HS +0x14         ; must NOT take (ARM C=0)
0x1014: MOVZ X10, #0x0AAA  ; fallthrough marker
```

Asserts ctx[10] == 0x0AAA. Fails (X10 stays 0) without the fix.

## Aggregate test totals

Hypervisor lib: 1316 passed
Translator lib: 66 passed
Exec-proof regressions: 20 (incl. the new phase_g_bhs one)
Total: 1402 PASS, 0 fail.

Linked: [[phase-g-fortify-thunk-identified]] [[phase-g-ldxp-clz]]
[[phase-e-rbit-umulh-cache]]
