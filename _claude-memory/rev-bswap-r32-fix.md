---
name: rev-bswap-r32-fix
description: 2026-06-06 commit 74227ad — backend/lower_int.rs IrOp::Rev 4-byte case used BSWAP r64 (8-byte reverse) instead of r32 (4-byte + zero-extend). Same in IrOp::Bswap32. Fix unblocks setup_machine_fdt and kernel boots way further.
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

## The bug

`backend/lower_int.rs` `IrOp::Rev` for `bytes == 4` emitted `emit_bswap_r64(rd)`. The comment in the same line said "BSWAP r32 + zero-extend suffices" — but the code didn't match. Same wrong instruction in `IrOp::Bswap32` immediately below.

ARM64 `REV Wd, Wn` reverses ONLY the low 32 bits, and the W-form write zero-extends bits 63:32. x86 `BSWAP r32` has exactly that semantic. `BSWAP r64` reverses all 8 bytes — for a value living in the low 32 bits with the high 32 zero, the result moves the original low 32 (now reversed) into the HIGH half, leaving the low 32 zero.

So `rev w8, w8` with `w8 = 0x00000000_edfe0dd0` produced `0xd00dfeed_00000000` — meaning `w8` (the low 32 of x8) became `0`, NOT `0xd00dfeed`. The kernel's `cmp w8, 0xd00dfeed` failed → magic mismatch → `fixmap_remap_fdt` returned NULL → "Error: invalid device tree blob" panic.

## Why: how to apply

This was masquerading as: a DTB content bug (Phase A), a window-size bug (Phase B step 3 first round), a PHYS_OFFSET mismatch (Phase B step 2). None of those were real. The actual bug was a SINGLE-WORD instruction-lowering error that affected every `REV` / `BSWAP32` instance in the live kernel.

**Lesson for future translator-bug hunts**: when a kernel-recognized data structure validates fine via host-direct read but fails via guest read, suspect translator bugs in the *load chain* (LDR / REV / SHIFT / EXT / MOVK) before suspecting walker / MMU / memory layout. The grindy PC-hook chain (panic site → magic-compare-result site → LDR site + host-direct PA read at LDR moment) was the load-bearing diagnostic.

## What this enables

Kernel now boots PAST `setup_machine_fdt`. Hits a different blocker:
- First live MMU fault at iter `0x1bb` (very early, VA 0x9 — junk pointer)
- Kernel eventually reaches a real EL1 exception
- Tries to vector to `VBAR_EL1 + 0x200` = `0x200` (VBAR_EL1 is still 0!)
- Repeated FETCH ABORT at PC=0x200 → halt at 16-streak

So next investigation: ensure VBAR_EL1 captures the kernel's MSR write. Either the kernel never wrote it before this exception path, OR our sysreg slot for VBAR_EL1 isn't being updated by `MSR VBAR_EL1, Xn`.

## Files changed (commit 74227ad)

- `aether-translator/src/backend/encode.rs` — new `emit_bswap_r32` (no REX.W; REX.B only for R8..R15).
- `aether-translator/src/backend/lower_int.rs` — `IrOp::Rev` 4-byte case and `IrOp::Bswap32` switched from `emit_bswap_r64` to `emit_bswap_r32`.
- `hypervisor/src/boot_x86.rs` — PC hooks at fixmap_remap_fdt entry/LDR/cmp/branches (and panic site) that made finding the bug possible; TLBI counters; narrowed/fixed fixmap trace VA range to 0xFFFF_FFFD_F000_0000..0xFFFF_FFFE_0000_0000.
- `aether-translator/src/runtime/mmu.rs` — `MMU_TLBI_VA_TOTAL/FIXMAP/FIRST_FIXMAP/FLUSH_ALL_TOTAL` counters.

Tests: aether-translator 66/66, hypervisor 1305/1305.

Linked: [[phase-b-step1-symbolize]] [[phase-a-dtb-initrd-complete]] [[m4b6-fixmap-trace-findings]] [[x86-jit-execution-engine-missing]].
