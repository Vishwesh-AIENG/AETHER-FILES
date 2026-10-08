# DBT Differential-Oracle — Corpus Sweep #2 (framework SIMD/FP path)

**Date:** 2026-07-01
**Tool:** `tools/dbt-oracle` (host-side differential oracle), release build.
**Reference:** hand-written ARM64 interpreter `tools/dbt-oracle/src/reference.rs`
(just extended to model the hot SIMD/FP families).
**Goal:** definitive silent-miscompile + fail-loud-gap sweep of the whole
zygote→SurfaceFlinger SIMD/FP path, **without booting QEMU**.

Self-test before the sweep: **77 PASS / 0 FAIL / 0 SKIP / 0 DBTERR**, and the
CATCH demonstration correctly re-detects the historical CMHI signed/unsigned bug.
The three "known issues" the harness pre-declares (FCVT Sd,Dn stale-upper;
scalar FMADD UD2; UABD .4S UD2) are all surfaced — the sweep independently
re-confirms every one of them below.

---

## 1. Corpus swept

All 14 framework corpus files under `tools/dbt-oracle/corpus/`:

| kind | files | blocks |
|---|---|---|
| per-library multi-insn hot blocks | `bb_lib{hwui,surfaceflinger,art,gui,ui,binder,android_runtime,EGL,vulkan,artbase,dexfile,openjdkjvm}.txt`, `bb_app_process64.txt` | 15,993 |
| framework distinct SIMD/FP words × 3 seeds | `simd_from_framework.txt` (89,520 single-insn blocks; 29,840 distinct words) | 89,520 |
| **TOTAL** | | **105,573** |

`simd_from_framework.txt` (203 MB / 6.27 M lines) ran in one shot in ~2.2 s — no
chunking needed on this host.

## 2. Aggregate result

| | PASS | FAIL | SKIP | DBTERR |
|---|---|---|---|---|
| **all files (105,573 blocks)** | **74,564** | **1,903** | **26,754** | **2,352** |

- **PASS** = DBT x86 output bit-identical to the independent reference.
- **FAIL** = silent divergence (a value differs) → a *silent miscompile* on one
  side.
- **SKIP** = reference does not model the op (never a false divergence).
- **DBTERR** = DBT emitted a fail-loud `UD2` (unimplemented lowering) or the DBT
  decoder rejected the word (`Reserved`) → a **coverage gap** the boot would
  SIGILL / trap on.

Per-file summary:

| file | PASS | FAIL | SKIP | DBTERR |
|---|---|---|---|---|
| bb_libhwui | 2352 | 156 | 3423 | 69 |
| bb_libsurfaceflinger | 1909 | 161 | 3855 | 75 |
| bb_libart | 309 | 21 | 1005 | 15 |
| bb_libandroid_runtime | 798 | 0 | 102 | 0 |
| bb_libbinder | 885 | 0 | 15 | 0 |
| bb_libgui | 111 | 3 | 363 | 0 |
| bb_libui | 124 | 2 | 108 | 6 |
| bb_libEGL | 6 | 0 | 42 | 0 |
| bb_libvulkan | 9 | 0 | 33 | 0 |
| bb_libartbase | 0 | 0 | 21 | 0 |
| bb_libdexfile | 2 | 1 | 0 | 0 |
| bb_libopenjdkjvm | 0 | 0 | 3 | 0 |
| bb_app_process64 | 63 | 0 | 6 | 0 |
| simd_from_framework | 67996 | 1559 | 17778 | 2187 |

The sweep is **not clean** — there are real defects. They collapse into a small
number of families, each hand-verified below.

---

## 3. Methodology of the defect list

Attribution used the single-insn `simd_from_framework.txt` as the clean source:
each block name is `s_<hexword>_c<seed>`, so a FAIL/DBTERR maps 1:1 to an ARM
insn word. All **759 distinct FAIL words** and **729 distinct DBTERR words** were
decoded per the ARM ARM and grouped by true instruction family (the extractor's
`# FAMILY` comment is a heuristic hint and was **not** trusted — several were
mislabeled, e.g. every "SIMD_EXT" DBTERR word is actually UZP/TRN).

Every family was then **isolated** as fresh single-insn probe blocks with hand-chosen
seeds and re-run through the oracle, and the diverging value hand-computed in
IEEE-754 to decide **which side is wrong** (DBT vs the just-extended reference).

Probe corpora used (scratch): `sat_probe.txt`, `fcvt_probe.txt`, `ext_probe.txt`,
`perm_probe.txt`, `gap_confirm.txt`.

---

## 4. CONFIRMED silent miscompiles (DBT is wrong — route to the fix agent)

Ranked by breadth (distinct framework words) and hot-path block frequency.

### C1 — FCVT Sd,Dn leaves stale bits [63:32] *(most block-frequent)*
- **Insn:** `FCVT Sd, Dn` (double→single narrowing), e.g. `0x1e624000`.
  Encoding: FP1src, ptype=01(D), opcode=0b000100.
- **Breadth:** 139 distinct framework words. **Dominates the hot path** — it is
  the diverging insn in ~55 of the per-library FAIL blocks in libhwui/SF alone
  (it was the bulk of the "unclassified" multi-insn FAILs until decoded).
- **Divergence:** seed D0 = `0x8000000000000000` (−0.0 dbl) →
  DBT `v0 = 0x…80000000_80000000`, REF `0x…00000000_80000000`.
- **Verdict:** **CONFIRMED-DBT-BUG.** A 32-bit FP write must zero Vd[127:32];
  the narrowing FCVT leaves the old bits[63:32]. `lower_fpcvt2` in
  `aether-translator/src/backend/lower_simd_ctx.rs`. (The *widening* directions
  FCVT Dd,Sn `0x1e22c000` and FCVT Dd,Hd PASS — only the narrowing S-dest form is
  wrong. FCVT Hd,* is `SKIP` — reference has no half-precision.)

### C2 — SCVTF / UCVTF (scalar) ignore `sf`; W-form signed converts wrong sign
- **Insn:** `SCVTF/UCVTF Sd/Dd, Wn/Xn`, e.g. `0x1e220000` (SCVTF S0,W0).
- **Breadth:** 213 distinct framework words. **~74 hot-path blocks** — heavy in
  **libsurfaceflinger / libui / libgui** (float conversions in the
  compositor/render math).
- **Divergence:** SCVTF S0, W0 with W0 = `0xFFFFFFFF`. ARM: W0 is signed −1 →
  **−1.0** = `0xBF800000` (REF). DBT gives `0x4F800000` = +2³² — it converted the
  **zero-extended 64-bit** value (4294967295, unsigned) instead of the sign-of-W
  value. Also seen as `0x4f19999a` vs `0xcecccccd` etc. in SF/ui blocks.
- **Root cause:** `lift/mod.rs:2024` reads the GPR width-correctly but the width
  `sf` is **dropped** — `IrOp::FpCvtIntScalar` has no width field, and
  `lower_int.rs:3139` (`FpCvtIntScalar`, signed path) always emits the 64-bit
  `cvtsi2ss_r64`/`cvtsi2sd_r64`. For sf=0 signed it must sign-extend W→X (or use
  `cvtsi2ss_r32`).
- **Verdict:** **CONFIRMED-DBT-BUG.** (c0/c1 seeds with positive inputs PASS —
  only bit31-set W-form inputs expose it, consistent with a sign/width bug.)

### C3 — FCVTZS/FCVTZU (and FCVTN/P/M/A S/U) scalar do NOT saturate on overflow/±inf/NaN
- **Insn:** `FCVTZS/FCVTZU`, and the rounding variants FCVTN/P/M/A{S,U},
  scalar, e.g. `0x1e38004a` (FCVTZS w10,s2), `0x9e790028` (FCVTZU x8,d1),
  `0x9e780000` (FCVTZS x0,d0).
- **Breadth:** 66 distinct framework words; **~33 hot-path blocks**.
- **Divergence (isolated probe):**
  - FCVTZS w,s of +8.6e9 or +inf → ARM saturates to `0x7fffffff` (REF); DBT
    `0x80000000` (x86 cvtt* "integer indefinite").
  - FCVTZS x,d of 3.4e38 → ARM `0x7fffffffffffffff` (REF); DBT
    `0x8000000000000000`.
  - FCVTZU x,d of 1.8e19 (≥2⁶³) → ARM `0xffffffffffffffff` (REF); DBT `0`.
  - (−inf FCVTZS and FCVTZU-of-negative PASS — x86 indefinite coincides with the
    ARM min there. Only the **positive-overflow / +inf / NaN** direction is wrong.)
- **Root cause:** `FpCvtToIntScalar` in `lower_int.rs:3184` uses bare
  `cvttss2si`/`cvttsd2si` with **no post-convert saturation clamp**.
- **Verdict:** **CONFIRMED-DBT-BUG.**

### C4 — vector FMLA/FMLS are unfused (two roundings) — 1-ULP wrong per lane
- **Insn:** `FMLA/FMLS Vd.4S/.2S/.2D, Vn, Vm`, e.g. `0x4e25ce21`
  (FMLA v1.4s,v17.4s,v5.4s). Three-same FP, opcode 0b11001, U=0.
- **Breadth:** 28 distinct framework words.
- **Divergence:** lane-2 DBT `0x03672724`, REF `0x03672725`. Hand-computed:
  **fused** `n.mul_add(m,d)` = `0x3672725` (= REF); **unfused** `(n*m)+d` with two
  roundings = `0x3672724` (= DBT).
- **Root cause:** `lower_vecfp` in `lower_simd_ctx.rs:1260` lowers FMLA as
  `mulps` then `addps`/`subps` (explicitly unfused — see the comment at 1212). The
  comment's claim that "ARM permits an unfused fallback" is **incorrect for
  AArch64 Advanced-SIMD FMLA**, which is architecturally always fused (single
  rounding). The scalar 3-source path already uses FMA3 correctly (`lower_simd_ctx.rs:986`);
  the vector path should too (VFMADD/VFMSUB packed).
- **Verdict:** **CONFIRMED-DBT-BUG** (small magnitude, but a true silent miscompile;
  the reference is correct via `mul_add`).

---

## 5. Fail-loud UD2 / decoder gaps (boot would SIGILL/trap here)

Each is a coverage gap, **not** a silent miscompile — the DBT fails loud. All
confirmed by isolated probe. Ranked by distinct framework words.

| # | family | distinct words | exact scope (verified) | site |
|---|---|---|---|---|
| G1 | **UZP1/UZP2/TRN1/TRN2 narrow size** | 170 | `.16B`(sz0), `.8H`(sz1), and `.2S`(sz2,Q=0) → UD2. `.4S`(sz2,Q=1) and `.2D`(sz3) already lowered. | perm lowering |
| G2 | **SSHL/USHL (vector variable shift)** | 149 | all sizes tested UD2 (`.2D/.4S/.8H/…`) | three-same op 0x08 |
| G3 | **FMAXNM/FMINNM (scalar)** | 140 | `FMAXNM/FMINNM Sd,Sn,Sm` (FP 2-source opc 6/7) → UD2. (Vector FMAXNM/FMINNM *is* lowered — see `lower_vecfp` MaxNm/MinNm.) | scalar FP2src |
| G4 | **vector FRINTN/FRINTM/FRINTP/FRINTZ** | 125 | `.2S/.4S/.2D` 2-reg-misc → decoder `Reserved` (fail-loud). Scalar FRINT* is fine. | decoder dp_simd_fp |
| G5 | **logical ORN / BSL / BIT / BIF** | 40 | three-same opcode 0x3, the ORN(U0,sz11) and BSL/BIT/BIF(U1) sizes | three-same logical |
| G6 | **SHRN/RSHRN/SQSHRN/UQSHRN/SQSHRUN + rounding variants** | 33 | narrowing shift-imm opcodes 0x10–0x13, U=1/rounding subset. (plain SHRN `.8B` PASSES.) | shift-imm |
| G7 | **SHADD/UHADD** | 31 | three-same opcode 0x00, all sizes | three-same |
| G8 | **scalar FMADD/FMSUB/FNMADD/FNMSUB** | 15 | FP 3-source group `0x1F……` → UD2 (the pre-declared known gap) | FP3src |
| G9 | **SRI** | 8 | shift-imm U=1 opcode 0x08 | shift-imm |
| G10 | **SHSUB/UHSUB** | 7 | three-same opcode 0x04 | three-same |
| G11 | **SLI** | 7 | shift-imm U=1 opcode 0x0a | shift-imm |
| G12 | **ADDP (narrow size)** | 3 | `.4H`(sz1), `.2S`(sz2,Q0). `.4S` already lowered. | three-same op 0x17 |
| G13 | **UABD/SABA/UABA `.4S`/`.2D`** | 1 (`0x6ea07420`) | the pre-declared known gap (`.8B/.4H` are lowered) | three-same op 0x0e |

**Total distinct DBTERR words: 729** (all classified). Any block reaching one of
these on a real boot would raise `STATUS_ILLEGAL_INSTRUCTION` / a decode trap.

---

## 6. SUSPECTED-REFERENCE bugs (route to the reference owner — NOT DBT fixes)

The reference was just extended; these two families are the reference being
wrong while the DBT is (more) correct. **Do not "fix" the DBT for these.**

### R1 — SSHLL/USHLL (SXTL/UXTL) widen: reference zeroes the upper 64 bits
- **Insn:** `SSHLL/USHLL Vd.8H,Vn.8B,#s` etc. (shift-imm opcode 0x14), e.g.
  `0x0f08a421` = SSHLL v1.8h,v1.8b,#0.
- **Breadth:** 264 distinct framework words; ~23 hot-path blocks — the **largest
  single FAIL family**.
- **Divergence:** SSHLL v1.8h,v1.8b,#0 with low-64 of v1 = `0x0303030303030301`.
  Correct = sign-extend 8 bytes → 8 halfwords = **128 bits**
  `0x00030003000300030003000300030001` (= **DBT**). REF gives only the low 64
  (`0x…0003000300030001`). Verified on 2 seeds (incl. the 0x81 sign-extend case →
  DBT `0xff81…` correct, REF truncates).
- **Root cause:** `reference.rs:1043` computes `out_lanes = 64 / dst_esz` (= 4 for
  8H) instead of filling all 128 bits — should be `64 / src_esz` (= 8), i.e.
  `128 / dst_esz`. Applies to both the Q=0 (SSHLL) and Q=1 (SSHLL2) forms.
- **Verdict:** **SUSPECTED-REFERENCE-BUG.** DBT is correct.

### R2 — FMAX/FMIN (register, vector & scalar): reference returns the *number* on a NaN
- **Insn:** `FMAX/FMIN Vd,Vn,Vm` (three-same FP opcode 0b11110, U=0) and the
  scalar 2-source FMAX/FMIN, e.g. `0x4e24f421` = FMAX v1.4s,v1.4s,v4.4s.
- **Breadth:** 49 distinct framework words; a couple hot-path blocks.
- **Divergence:** FMAX lane with (normal `0xa5a5a5a5`, NaN `0x7fffffff`): REF
  returns the **number** `0xa5a5a5a5`; DBT returns a **NaN**.
- **Root cause:** `reference.rs:1802/1825/1947` implement FMAX/FMIN as Rust
  `f32::max`/`min`, which follow **maxNum/minNum** (ignore-NaN) semantics — that
  is **FMAXNM/FMINNM**, not FMAX/FMIN. ARM FMAX/FMIN **propagate** NaN.
- **Verdict:** **SUSPECTED-REFERENCE-BUG** on the categorical "is the result a
  NaN?" question — the reference is wrong, so it can't adjudicate FMAX-NaN.
  **Caveat for the reference owner:** the DBT's own FMAX/FMIN uses x86
  `maxps/minps`, which returns the *second source* on a NaN lane and does **not**
  quiet the NaN to the ARM default (`0x7fc00000`); this is an *acknowledged*
  DBT caveat (`lower_simd_ctx.rs:1227`). So after the reference is corrected to
  propagate NaN, a residual DBT NaN-bit-pattern divergence may surface for the
  all-NaN-input case and would then be a separate (low-severity) DBT item. For
  all finite inputs the DBT FMAX/FMIN is correct.

---

## 7. Definitive defect list (ranked)

### CONFIRMED silent miscompiles — fix these (Phase-2)
| rank | defect | distinct words | hot blocks | site |
|---|---|---|---|---|
| 1 | **FCVT Sd,Dn stale [63:32]** | 139 | ~55 | `lower_simd_ctx.rs` lower_fpcvt2 |
| 2 | **SCVTF/UCVTF scalar sign/W-form** | 213 | ~74 | `lift/mod.rs:2024` + `lower_int.rs:3139` |
| 3 | **FCVTZ*/N/P/M/A scalar no-saturate** | 66 | ~33 | `lower_int.rs:3184` |
| 4 | **vector FMLA/FMLS unfused (1-ULP)** | 28 | — | `lower_simd_ctx.rs:1260` |

### Fail-loud UD2 / decoder gaps — implement these (Phase-2)
G1 UZP/TRN narrow (170) · G2 SSHL/USHL (149) · G3 scalar FMAXNM/FMINNM (140) ·
G4 vector FRINT (125) · G5 logical ORN/BSL/BIT/BIF (40) · G6 SHRN/SQSHRN
variants (33) · G7 SHADD/UHADD (31) · G8 scalar FMADD/FMSUB/FNMADD/FNMSUB (15) ·
G9 SRI (8) · G10 SHSUB/UHSUB (7) · G11 SLI (7) · G12 ADDP narrow (3) ·
G13 UABD/SABA/UABA .4S/.2D (1).

### Suspected reference bugs — route to reference owner (do NOT touch DBT)
R1 SSHLL/USHLL widen zeroes upper 64 (264 words, `reference.rs:1043`) ·
R2 FMAX/FMIN return number on NaN (49 words, `reference.rs:1802/1825/1947`).

---

## 8. Bottom line

The framework SIMD/FP path is **mostly** DBT-correct (74,564 / ~79,000
non-SKIP blocks PASS), but the sweep is **not clean**: it pins **4 confirmed
silent miscompiles** and **13 fail-loud coverage gaps** that the
zygote→SurfaceFlinger path will hit.

The two highest-frequency confirmed miscompiles — **FCVT Sd,Dn stale-upper** and
**scalar SCVTF/UCVTF sign** — are the priority: both are dense in libhwui /
libsurfaceflinger / libui (the render + compositor float math), and both are
value-wrong (not fail-loud), so they would corrupt pixels/geometry silently
rather than crash. The FCVTZ*-no-saturate bug is the same class. Fix those three
plus the FMLA-fusion item, then implement the UD2 gaps (UZP/TRN, SSHL/USHL,
scalar FMAXNM/FMINNM, and vector FRINT are the four biggest), and re-run this
sweep to confirm it goes green before the next boot to SurfaceFlinger.

Two apparent "big FAIL families" (SSHLL/USHLL, FMAX/FMIN-NaN) are **reference**
bugs, not DBT bugs — the reference must be corrected before those blocks can be
trusted, but no DBT fix is warranted for them.

---

### Reproduce
```powershell
$vs = "C:\Program Files\Microsoft Visual Studio\18\Community"
Import-Module (Join-Path $vs "Common7\Tools\Microsoft.VisualStudio.DevShell.dll")
Enter-VsDevShell -VsInstallPath $vs -DevCmdArguments "-arch=x64 -host_arch=x64" -SkipAutomaticLocation | Out-Null
cd D:\AETHER
cargo build --release -p dbt-oracle
D:\AETHER\target\release\dbt-oracle.exe --self-test              # 77 PASS / 0 FAIL
D:\AETHER\target\release\dbt-oracle.exe tools\dbt-oracle\corpus\bb_libhwui.txt
D:\AETHER\target\release\dbt-oracle.exe tools\dbt-oracle\corpus\simd_from_framework.txt
```
Exit code is non-zero when any block FAILs or DBTERRs.
