# corpus-extract — corpus extractor for the AETHER DBT differential oracle

Feeds REAL Android ARM64 code to `tools/dbt-oracle` so it can surface silent
DBT miscompiles **without booting QEMU**. Scriptable + deterministic (fixed
seeds → corpora reproduce byte-for-byte).

## Files
- `extract.py`      — the extractor. Two sub-commands: `trace` (Extractor A) and
  `blocks` (Extractor B).
- `arm64_decode.py` — minimal, DBT-independent ARM64 top-level classifier (used to
  detect load/store words and to name instruction families for the report).
- `trace_user_raw.txt` — userspace `pc insn` pairs extracted from the committed
  boot trace `qemu/com1.log` (regeneration input for Extractor A).
- `disasm/{skip,fail,pass}_dis.txt` — objdump decode of the sweep-#1 SKIP/FAIL/
  PASS instruction sets (report evidence).

## Extractor A — distinct-instruction corpus (from the boot trace)
```
python extract.py trace --in trace_user_raw.txt \
                        --out ../dbt-oracle/corpus/trace_insns.txt
```
Dedups the distinct userspace instruction words and emits each as a 1-insn block
under **3 deterministic seed contexts** (varied GPR/Vreg/NZCV bit patterns:
dirty-upper-32, negatives, small ints, alternating bits, signed/unsigned-divergent
boundaries). Load/store words are excluded (they need valid pinned pointers — see
`../dbt-oracle/corpus/memory.txt` and Extractor B).

Regenerate `trace_user_raw.txt` from a fresh boot trace:
```
grep -aoE 'pc=0x[0-9a-f]+ insn=0x[0-9a-f]+' qemu/com1.log | grep -v 'pc=0xffff' \
  | sed -E 's/pc=0x0*([0-9a-f]+) insn=0x0*([0-9a-f]+)/\1 \2/' > trace_user_raw.txt
```

## Extractor B — straight-line basic blocks (from framework binaries)
Disassemble a binary from `system.raw` (WSL, loop-mounted read-only) with the
cross objdump, then:
```
# in WSL:
sudo mount -o ro,loop qemu/images/system.raw /mnt/sysraw
OBJ=/root/aarch64--glibc--stable-2024.02-1/bin/aarch64-buildroot-linux-gnu-objdump
$OBJ -d /mnt/sysraw/system/lib64/libbinder.so > disasm/libbinder.txt
# then (Windows):
python extract.py blocks --in disasm/libbinder.txt \
                         --out ../dbt-oracle/corpus/bb_libbinder.txt --want 300
```
Splits `.text` at branches into straight-line register-only blocks
(loads/stores/branches/PC-rel excluded), dedups by word tuple, 3 seed contexts
each. Catches spill / flag / operand-interaction bugs.

Add `--simd-only` to keep **only** blocks that carry ≥1 Advanced-SIMD / scalar-FP
instruction — used for the zygote→SurfaceFlinger framework sweep (libhwui/Skia,
surfaceflinger/RenderEngine, libart) so the DBT's NEON/FP lowering is exercised on
real rendering/runtime code. Writes a `<out>.simdhist.tsv` SIMD-family histogram
sidecar. Cap the block count with `--want N` (libhwui/surfaceflinger have >2000
unique SIMD blocks each).
```
python extract.py blocks --in disasm/libhwui.txt \
  --out ../dbt-oracle/corpus/bb_libhwui.txt --want 2000 --simd-only
```

## Extractor `simd` — combined distinct SIMD/FP corpus (many libs)
Collects every distinct Advanced-SIMD / scalar-FP instruction word across several
objdump disasms (+ synthetic seeds), each emitted as a 1-insn block under 3 seed
contexts (Extractor A style). Lets the next sweep enumerate which NEON/FP families
the framework uses. Sidecars: `.simdhist.tsv` (family histogram), `.perlib.tsv`.
```
python extract.py simd \
  --in disasm/libhwui.txt disasm/libart.txt disasm/surfaceflinger.txt … \
  --out ../dbt-oracle/corpus/simd_from_framework.txt
```
Getting the framework libs (WSL, read-only): loop-mount `system.raw`; the ART
libs are inside `system/apex/com.android.art.apex` — `unzip -p … apex_payload.img`
then loop-mount `-o ro` (dm-verity ignored). Skia is static in `libhwui.so`;
SurfaceFlinger+RenderEngine are static in the `surfaceflinger` binary. Report +
histogram: `docs/phase-g/corpus-framework.md`.

## Run the sweep
Needs a VS DevShell for MSVC linking (see `../dbt-oracle/README.md`):
```
cargo run -q -p dbt-oracle -- ../dbt-oracle/corpus/trace_insns.txt
```

Sweep #1 report: `docs/phase-g/oracle-sweep-1.md`.
