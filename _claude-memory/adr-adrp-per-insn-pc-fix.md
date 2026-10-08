---
name: adr-adrp-per-insn-pc-fix
description: "2026-06-06 commit 7fcefe6. THE big jump-table dispatch bug: ADR/ADRP/Pcrel-LDR used IrOp::ReadPc which loads ctx.pc — only updated at block boundaries. ANY ADR past offset 0 in a block was off by insn_offset. Fix folded to lift-time constant from cx.pc. Boot advanced from iter 0x1bb to ~7M (~38000x). Kernel now on TTBR1 high-VA."
metadata: 
  node_type: memory
  type: project
  originSessionId: same
---

## What the bug was

`ADR Xd, label` / `ADRP Xd, label` / `LDR Xt, label` (PC-rel literal form) lifted as:

```rust
let v_pc = cx.read_pc();           // emits IrOp::ReadPc
let v_off = cx.const_i64(imm);
let v_res = Add { a: v_pc, b: v_off };
write_reg(rd, v_res);
```

`IrOp::ReadPc` lowers to `mov reg, [r15 + PC_DISP]` — reads `ctx.pc` from the GuestRegisterFile. But `ctx.pc` is only WRITTEN at block boundaries by each block-terminator's `WritePc`. Within a block ctx.pc stays at the block START PC. So an ADR at +0xC offset in a block sees PC = block_start, NOT block_start + 0xC.

Off by `(insn_offset_in_block)` bytes. For libfdt fdt_next_tag's dispatch block at image+0x19e8878 the ADR X10 was at +0xC (= 0x7d9e8884 `ADR X10, #+0x10`):

- expected X10 = 0x7d9e8884 + 0x10 = 0x7d9e8894 (jump table base)
- bugged X10 = block_start 0x7d9e8878 + 0x10 = 0x7d9e8888
- then `ADD X10, X10, X11<<2` with X11=13 → 0x7d9e8888 + 52 = 0x7d9e88BC
- correct would be → 0x7d9e8894 + 52 = 0x7d9e88C8

The observed kernel fault BR landed exactly at 0x7d9e88BC = base + 40 ≈ table[10] (which doesn't exist; the +12 mis-jump skipped past the `MOV X0, X21` re-init), causing X0 to stay at the pre-dispatch scratch value `9` (`MOV W0, #9` at 0x7d9e8860) → LDRB [X0=9] faulted.

ADRP worked by accident pre-fix when the block start and ADRP shared a 4KiB page — page-align hid the offset error. Breaks any block crossing a page or with ADRP past offset 0.

## The fix

Fold PC-relative targets at lift time using cx.pc (the per-insn PC the lifter already tracks):

```rust
Adr  { rd, imm } => cx.write_reg(rd, cx.const_i64(cx.pc as i64 + imm as i64), true),
Adrp { rd, imm } => cx.write_reg(rd, cx.const_i64(((cx.pc as i64) & !0xFFF) + ((imm as i64) << 12)), true),
// Pcrel addrmode: cx.const_i64(self.pc + offset)
```

Eliminates 2-3 IR ops per ADR/ADRP/Pcrel-LDR. Constants are then candidates for x86 immediate folding.

## Companion fix shipped in same commit

`IndirectBranch` / `Call` / `Return` in lower_int.rs were using bare `Self::gpr()` which returns SCRATCH0=RAX for SPILLED values. With the legacy gpr() fallback ("returning RAX is still wrong for a spilled value" — the comment itself flags it), a spilled BR target would JMP to whatever RAX happened to hold (= scratch garbage from the prior op). The current dispatch block didn't spill X10 so this wasn't the trigger here, but the same class of bug would have hit any future high-pressure indirect-jump block. Route through `src_in(target, SCRATCH0)` so spilled targets get loaded from their slot before the JMP/CALL.

## Result

Boot advanced from iter 0x1bb → ~7,000,000 (~38000x further). The kernel:
- Finished pre-relocation head.S
- Made the __primary_switch high-VA TTBR1 relocation jump
- Reached start_kernel + early C code (PC = 0xffffffc0_086cb490 at the next live fault — high-VA, MMU on, VBAR_EL1 = 0xffffffc008010800 installed)
- Loops thousands of times scanning some table around 0xffffffc0_08f52xxx

Phase A/B/C of the find-init plan all closed by this single fix. Currently working on Phase D (start_kernel C surface).

## What's next

First live high-VA fault @ iter 0x6B50C0:
- block_pc = 0xffffffc0_086cb490 (image+0x6cb490)
- first_insn = 0xd343fd8d (UBFM X13, X12, #3, #63 = LSR X13, X12, #3)
- FAR = 0xffffffc0_cc124f00 (high VA, likely linear-map area)
- ESR = 0x96000005 (Data Abort, translation fault L1)

Then UD2 hit at iter 0x6B55DF on insn 0xd4210000 = `BRK #0x8000` at PC 0xffffffc0_0803fec4. That's the Linux BUG_BRK_IMM range — a kernel BUG()/BUG_ON assertion. Currently lowered to UD2 in `lower_int.rs:Svc|Brk|Hlt`. Implementing BRK as a synchronous EL1 exception inject (vector to VBAR_EL1, ELR=PC, ESR=0x3C<<26|imm16) would let kernel run its BUG handler.

Also: the high-VA fault FAR=0xffffffc0_cc124f00 → PA ≈ 0x10c124f00 (if PHYS_OFFSET=0x40000000). That's in the 4–5 GiB range — within MEM=4G window (0x40000000..0x140000000). Either kernel's linear-map pages don't cover it yet, or the walker fault is legitimate and the kernel is making an unmapped probe.

## Files changed (commit 7fcefe6)

- `aether-translator/src/lift/mod.rs` — ADR/ADRP/Pcrel-LDR PC fold
- `aether-translator/src/backend/lower_int.rs` — IndirectBranch/Call/Return spill safety
- `aether-translator/tests/at_exec_proof.rs` — phase_c_* regression tests (3 new, pass)
- `hypervisor/src/boot_x86.rs` — multi-fire helper hooks (HELP/JT-PATH#13/BL2/CBNZ)

Translator tests: 66/66 lib green. Exec-proof 33/43 (10 pre-existing failures, all from before this commit).

Linked: [[phase-c-shift-spill-fix]] [[phase-c-step-1-3-done]] [[rev-bswap-r32-fix]] [[x86-jit-execution-engine-missing]].
