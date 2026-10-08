# Fault-Loud (`emit_ud2` / `emit_ud2_spill`) Triage — DBT live path

Read-only static analysis of the ARM64→x86 DBT live path:
`dbt.rs::translate_block → IntLower::lower_block_with_pc → lower_int.rs + lower_simd_ctx.rs + encode.rs`.
`lower_atomic.rs` and `lower_simd.rs` are DEAD (not on the live path) — excluded.

Inventory: **59 `emit_ud2` / `emit_ud2_spill` call sites.** Every one was read and classified.
Classification legend:
- **DEAD-GUARD** — the decoder/lift can never construct the operand shape that reaches this arm, OR it is a `_ =>` catch-all / legacy IR variant with no lift constructor. Fail-loud is correct; **skip**.
- **REACHABLE** — an ARM instruction Android userspace (bionic / ART / Skia+libhwui / BoringSSL / binder) can execute and land here. These are the implement-list.
- **SPILL-GUARD** — the op IS implemented; the UD2 only fires when regalloc spills an operand the arm can't shuttle. Reachability = "does userspace spill here". Almost all are effectively unreachable in practice (the lift keeps these operands live), so they are **low priority**; listed separately.

---

## RESOLVED DISAGREEMENT 1 — FP scalar/vector loads & stores are **COVERED** (not a gap)

**Verdict: FP `LDR/STR/LDP/STP` of `Sd/Dd/Qd` are fully covered. The UD2 arms at `lower_int.rs:2002 / 2031 / 2070 / 2185 / 2216` are DEAD.**

Trace:
1. Lift — `src/lift/mod.rs:945-955` (`Ldr`) and `971-983` (`Str`):
   ```rust
   let fp = size == AccessSize::QuadWord
       || (is_fp && matches!(size, AccessSize::Word | AccessSize::DoubleWord));
   if fp {
       cx.push(IrOp::Load { dst: v_data, addr: v_addr, ty, order });  // ty ∈ {F32,F64,Vec128}
       cx.push(IrOp::WriteFpr { reg: rt.0, src: v_data });
   }
   ```
   So an FP `LDR Qd/Dd/Sd` **does** lift to `Load { ty: F32|F64|Vec128 }` (immediately followed by `WriteFpr`), and FP `STR` lifts to `ReadFpr` then `Store { ty: F32|F64|Vec128 }`. LDP/STP FP take the same shape (`lift/mod.rs:1041-1056 / 1069-1076`), as do the `SimdLdpStp` element path (`1347-1354`).
2. Lower — the arms are **ordered**, and the FP-typed arm comes FIRST:
   - `lower_int.rs:1978` — `Load { ty: ty @ (Vec128 | F64 | F32), .. }` → `emit_mmu_xlate_call` + `movss/movsd/movdqu` into `VFP`. **Matches before** the general `Load { dst, addr, ty, .. }` arm at `1999`.
   - `lower_int.rs:2046` — the FP-typed `Store` arm (movss/movsd/movdqu from `VFP`) matches before the general `Store` arm at `2067`.
   Because Rust match arms are first-match-wins, a `Load/Store { ty: F32|F64|Vec128 }` **never reaches** the `is_fp { enc.emit_ud2() }` guard at `2002`/`2070`, nor the inner `LoadTy::F32|F64|Vec128 => enc.emit_ud2()` at `2031`/`2216`. Those inner match legs are structurally unreachable (the outer FP arm already consumed the value).

The "one prior agent" that flagged `2002/2070/2185/2216` read the general arm in isolation without noticing the earlier FP-typed arm shadows it. **The other agent was right: FP loads/stores are covered.** The only genuinely-live UD2 in these arms is `LoadExclusive/StoreExclusive` with an FP type (`2185/2216`) — see DEAD-GUARD note below (LDXR/STXR are never FP-typed by the lift).

---

## RESOLVED DISAGREEMENT 2 — Crypto AES / SHA / PMULL are **FULLY IMPLEMENTED**

**Verdict: AES, SHA-1, SHA-256, and PMULL all reach real implementations. There is NO crypto UD2 gap. The "Hint UD2 at lift/mod.rs ~1980" claim is a misread — that line is the `FpScalar{raw}` re-decode fallback (FP16/FMAX/convert), unrelated to crypto.**

Per-family trace (`decoder/dp_simd_fp.rs → lift/mod.rs → backend`):

| Family | Lift site | Lowers to | Implementation |
|---|---|---|---|
| **AES** (AESE/AESD/AESMC/AESIMC) | `lift/mod.rs:2139` → `IrOp::CryptoAesR` | `lower_int.rs:3225` routes to `lower_simd_ctx::lower` → `lower_crypto_aes` (`lower_simd_ctx.rs:226`) | **x86 AES-NI.** AESE=`pxor`+`aesenclast`(0-key); AESD=`aesdeclast`; AESMC=`aesdeclast`+`aesenc`; AESIMC=`aesimc`. Real. |
| **SHA-256** (H/H2/SU0/SU1) | `lift/mod.rs:2159-2166` → `IrOp::CryptoSha256 { kind }` | `lower_int.rs:2530` → `emit_crypto_sha256_call` (Win64 CALL) | `runtime/crypto_rt.rs:37-82` (`sha256su0/su1/h/h2`) — real software round helpers. |
| **SHA-1** (C/P/M/H/SU0/SU1) | `lift/mod.rs:2172-2183` → `IrOp::CryptoShaR { kind }` | `lower_int.rs:3231` → `emit_crypto_sha1_call` (Win64 CALL) | `crypto_rt.rs:149-188` (`sha1_choose/parity/majority/su0/su1`) — real. |
| **PMULL/PMULL2** (.1q GHASH) | `lift/mod.rs:1226` → `IrOp::VecPmull { high }` | `lower_int.rs:3225` → `lower_simd_ctx::lower_vecpmull` (`lower_simd_ctx.rs:529`) | x86 `pclmulqdq` imm `0x00`/`0x11`. Real. |

Unhandled SHA sub-encodings (`kind==None && sha1_kind==None`) fall through to `Hint{imm=200+op}` → UD2 at `lower_int.rs:2656` — that is a correct fail-loud for an *unknown* SHA encoding, never a silent wrong hash. The legacy IR variants (`AesE/AesD/AesMc/AesImc/Sha1c/…/Sha256h/…/Pmull`) at `lower_int.rs:2605-2609` are **DEAD** — nothing in `src/lift` constructs them (the live lift emits `CryptoAesR/CryptoSha256/CryptoShaR/VecPmull`).

---

## IMPLEMENT-LIST — REACHABLE fail-loud sites (ranked, most-likely-hit first)

These are the `emit_ud2()` sites inside an *implemented* function that a userspace-reachable ARM instruction form actually lands on ("Tier 1" gaps). Ranked by how commonly Android userspace (bionic string/mem routines, ART interpreter+JIT FP, Skia/libhwui NEON, libm) emits that specific form.

> Note on how these fire: each site is `_ => { enc.emit_ud2(); return; }` on the *size/op* discriminant inside a working lowerer. The instruction decodes and lifts fine; only the specific element-size/variant is unwired. The block is then rejected at the entry safety gate, so you see the guest PC in `CUR_LOWER_PC`.

### Rank 1 — `SSHR/SSRA` at 8-bit and 64-bit element size — **`lower_simd_ctx.rs:407` (SShr in `lower_vecshift`) + `479/493` (`lower_vecshiftacc`)**
- **ARM:** `SSHR/SSRA Vd.16b, …, #n` (size 0) and `SSHR/SSRA Vd.2d, …, #n` (size 3).
- **Why reachable:** bionic and libm sign-extend/normalize with `.2d` shifts; `.16b` arithmetic shifts appear in Skia alpha/premultiply and some ART vectorized paths. `lower_vecshiftacc:479` already implements size-3 SSRA (the psrad/pshufd sign-fill trick) but `lower_vecshift:407` (plain SSHR) still UD2s sizes 0 and 3.
- **x86 idiom:** No `psrab`/`psraq` exist. For `.2d` reuse the size-3 emulation already present in `lower_vecshiftacc` (`psrlq` + `psrad #31` + `pshufd 0xF5` sign-broadcast + `psllq (64-amt)` + `por`). For `.16b`: `psraw` on even/odd byte lanes then repack, or unpack bytes→words, `psraw`, `packsswb`.
- **Difficulty:** med (`.2d` easy — copy the existing block; `.16b` med).

### Rank 2 — non-`.4s` / unsigned / `.2d` int↔FP vector convert — **`lower_simd_ctx.rs:1431` (`lower_veccvtfp`)**
- **ARM:** `UCVTF/FCVTZU Vd.4s`, and all `.2d` (`SCVTF/UCVTF/FCVTZS/FCVTZU Vd.2d`). Currently only signed `.4s`/`.2s` is wired.
- **Why reachable:** ART's float/double vectorization and Skia color-space / gradient math emit `.2d` and unsigned conversions constantly.
- **x86 idiom:** `.4s` UCVTF needs the unsigned bias trick (`cvtdq2ps` of the low 16 bits + adjust, or split hi/lo). `.2d` SCVTF has no single pre-AVX512 op — do 2 scalar `cvtsi2sd` via extract, or the `unpck`+`cvtdq2pd` path for the low two. FCVTZU needs saturation handling.
- **Difficulty:** hard (unsigned + 64-bit both need multi-instruction sequences).

### Rank 3 — byte/half `TRN1/TRN2` and `.2s` — **`lower_simd_ctx.rs:1506` (`lower_vecziptrn`)**
- **ARM:** `TRN1/TRN2 Vd.8b/.16b/.4h/.8h/.2s`. Only `.2d` and `.4s` are wired.
- **Why reachable:** Skia/libhwui pixel de-interleave (RGBA transpose) and NEON matrix transposes use byte/half TRN heavily.
- **x86 idiom:** Build a `pshufb` gather mask per (size, high) — same style as `lower_vecrev64`'s precomputed mask. TRN1 picks even source lanes interleaved with the other operand's even lanes; TRN2 the odd ones. Two `pshufb`s + `por`.
- **Difficulty:** med.

### Rank 4 — byte/half/`.2s` `UZP1/UZP2` — **`lower_simd_ctx.rs:1299` (`lower_vecunzip`)**
- **ARM:** `UZP1/UZP2 Vd.8b/.16b/.4h/.8h/.2s`. Only `.4s`/`.2d` wired.
- **Why reachable:** de-interleave of pixel/audio streams; the bionic popcount tail already forced `.4s`, and Skia uses byte/half unzip.
- **x86 idiom:** `pshufb` gather (even-lane mask for UZP1, odd for UZP2) on each source, then `punpcklqdq` to join the two halves. Precompute the mask like `lower_vecrev64`.
- **Difficulty:** med.

### Rank 5 — non-byte pairwise `UMAXP/UMINP/SMAXP/SMINP` — **`lower_simd_ctx.rs:1200` (`lower_vecpair`)**
- **ARM:** `UMAXP/UMINP/SMAXP/SMINP Vd.4h/.8h/.4s/…`. Only byte forms + non-byte ADDP wired.
- **Why reachable:** ART reduction loops and image histogram/threshold code use halfword/word pairwise max/min.
- **x86 idiom:** deinterleave even/odd `size`-lanes (via `pshufb`/`pshuf` mask) then `pmaxuw/pminuw/pmaxsw/pminsw` (H) or `pmaxud/…` SSE4.1 (S), then repack — mirror the byte path's structure with wider lane ops.
- **Difficulty:** med.

### Rank 6 — `SADDLP` (signed add-long pairwise) — **`lower_simd_ctx.rs:1244` (`lower_vecaddlongpair`)**
- **ARM:** `SADDLP Vd.<T>, Vn.<T>`. Only UADDLP (unsigned) wired.
- **Why reachable:** signed accumulation in audio/DSP and some ART reductions.
- **x86 idiom:** same structure as the unsigned path but sign-extend the odd lanes before the widening add: for byte→half use `psraw` after isolating, or `pmaddwd`-with-ones for the .4h→.2s / word case; simplest is `pmovsx`-style lane sign-extend then `paddw/paddd/paddq`.
- **Difficulty:** med.

### Rank 7 — `FNMUL` scalar — **`lower_simd_ctx.rs:793 / 805` (`lower_fpbin` `NMul`)**
- **ARM:** `FNMUL Sd,Sn,Sm` / `FNMUL Dd,…`.
- **Why reachable:** libm and ART FP arithmetic emit FNMUL (negate-multiply) in polynomial evals.
- **x86 idiom:** `mulss/mulsd` then flip the sign bit (`pxor` with `0x8000_0000` / `0x8000_0000_0000_0000` mask) — the exact mask build already used in `lower_fpun::Neg`.
- **Difficulty:** easy.

### Rank 8 — `FMUL/FMLA/FMLS/MUL` by-element, double `.2d` MLA/MLS edge + int `.4h/.8h`/`.2s` — **`lower_simd_ctx.rs:1379 / 1390 / 1416` (`lower_vecbyelem`)**
- **ARM:** by-element FP ops other than Mul/Mla/Mls (e.g. FMULX) hit `1379/1390`; integer by-element MUL at sizes other than H/S hits `1416`.
- **Why reachable:** ART vectorized MAC and Skia gradient math use by-element FMLA/FMLS (those ARE wired); the UD2 legs are the less-common op codes (FMULX) — moderate.
- **x86 idiom:** FMULX ≈ FMUL except (±0 × ±inf → ±2.0); for the boot/render path FMUL is an acceptable first cut, but to be exact needs the inf/zero fixup. Integer sizes: `.8b` MUL via `pmullw` on unpacked bytes; `.2s` via `pmuludq`/`pmuldq`.
- **Difficulty:** med (FMULX exact) / easy (approximate as FMUL).

### Rank 9 — `.2s→.2d` widening multiply (`SMULL/UMULL/SMLAL/UMLAL` size 2) — **`lower_simd_ctx.rs:722` (`lower_vecmullong`)**
- **ARM:** `SMULL/UMULL Vd.2d, Vn.2s, Vm.2s` (size==2). B/H widths wired.
- **Why reachable:** 32×32→64 widening in bignum (BoringSSL), fixed-point DSP, and some ART long-multiply vectorization.
- **x86 idiom:** `pmuldq` (signed 32×32→64, SSE4.1) / `pmuludq` (unsigned) on the low two `.2s` lanes; `pshufd` to select the right dword lanes first.
- **Difficulty:** med.

### Rank 10 — `SHRN` non-`.8b/.4h/.2s` (`.2h` etc.) — **`lower_simd_ctx.rs:589` (`lower_vecshiftnarrow`)**
- **ARM:** `SHRN/RSHRN` at the unwired `esize_out` (the `_ =>` after 1/2/4).
- **Why reachable:** narrowing in image downscale / audio; `.8b/.4h/.2s` are wired (bionic strchr uses `.8b`), so this leg is the rarer widths.
- **x86 idiom:** same psrl+mask+pack pattern with the corresponding element width.
- **Difficulty:** easy-med. (Lower priority — the common forms are already wired.)

### Rank 11 — vector integer 3-same not-yet-wired ops (halving add `SHADD/UHADD`, `PMUL`, `MUL.2d`) — **`lower_simd_ctx.rs:1758` (`lower_vecbin` `_ => handled=false`)**
- **ARM:** `SHADD/UHADD/SRHADD/URHADD`, polynomial `PMUL`, `MUL Vd.2d`.
- **Why reachable:** halving-add is used in image blend/average (Skia); PMUL is niche (mostly GF math, rarer). MUL.2d is uncommon (no 64-bit SIMD multiply on ARM baseline either — usually scalarized).
- **x86 idiom:** halving add = `pavgb/pavgw` gives *rounding* halving (URHADD/SRHADD for unsigned); plain UHADD = `(a&b)+((a^b)>>1)` per lane. PMUL (GF(2⁸)) needs a `pclmul`-per-byte or table — hard. MUL.2d: `pmuludq` cross-terms.
- **Difficulty:** easy (halving add unsigned) → hard (PMUL, MUL.2d).

### Rank 12 — ordered compare-vs-#0 (`CMGT/CMGE/CMLT/CMLE #0`) — **`lower_simd_ctx.rs:555` (`lower_veccmpzero`)**
- **ARM:** `CMGT/CMGE/CMLT/CMLE Vd, Vn, #0`. Only `CMEQ #0` wired.
- **Why reachable:** bionic already forced `CMEQ #0` (strchr/memchr); the signed ordered-vs-0 forms appear in `memchr`-family and ART sign tests, but less often than CMEQ.
- **x86 idiom:** `pxor` a zero reg, then `pcmpgtb/w/d/q` (CMGT: `pcmpgt(Vn,0)`; CMLT: `pcmpgt(0,Vn)`; CMGE/CMLE via invert of the strict form).
- **Difficulty:** easy.

### Rank 13 — 8/16-bit `DUP` (element) — **`lower_simd_ctx.rs:518` (`lower_vecdupelem`)**
- **ARM:** `DUP Vd.16b, Vn.b[i]` / `DUP Vd.8h, Vn.h[i]`. S/D wired.
- **Why reachable:** Skia broadcasts a byte/half constant across a vector for blends/fills.
- **x86 idiom:** byte: `pshufb` with a splat-index mask; half: `pshuflw`+`pshufhw`+`pshufd` or `pshufb`.
- **Difficulty:** easy-med.

---

## SPILL-GUARD list (op IS implemented; UD2 only on operand spill — LOW priority)

All of these lower correctly; the UD2 is a defensive guard for the (rare, mostly-never) case where regalloc spills an operand the arm's fixed 2-scratch budget (RAX/RCX) can't shuttle. In practice the lift keeps these operands live, so they don't fire. **If one ever does fire in a boot, the fix is the proven spill-safe pattern** (materialize via `src_in`/`addr_in` into a scratch, compute in `dest_work`, `store_dest` back, with a push/pop-saved extra scratch) — but do NOT pre-emptively implement; wait for a real hit.

| Site | Op | Notes |
|---|---|---|
| `lower_int.rs:1546` | `Rbit` | spilled dst/src → UD2. Op implemented (3-round bit-reverse + bswap). |
| `lower_int.rs:1597` | `Rev/REV16/REV32` | spilled dst/src → UD2. Implemented. |
| `lower_int.rs:1642` | `Bswap16` | DEAD op (no lift caller) + spill guard — treat as DEAD. |
| `lower_int.rs:1996 / 2064 / 2192 / 2233` | FP `Load/Store/LoadExclusive/StoreExclusive` | `addr_in()==None` (unassigned address) → UD2. Only fires on a regalloc bug, not a real spill. |
| `lower_int.rs:2350 / 2391` | `AtomicRmw` | spilled dst/val or unassigned addr → UD2. LSE atomics implemented (SWP/ADD/CAS/etc.). |
| `lower_int.rs:2404 / 2444` | `AtomicCas` | spilled operands → UD2. Implemented. |
| `lower_int.rs:2457 / 2507` | `AtomicCasPair` (CASP) | spilled operands → UD2. Implemented (SLUB cmpxchg_double). |
| `lower_int.rs:2744 / 2763` | `Mrs/Msr` runtime sysreg | unassigned (None) dst/val → UD2. Implemented (timer/GIC CALL). |
| `lower_int.rs:2706` | `TlbInval { Some(va) }` | unassigned VA → UD2. Broad + single-VA forms implemented. |
| `lower_int.rs:1996` block | (see FP Load/Store above) | — |

**Reachability of spill-guards:** effectively DEAD in practice. Rank them below the Tier-1 implement-list; only act if `strong_watch.sh` captures a boot hitting one (the `CUR_LOWER_PC` + `UNSAFE_REASON_SPILL` tag will say so).

---

## DEAD-GUARD list — fail-loud is CORRECT; **do NOT implement**

Decoder-constrained catch-alls, structurally-unreachable inner legs, and legacy IR variants with no lift constructor.

| Site | Reason it's dead |
|---|---|
| `lower_int.rs:2002 / 2070` | `Load/Store { is_fp }` guard — **shadowed** by the FP-typed arm at `1978/2046` (first-match-wins). Structurally unreachable. |
| `lower_int.rs:2031 / 2216` | Inner `LoadTy/StoreTy::F32|F64|Vec128 => emit_ud2()` inside the *general* (non-FP) arm — unreachable for the same shadowing reason. |
| `lower_int.rs:2185` | `LoadExclusive` FP type — the lift never emits `LDXR` with an FP `ty` (LDXR/LDAXR are integer-only in `lift`). Dead. |
| `lower_int.rs:2572` | `Crc32` `_ => ` on `size` — decoder constrains sz to 0..3. Impossible. |
| `lower_int.rs:2605-2609` | Legacy crypto IR (`AesE/AesD/AesMc/AesImc/Sha1c/Sha1m/Sha1p/Sha256h/Sha256h2/Sha256su0/Sha256su1/Pmull`) — **no lift constructor**; live lift emits `CryptoAesR/CryptoSha256/CryptoShaR/VecPmull`. Confirmed dead. |
| `lower_int.rs:2640` | `Brk/Hlt` — real exceptions; must fail-loud (dispatcher handles pre-translation). Correct. |
| `lower_int.rs:2656` | `Hint { imm >= 200 }` — the "unimplemented opcode" catch-all sentinel (incl. unknown SHA sub-encodings). Correct fail-loud. |
| `lower_int.rs:3240` | `Unimplemented(_)` — the IR's explicit unimplemented sentinel. Correct. |
| `lower_simd_ctx.rs:140-145` | `VecAddLong / FpFromInt / FpToIntR / FpMov / FpToGpr / FpFromGpr` → UD2. **No lift constructor** for any of these (only referenced in `opt/dce.rs`'s side-effect table). FMOV(general) lifts via `VecExtractLane/VecInsGpr/VecMoviImm`; scalar int-convert via `FpCvtToIntScalar`. Confirmed dead. |
| `lower_simd_ctx.rs:151` | `_ =>` catch-all — "not a ctx-template op, should never be routed here." Correct. |
| `lower_simd_ctx.rs:176` | `VecReduce::Add` — Add reduces via the dedicated `VecReduceAdd` op; never routed to `lower_vecreduce`. Dead. |
| `lower_simd_ctx.rs:257` | `lower_crypto_aes` `_ =>` on kind — decoder constrains AES op to 4..7. Impossible. |
| `lower_simd_ctx.rs:929 / 934` | `lower_fpcvt2` half-precision (F16) `from/to_bits` — decoder emits F16 rarely; **this one is arguably REACHABLE-lite** (F16 in ML/Skia). Left as DEAD for now but flag if an F16 convert shows in a boot. |

Note: the `SShr size 0/3` at `lower_simd_ctx.rs:407` and the `psrab/psraq don't exist` legs are **not** dead — see Rank 1 (they are genuine Tier-1 gaps, listed in the implement-list).

---

## Summary counts

- **59 total** fail-loud sites.
- **~13 REACHABLE Tier-1 gaps** (the ranked implement-list) — all inside working SIMD lowerers, unwired for specific element sizes/variants.
- **~19 SPILL-GUARD** sites — op implemented; fire only on operand spill (effectively dead in practice; fix only on a captured hit).
- **~27 DEAD-GUARD** sites — decoder-constrained catch-alls, shadowed FP legs, or legacy IR with no lift constructor. Fail-loud is correct; **ignore**.
- **Both disagreements resolved:** FP loads/stores are **covered**; crypto (AES/SHA1/SHA256/PMULL) is **fully implemented**. Neither is a gap.

**Do not spend agent effort on the DEAD-GUARD or SPILL-GUARD lists.** Point Phase-1 implementation agents at the ranked Tier-1 list (Ranks 1–13), most-likely-hit first.
