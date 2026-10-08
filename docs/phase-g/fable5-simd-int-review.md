# Fable 5 SIMD-integer adversarial review (2026-07-03) — 2 CONFIRMED + 1 latent

All execution-confirmed on host. Baseline: existing ADDP/SSHR/SSRA/USRA exec-proofs pass 8/8; .16b Q-form control passes — these are the D-form / #8 corners smoke tests missed.

## S1 (SEVERE) — byte-width pairwise `.8b` (D-form) leaks Vn HIGH-half garbage where Vm pairs belong
- `backend/lower_simd_ctx.rs:1894-1926` (lower_vecpair, size==B). Affects ADDP/UMAXP/UMINP/SMAXP/SMINP `.8b` — 5 ops, one hole.
- ARM ADDP Vd.8b reduces CONCAT(Vm.lo64 : Vn.lo64): bytes[0..3]=Vn pairs, bytes[4..7]=Vm pairs. DBT emits pairs of Vn bytes[8..15] (stale upper) into [4..7], drops Vm. Byte path has NO q handling before packuswb; dform_fixup only zeroes [127:64] of already-wrong low half.
- Repro `0x0E22BC20` addp v0.8b,v1.8b,v2.8b; V1={lo:0x0807060504030201, hi:0xFFFFFFFFFFFFFFFF}, V2.lo=0x50463C32281E140A → exp Vd.lo=0x966E461E_0F0B0703; DBT=0xFEFEFEFE_0F0B0703. umaxp `0x2E22A420`: exp 0x503C2814_08060402, got 0xFFFFFFFF_08060402.
- FIX (byte path): for q==false, `punpcklqdq(VS0,VS1)` to combine low halves → VS0=[Vn.lo64|Vm.lo64], then single reduction pass + `packuswb(VS0,VS0)`; for q==true keep the two-pass reduce + packuswb(VS0,VS1). (Full snippet in agent report / transcript.)
- Test: words+seeds above INCLUDING dirty V1.hi=0xFFFF… (that exposes leak); assert Vd.lo + upper==0.
- Reach: HIGH (.8b addp/umaxp/uminp in libwebp/libjpeg-turbo/Skia row-tail reductions + pixel filters; bionic uses .16b → why boots didn't trip it).

## S2 (CONFIRMED) — byte shift-right by #8 aliases to shift-0 / neighbor-byte leak (SSHR/USHR/SSRA/USRA .16b/.8b)
- `backend/lower_simd_ctx.rs`: UShr size0 :398 `0xFFu8 >> (amount&7)`; SShr size0 :422 `amount&7`; USRA size0 :489; SSRA size0 :515.
- ARM byte shift range is 1..=8 (16−immh:immb; #8 legal, decoder dp_simd_fp.rs:1403/:1439). `&7` turns #8→#0: SSHR/SSRA → unshifted source; USHR/USRA → neighbor byte via 16-bit psrlw (mask 0xFF>>0 not 0).
- Repro `0x4F080420` sshr v0.16b,v1.16b,#8 V1=0x80/byte → exp all 0xFF; DBT=0x80. `0x6F080420` ushr #8 V1=0xAB → exp 0; DBT=0x00AB00AB. `0x4F081420` ssra #8 V0=0x01,V1=0x80 → exp 0x00; DBT=0x81.
- FIX (all 4 arms; widen mask math to u16 or 0xFFu8>>8 panics debug): USHR/USRA `let m8=(0xFFu16>>amount.min(8)) as u8;`. SSHR/SSRA `let n=amount.min(8);` then `logmask=(((0xFFu16>>n)&0xFF) as u64).wrapping_mul(0x0101…)`, `fill8=((0xFFu16<<(8-n as u16))&0xFF) as u8` (n=8→0xFF full fill). H/S/D already correct (psraw/psrad saturate count).
- Test: 3 words+seeds → 0xFFFF, 0, 0. Reach: MED-LOW (dav1d/libvpx/SkVx hand-NEON #8 unpack/sign idioms).

## S3 (LATENT — not live, defensive fix) — integer by-element MLA/MLS would lower as plain MUL
- `backend/lower_simd_ctx.rs:2314-2338` (lower_vecbyelem, is_fp==false). Matches only `size`, emits pmullw/pmulld, never consults `op` → integer MLA/MLS by-elem drops accumulate. NOT live: decoder dp_simd_fp.rs:1616-1618 only types opcode 0b1000 MUL; MLA/MLS → Hint{200}→UD2 (fail-loud). One decoder patch from severe silent bug.
- FIX (2 lines, defensive): top of integer branch `if !matches!(op, Mul) { enc.emit_ud2(); return; }`.

## VERIFIED CLEAN (adversarially): SSHL/USHL (VecShiftReg — neg counts, |k|≥esize, d==n/d==m safe, D-form upper zero); VecShiftNarrowSat (SQSHRN/UQSHRN/SQSHRUN/SQRSHRN/…/RSHRN incl modular+high — round-bit exact, pminuw/ud clamp order, high loads old Vd before store); SRI/SLI (masks exact at shift=0/esize, byte cross-lane leak killed by insert mask); SADDLP/UADDLP; pairwise non-byte SMAXP/SMINP/UMAXP/UMINP + ADDP .4h/.2s/.8h/.4s/.2d (only BYTE broken=S1); compare-vs-#0 CMEQ/GT/GE/LT/LE; register CMHI/CMHS/CMEQ/CMGT/CMGE/CMTST (max-trick B/H + sign-bias S/D); DUP elem/general, INS general/elem, UMOV/SMOV (lower_int.rs:2958-3002); SHRN/XTN; UZP/TRN/ZIP general+.4s+.2d; SHADD/UHADD/SRHADD/URHADD/SHSUB/UHSUB; ORN/BSL/BIT/BIF/BIC; SMAXV/UMAXV/SMINV/UMINV, VecCnt, VecAddvLong; encoder opcode bytes; IR serialize 0x44/0x45/0x46 round-trip.
Repro project (deletable): scratchpad/dbtrepro/ (cargo run → PASS/FAIL table).
