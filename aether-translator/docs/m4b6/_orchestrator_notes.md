# M4b-6 — SIMD/FP/Crypto coverage grind (orchestrator notes)

Goal: take ARM64 SIMD/FP/crypto from "lift→Hint, lower→UD2" to full end-to-end
decode→lift→IR→lower coverage so the real ARM64 kernel + bionic /init code runs
through the DBT on x86.

## Hard facts established before launch (verified in source)
- Template-JIT model: integer IR ops lower as ctx-memory load/op/store off R15
  (CONTEXT_REG). See backend/lower_int.rs:1706 (ReadGpr/WriteGpr).
- Context layout (runtime/context.rs): GuestRegisterFile #[repr(C)]:
  gpr[31]@0x000, sp@0x0F8, pc@0x100, nzcv@0x108, vec[32]=[u64;2]@0x128 (VEC_OFFSET).
  Extended ctx: sysreg@0x328 (64×u64), spill@0x528 (64×u64), CTX_SIZE=0x728.
- HAZARD: emit_save_prologue/emit_restore_epilogue (context.rs:264-302) blind
  save/restore XMM0..15 <-> ctx VEC_OFFSET. Must reconcile with template lowering.
- encode.rs already has a large SSE2/SSE4 xmm emitter (lines ~878-1121).
- IR already has ReadFpr/WriteFpr (lower to UD2 at lower_int.rs:1762).
- Decoder: DecodedInsn coarse SIMD variants AdvSimd/FpScalar/CryptoAes/CryptoSha
  in decoder/dp_simd_fp.rs; lift maps DecodedInsn->IR in lift/mod.rs.

## Plan
1. (this) Design workflow -> authoritative build spec in docs/m4b6/.
2. Implement foundation (ir ops, encode helpers, context reconcile) + kernel-early
   vertical slice (q ld/st, dc zva), cargo check + host test green.
3. Grind families to coverage, iterating against the compiler + tests.
