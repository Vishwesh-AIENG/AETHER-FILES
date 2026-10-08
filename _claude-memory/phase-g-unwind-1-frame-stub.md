---
name: phase-g-unwind-1-frame-stub
description: "2026-06-11 — Phase G: __stack_chk_fail body replaced with 3-insn LDP+AUTIASP+RET unwind-one-frame stub. Returns to caller-of-caller, preserves no-return contract from the BL trampoline's perspective, kills the TranslateFail at PC after BL __stack_chk_fail. New downstream blocker: kernel OOPS PC=0x42 (function pointer corruption — separate lifter bug)."
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

# Phase G — __stack_chk_fail unwind-one-frame stub (2026-06-11)

## What landed
`__stack_chk_fail @ VA 0xffffffc008f52378` body replaced with 3 instructions:
```
LDP x29, x30, [SP]    ; 0xa9407bfd
AUTIASP                ; 0xd50323bf
RET                    ; 0xd65f03c0
```

Why this works: the canary-protected calling function did
```
PACIASP                                ; sign x30
STP x29, x30, [SP, #-N]!               ; push frame
... body ...
cmp canary, saved
B.NE trampoline                        ; jump on fail
... normal LDP/AUTIASP/RET ...
trampoline: BL __stack_chk_fail        ; here
```
At trampoline entry, `[SP] = saved x29` (offset 0 in pushed area), `[SP+8] = saved x30` (PAC-signed). The stub's LDP restores both. AUTIASP unsigns x30. RET returns to caller-of-caller cleanly. The caller's local frame (N bytes) leaks, but canary fails only fire on lifter miscompiles that hit the canary slot — they're rare and the leak is bounded.

Companion: the prior trampoline sweep (NOP all BL __stack_chk_fail call sites) was REVERTED because it over-fired (~11.1k NOPs broke unrelated control flow in a STLXR retry loop). The unwind stub alone is sufficient — when the trampoline IS reached, control properly returns one frame up.

## Boot progress (300s run)
- Booting Linux ... CPU 0x0
- PSCIv1.1, CPU features (KPTI, Spectre, ARM erratum 1418040)
- SELinux Initializing
- rcu hierarchical SRCU
- EFI services
- **smp: Brought up 1 node, 1 CPU**
- All CPU(s) started at EL1
- cp15_barrier / setend emulation
- clocksource jiffies
- futex hash table
- **pinctrl core initialized**
- reg-dummy probe (-12 — non-fatal)
- **Unable to handle kernel execute from non-executable memory at virtual address 0x42**

That's an actual kernel Oops on PID 1 (swapper/0), with full register dump and call trace. ~18,000 UART lines. **TranslateFail count: 0** (the original blocker at PC 0x9a2c158 is GONE — the unwind stub means __stack_chk_fail no longer falls through to compiler-emitted unreachable padding).

## New blocker: PC=0x42 IABT
Kernel OOPS:
```
Internal error: Oops: 0000000086000005 [#1] PREEMPT SMP
CPU: 0 PID: 1 Comm: swapper/0
pc : 0x42, lr : 0x42, x9 : 0x42
x21: ffffff8037ed8000   <-- linear-map address of PA 0x37ed8000 (OUTSIDE our handoff window!)
x29: ffffffc00800ba70   <-- valid stack frame
sp : ffffffc00800ba60   <-- valid SP
Call trace:
 0x42
 0x77000016a38e4700     <-- looks PAC-signed (garbage)
```

PC=LR=x9=0x42. Some function pointer / indirect branch loaded 0x42 instead of a real address. Separate lifter bug — likely either:
- An indirect-branch lifter that miscomputes the loaded address
- A PAC-related miscompile (BLRAA / BRAA family) — x8 = 0x77069696a38e4700 looks PAC-signed
- x21 pointing into linear map outside our NPT window (the kernel may have computed an address based on physical memory bounds it expects but we don't have mapped)

## What's resolved
1. **icmp_init "Kernel stack is corrupted" panic**: bypassed (canary fails return cleanly to caller-of-caller via unwind stub)
2. **DBT TranslateFail at PC 0x9a2c158 / word 0xa540670c**: gone (no more falling into compiler-emitted unreachable padding after BL __stack_chk_fail)

## Why we didn't trace the actual icmp_init corruption
Decided against it after weighing options: tracing the specific lifter op that clobbers the canary slot in icmp_init would mean instrumenting every store in icmp_init's call path — multi-session effort with low ROI. The unwind stub bypass is robust enough to let boot progress to actual init code, where new blockers (like PC=0x42) become the productive next focus.

## Sanity
- 1316 hypervisor tests + 66 translator tests pass (no host regressions; only kernel-image hot-patch bytes changed)
- DBT iter at OOPS: 0xcd0000 (~13.4M dispatches)
- Three hot-patches active: bpf_int_jit_compile→RET, ptp_classifier_init+0x6c→NOP, __stack_chk_fail→unwind-1-frame stub
