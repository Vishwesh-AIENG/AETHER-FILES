# DBT Differential-Oracle — Framework SIMD/FP Corpus (zygote → SurfaceFlinger)

**Date:** 2026-07-01
**Tool:** `tools/corpus-extract/extract.py` (Extractor B + new `simd` mode) →
`tools/dbt-oracle/corpus/`.
**Goal:** extend the oracle corpus from init-phase code (sweep #1, DBT CLEAN) to
the **untested zygote → SurfaceFlinger** path — the ART runtime, Skia, libhwui and
SurfaceFlinger/RenderEngine rendering libraries — so the next host-side oracle
sweep exercises the DBT's **NEON / scalar-FP lowering** on the exact instructions
that path will run. **No QEMU boot.**

> These libraries live inside APEX payloads (`libart.so` etc. in
> `com.android.art.apex`) or are statically linked (Skia into `libhwui.so`,
> SurfaceFlinger + RenderEngine into the `surfaceflinger` binary), so sweep #1
> never saw them. This corpus closes that gap.

---

## 1. Libraries extracted

WSL, read-only. `qemu/images/system.raw` loop-mounted `-o ro`; the ART APEX
payload unzipped (`unzip -p … apex_payload.img`) and loop-mounted `-o ro,loop`
(dm-verity hashtree ignored on a plain loop mount). Disassembled with the cross
`aarch64-buildroot-linux-gnu-objdump -d -j .text`. Mounts unmounted when done.

| library | source | role | `.text` size | distinct SIMD/FP words | SIMD blocks (cap 2000) |
|---|---|---|---|---:|---:|
| **libhwui.so** (⊃ **Skia**) | `system/lib64` | UI render, Skia canvas/raster | ~6.0 MB | 26 120 | **2 000** (of 9 380 avail.) |
| **surfaceflinger** (⊃ **libsurfaceflinger** + **RenderEngine**) | `system/bin` | compositor | ~5.4 MB | 2 872 | **2 000** (of 5 797 avail.) |
| **libart.so** | `com.android.art.apex` | ART runtime (JIT/interp/GC) | ~7.8 MB | 585 | 450 |
| libgui.so | `system/lib64` | BufferQueue / Surface | ~0.8 MB | 95 | 159 |
| libui.so | `system/lib64` | GraphicBuffer / Fence | ~0.3 MB | 156 | 80 |
| libEGL.so | `system/lib64` | EGL loader | ~0.2 MB | (dedup 0*) | 16 |
| libvulkan.so | `system/lib64` | Vulkan loader | ~0.2 MB | (dedup 0*) | 14 |
| libartbase.so | `com.android.art.apex` | ART base utils | ~0.3 MB | 2 | 7 |
| libdexfile.so | `com.android.art.apex` | DEX parser | ~0.3 MB | 2 | 1 |
| libopenjdkjvm.so | `com.android.art.apex` | JVMTI shim | ~20 KB | 0 | 1 |

`*` The combined `simd` extractor dedups **globally** in the order libs are fed
(libhwui first), so libEGL/libvulkan/libGLESv2 report 0 *first-seen* words — every
SIMD/FP word they use was already contributed by libhwui. Their per-lib block
files still hold the concrete blocks.

### Couldn't reach / not present as separate objects
- **`libskia.so`, `libsurfaceflinger.so`, `librenderengine.so`** — do **not**
  exist as standalone shared objects in this image. Skia is statically linked
  into `libhwui.so` (confirmed: `SkImageInfo…` symbols in libhwui `.text`);
  SurfaceFlinger and RenderEngine are statically linked into the `surfaceflinger`
  binary (no `NEEDED librenderengine`). Their code **is** in the corpus, via
  `bb_libhwui.txt` and `bb_libsurfaceflinger.txt` respectively.
- **`libart-compiler.so`** — not shipped separately in a release ART APEX (the
  optimizing/JIT compiler is inside `libart.so` in modern ART). Its code is in
  `bb_libart.txt`.
- **`libGLESv2.so`** — reachable and disassembled, but its `.text` is a thin
  dispatch stub: **zero** register-only SIMD/FP blocks. The empty corpus file was
  dropped (it would add nothing to the sweep).

---

## 2. Corpus files produced

Per-library SIMD/FP basic-block corpora (Extractor B `--simd-only`: straight-line,
register-only, **each block carries ≥1 Advanced-SIMD / scalar-FP instruction**,
deduped by word tuple, 3 deterministic seed contexts each):

| file | blocks | insn-words |
|---|---:|---:|
| `corpus/bb_libhwui.txt` | 6 000 | 32 808 |
| `corpus/bb_libsurfaceflinger.txt` | 6 000 | 33 786 |
| `corpus/bb_libart.txt` | 1 350 | 8 118 |
| `corpus/bb_libgui.txt` | 477 | 2 757 |
| `corpus/bb_libui.txt` | 240 | 1 338 |
| `corpus/bb_libEGL.txt` | 48 | 267 |
| `corpus/bb_libvulkan.txt` | 42 | 267 |
| `corpus/bb_libartbase.txt` | 21 | 135 |
| `corpus/bb_libdexfile.txt` | 3 | 18 |
| `corpus/bb_libopenjdkjvm.txt` | 3 | 9 |

Combined distinct-SIMD/FP-instruction corpus (Extractor A style — each distinct
SIMD/FP instruction word across **all** libs above, plus 8 synthetic seeds, as a
1-insn block under 3 seed contexts):

| file | distinct words | synthetic | blocks |
|---|---:|---:|---:|
| `corpus/simd_from_framework.txt` | **29 840** | 8 | 89 520 |

**Caps.** libhwui and surfaceflinger each had far more than 2 000 unique SIMD
blocks (9 380 and 5 797 respectively); both are capped at `--want 2000` unique
blocks (× 3 contexts = 6 000) to keep the sweep tractable. Every other library is
below the cap (nothing dropped). `simd_from_framework.txt` is *not* capped — it is
a distinct-word enumeration, so 29 840 distinct words × 3 contexts.

All 11 files validated against the `corpus.rs` grammar (`block/pc/x<N>/v<N>/nzcv/
insn/end`); all insn words ≤ 0xFFFFFFFF, all V-seeds < 2¹²⁸.

---

## 3. Totals added

- **Blocks added:** 14 184 SIMD/FP basic blocks (per-lib `bb_*`) + 89 520
  distinct-word blocks (`simd_from_framework.txt`) = **103 704 oracle blocks**.
- **Distinct SIMD/FP instruction words added:** **29 840** (of which 29 832 from
  real framework/runtime code, 8 synthetic seeds).
- These are additive to sweep #1's init-phase corpus; the `bb_lib{binder,
  android_runtime}.txt` and `app_process64` files are unchanged.

---

## 4. Histogram — which NEON/FP families zygote → SurfaceFlinger exercises

Distinct SIMD/FP instruction words grouped by family (from
`simd_from_framework.txt.simdhist.tsv`; 29 840 distinct words total). **This is
the high-value output: it says exactly which lowering families the rendering +
runtime path hits, so reference/lowering coverage can be prioritized against real
usage.**

| family | distinct words | share |
|---|---:|---:|
| scalar-FP arithmetic (FMUL/FADD/FSUB/FDIV/FNMUL/FMAXNM…) | 5 624 | 18.8% |
| **vector-FP arithmetic (FMUL/FADD/FMLA/FMLS…)** | 5 181 | 17.4% |
| **vector copy (DUP / INS / UMOV / SMOV)** | 2 732 | 9.2% |
| vector logical (AND/ORR/EOR/BSL/BIT/BIF) | 1 946 | 6.5% |
| scalar-FP ↔ int convert (SCVTF/FCVTZS/FMOV Xd,Dn) | 1 477 | 4.9% |
| **vector shift (by-imm + by-reg + widen/narrow SXTL/SHRN)** | 1 282 | 4.3% |
| scalar-FP select (FCSEL) | 1 231 | 4.1% |
| **vector permute/table (EXT / ZIP / UZP / TRN / TBL)** | 1 102 | 3.7% |
| vector int add/sub (incl widening/narrowing) | 1 073 | 3.6% |
| vector-FP compare/pairwise (FCMEQ/FCMGE/FABD/FADDP) | 969 | 3.2% |
| vector modified-immediate (MOVI / MVNI) | 910 | 3.0% |
| scalar-FP unary/round/cvt (FABS/FSQRT/FRINT/FCVT) | 878 | 2.9% |
| scalar-FP compare (FCMP/FCCMP) | 860 | 2.9% |
| vector-FP convert/round/recip (FCVTN/FCVTL/SCVTF/FRINT) | 790 | 2.6% |
| scalar-FP move/imm (FMOV/FMOV #imm) | 766 | 2.6% |
| scalar-SIMD single-lane ops | 630 | 2.1% |
| vector int compare (CMGT/CMHI/CMEQ/CMLT-zero) | 581 | 1.9% |
| vector int multiply/mac (MUL/MLA/SMULL/UMLAL) | 555 | 1.9% |
| vector saturating (SQADD/SQDMULH/SQXTN/SQXTUN) | 369 | 1.2% |
| vector bit/byte misc (REV/CNT/RBIT/CLZ/ABS/NEG) | 290 | 1.0% |
| vector int min/max (SMIN/UMAX + pairwise + across) | 290 | 1.0% |
| vector across-lane reduce (ADDV/UMINV/SMAXV…) | 22 | 0.1% |
| other / scalar-FP other / unclassified | 282 | 0.9% |

Top-20 raw families (finer granularity, `simd_from_framework.txt.simdhist.tsv`):

```
SIMD_FABD/FADDP            2138    SIMD_UMOV                  641
FP_FMUL                    2041    SIMD_FCMEQ/FCMGE/FCMGT     615
SIMD_AND/BIC/ORR/EOR/ORN   1946    FP_FDIV                    583
FP_int_cvt                 1477    FCMP                       564
SIMD_FMULX/FMUL            1412    SIMD_scalar                562
FP_FSUB                    1411    SIMD_MOVI/ORR_imm          480
FP_FADD                    1394    SIMD_DUP_gen               450
FCSEL                      1231    FP_FMOV                    432
SIMD_INS_elt                945    SIMD_EXT                   420
SIMD_FMUL_elt/FMULX_elt     838    SIMD_ADD/SUB              (…)
```

### What this tells the DBT team
1. **The rendering path is FP-dominated.** Scalar-FP + vector-FP arithmetic +
   FP convert/compare/select together are **~55%** of distinct SIMD/FP words.
   `FMUL/FADD/FSUB/FDIV`, `FMLA/FMLS`, `FCSEL`, `FCMP/FCCMP`, and
   `SCVTF/FCVTZS/FCVTN/FCVTL` are the hottest lowering families — these must be
   bit-exact, including rounding-mode and NaN/±0 handling.
2. **The permute/table + copy families are heavy** (EXT/ZIP/UZP/TRN/TBL + DUP/INS/
   UMOV = ~13%). This directly validates the Tier-1 gaps already closed in the
   lifter history: **TBL/TBX multi-register** (memory:
   `phase-g-tbl-multireg-t12187`) and **SimdScalarDup wipe-before-read** (memory:
   the keystore2 SIGSEGV root cause). Skia's raster/blend and RenderEngine's
   color-matrix code lean hard on ZIP/UZP/TBL/DUP — the fixes were on the right
   families.
3. **Widening/narrowing + shift-by-immediate is real** (SXTL/UXTL/SHLL/XTN/SHRN +
   SSHR/USHR/SHL/SLI/SSRA ≈ 4.3%). Skia's 8-bit↔16-bit pixel pipelines. Any
   scale/sign-extend bug here silently corrupts pixels — high value for the sweep.
4. **Saturating ops appear but are rarer** (~1.2%): SQADD/SQDMULH/SQXTUN — audio
   and fixed-point color clamp. Lower priority than FP but not zero.

Only **40 distinct words (0.13%)** could not be given a specific family label by
the reporting classifier (they fall to `simd_fp?`); spot-checked, these are all
niche scalar FP↔int-convert corner encodings — no whole family is missing.

---

## 5. Extractor changes (this task)

- `tools/corpus-extract/arm64_decode.py`: added `is_simd_fp(w)` (top-group
  `simd_fp` detector) and substantially expanded `name_simd_fp()` to name the
  Advanced-SIMD sub-encodings — three-same, three-different, two-reg-misc,
  across-lanes, copy, EXT/ZIP/UZP/TRN permute, MOVI/MVNI modified-immediate,
  shift-by-immediate, by-element, and the scalar-FP + FP↔int-convert groups
  (incl. the `sf=1` 64-bit-GPR forms). Verified against objdump's own mnemonics:
  ~99.9% of distinct framework SIMD/FP words now get a specific family name
  (was ~67%; the old catch-all buckets `SIMD_advsimd`/`simd_fp?` held ~10k words).
  The classifier stays DBT-independent and is used only for reporting.
- `tools/corpus-extract/extract.py`:
  - `blocks --simd-only` — keep only blocks carrying ≥1 SIMD/FP instruction
    (plus a `<out>.simdhist.tsv` sidecar).
  - new `simd --in <disasm…> --out …` sub-command — the combined distinct-SIMD/FP
    corpus builder (`simd_from_framework.txt`), with 8 synthetic seeds and
    `.simdhist.tsv` / `.perlib.tsv` sidecars.

Regenerate (WSL for mount+objdump, Windows for the Python):
```
# WSL: mount ro, unzip ART payload, objdump -d -j .text each lib -> disasm/*.txt
# Windows:
python extract.py blocks --in disasm/libhwui.txt \
  --out ../dbt-oracle/corpus/bb_libhwui.txt --want 2000 --simd-only
python extract.py simd --in disasm/libhwui.txt disasm/libart.txt … \
  --out ../dbt-oracle/corpus/simd_from_framework.txt
```

`cargo test -p aether-translator --lib` → **112 passed, 0 failed** (only corpus
text + the reporting-side Python changed; no Rust touched).

---

## 6. Status / next step

The corpus is produced and validated, but **the actual oracle sweep over these
files is blocked**: `tools/dbt-oracle/src/reference.rs` is mid-edit by the
reference-extension agent (extending the reference interpreter's SIMD/FP
coverage). Once that lands, run the sweep over
`corpus/bb_lib*.txt` + `corpus/simd_from_framework.txt` and record results as
oracle-sweep #2. The histogram above should be the priority order for confirming
reference coverage: FP arithmetic → FP convert/compare/select → permute/copy/table
→ widen/narrow shifts.
