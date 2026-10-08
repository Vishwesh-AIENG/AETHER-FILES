# dbt-oracle — host-side differential oracle for the AETHER DBT

Catches **silent miscompiles** in the ARM64→x86_64 DBT (an implemented op that
computes the *wrong value* — e.g. the WriteGpr truncation and CMHI
signed-vs-unsigned bugs) **without booting QEMU**.

For each `(ARM64 basic-block bytes, seed register/memory state)`:

1. **DBT side** — translate the block through the REAL DBT
   (`aether_translator`: decode → lift → regalloc → lower → RET) and execute the
   emitted x86_64 on this host (VirtualAlloc RWX + `call` with R15 = flat ctx).
2. **Reference side** — run the SAME block + seed through an independent,
   hand-written ARM64 interpreter (`src/reference.rs`).
3. **Diff** — compare GPRs + V-registers + NZCV + scratch memory. Any mismatch
   is a pinned miscompile, reported as `regname DBT=… REF=…`.

## Reference engine: why hand-written (not unicorn / qemu)

- **unicorn-engine** does NOT build on this Windows/MSVC host: `unicorn-engine-sys`
  runs `bindgen` unconditionally and panics `Unable to find libclang`
  (no LLVM/libclang installed; only MSVC `cl` + cmake are present). It is also
  **GPL-2.0**, which we don't want linked into an AETHER workspace tool.
- **qemu-aarch64** user-mode would need WSL + a cross toolchain + a per-block
  static ELF harness + ptrace/gdbstub readback — a slow cross-process design,
  ill-suited to scanning a large corpus, and qemu-user isn't installed in WSL.
- No mature permissively-licensed pure-Rust ARM64 *execution* emulator exists.

So the reference is a small, **spec-literal** interpreter written from the ARM
ARM, INDEPENDENT of the DBT's decoder/lifter. That independence is the point:
when it and the DBT disagree, one is wrong — and `--self-test` proves it catches
a real historical defect (the CMHI signed-vs-unsigned bug). Zero external deps →
builds instantly, fast + scriptable over a large corpus.

**Coverage:** integer data-processing (imm + shifted/extended register),
logical, moves, shifts, bitfield, multiply/mul-add, cond-select, compares
(NZCV), div, integer + SIMD unsigned-offset loads/stores; scalar FP
FADD/FSUB/FMUL/FDIV; NEON vector ADD/SUB, CMHI/CMGT/CMGE/CMHS/CMEQ, bitwise,
DUP-general. Anything else → `Unsupported` → block is **SKIP**ped (never a false
divergence).

## Memory

Loads/stores use the DBT's **flat (MMU-off) path**: with `SLOT_SCTLR == 0`
(default) `aether_mmu_xlate` returns the guest VA unchanged as the host pointer,
provided the VA is inside the pinned window. The harness allocates a scratch
buffer, pins it via `aether_mmu_set_window`, and `rebase`s the seed's address
registers to point into it — so the DBT soft-MMU and the reference `RefMem`
address the same bytes. Diff includes the mutated scratch bytes.

## Run it

```powershell
# MSVC env once per shell (VS 18 Community here):
$vs = "C:\Program Files\Microsoft Visual Studio\18\Community"
Import-Module (Join-Path $vs "Common7\Tools\Microsoft.VisualStudio.DevShell.dll")
Enter-VsDevShell -VsInstallPath $vs -DevCmdArguments "-arch=x64 -host_arch=x64" -SkipAutomaticLocation | Out-Null

cd D:\AETHER

# built-in proof corpus (11 blocks) + the CMHI catch demonstration:
cargo run -q -p dbt-oracle -- --self-test

# a corpus file (format below):
cargo run -q -p dbt-oracle -- tools\dbt-oracle\corpus\memory.txt
```

Exit code is non-zero if any block FAILs or DBTERRs (CI-friendly).
Set `ORACLE_DEBUG=1` to trace load/store address resolution.

## Corpus format (`src/corpus.rs`)

Line-based text (no serde). One block per `block … end`:

```text
block str_then_ldr
  pc 0x1000
  mem_size 64            # enables a scratch RAM region of N bytes
  rebase 2               # x2's seed value is a scratch OFFSET -> rebased to host base
  x2 0x10                # seed GPR (x0..x30)
  x0 0xdeadbeefcafef00d
  nzcv 0x60000000        # seed NZCV [31:28]
  v1 0x8000...0000       # seed V reg as 128-bit hex
  mem 0 deadbeef         # seed scratch bytes at an offset (hex)
  insn 0xF9000040 0xF9400041   # ARM64 words (little-endian u32), repeatable
end
```

The corpus-extractor phase emits this format directly from real Android code
blocks; `pc`/`insn`/register seeds are all the extractor needs to supply.
