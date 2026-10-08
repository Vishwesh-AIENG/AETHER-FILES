# Fable 5 FP-lowering adversarial review (2026-07-03) — 9 CONFIRMED silent miscompiles

All empirically proven on host (translate → enter_block → measured "DBT=" values). Apply order: 1→7.

## F1 — FRECPE.4s mis-decoded as SCVTF → int-convert garbage (CATASTROPHIC)
- `decoder/dp_simd_fp.rs:783-797` (routing mask `:190`). bit23=1 column: opcode `0b11101` is FRECPE/FRSQRTE, NOT SCVTF/UCVTF. FRECPE.4s lowers to cvtdq2ps.
- Repro `0x4EA1D820` FRECPE V0.4S,V1.4S lanes=2.0f → ARM ≈0.499; DBT=0x4E800000 (1073741824.0).
- FIX (dp_simd_fp.rs:783): drop `0b11101 => Some(true)` from the `cvt` match — keep only `0b11011 => Some(false)` (FCVTZS/U); 0b11101 → Reserved (fail-loud) until FRECPE implemented.
- COMPANION: genuine vector SCVTF/UCVTF.4s (bit23=0) is currently Reserved; add a bit23=0 route in decode(): `if (word & 0x9FBE_FC00)==0x0E21_D800 => SimdCvtFp{to_fp:true,signed:u==0,dbl:sz}` (lowerer UD2s unsigned/dbl → stays fail-loud).
- Reach: HIGH (Skia skvx rcp_fast, -ffast-math vrecpeq_f32 standalone).

## F2 — scalar FMAX/FMIN: NaN not propagated, ±0 tie wrong sign
- `backend/lower_simd_ctx.rs:1268-1269` (dbl), `:1294-1295` (single). Bare maxsd/minsd/maxss/minss return src2 on NaN/±0-equal.
- Repro `0x1E624820` FMAX D0,D1,D2: D1=qNaN,D2=5.0 → DBT=5.0 (want NaN); FMIN(-0,+0) → DBT=+0 (want -0); FMAX(+0,-0) → DBT=-0 (want +0).
- FIX: replicate vector NaN blend (unord→canonical qNaN 0x7FF8…/0x7FC00000) PLUS equal-lane blend for zero tie: eq=cmpsd(n,m,0); zfix = (n AND m) for Max / (n OR m) for Min; res=(eq?zfix:maxsd), then NaN blend on top. Apply same eq-blend to vector Max/Min arm `:1680-1706` (NaN fixed but ±0 still bugged).
- Reach: HIGH (ART Math.min/max intrinsic → bare fmin/fmax; Java requires NaN→NaN, max(+0,-0)=+0).

## F3 — vector FCVTZS.4s: no saturation, NaN→INT_MIN
- `backend/lower_simd_ctx.rs:2360-2362` (lower_veccvtfp to_int). Bare cvttps2dq → 0x80000000 for NaN/overflow; ARM wants NaN→0, +ovf→0x7FFFFFFF.
- Repro `0x4EA1B820` FCVTZS V0.4S,V1.4S lanes [qNaN,3e9,-3e9,1.5] → ARM [0,0x7FFFFFFF,0x80000000,1]; DBT=[0x80000000,0x80000000,0x80000000,1].
- FIX: keep src in VS2; raw=cvttps2dq(VS0); ovf=cmpps(VS2, bcast(0x4F000000=2^31f), 5/*NLT: ≥2^31 OR NaN*/); res=(raw&~ovf)|(bcast(0x7FFFFFFF)&ovf); nan=cmpps(VS2,VS2,3/*UNORD*/); res=~nan&res (NaN→0; order matters).
- Reach: HIGH (clang autovec (int)f loops; Skia float→int color/coord packing).

## F4 — FCVTAS + scalar FRINTA: ties-away rounded to-even
- `backend/lower_int.rs:3222` (`NearestTiesAway => Some(0x08)`), `lower_simd_ctx.rs:1470` (`NearestTiesAway => 0x00`). x86 round = nearest-EVEN.
- Repro `0x1E240020` FCVTAS W0,S1 S1=2.5→DBT 2 (want 3); 0.5→DBT 0 (want 1). `0x1E664020` FRINTA D0,D1 D1=2.5→DBT 2.0 (want 3.0); -0.5→DBT -0.0 (want -1.0).
- FIX (branchless ties-away): t=round(x,0x0B/*trunc,suppress-inexact*/); diff=x-t; m=cmpsd(|diff|,0.5,5/*NLT*/); t += ((x&signmask)|1.0)&m. Use in lower_fpround NearestTiesAway AND as pre-round in FpCvtToIntScalar (replace Some(0x08)). NaN: diff=NaN → stays NaN → FCVTAS NaN clamp → 0.
- Reach: MED-HIGH (bionic round/roundf/lround → bare frinta/fcvtas; ART Math.round).

## F5 — by-element FMLA/FMLS not fused (two roundings)
- `backend/lower_simd_ctx.rs:2296-2299` (dbl), `:2307-2310` (single) lower_vecbyelem. mulps+addps/subps; ARM FMLA fused.
- Repro `0x4F821020` FMLA V0.4S,V1.4S,V2.S[0], Vn=Vm[0]=1+2^-12 (0x3F800800), acc=2^-24 → ARM 0x3F801001; DBT=0x3F801000 (1-ULP).
- FIX: mirror lower_vecfp Mla/Mls — after broadcast pshufd: Mla→movdqu_load(VS2,vd(d)); emit_vfmadd213p(dbl,VS0,VS1,VS2); Mls→emit_vfnmadd213p; delete mul+add/sub triples.
- Reach: HIGH-freq low-mag (vfmaq_laneq_f32 core of Skia/libhwui 4×4 matrix + color-transform).

## F6 — vector FRINTA double-rounds (non-tie inputs wrong by 1.0)
- `backend/lower_simd_ctx.rs:1516-1543` lower_vecfpround NearestTiesAway. trunc(x+copysign(0.5,x)) double-rounds.
- Repro `0x6E218820` FRINTA V0.4S,V1.4S lanes=0x3EFFFFFF (0.49999997) → ARM 0.0; DBT=1.0.
- FIX: packed F4 algorithm: t=roundps(x,0x0B); diff=subps(x,t); ad=diff&0x7FFFFFFF; m=cmpps(ad,bcast(0.5),5); t=addps(t,((x&signmask)|bcast(1.0))&m). Replace 1516-1543 both widths.
- Reach: MED (vectorized round()).

## F7 — FMAXNM/FMINNM (scalar+vector): ±0 tie wrong sign
- `backend/lower_simd_ctx.rs:1317-1336` (lower_fp_maxnum_scalar), `:1716-1733` (vector MaxNm/MinNm). NaN-side blend correct; equal-zero lanes inherit x86 return-src2.
- Repro `0x1E626820` FMAXNM D0,D1,D2 D1=+0,D2=-0 → ARM +0; DBT=-0.
- FIX: same eq-blend as F2 (eq?(n AND m):res for MaxNm, OR for MinNm) layered under NaN blend in both fns. SECONDARY (lower pri): ARM FMAXNM with SNaN must return quiet NaN, not other operand.
- Reach: MED (clang fmaxf/fminf, llvm.maxnum/minnum → fmaxnm/fminnm; sign-of-zero feeds div/atan2).

## VERIFIED CLEAN (checked, correct): FpFma scalar sign algebra (:1356-1374, VFMADD/VFNMADD/VFNMSUB/VFMSUB213 match ARM); FCMP/FCMPE NZCV (:1608-1652, unordered→0011); FpCvtToIntScalar saturation (lower_int.rs:3212-3342, EXCEPT F4 pre-round); FpCvtIntScalar (W-form sign, u32/u64 exact); FCVT S↔D (pxor-zeroed scratch); FABS/FNEG (sign-bit only, no NaN canon); FCSEL; vector FCMEQ/GT/GE/LT/LE (#0 + reg); FMOV general+scalar-imm; FNMUL; FADDP scalar; 3-same FMLA/FMLS FMA3; vector FMAX/FMIN NaN blend (±0 still bug per F2/F7).
## FAIL-LOUD gaps (UD2, not silent): FCCMP/FCCMPE (Hint 201→UD2 — clang emits for chained FP conds → render STALL risk), FMULX, FRECPS/FRSQRTS, FADDP-vector, FCVTN/FCVTL, FCVTZS.2d, unsigned vector converts, scalar-indexed FMLA/FMUL, vector SCVTF/UCVTF (Reserved — F1 companion), FRSQRTE.
