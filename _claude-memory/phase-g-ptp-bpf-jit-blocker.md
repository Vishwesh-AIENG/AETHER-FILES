---
name: phase-g-ptp-bpf-jit-blocker
description: "2026-06-08 commit 8cb15e0. After the TBNZ NZCV fix unblocked sched_init_smp, the kernel reaches sock_init → ptp_classifier_init → bpf_prog_create which returns -524 (-ENOTSUPP). UART shows 'bpf_jit: unknown opcode 00'. Diagnostic hooks pinpointed: BPF JIT hit insn[20] of the eBPF program with all-zero bytes (should be `call __bpf_skb_load_helper`). The surrounding 8 instructions (mov64 r1,r6 / mov64 r2,r0 / mov64 r3,r7 / [missing CALL] / jne / mov64 r2,r9 / sub r2,#23 / jsgt) match the canonical convert_bpf_ld_abs expansion for classic OP_LDB. The eBPF buffer at 0xa0f5000 has insn[20] zeroed but insn[31] = 0x00abd09800000085 (a valid CALL with same opcode 0x85). So bpf_convert_filter wrote a CALL at slot 31 but skipped/zeroed slot 20. Root cause is a lifter bug in the classic→eBPF conversion path — candidates: MOVK with lsl #32/#48 constant materialization, STR with register-offset addressing, or a conditional store. Tests pass (1402). Boot reaches 917 KB of UART output (up from 877 KB pre-NZCV-fix)."
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

## Commits this session

`8cb15e0` — phase-G: ptp_classifier_init blocker pinned to insn[20]=0 (missing BPF_CALL)

## The error chain

1. sock_init+0xb8 → ptp_classifier_init+0x3c → bl bpf_prog_create
2. bpf_prog_create allocates bpf_prog + converts classic ptp_filter to eBPF
   via bpf_convert_filter (net/core/filter.c)
3. bpf_prog_select_runtime calls arm64 bpf_int_jit_compile
4. bpf_int_jit_compile iterates eBPF insns, calls build_insn() per insn
5. build_insn at i=20 sees opcode = 0x00 → `pr_err_once("bpf_jit: unknown
   opcode 00")` → returns -EINVAL
6. JIT fail with CONFIG_BPF_JIT_ALWAYS_ON=y → bpf_prog_select_runtime
   returns -ENOTSUPP (-524)
7. bpf_prog_create propagates -524 to caller
8. ptp_classifier_init+0x40 checks w0; non-zero → BRK #0x800 → BUG

## Diagnostic hooks captured

```
[ptp_init] after bl bpf_prog_create
  x0(retval) = 0xfffffffffffffdf4 = -524 = -ENOTSUPP

[bpf_jit] unknown opcode block at 0x48b88
  w24(opcode) = 0x00
  x21(idx)    = 0x14 = 20
  x16(buf)    = 0xffffffc00a0f5000  (eBPF instruction array base)

[bpf_jit] buffer dump (32 × 8B at 0xa0f5000):
  [0x10] 0x000000000000291c  sub32 r9, r2
  [0x11] 0x00000000000061bf  mov64 r1, r6
  [0x12] 0x00000000000002bf  mov64 r2, r0
  [0x13] 0x00000000000073bf  mov64 r3, r7
  [0x14] 0x0000000000000000  ← SHOULD BE `call helper`
  [0x15] 0x00000800003b0055  jne ..., +59
  [0x16] 0x00000000000092bf  mov64 r2, r9
  [0x17] 0x0000001700000217  sub r2, #23
  [0x18] 0x00000001000202c5  jsgt r2, #1, +2
  ...
  [0x1F] 0x00abd09800000085  call __bpf_helper (opcode 0x85, imm 0xabd098)
```

The pattern at indices 0x10..0x18 is the canonical convert_bpf_ld_abs
expansion for classic OP_LDB:
  save tmp r9 = r2
  set up args r1=ctx, r2=k, r3=size
  CALL __bpf_skb_load_helper_8
  check return value (jne if error)
  restore r2 from r9
  arithmetic on result

Index 0x14 is supposed to be `BPF_EMIT_CALL` = u64 with low byte 0x85 and
high 32 bits = imm (helper function offset). Instead it's all zero —
which proves bpf_convert_filter EITHER skipped the store at this slot,
OR computed zero as the value to store.

That insn[0x1F] has a valid CALL with identical opcode 0x85 confirms the
JIT can handle 0x85 fine; the bug is in bpf_convert_filter's write to
slot 20 specifically.

## What's NOT the bug

* Not TBNZ/CBZ/CBNZ NZCV (already fixed in 66cc629; surrounding insns
  with mov64/sub32/jne/jsgt all decode correctly).
* Not the BPF JIT itself (insn[0x1F] proves it handles 0x85 → arm64
  call sequence correctly).
* Not memory mapping (the buffer at 0xa0f5000 reads back via aether_mmu_xlate).

## Candidate root causes (next session)

1. MOVK with `lsl #32` or `lsl #48` mis-lifted, producing zero in the
   high 32 bits of the constant materialization. The compiler may build
   `0x00abd09800000085` via `movz x_, #0x85; movk x_, #..., lsl #32`.
   If the movk #lsl #32 path is buggy, the constant becomes 0x85 only;
   STR of that hits the slot but writes a wrong value... wait, that
   would still produce 0x85, not zero. So MOVK alone doesn't explain it.

2. STR with register-offset addressing (`str x_, [x_, x_, lsl #3]`).
   If LSL-encoding for the index is wrong, the store hits a DIFFERENT
   slot than slot 20 — leaving slot 20 zeroed (the kzalloc-fresh buffer).
   The store DID write somewhere else but where, we don't know.

3. A loop-iteration count or condition that skips slot 20 specifically.
   Maybe a CSEL-driven conditional store where the condition picks the
   wrong target. Or a loop where the iterator skips this iteration.

4. Inline assembly or compiler-generated relocation handling that's
   miscompiled — convert_bpf_ld_abs emits BPF_EMIT_CALL with a function
   address. If the compile-time relocation `(FUNC - __bpf_call_base)`
   doesn't apply, the entire 8-byte store might be guarded by a check
   that fails (so no store happens).

## Suggested next step

Add a hook at the dispatcher level: when the dispatcher block_pc enters
the function bpf_convert_filter or its inner LD_ABS handler, log every
STR to address in the eBPF buffer range. Match the STR PC to specific
ARM64 instructions to identify the miscompile.

Alternatively, disasm the convert_bpf_ld_abs function in the kernel
binary and identify the exact ARM64 instruction sequence that writes
the BPF_EMIT_CALL. Then add lifter regression tests for those specific
opcodes.

## Boot trajectory

Before NZCV fix (66cc629): blocked at build_sched_domains+0x15d8 fortify
After NZCV fix: reaches sock_init → ptp_classifier_init → BPF JIT
                blocked at bpf_jit unknown opcode 00 at insn[20]

UART log grew from 877 KB → 917 KB. Boot now traverses cgroup init,
SMP bring-up, sched_init_smp, alternatives application, futex init,
and runtime initcalls down to sock_init.

## Aggregate test totals

Hypervisor lib: 1316 passed
Translator lib: 66 passed
Exec-proof regressions: 20
Total: 1402 PASS, 0 fail.

Linked: [[phase-g-tbnz-nzcv-preserve]] [[phase-g-fortify-thunk-identified]]
