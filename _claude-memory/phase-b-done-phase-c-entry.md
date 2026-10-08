---
name: phase-b-done-phase-c-entry
description: 2026-06-06 commit 9be8e21. Phase B done (REV fix unblocked DTB validate). Phase C entry — new blocker chain at iter 0x1bb (wrong x0 -> walker fault -> VBAR=0 -> fetch loop).
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

## Phase B status: DONE

All three originally-stated steps closed:
- **Step 1**: panic-site PC hook proved PATH A — fixmap_remap_fdt returned NULL.
- **Step 2**: TLBI counters added (MMU_TLBI_VA_TOTAL / VA_FIXMAP / FIRST_FIXMAP / FLUSH_ALL_TOTAL). Showed `tlbi_va_total=0..2` and `flush_all_total=13..14` — kernel barely uses TLBI VAE1, relies on the flush-on-TTBR/TCR/MAIR write contract our lifter already honors. Not the bug.
- **Step 3** [refined]: drilled into fixmap_remap_fdt itself via four chained PC hooks (entry → LDR → magic-compare outcome blocks) plus host-direct read of PA 0x7be00000 at the LDR moment. Found the **REV/BSWAP r64-vs-r32 bug** in `backend/lower_int.rs` (commit 74227ad). Single-line fix.

VBAR_EL1 wiring audit (this session): SR_VBAR=6 in `exceptions.rs`, `VbarEl1 → 6` in lower_int.rs. Wiring is correct — slots agree on both sides. No write to VBAR is being captured wrong; the kernel simply hasn't reached its first `msr vbar_el1, x5` (image+0xf762e0) by the time the spurious fault fires.

## Phase C entry — new blocker chain

The REV fix lets the kernel boot ~100× further. New halt sequence:

1. **First-live MMU fault at iter `0x1bb`** (PC `0x7d9e88bc` = image+0x19e88bc, insn `0x39400008` = `LDRB W8, [X0]`, FAR=`0x9`, ESR=`0x96000005` = Data Abort EL1 / Translation level 1).
   - X0 holds `9` — a bogus pointer the walker rejects via the flat-path window clamp.
   - The KERNEL itself wouldn't reach this instruction with x0=9 in a clean boot. So our LIFTER has corrupted some earlier register write or taken the wrong branch.

2. Walker injects sync abort → PC = `VBAR_EL1 + 0x200`. **VBAR_EL1 = 0** (verified via hook) because kernel hasn't run image+0xf762e0 yet (the earliest `msr vbar_el1, x5` in head.S).

3. PC = `0x200` → fetch fails (PA 0x200 below window) → another fetch abort → infinite vector loop → halt at 16-streak.

## Why: how to apply (Phase C concrete plan)

The VBAR-zero behavior is CORRECT (kernel really hasn't set it). The root cause is the spurious fault. To fix it:

**C.1 GPR-dump hook at fault PC.** Add a one-shot hook that triggers when `pc == 0xffffffc0099e88bc` and dumps x0..x30 + sp + every relevant sysreg. This shows exactly what state the kernel believes it's in. Compare against what a correct kernel run would have (no easy oracle, but x0=9 is plainly wrong for an LDRB string-byte read).

**C.2 Walk back to the bad-x0 source.** The fault block starts at the LDRB. x0 must have been set by a prior block. Use the dispatcher's distinct-PC trace (already collapses self-loops) to find the prior ~50 blocks. Look for blocks that wrote x0. Each candidate is image-decoded to see what value it intended.

  Most likely classes of upstream bug:
  - Misencoded ADRP (PC-relative target wrong → wrong pointer)
  - LDR with sign-extended offset wrong (loads garbage)
  - BFI/BFXIL bit-field instructions (we just barely escaped one with REV)
  - A failing condition flag (CMP / NZCV) taking the wrong B.cond direction → jump-table dispatched to wrong case
  - A mistranslated indirect call (BR/BLR with wrong target register)

**C.3 Independent improvement (optional).** Even after C.1/C.2 fix the spurious fault, ANY future legitimate fault before VBAR is set will infinite-loop. Two options:
  - (a) Accept it — once x0=9 bug is fixed, the kernel reaches the VBAR install before any real fault. Status quo OK.
  - (b) Detect the fetch-abort-streak earlier (we already halt at streak=16) and add a `vbar=0 + streak ≥ 4` early-exit with a clear "VBAR not yet set" diagnostic. Faster failure surface.

## What the run after C.1/C.2 will probably look like

Three plausible outcomes, in decreasing likelihood:
1. **Another single-bit lifter bug** like REV — fix and boot further.
2. A missing sysreg or unsupported instruction encoding — add it and boot further.
3. A real semantic gap (cache coherency model, exception-return ELR handling, etc.) — bigger refactor.

Pattern from this session: each lifter bug masquerades as N OTHER bugs (window-size, DTB content, PHYS_OFFSET, fixmap) before getting traced to its single line. The PC-hook-then-direct-state-read methodology works; reuse it.

## Files changed (commit 9be8e21)

- `hypervisor/src/boot_x86.rs` — fetch-abort log includes `vbar=`; heartbeat now dumps vbar/sctlr/ttbr1 from live ctx; panic/magic/LDR hooks left in place for next-session investigation.

Tests: hypervisor 1305/1305, translator 66/66.

Linked: [[rev-bswap-r32-fix]] [[phase-b-step1-symbolize]] [[phase-a-dtb-initrd-complete]] [[m4b6-fixmap-trace-findings]].
