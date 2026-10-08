---
name: phase-c-shift-spill-fix
description: "2026-06-06 commit 114cc99. Phase C steps 1+3 + shift-spill fix landed. Bug C dismissed (kernel doesn't reach high-VA jump). Real bug = libfdt helper returns 9; deeper drill needed at helper's ADD/UXTW chain. AddSubExtReg lifter ignores extend kind (separate gap)."
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

## What this session closed

- **C.1 GPR-dump hook DONE** at fault block PC. Captures x0..x30, sp, sctlr/vbar/ttbr0/ttbr1. Triggers on either PA (`0x7d9e88bc`) or canonical VA (`0xffffffc0099e88bc`).
- **C.3 MANDATORY VBAR-guard exit DONE**. When `fetch_abort_streak >= 4 && vbar == 0`, emits "FETCH-ABORT LOOP WITH VBAR_EL1=0" banner and exits with code 3 instead of grinding to streak=16. Confirmed firing.
- **Bug C dismissed**. Added hooks for SCTLR.M=1 transition and the high-VA `br x8` at PC `0x7cf76510`. SCTLR.M went 0→1 by iter 0x178 (inside __primary_switch's setup). But the BR x8 at 0x7cf76510 is **NEVER reached** — kernel hangs in pre-relocation setup at iter 0x1bb (the fault). So "kernel runs at PA after MMU enable" is correct intended behavior (still on idmap before relocation), not a mistranslated jump.

## Lifter fix landed

**Shl / LShr / AShr / Ror** at `backend/lower_int.rs:886..` used bare `Self::gpr(alloc, *vid)` to fetch operand registers. `gpr()` returns `SCRATCH0` (RAX) for **spilled** values — a hardcoded fallback the comment itself flags as wrong:

```rust
Some(Assignment::Spill(slot)) => {
    // ... "returning RAX is still wrong for a spilled value"
    SCRATCH0
}
```

Under spill pressure (e.g. the kernel's complex pre-relocation code), the variable-amount shifts read RAX (garbage) instead of the actual shift amount/source register. Rewired all four shift lowerings through `src_in`/`dest_work` so spilled operands materialize via the scratch path. SCRATCH0=RAX, SCRATCH1=RCX. x86 shift mandates CL → shift amount lands in RCX.

Tests: aether-translator 66/66 green.

## What's STILL not solved

The kernel still parks at the same fault (LDRB [x0=9] @ 0x7d9e88bc, iter 0x1bb). The shift fix is correct but doesn't unblock this specific path — meaning the bad x0=9 doesn't come from the shifted-jump-table BR x10 chain. It comes from the **CBNZ x0, 0x7d9e88bc loop** where the helper at 0x7d9e8780 returned 9.

**Helper at 0x7d9e8780 (libfdt `fdt_offset_ptr_`):**
- Inputs: `x0 = dt_virt (= 0x7e200000), w1 = 0 (offset), w2 = 1 (length)`
- Two exit paths:
  - FAIL (via `mov x8, xzr` at 0x7d9e87f4): returns 0
  - SUCCESS (via 0x7d9e8800 success block): returns `dt_virt + off_dt_struct + w1` = `0x7e200000 + 0x38 + 0` = `0x7e200038`
- Observed return: **9** — fits neither path arithmetically

**Possible causes (in priority order):**
1. **An earlier lifter bug corrupted x0 before helper entry.** The caller does `mov x0, x21`. If our lifter mistranslates this (unlikely — it's `ORR x0, xzr, x21`) or if x21 was already wrong (= 0x9?), helper input is wrong.
2. **Helper's add chain mistranslated.** The success path at 0x7d9e8800 has `add x8, x0, x8` then `add x8, x8, w1, uxtw`. The decoder's `AddSubExtReg` lift IGNORES the extend kind (per a "approximation" comment in `lift/mod.rs:496..518`) — for UXTW with w1=0 the high bits are zero either way so this PARTICULAR call shouldn't break, but it's a documented gap.
3. **LDRB unaligned-offset bug.** Helper does `ldrb w12, [x0, #8]` then `[x0, #9]` etc. If our LDRB-with-immediate-offset is buggy for offsets 8..0xb, w12..w11 hold wrong bytes and the assembled off_dt_struct is wrong. Need a hook at one of these LDRBs to dump returned byte.

## Why: how to apply (next session)

1. **Hook helper entry** (PC `0x7d9e8780`) and dump `x0, w1, w2` to verify caller passed correct inputs.
2. **Hook helper return points** at:
   - PC `0x7d9e87f8` (= `mov x0, x8; ret`) and dump `x8` (the return value).
   - PC `0x7d9e87f4` (= fail path setting x8=0).
   - PC `0x7d9e8800` (= success path entry).
   Trace which exit path is taken and the value at each.
3. If success path taken but returns 9, hook `0x7d9e8814` (= `add x8, x0, x8`) and dump x0, x8 — confirms LDRB-with-offset and the OR chain.
4. If LDRB returns wrong bytes, check the load lowering for the unaligned-offset case (LDRB with immediate offsets 8/9/10/11).

## Auxiliary findings worth keeping

- The kernel never reaches __primary_switch's high-VA jump (PC `0x7cf76510`) because it crashes inside one of the BL chain calls that follow. So "kernel running at low PA" is normal idmap-phase behavior, not a Bug C.
- 0x7c000000 is the load PA. Image-base VA is 0xffffffc008000000. Image offset of any kernel function = PC - 0x7c000000 = VA - 0xffffffc008000000.
- The libfdt helper layout (entry 0x7d9e8780, fail 0x7d9e87f4, exit 0x7d9e87f8, success branch 0x7d9e8800) matches Linux's libfdt `fdt_offset_ptr_`. Don't rebuild it from scratch — just hook the boundaries.

## Files changed (commit 114cc99)

- `aether-translator/src/backend/lower_int.rs` — Shl/LShr/AShr/Ror rewired through src_in/dest_work; legacy bug paths removed.
- `hypervisor/src/boot_x86.rs` — SCTLR.M transition + BR x8 reach hooks added.

Linked: [[phase-c-step-1-3-done]] [[rev-bswap-r32-fix]] [[phase-b-done-phase-c-entry]].
