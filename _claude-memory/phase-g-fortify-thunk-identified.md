---
name: phase-g-fortify-thunk-identified
description: "2026-06-08 commit a826398. Static analysis of build_sched_domains identified the fortify-trigger location and added a runtime PC hook to capture which site fires. Function at 0xffffffc008117690 (size 0x15ec), 3 b.hs sites all funnel into BL fortify_panic('memset') at +0x15d4. Sites compute bitmap_size = ((nbits+63)>>3) & ~7 then cmp #9, b.hs; trigger means runtime nbits > 64 (impossible if NR_CPUS=64) — likely an upstream lifter miscompute. Hook at 0x118c5c will dump x2/x20/x24/x26 next time boot runs. Also written: tools/disasm_phase_g.py — reusable kernel disassembler with capstone."
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

## Commits this session

`a826398` — phase-G: build_sched_domains fortify-thunk identified + runtime hook

## What we have now (static)

build_sched_domains is at `0xffffffc008117690` (kernel base
0xffffffc008000000 + image offset 0x117690). Function length is
0x15ec bytes (panic dump shows +0x15d8/0x15ec). The function's
fortify-call thunk lives at +0x15c8..+0x15dc:

  +0x15c8 (0x118c5c): adrp  x0, ...                     ; load "memset"
  +0x15cc (0x118c60): add   x0, x0, #0xced              ; x0 = "memset"
  +0x15d4 (0x118c64): bl    fortify_panic (0xf4ec40)
  +0x15d8 (0x118c68): brk   #1                          ; defensive

Three `b.hs` sites funnel into the thunk:

  site 1 @ +0xa38  (0x1180c8):
      add x8, x24, #0x3f
      lsr x8, x8, #3
      and x2, x8, #0x3ffffff8
      cmp x2, #9
      tbnz w9, #4, +0xcf8         ← optional jump to site 2 (cmp survives)
      b.hs +0x15c8                ← if x2 ≥ 9, fortify

  site 2 @ +0xcf8  (0x118388):
      <reached via tbnz from site 1; shares its cmp result>
      b.hs +0x15c8

  site 3 @ +0xee0  (0x118570):
      ldr w20, [x26, #0x38]        ← own source
      add x8, x20, #0x3f
      lsr x8, x8, #3
      and x2, x8, #0x3ffffff8
      cmp x2, #9
      b.hs +0x15c8

The check computes `bitmap_size_in_bytes(nbits) = BITS_TO_LONGS(nbits) * 8`
for a destination that has compile-time-known size 8 bytes (one
`unsigned long` cpumask, NR_CPUS=64). The check fires when nbits > 64.

## Why the BUG-dump registers don't reveal the trigger

panic() is `__noreturn` AND its sub-functions save+restore x19-x28
across their own calls. By the time fortify_panic's `brk #0x800`
fires at +0x1c, every callee-save register has been overwritten by
the LAST sub-function panic invoked. So x24=1, x20=ptr, x26=ptr in
the BUG dump tell us nothing about the trigger.

## The hook (in boot_x86.rs, post-BL `if pc == 0x118c5c`)

```rust
if !*ptr::addr_of!(FORTIFY_FIRED) && pc == 0xFFFF_FFC0_0811_8C5C {
    *ptr::addr_of_mut!(FORTIFY_FIRED) = true;
    dual_puts(b"[fortify] thunk reached pc=0xffffffc008118c5c iter=");
    dual_puthex64(iter);
    dual_puts(b"\n[fortify]   x2=...  x9=... x20=... x24=... x26=...\n");
}
```

When the dispatcher arrives at the fortify thunk (b.hs target), the
hook fires once and dumps the 6 relevant registers. x19-x28 are
callee-save and haven't been clobbered yet — the BL fortify_panic is
the very next instruction. From the dump:
  - x24 != 1  → site 1 or 2 fired (sites 1+2 share cmp on x24)
  - x20 large → site 3 fired (own cmp on x20)

## What remains BEFORE the hook can run

`qemu/run-x86-auto.py` currently hangs at "before ESP read" — the
hypervisor's pre-EBS `try_read_boot_img_alloc` (in boot_x86_esp.rs)
never returns. This regression appeared between commit `c5370cf`
(working, 15:44) and now (broken, 20:30). Could be UEFI File-Protocol
flake, QEMU MEM contention, or a side-effect of the W-form shift
fix commit `0340f7e` though that commit only touches lift/mod.rs.

Until the ESP read is unstuck, the runtime hook is armed but won't
emit. The fortify_panic+0x1c log we have was generated at 15:58
under `c5370cf` — that's the reference for what the system SHOULD
do; the hook will trigger the moment a boot succeeds again.

## Why three sites share the same destination

Modern FORTIFY_SOURCE inlines the size check at every memset
callsite, but the linker coalesces the `bl fortify_panic("memset")`
into one trampoline per file. build_sched_domains has 3 cpumask
memsets and 3 identical inline checks — all three compare
`bitmap_size_in_bytes >= 9` and tail-call the shared thunk.

## Tools added

`tools/disasm_phase_g.py` — kernel disassembler (no kallsyms needed):
  1. Finds the "detected buffer overflow" string in image
  2. Locates adrp+add xref to it → fortify_panic body
  3. Walks back from xref via paciasp/stp prologue → function start
  4. Scans all BL/B with target == fortify_panic → callsite list
  5. For each callsite, walks back to find caller function start
  6. Filters callsites by (BL_pc - caller_start) == 0x15d4 → matches
     the panic-call-trace offset → identifies build_sched_domains
  7. Dumps disasm windows around the matching callsite

Reusable for ALL future fortify-style panics in different functions.

## Aggregate test totals

Hypervisor lib: 1316 passed
Translator lib: 66 passed
0 fail.

Linked: [[phase-g-ldxp-clz]] [[phase-e-rbit-umulh-cache]]
