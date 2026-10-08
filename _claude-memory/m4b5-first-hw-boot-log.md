---
name: m4b5-first-hw-boot-log
description: "First real-hardware boot of the staged x86 DBT (2026-06-04): what the boot photos showed, the on-glass summary-box fix, and the decision rule to read the NEXT boot — start here to resume the hardware bring-up."
metadata: 
  node_type: memory
  type: project
  originSessionId: d96e1e3d-2e7a-43cf-8af1-9151f976b2b7
---

**First hardware boot of the staged x86 DBT stick (2026-06-04, user booted USB on the real AMD box; 3 WhatsApp photos at D:\doc\WhatsApp Image 2026-06-04 at 7.22.1{0,1,2} PM.jpeg).**

## What the photos showed (partly legible — screen was a flood of dense hex)
- `[x86] ExitBootServices: OK`, `dispatch armed (no fex_linked)`, `(NPT active)`, region `size=0x40000000` → boot reached live dispatch on real silicon.
- `[jit] ... pc(B.EQ)=0x000000000000 3?24` — this is the **M4a proof** line (runs BEFORE kernel dispatch); it EXPECTS `0x3024` (B.EQ at 0x301C +8). Blurry digit could read `3024` (pass) or `3824` (would be a branch-target bug). Host B.cond tests pass → probably a misread, NOT confirmed.
- `[dbt] ... kind=0x.. (1=decode 2=lift 3=short 4=empty)` + `host-mode dispatch loop exited. Halting.` → the live dispatch loop ended on a **TranslateFail**.

## Is there a bug? — UNRESOLVED from these photos (honest state)
- Test suite detects NO bug (1301/0 lib + 39 translator exec-proofs green). Any defect is in the hardware-only path.
- The legible TranslateFail = **expected** behavior (translator hit an ARM64 opcode it doesn't implement yet → halts loudly by design = the M4b-6 coverage gap), NOT a defect.
- BUT the photos were too garbled to verify the two things that WOULD be bugs:
  1. M4a `pc(B.EQ)` = `0x3024` (correct) vs anything else (branch bug).
  2. The dispatch TranslateFail's **`pc`**. Real kernel entry = `dbt_regs.pc` = `layout.kernel_pa` near **4 GiB (high)** (boot_x86.rs ~1349 arm_global; android_handoff.rs DbtInitialRegs::for_kernel_entry). **Decision rule:** if `fail pc` ≈ kernel_pa (HIGH) → no bug, just unsupported opcode; if `fail pc` is LOW/garbage → REAL bug (loop translating wrong memory = bad handoff entry or mis-pinned dispatch window).

## Fix applied this session (staged, ready to re-boot)
boot_x86.rs `run_android_dispatch_loop`: per-block trace 64→16; every break path records `exit_code`+`pc`+payload; new `paint_dispatch_summary()` CLEARS the framebuffer after the loop and paints ONE concise box (always readable regardless of scroll). Full inline trace still on COM1. exit_codes: 0=iter-cap 1=TranslateFail 2=UD2-unsafe 3=fetch-abort-storm 4=no-progress 5=PSCI 6=window-OOR 7=no-handler 8=hostva-bug. Build clean **x86 efi 140288 B**, lib **1301/0**, staged to BOTH `E:\EFI\AETHER\hypervisor.efi` + `E:\EFI\BOOT\BOOTX64.EFI` (sha `DCE3B1FB…`), volume AETHER-ESP flushed.

## ✅ RESOLVED 2026-06-04 — clean summary box read; root cause = COMPRESSED KERNEL, not an opcode gap
Second boot photo (D:\doc\WhatsApp Image 2026-06-04 at 8.54.16 PM.jpeg) was fully legible:
- `blocks executed (iter) = 0x1` — failed on the VERY FIRST block at the kernel entry.
- `fail pc = last pc = 0x00000000ac401000` — HIGH (~2.69 GiB, a UEFI AllocatePages addr = layout.kernel_pa). Decision rule says HIGH → no handoff bug. CONFIRMED: handoff/window pin is correct.
- `word = 0x00088b1f`, `kind = 0x2` (lift). **0x00088b1f little-endian = bytes `1f 8b 08 00` = the GZIP MAGIC HEADER** (1f 8b = gzip, 08 = deflate CM, 00 = FLG). NOT an ARM64 instruction.
- **ROOT CAUSE: the boot.img kernel payload is gzip-compressed (Image.gz) and AETHER copies it raw.** `boot_x86_avb.rs:221-226` does `copy_nonoverlapping(kernel_src → kernel_pa)` with NO decompression; entry pc = kernel_pa = the gzip header → translator lifts the gzip blob → fail at insn #1. (android_handoff.rs likewise just copies.)
- **So this is NOT the M4b-6 opcode grind and NOT a handoff bug.** The DBT engine, handoff, dispatch-window pin, fetch path, and summary box all WORK. The kernel image is simply compressed.

## ✅ FIX IMPLEMENTED + STAGED 2026-06-04 (kernel decompression)
Hand-rolled a `no_std`, allocation-free gzip+DEFLATE inflater (faithful port of Mark Adler's `puff.c`) rather than add miniz_oxide — matches the crate's zero-external-dep ethos and compiles for both UEFI targets. New file **`hypervisor/src/inflate.rs`** (`gunzip(input,&mut out)->Result<usize>`, `is_gzip()`; pure safe code, output slice doubles as the LZ77 window; ignores trailing bytes so `Image.gz` AND `Image.gz-dtb` both work). 4 host unit tests (stored block, fixed-Huffman back-ref round-trip, non-gzip reject, output-overflow). Declared unconditionally in lib.rs.
- **Wired into the LIVE boot path** = `android_handoff::prepare_android_handoff_at` (NOT boot_x86_avb — the live x86 boot uses the handoff, which runs the kernel IN PLACE via `scan_for_boot_image`: `kernel_pa = header_pa+0x1000`, confirming the 0xac401000 fail = boot.img@0xac400000 + 0x1000). On gzip magic it inflates the in-place compressed kernel into a 2-MiB-aligned dest **just above the DTB** (`dest_pa = round_up_2MiB(dtb_pa+dtb_size)` ≈ stage_pa+66MiB), then repoints `layout.kernel_pa`/`kernel_size`/`dbt_regs.pc`. Dest is inside the EPT/NPT-mapped 1-GiB handoff region (post-EBS, already treated as guest RAM; disjoint from the boot.img source window). New `AndroidHandoff.kernel_decompressed` flag + boot prints `[android] kernel gunzip'd -> entry_pa=.. size=..`.
- Also added the same gzip branch to `boot_x86_avb::load_boot_img` (decompress-in-place into the kernel region) for that path's consumers. New errors: HandoffError::{KernelDecompressFailed,KernelCompressionUnsupported,KernelDecompressNoRoom} (+ matching boot_x86 arms) and X86BootError::{KernelDecompressFailed,KernelCompressionUnsupported}. lz4/xz/zstd/lzma magics fail-loud (not implemented) instead of feeding the DBT.
- **Verify:** host lib **1305/0** (was 1301; +4 inflate tests), x86_64-unknown-uefi release clean. **hypervisor.efi = 145408 B, sha256 F554B86C** (was 140288/DCE3B1FB — +5 KB proves inflate is linked/reachable). STAGED to USB E:\ at BOTH \EFI\AETHER\hypervisor.efi + \EFI\BOOT\BOOTX64.EFI (both F554B86C), volume flushed. NOT adversarially reviewed (deferred per standing instruction — do before relying on it).

## NEXT SESSION — reboot the stick + read the box
1. Boot the staged USB on the AMD box. Expect `[android] kernel gunzip'd -> entry_pa=<~stage_pa+66MiB> size=<~30-60MiB>` then the dispatch loop fetching from entry_pa lifting REAL ARM64 (no more `1f 8b 08 00`).
2. New halt box reason: most likely back to exit_code=1/2 at a HIGH pc inside the decompressed kernel → that `word=` is the first genuine M4b-6 opcode gap. Decode it, implement, repeat (NOP/hints, SIMD/FP V-register file [large], SVC, exclusive monitor, per-insn ELR, SMP CPU_ON — see [[x86-jit-execution-engine-missing]]).
3. If it instead halts with `KernelDecompressFailed` → gzip stream/region issue; `KernelCompressionUnsupported` → kernel is lz4/xz (need another inflater or repack); fetch-window-OOR(6) at entry_pa → the EPT/NPT/dispatch-window doesn't actually cover stage_pa+66MiB (revisit region mapping).
4. Latent: in-place UNCOMPRESSED kernel still entered at +0x1000 (not 2-MiB aligned, booting.rst violation) — only the gzip path gets a proper 2-MiB-aligned base. Fix if an uncompressed Image is ever used. Ramdisk/initrd still not wired into the DTB (separate later wall).

Relates to [[x86-jit-execution-engine-missing]] (full status ladder + M4b-6 gap inventory) and [[windows-cargo-build-invocation]] (build/stage commands).
