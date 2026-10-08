---
name: phase-c-step-1-3-done
description: "2026-06-06 commit 06d7c22 — Phase C steps 1+3 complete; step 2 narrowed to two candidate lifter bugs. GPR dump reveals MMU on but kernel running PA not VA, plus broken BR/jump-table dispatch."
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

## Phase C status

- **C.1 DONE** — GPR-dump hook at fault block PC (matches both PA and VA forms). Captures x0..x30, sp, sctlr/vbar/ttbr0/ttbr1.
- **C.2 IN-FLIGHT** — narrowed to two candidate lifter bugs (see below).
- **C.3 DONE (MANDATORY)** — `vbar=0 && fetch_abort_streak >= 4` short-circuits the dispatch loop with exit_code=3 and a clear "FETCH-ABORT LOOP WITH VBAR_EL1=0" diagnostic banner. Halts at streak=4 instead of grinding to 16.

## What the GPR dump revealed

At PC `0x7d9e88bc` (image+0x19e88bc, iter 0x1bb) — the LDRB W8,[X0] that faults:

```
sctlr = 0x0200002034f4d91d   ← bit 0 (M) = 1, MMU IS ON
vbar  = 0                     ← kernel hasn't reached its first MSR VBAR_EL1
x0    = 9                     ← bogus pointer
x10   = 0x7d9e88bc            ← exactly the PC (BR landed here)
x11   = 0x0d (= 13)           ← jump-table value
x21   = 0x7e200000            ← FIXMAP DTB dt_virt (confirms inside libfdt scanner)
x29/sp = 0x7e049ec0           ← all PA, not VA
x30 (lr) = 0x7d9e8854          ← also PA
ttbr0 = 0x7dd90000  ttbr1 = 0x7d9de000
```

**Two major findings:**

1. **MMU is on but the kernel is running at PA, not VA.** PC + all kernel pointers in registers are LOW PA values (kernel _text at 0x7c000000+). After `msr sctlr_el1, x` to enable MMU, the kernel is supposed to `br` to its high-VA mapping (TTBR1, e.g. 0xffffffc008...). If we look at any well-known register, none point to high-VA. So the post-MMU-enable jump was either not made or mistranslated. **Separate Phase C bug class.**

2. **The BR x10 at 0x7d9e8890 jumped to the wrong target.** Per the jump table at image+0x1d9fd1f (verified by reading the image), `jump_table[x8=0] = 0x0d (13)`, so x10 = `0x7d9e8894 + 13*4 = 0x7d9e88c8`. PC ended up at `0x7d9e88bc` (= base + 10*4). Off by 3 jump-table slots = 12 bytes.

   Yet `x10 = 0x7d9e88bc` in the dump, so the BR register itself was set to that value. Suspect chain: upstream `ldrb w11, [x9, x8]` returned 10 instead of 13, OR `add x10, x10, x11, lsl #2` is mistranslated.

3. **Helper at `bl 0x7d9e8780` returned 9** when caller expected a pointer (`mov x0, x21=dt_virt; mov w1, w20=0; mov w2, #1; bl helper; cbnz x0, LDRB`). 9 is a small integer (libfdt-style offset/length); kernel's caller treats it as a pointer and faults. Either the helper genuinely returns 9 (correct, kernel mis-typing) OR our lifter mistranslated something inside the helper.

## Why: how to apply (next session)

Two distinct candidate bugs; both deserve their own focused hook chain:

**Bug A (BR/ADD/LDRB jump-table dispatch wrong):**
1. Add GPR hook at PC = `0x7d9e888c` (the `add x10, x10, x11, lsl #2`) to capture x10 (= 0x7d9e8894 expected) AND x11 (must be 13) AND x9, x8 right before the BR resolves.
2. If x11 == 13 and x10 != base+13*4 after the ADD, the ADD-shifted lifter is broken.
3. If x11 == 10 (not 13), the LDRB at 0x7d9e8888 returned wrong byte. Suspect: wrong address (x9+x8 mistranslated), wrong access size, walker stale read.

**Bug B (helper at 0x7d9e8780 returns 9):**
1. Disasm the helper. Determine what it does. If it's `fdt_next_node` or similar, 9 might be a legitimate return (a small offset). Kernel's intent matters: does the caller treat the return as offset+base or as a raw pointer?
2. Hook helper entry + return PCs to verify what value it produces.

**Bug C (kernel runs at PA not VA after MMU enable):**
This is the BIGGEST class. The kernel's `__primary_switch` (image+0xf764b4 area) is supposed to do `br x_high_va` after enabling MMU. If our lifter mistranslates this single jump, the kernel runs on its idmap forever instead of crossing into the linear/kimage TTBR1 mapping. All addresses in registers stay PA; eventually some kernel code reaches a sequence that expects high VA (e.g. linker-resolved absolute addresses in tables) and fails.

Recommended attack: Bug C first (highest leverage). If we fix the relocation to high VA, Bug A and Bug B may dissolve naturally because the kernel is then running on its intended TTBR1 mapping with proper page-table protections.

Search image for `msr sctlr_el1` (the MMU-enable point), then look at the immediately-following `ldr`/`br` that's supposed to relocate. Hook those PCs.

## Files changed (commit 06d7c22)

- `hypervisor/src/boot_x86.rs` — fault-PC GPR dump hook (C.1); fetch-abort-VBAR-zero early exit (C.3).

Tests: hypervisor 1305/1305, translator 66/66.

Linked: [[phase-b-done-phase-c-entry]] [[rev-bswap-r32-fix]] [[phase-a-dtb-initrd-complete]].
