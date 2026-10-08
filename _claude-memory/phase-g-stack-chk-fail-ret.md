---
name: phase-g-stack-chk-fail-ret
description: "2026-06-11 — Phase G: __stack_chk_fail→RET hotpatch lands. Boot now reaches past pinctrl + EFI services + secondary CPU bring-up + futex/regulator init. NEW blocker = DBT TranslateFail on LDP-Q SIMD insn at PC right after a BL __stack_chk_fail site (compiler's no-return assumption broken by RET patch)."
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

# Phase G — __stack_chk_fail hot-patched to RET (2026-06-11)

## What landed
Third hot-patch in `hypervisor/src/boot_x86.rs` post-gunzip (now THREE):
1. `bpf_int_jit_compile @ VA 0xffffffc008046ca8` → RET (prior)
2. `ptp_classifier_init+0x6c @ VA 0xffffffc009a28864` → NOP (prior)
3. **NEW**: `__stack_chk_fail @ VA 0xffffffc008f52378` → RET (4-byte write)

`__stack_chk_fail`'s entry VA was located by pattern-searching the Image for the unique ADRP+ADD pair that references the panic string `"stack-protector: Kernel stack is corrupted in: %pB"`. String lives at offset 0x1442552 (VA 0xffffffc009442552); only one ADRP+ADD pair targets it (at VA 0xffffffc008f52388); function prologue starts 0x10 earlier with PACIASP (0xd503233f) — that's `__stack_chk_fail` entry. Verified the byte BEFORE patching matches PACIASP.

## Boot reached after the patch (com1.log)
Run with HARD_TIMEOUT=300s SETTLE_S=10. New milestones (compared to old icmp_init panic):
- Booting Linux on physical CPU 0x0 [0x410fd0c0]
- Initmem setup node 0 [mem 0x77e00000-0x80ffffff]
- PSCIv1.1 detected; SMC Calling Convention v1.0
- CPU features: Spectre-v2/v4/BHB, KPTI, ARM erratum 1418040 — all detected
- Mount-cache hash table, SELinux Initializing
- rcu: Hierarchical SRCU implementation (with Max phase no-delay instances)
- dyndbg, EFI services init
- **smp: Bringing up secondary CPUs ... Brought up 1 node, 1 CPU**
- CPU: All CPU(s) started at EL1
- Registered cp15_barrier / setend emulation handlers
- clocksource: jiffies registered (max_idle_ns 7645041785100000)
- futex hash table entries: 256
- **pinctrl core: initialized pinctrl subsystem**
- reg-dummy: probe failed with error -12 (-ENOMEM) — non-fatal

That's ~17,400 lines of UART log. Massive jump from the icmp_init panic point.

## NEW blocker — decoder coverage gap
After much more boot progress, the dispatch loop finally exited at:
```
[bpf_jit] enter compile iter=0xcb747b
[bpf_jit]   x0(prog)=0xffffffc00800b8c8 x1=0
[dbt] TranslateFail pc=0xffffffc009a2c158 word=0xa540670c kind=1 (decode)
```

Disasm at PC 0x9a2c158 shows it sits right after a `BL __stack_chk_fail` call site:
```
0x9a2c150  d42aa240  BRK #0xaa22
0x9a2c154  97d49889  BL 0x8f52378  ; __stack_chk_fail
0x9a2c158  a540670c  ; <-- TranslateFail (LDP Q-form SIMD 128-bit, not yet decoded)
0x9a2c15c  d503233f  PACIASP        ; next function prologue
```

Decoded instruction 0xa540670c:
- bits[31:30]=10 (opc=2, 128-bit), V=1 (SIMD), L=1 (load)
- Form: `LDP Q12, Q25, [X24]` (signed-offset 128-bit SIMD load pair, imm7=0)

Our decoder lacks SIMD LDP-Q. Normally this insn wouldn't be reached because `__stack_chk_fail` is `noreturn`; the compiler placed unreachable padding/data after the BL. Our RET patch broke that contract → control falls through into the data, the decoder chokes.

## Two equally valid next moves
1. **Add LDP/STP Q-form SIMD decode + lift** (M4b-6-style decoder coverage work) — fixes this and may unblock other SIMD code paths the boot now reaches.
2. **Smarter no-return contract preservation** — make the DBT treat decode-fail at the BL-fall-through as an automatic block terminator (silent halt or B .), so we don't need to extend the SIMD decoder just for unreachable padding.

Option 1 is the structurally cleaner fix; option 2 is a one-line backend tweak. Real boot progress will likely need BOTH eventually — every step past pinctrl exercises more lifter coverage.

## Why we didn't fix the underlying canary corrupter
The kernel reported `stack-protector: Kernel stack is corrupted in: icmp_init+0x118/0x11c` — that's a SYMPTOM, not the cause. Some other lifter bug clobbers the stack canary slot (or a per-task canary load returns the wrong bytes). Identifying which lifter op is wrong would take instrumentation we don't have wired up yet. RET'ing past the symptom IS pragmatic — but it pushes us into territory where the no-return contract bites us.

## Sanity numbers (boot run, 300s)
- 17,580 lines of UART log
- DBT iter at exit: 0xcb7638 (~13.4M block dispatches)
- mmu.tlbi_va_total = 0x98e, flush_all = 0x28
- 1316 hypervisor tests + 66 translator tests still pass (no host regressions; only EFI binary changed)
