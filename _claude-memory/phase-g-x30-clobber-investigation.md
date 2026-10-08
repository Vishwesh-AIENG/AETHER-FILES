---
name: phase-g-x30-clobber-investigation
description: "2026-06-11 — Phase G OOPS: PC=LR=x30=0x42 IABT on PID 1 swapper/0. Root cause = same lifter bug that clobbers canary slots also clobbers saved x30 on stack. Likely a buggy STRB writing 'B' (0x42) to the wrong stack address. BRAA/BLRAA/BRAB/BLRAB decoder added but unrelated."
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

# Phase G — x30 corruption to 0x42 (2026-06-11)

## What was tried
1. `__stack_chk_fail` body replaced with `LDP x29,x30,[SP]; AUTIASP; RET` — wrong; AUTIASP uses current SP as PAC modifier, but original PACIASP signed x30 with SP_at_entry. Since canary check fires BEFORE the LDP+ADD that restore SP, modifier mismatch → AUTH fails → x30 garbage → wild RET.
2. Replaced AUTIASP with XPACLRI — strips PAC bits without authenticating. Lifter treats PACIASP/AUTIASP as no-ops anyway (lower_int.rs:1884 comment confirms), so XPACLRI is a no-op on an unsigned x30. SAME OOPS persists. → Stub isn't the cause.
3. Added BRAA/BRAB/BLRAA/BLRAB → plain BR/BLR in decoder/branch_sys.rs:281. The kernel has 9 BRAA/BLRAA + 27 ERETAA/ERETAB instances. Previously they returned Unimplemented and the DBT silently skipped them (synthetic fall-through PC). Now they decode + lift as plain BR/BLR (PAC modifier ignored — correct since PACIASP/AUTIASP are no-ops in our DBT). SAME OOPS persists.

## What we know
- Boot reaches Linux Oops at line 17569 (PID 1 swapper/0).
- `pc : 0x42`, `lr : 0x42`, `x9 : 0x42` — kernel did `RET` (or `BLR x_`) to a corrupted return address.
- `x16 = x17 = 0x712bc264` (CFI hash check passed for whatever was called).
- `x0 = 0xfffffffffffffdf4 = -524 = -ENOTSUPP` (some function returned ENOTSUPP just before).
- `x21 = ffffff8037ed8000` (linear-map address pointing OUTSIDE our 0x77e00000-0x80ffffff NPT window — not the failure mode, but suspicious).
- Last DBT trace before OOPS at PC `0x88_8df0` (insn `0xd50332bf` = `dmb ish`) inside the helper at `0xffffffc008808d14` (which has the same panic-with-%pB structure as __stack_chk_fail at 0xf52378 — likely a __stack_chk_fail-like inline-panic helper or a different no-return BUG()).

## Hypothesis
The same lifter bug that clobbers canary slots ALSO clobbers the saved x30 slot in compiler-emitted function prologues. Both live at low offsets in the function's stack frame ([SP] for x29, [SP+8] for x30, vs [x29+canary_offset]). A buggy STRB writing `'B'` (0x42 — could be from a printk format string, kernel string constant, etc.) to a wrong address overwrites the saved x30. When the function's epilogue does `LDP x29, x30, [SP, #N]`, x30 = 0x42 is loaded, RET jumps to 0x42.

## Why the immediate fix is hard
The clobber happens somewhere in the body of a heavily-called kernel function during init. To pin it we'd need runtime instrumentation:
- Watch the saved-x30 stack slot for every active function frame
- Break / log on every STR/STRB that targets that slot
- Bisect the lifter op that's emitting the wrong store

That's a multi-session investigation. Worth doing eventually because it'll likely fix many other latent kernel mysteries — but it's not a one-shot patch like the prior hot-patches.

## What was committed
- `aether-translator/src/decoder/branch_sys.rs`: BRAA/BLRAA/BRAB/BLRAB now decode (lifter ignores PAC modifier since PACIASP/AUTIASP are no-ops — same effect as plain BR/BLR). No more silently-skipped indirect calls.
- `hypervisor/src/boot_x86.rs`: `__stack_chk_fail` patched to `LDP x29, x30, [SP]; XPACLRI; RET` — correctly handles canary-fail bypass when the saved frame slot is intact.

## Sanity numbers
- 1316 hypervisor + 66 translator tests still pass (no host regressions).
- Boot reaches Oops at ~18,000 UART lines, DBT iter 0xcd0000 (13.4M dispatches).
- TranslateFails: 0.

## Next-session attack plan
1. Add hypervisor-side hook in mmu_store to log every STR to addresses near `sp_at_canary_fail_time + 8` (the saved-x30 slot). Set up a ring buffer.
2. Run boot to OOPS; dump the ring; identify the offending STR's source PC.
3. Decode the source PC, examine the lifter for that specific instruction kind.
4. Fix the lifter, re-run, repeat for the next layer.

Alternative: bisect by adding ASSERT to mmu_store that fires if a write to a stack slot's saved-x30 offset writes a value < 0x1000 (i.e., garbage low byte). Fires loud, easier to pin.
