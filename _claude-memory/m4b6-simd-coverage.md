---
name: m4b6-simd-coverage
description: M4b-6 SIMD/FP/crypto translator coverage — build spec + Tier-0 foundation status
metadata: 
  node_type: memory
  type: project
  originSessionId: 632de72d-25ac-4adb-833d-517a566a05f7
---

M4b-6 = the instruction-coverage grind that takes ARM64 SIMD/FP/crypto in the
aether-translator DBT from "lift→Hint, lower→UD2" to full decode→lift→IR→lower so
the real ARM64 kernel + bionic /init code runs on x86. Started 2026-06-05.

**Authoritative build spec:** `aether-translator/docs/m4b6/BUILDSPEC.md` (715 lines,
produced by a 28-agent design workflow; self-verified against the tree). Raw
per-family mapping data + adversarial verdicts in `docs/m4b6/raw_design.json`.
Orchestration scripts in `docs/m4b6/`.

**Key architecture decision (ctx-template model):** vector ops keep the guest
q-register file authoritative in ctx memory `[R15 + vec_disp(reg)]` (VEC_OFFSET
0x128, 16B/reg). Each op is a self-contained template: `movdqu VS0,[vd(n)];
<sse op>; movdqu [vd(d)],VS0`. Fixed scratch XMM0..3 (VS0..VS3), NO XMM
allocator. Lowering lives in `backend/lower_simd_ctx.rs` (delegated from
`IntLower::lower_op`), NOT the dead `lower_simd.rs` (SimdLower). New IR ops are
V-register-NUMBERED (u8 fields, no IrValueId) so they need no SSA/remap work.

**Tier-0 foundation DONE + host-green (2026-06-05):**
- context.rs: deleted XMM blind save/restore from prologue/epilogue (was a
  stale-scratch clobber + broken 2-byte-VEX); added `vec_disp(reg)`.
- x86_regs.rs: VS0..VS3 + XMM_ALLOC_FIRST_INDEX=4; linear_scan honors it.
- encode.rs: full §3 SSE/FP/crypto emit_* helpers added (saturating, SSSE3/SSE4,
  F16C, round-imm, packed min/max, movd-32, scalar mem, 32-bit cvt). Byte-exact
  tests in at11 (`at11_m4b6_byte_exact`).
- ir/ops.rs: 20 new IrOp variants (VecBin/VecUn/VecShift/VecCmp/VecPair/
  VecReduce/VecAddLong/VecFp/FpFromInt/FpToIntR/FpRound/FpCvt2/FpMov/FpBin/FpUn/
  FpCmpN/FpToGpr/FpFromGpr/CryptoAesR/CryptoShaR) + 10 supporting enums. VecBinOp
  includes logical And/Or/Eor/Bic/Orn (appended, size-agnostic).
- ir/serialize.rs: tags 0xCD..0xDF + 0xEA; codecs + encode/decode + variant_tag
  + is_codec_implemented; at2 round-trips all 20 (one sample per tag).
- lower_simd_ctx.rs: scaffold + VecBin Add/Sub/And/Or/Eor/Bic/Orn/SMax/SMin/
  UMax/UMin/Mul(H,S) implemented; rest emit_ud2 (fail-loud). lower_int delegates;
  ReadFpr/WriteFpr now real ctx movdqu load/store of VS0.

**Pipeline CONNECTED end-to-end (2026-06-05):** decoder/dp_simd_fp.rs emits
typed `DecodedInsn::SimdThreeSame`; lift/mod.rs `lift_simd_3same` classifies
(u,opcode[,size])→VecBin/VecCmp/VecPair (covers ~25 integer 3-same ops);
lower_simd_ctx lowers VecBin add/sub/and/or/eor/bic/orn/smax/smin/umax/umin/
mul(H,S). Proven in tests/at13_simd_ctx.rs (5/5 byte-exact: ADD.4s/SUB.2d/
AND.8b D-form fixup/ORR.16b/MUL.8h).

**Decoder bug fixed:** the 3-same dispatch mask was `0x9F20_8400` (pinned bit15)
→ ALL opcodes >=0b10000 (ADD/SUB/MUL/MLA/CMEQ/ADDP + FP 3-same) silently fell
through to Reserved and were NEVER decoded. Fixed to `0x9F20_0400`. Added
capstone-fidelity rejects (FP range >=0b11000 stays Reserved for now; no-D-form
opcodes reject size=11; PMUL size!=0; SQDMULH size in{0,3}) so at1 no-false-
positive gate passes.

**Host status:** 577 translator tests pass; all dedicated SIMD gates green.
NOTE: at_exec_proof.rs is FLAKY under concurrent full-suite load on Windows
(RWX code execution) — passes 39/39 in isolation, intermittent 0-6 failures in
parallel `cargo test`. Pre-existing; NOT caused by M4b-6 (m3's integer block
bytes are unchanged). Run `--test at_exec_proof` alone to verify green.

**Kernel-early vertical slice COMPLETE (2026-06-05):**
- LDR/STR Q (128-bit vector load/store): lift already emitted Load{Vec128}+
  WriteFpr / ReadFpr+Store{Vec128}; made them real in lower_int.rs. Uses
  VFP=XMM15 (Win64 non-volatile) to ferry the q-value across the aether_mmu_xlate
  call (VS0..3 are volatile → would be clobbered). XMM15 reserved via
  XMM_ALLOC_COUNT=15 in linear_scan. xlate issued FIRST on load so the movdqu is
  never clobbered. Tested: LDR Q0,[X1]=0x3DC00020, STR Q0,[X1]=0x3D800020.
- DC ZVA: was Hint{128} no-op (BUG — left clear_page pages uninitialized). Split
  SysDc arm in lift/mod.rs; DC ZVA (op1=011,crm=0100,op2=001) now emits 8 aligned
  8-byte zero Stores (64-byte block, DCZID=0x4) through the existing MMU store
  path. Other DC ops stay no-ops. Tested: DC ZVA,X0=0xD50B7420 (8 stores),
  DC CVAC stays Hint.
- VecCmp signed/eq lowering added (CMEQ/CMGT/CMGE all sizes; CMHI/CMHS unsigned
  still UD2 — Tier-1).
at13_simd_ctx.rs now 13/13. Full suite 585 passed (1 = at_exec_proof flake).

**NEXT (resume here):** Tier-1 lower_simd_ctx fills for already-decoded/lifted
ops (each an isolated `fn lower_*`): VecCmp unsigned (CMHI/CMHS bias trick §7.2 —
adversarially flagged #1 risk), VecBin saturating (§7.1), VecBin SAbd/UAbd/halving,
VecUn ABS/NEG (needs decoder 2reg-misc wiring first), reductions (needs across-
lanes decoder), then FP families + AES. REALITY: reaching Android /init needs the
WHOLE kernel insn stream + MMU/exception/syscall correctness — far beyond SIMD;
this grind moves the TranslateFail point forward, it does not boot init by itself.
Build/test: `cargo test -p aether-translator` (cargo at C:\Users\VAJRA\.cargo\bin).
See [[x86-jit-execution-engine-missing]].
