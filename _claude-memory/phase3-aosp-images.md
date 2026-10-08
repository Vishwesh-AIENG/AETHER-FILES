---
name: phase3-aosp-images
description: "Phase 3 (2026-06-17) — /system MOUNT PASSED (PMEM pivot) + system-as-root + REAL /system/bin/init now EXECUTING and advancing through NEW code (iter past 0x4440000, deepest ever). RET-to-0 ROOT-CAUSED+FIXED (writeback-defer). Kernel reaches real init via /bin/init→/system/bin/init symlink (cmdline has NO init=; /sbin ENOENT + /etc/init EACCES are harmless fallback steps). NEON grind ongoing: UMINP + REV16/32/64 fixed this session. Display showstopper: kernel rebuild w/ DRM_SIMPLEDRM in flight (WSL, ~2800 obj, blocked on openssl/certs #45). Gate = DISPLAY STACK / SurfaceFlinger frame. Full arch in docs/phase3/DESIGN.md. NOT committed."
metadata: 
  node_type: memory
  type: project
  originSessionId: 9cacf9ad-18f9-4930-870c-8e108713751b
---

# Phase 3 — AOSP images → mount /system (x86 DBT path)

**Authoritative plan: `D:\AETHER\docs\phase3\DESIGN.md`** (architecture, work items, gates).

## ═══ 2026-06-17 (latest) — ★★ TIMER-IRQ SPIN ROOT-CAUSED + FIXED: DTB interrupt-parent ═══
The "IRQ/scheduler spin at 172M" (next section) is FIXED — and it was NOT a timer-model or DBT bug.
It was a **broken generated DTB**: the GICv3 `/interrupt-controller@` node had NO `phandle` and the
root node had NO `interrupt-parent`, so `/timer` (and every device) had no resolvable interrupt
parent → `of_irq_find_parent` returned NULL → `irq_of_parse_and_map` returned virq 0 → **`arch_timer:
No interrupt available`** → the arch timer never armed → `timer_probe: no matching timers found` →
sched_clock fell back to the **jiffy** source (`sched_clock: 64 bits at 250 Hz`) which only advances
on the timer IRQ that never fired → ALL printk timestamps stuck `[0.000000]` → the scheduler tick
never ran → start_kernel/init waited forever (the "spin"). The kernel reached vfs_caches_init only
because nothing before the scheduler tick NEEDS an IRQ (UART is polled-TX, PSCI is HVC).
FIX (`hypervisor/src/kernel.rs build_android_dtb` + the same bug in `kernel_defconfig.rs
build_production_android_dtb`): new `kernel::GIC_PHANDLE=1`; root node gets `interrupt-parent =
<GIC_PHANDLE>`; the GICv3 node gets `phandle = <GIC_PHANDLE>`; serial's invalid zero-length
`interrupt-parent` replaced with the real phandle. **LIVE-VALIDATED:** boot now prints
`arch_timer: cp15 timer(s) running at 24.00MHz (virt).` and timestamps ADVANCE
(`[0.005943]`,`[2.467454]`,`[3.233343]`…) — the 172M spin is GONE; boot progresses past start_kernel.
ALSO this session (defensive, dormant if unused): physical EL1 timer (CNTP_CTL/CVAL/TVAL) modeled in
sysreg_rt (PTIMER + PPI 30) — previously sank to dead ctx slots; kernel uses the VIRTUAL timer (we
ERET to EL1 → is_hyp_mode_available()=false → VIRT_PPI), so this is latent-correctness only. Added
timer/IRQ diagnostics (sysreg_rt IRQ_PENDING_POLLS/TIMER_FIRED_POLLS/IAR1_TIMER_ACKS +
aether_timer_irq_diag()→[u64;18] dumped at the MAX_ITERS cap in boot_x86, + a [pcr] last-16-PC ring) —
kept for future timer debugging. MAX_ITERS now 2_000_000_000 to let a healthy boot run far.
**FOLLOW-ON BLOCKER (also FIXED + VALIDATED): VMAP_STACK overflow false-panic.** Once the timer IRQ
started firing, the FIRST injected timer IRQ → `Kernel panic: kernel stack overflow` via
handle_bad_stack/__bad_stack. NOT an injection bug — the dumped inject state proved preSP
(0xffffffc009834e30) was a VALID SP, EL1h, no bank swap. ROOT CAUSE: the kernel was loaded at PA
**0x80001000** (boot.img base 0x80000000 + 4 KiB header) which is 4 KiB-aligned but NOT 2 MiB-aligned
(arm64 boot protocol REQUIRES 2 MiB). The +0x1000 propagates to the kernel's self-relocated VA base,
so thread stacks land 0x1000 off a 16 KiB (THREAD_SIZE) boundary — e.g. task stack
[0x...9831000..0x...9835000] straddles the 0x...9834000 16 KiB line. The VMAP_STACK detector
`tbnz sp,#THREAD_SHIFT(14)` then sees bit14=1 for SPs in the top quarter → false overflow on the
first exception taken there. FIX (`android_handoff.rs`): the uncompressed-`Image` branch now COPIES
the kernel to the same 2-MiB-aligned `dest_pa` the gzip path already used (was "run in place" at
header_pa+4096). **LIVE-VALIDATED:** stack-overflow panic GONE (0×); `sched_clock: 56 bits at 24MHz`
(real arch-timer clocksource, NOT the 250 Hz jiffy fallback); timer IRQs inject repeatedly on
16 KiB-aligned stacks (preSP=0x...9833e30, base 0x...9830000); boot now grinds healthily through
post-vfs_caches_init start_kernel (iter past 0xa70000, ~63K/s, 0 UNSAFE/TranslateFail) toward
rest_init/driver-init/`Run /init`. Boot b3a95386s in flight. The 172M scheduler spin + the
stack-overflow panic are BOTH gone — the kernel finally has a live, ticking scheduler.
**FOLLOW-ON (post-fix boot was crawling → VIRTUAL-TIME CNTVCT, user-approved):** with the timer
working but CNTVCT still advancing via WALL-CLOCK RDTSC, the boot ran but CRAWLED — a HZ=250 tick is
due every 4 ms real time = ~460 dispatches apart under TCG, but each timer-IRQ handler costs far more,
so the kernel drowned servicing back-to-back timer IRQs (proven live: IRQ-log budget exhausted, PCs
oscillating into the scheduler-exit path 0x8ef1e90/0x8f01250, 155M+ dispatches past of_core_init with
ZERO forward printk — NOT a hang; 153/200 unique PCs = real-but-glacial progress). FIX (boot_x86.rs):
switched CNTVCT to ICOUNT-style VIRTUAL TIME — advance a `VIRT_NOW` accumulator by a FIXED
VIRT_TICKS_PER_BLOCK=64 per dispatched block (every 16 dispatches: +1024) instead of RDTSC, so one
HZ=250 tick (96000 ticks @24MHz) fires every ~1500 blocks → handler is a small fraction → no storm.
host_tsc/host_virtual_count/TSC_BASE/TSC_HZ now dead (kept). Confirmed working: same Mountpoint-cache
point now at guest `[0.285s]` vs `[7.66s]` wall-clock (~27× less guest-time per unit progress = far
fewer ticks). NO rendering downside — every timing source (sched_clock/vsync/choreographer/udelay)
derives from the same counter so they scale together + stay self-consistent; only a ch67 production
fingerprint nuance (guest clock drifts from real wall-clock under TCG; irrelevant to bring-up,
reversible). Boot b0hbj1tc6 validating whether printk now continues PAST of_core_init to /init instead
of going silent. If it STILL goes silent past of_core_init with no printk → of_core_init is a GENUINE
hang (cyclic unflattened DT / sysfs loop), investigate separately; if it sails to /init → timer
overhead WAS the wall.
**RESULT: virtual time WORKED (boot progresses through do_initcalls) but a NEW hang surfaced — and
of_core_init was a RED HERRING.** With virtual time the boot still went silent past Mountpoint-cache
for 74M+ dispatches (197 guest-sec), 0 soft-lockups, 100/120 unique PCs = real-but-stuck. Diagnosed
with **`initcall_debug ignore_loglevel`** cmdline (prints every initcall; last unpaired `calling X` =
hang) — DEFINITIVE TOOL for "which initcall hangs". CULPRIT = **`init_kprobe_trace`** (kernel/trace/
trace_kprobe.c) — the kprobe-tracing initcall BLOCKS ON A WAIT (hot PCs all idle/scheduler/RCU
0x8eb-0x8f0, NOT a tight loop) that never completes under the DBT (RCU grace period / kprobe insn
patching sync; NOT a stop_machine-multi-CPU issue — guest is cpu_count=1, "SMP: Total of 1"). The
prior trace initcalls (trace_events_synth_init, bpf_event_init) RETURNED fine, so it's kprobe-specific.
FIX (cmdline, no rebuild, no hotpatch): **`initcall_blacklist=init_kprobe_trace`** (init/main.c always
parses it; skips the named initcall — kprobe tracefs interface is debug-only, not needed for boot).
Boot bwwj0a82l validating: if it now reaches /init → done; if the NEXT tracing/RCU initcall hangs too
→ it's systemic, disable the whole ftrace/kprobe class via kernel rebuild (which is needed anyway for
DMABUF_HEAPS_SYSTEM + simple-framebuffer). REUSABLE: `initcall_debug ignore_loglevel` +
`initcall_blacklist=name1,name2` is the go-to for any hanging-initcall under the DBT. Tracing/ftrace/
kprobes/bpf-events are a known DBT-pain class (self-modifying code, BRK breakpoints, RCU-tasks waits)
and SHOULD be config-disabled for production anyway (ch65/security).
**★★★ MILESTONE 2026-06-17: the NEW simpledrm/GCC kernel (6.1.79) now BOOTS TO /init + MOUNTS /system
— first time EVER.** After blacklisting init_kprobe_trace the boot ran through ~900 initcalls (late net/
PCI/clk/regulator) and reached: `EXT4-fs (pmem0): mounted filesystem without journal` → `VFS: Mounted
root (ext4) readonly on device 259:0` → `Freeing unused kernel memory: 3264K` → `Starting init:
/etc/init … error -13` (the EXPECTED fallback before /bin/init→/system/bin/init). /init then EXECUTED
userspace: real syscalls captured (getpid nr=0xac, mmap len=0x60000→0x7f8aec8000). So the new
display-capable kernel matched the old clang kernel's depth (userspace running). The `[null] svc nr=0
x30=0` lines are a RED HERRING — they're the ZERO-INITIALIZED syscall-ring slots dumped by the [null]
near-NULL/user-range fault diag (boot_x86.rs:3121), not real syscalls. CURRENT front-line: /init startup
is SLOW/kernel-heavy. Disasm (use Image_simpledrm, base 0xffffffc008000000 — NOT ./Image which is the
OLD clang kernel!) of the fault elr 0xffffffc008eaedd0 = a **__clear_user loop** (`sttr xzr,[x0]; add
x0,#8; subs x1,#8; b.hi`) zeroing a big user mmap region, demand-paging each 4KB page (faults advance
0x7f8ae2b038→0x7f8ae33e94, esr translation-fault-L3 = NORMAL anon demand paging, just slow under TCG ~1
fault round-trip/page). After clear_user the dispatch is all-kernel-PC, ~22-55K/s, no new syscalls yet —
either still demand-paging or early linker/init CPU work. This is now the SHARED userspace grind (NEON/
crypto/fault-delivery) toward SurfaceFlinger — same as the old kernel, and those DBT fixes are
kernel-independent so they apply. NEXT: remove `initcall_debug` (verbose, slows earlycon) keep
`initcall_blacklist`; let /init grind; watch for the next real UD2/TranslateFail/SIGILL or zygote/SF.
The 4 session fixes (timer-DTB, 2MB-align, virtual-time, kprobe-blacklist) took the new kernel from
frozen-in-start_kernel to userspace.
**NEXT BLOCKER (pinned, NOT yet fixed): SLUB/qspinlock DEADLOCK in the mmap path.** After /init runs,
the kernel SOFT-LOCKS on `init:1` (PID 1): `watchdog: BUG: soft lockup - CPU#0 stuck for 22→100s!
[init:1]` + secondary `BUG: workqueue lockup` (a kworker can't run because PID1 hogs the 1 CPU).
Backtrace: `___slab_alloc ← kmem_cache_alloc_bulk ← mas_alloc_nodes ← mas_preallocate ← __vma_adjust
← __split_vma ← do_mas_munmap ← mmap_region ← do_mmap ← ksys_mmap_pgoff` (/init called mmap → VMA
split → maple-tree node bulk-alloc → SLUB). DISASM of the spin (Image_simpledrm, base
0xffffffc008000000): dominant PCs 0x8319800 (=arch_local_irq_restore, 44×) + a **qspinlock acquire
slowpath** at 0x831cc00: `yield; ldr x0,[x25]; tbnz w0,#0,loop` — spinning on a lock word [x25] whose
bit0 (LOCKED) NEVER CLEARS. So a context took a slab spinlock (n->list_lock) and never released it →
single-CPU deadlock (the holder is stuck — likely the hung kworker, possibly in the earlier
__clear_user demand-paging or its own atomic spin). ROOT = a DBT atomics/store-ordering bug. CANDIDATES
(in order): (1) **qspinlock unlock store-release `stlrb wzr,[lock]`** not clearing the locked byte; (2)
**cmpxchg_double / CASP** — NOTE CASP (128-bit paired CAS, used by SLUB freelist) is a DECODE GAP:
decode_ll_sc_or_cas (load_store.rs:393) handles single CAS (bit23=1,bit21=1) but CASP (bit23=0,bit21=1,
Rt2=11111, bit31=0) falls to the LL/SC-pair branch and hits `if pair && size<0b10 → Err(Reserved)` →
would TranslateFail — BUT no TranslateFail was seen, so the kernel is on the LL/SC LDXP/STXP path, whose
128-bit cmpxchg_double may mis-compare; (3) a store to the lock that the walker doesn't make coherent.
NEXT DIAGNOSTIC (two-pass store-trace, the proven method): capture [x25] (lock addr) at the spin, then
trace ALL stores to it — if the unlock store happens but bit0 stays set → store/atomic bug; if no unlock
store ever happens → the holder is stuck (find it). Also: IMPLEMENT CASP properly (decode+lift+lower as
a 128-bit compare-swap via two 64-bit cmpxchg or a runtime helper) since it's a real gap regardless.
The atomics bug is KERNEL-INDEPENDENT (DBT-side) so it blocks any kernel + is core correctness (ch65).
Boot cmdline now has `initcall_debug ignore_loglevel initcall_blacklist=init_kprobe_trace` — REMOVE
initcall_debug (slows earlycon) once stable, KEEP the blacklist.
**FIX APPLIED (validating): AtomicCas WIDTH BUG.** lower_int.rs AtomicCas lowered the compare as
`emit_cmp_rr64(rd, re)` ALWAYS 64-bit. But `rd` (loaded old) is zero-extended to the access width by
emit_w_load (movzx/mov32), while `re` (expected, a guest reg) can carry STALE upper-32 bits (the DBT
doesn't always zero-extend W-writes — same root as the LSRV bug). So a 32-bit (`atomic_t`) CAS — used by
qspinlock fast/slow paths AND SLUB tid — spuriously mismatches whenever expected's upper bits differ →
the lock/freelist state machine corrupts → PID1 deadlocks in ___slab_alloc. FIX: width-correct compare
— size 8→cmp_rr64, 4→cmp_rr32, 1/2→movzx re into SCRATCH1 then cmp_rr32 (the following `mov SCRATCH1,new`
is a plain MOV so it preserves the cmp flags into the cmov). Also fixed the SAME bug in AtomicRmw
{S,U}{max,min} (cmp_rr64→cmp_rr32 for size!=8); Set/Clr/Add/Eor/Swp were already fine (emit_w_store only
writes the low `size` bytes so dirty upper bits of rv don't reach memory or the returned old). Translator
77 tests pass, x86 build clean, initcall_debug REMOVED (blacklist kept). Boot bjnrr0br5 validating: if
/init clears ___slab_alloc (no soft-lockup on init:1, more syscalls, Android 2nd-stage) → CAS width was
the deadlock; if still stuck → do the store-trace on the qspinlock word [x25] + implement CASP. CAS
width is a real correctness fix regardless. REUSABLE LESSON: any DBT compare/op on a sub-64-bit atomic
MUST be width-masked because guest W-regs aren't guaranteed zero-extended.
**CAS FIX DID NOT CLEAR THE DEADLOCK — real cause PINNED to SLUB cmpxchg_double (128-bit LL/SC).**
init:1 still soft-locks at [297s]. Store-trace at the qspinlock PC 0x831cc00 MISSED (0 stores, never
hit) — that's only the rarely-taken slab list_lock SLOWPATH. The REAL spin (from [pcr] at the cap) is
0x831f0xx-0x831f3xx = ___slab_alloc's `__cmpxchg_double_slab` redo loop (0x831f094 → `b 0x831f094` @
0x831f1e8). DISASM (Image_simpledrm base 0xffffffc008000000): the kernel has BOTH cmpxchg_double paths —
LSE `caspal x0,x1,x2,x3,[x20]` @ 0x831f120 (PATCHED OUT) and LL/SC @ 0x831f248: `prfm; ldxp x1,x0,[x20];
eor x1,x23; eor x0,x28; orr; cbnz skip; stlxp w1,x24,x3,[x20]; cbnz retry; dmb`. The [pcr] PCs confirm
the LL/SC path runs (0x831f248/260/268 present, NOT caspal). x20=&slab->freelist, x23:x28=expected
old freelist:counters (from the prior `ldp x23,x28,[x22,#0x20]` @ 0x831f0d8), x24:x3=new. On 1 CPU this
MUST match+commit first try → so it's a DBT bug: (a) ldxp reads a DIFFERENT host PA than stlxp writes
(walker read-vs-write coherence → store invisible → livelock), (b) the ldp-read expected ≠ in-memory
value (stale/corrupt), or (c) the counters bitfield (`ubfx x0,x0,#0x10,#0xf` @ 0x831f0ec + bfi) is
miscomputed → wrong new value. NEXT-BOOT trap (LIVE NOW, boot b14kufx6x): pc==0x831f248 one-shot dumps
[cmpxchg] x20/exp(x23:x28)/new(x24:x3) + walks x20 for READ and WRITE PA + reads mem[x20]/[x20+8] via
aether_mmu_xlate → if rpa!=wpa = coherence bug; if mem!=exp = stale ldp; if all match = ldxp/stlxp
exec bug. FIX OPTIONS once known: implement CASP (single-instr 128-bit CAS, sidesteps LL/SC; the kernel
already has the caspal path — would need ID_AA64ISAR0.Atomic to advertise LSE so it patches caspal in),
OR fix the LL/SC ldxp/stlxp coherence. The qspinlock at 0x831cc00 (yield;ldr[x25];tbnz bit0) is the slab
list_lock slowpath, NOT the primary spin. Diagnostic trap is in boot_x86 dispatch loop (remove after).
**★ OPERAND-TRAP RESULT (boot b14kufx6x): cmpxchg + walker are CORRECT — the SLAB STATE is corrupt.**
[cmpxchg] dump at pc==0x831f248: x20=0xfffffffe006f8060 (vmemmap struct slab), exp_lo=0x0 (freelist=NULL),
exp_hi=0x80100010, new_lo=0x0, new_hi=0x00100010; **mem_lo=0x0 mem_hi=0x80100010 (mem==exp!) rpa==wpa
(0x7e4f8060)**. So: (a) rpa==wpa → NO read/write PA coherence bug; (b) mem==expected → ldp/ldxp read
correctly → the 128-bit LL/SC cmpxchg MATCHES + COMMITS fine. The deadlock is NOT the cmpxchg. The
counters 0x80100010 decode to inuse=16/objects=16/frozen=1 = a FULL slab (no free objects) on the
PARTIAL list. The 3 trapped cmpxchgs are DIFFERENT slabs (0x6f8060/0x80a0/0x8620, ~0x14000 iters apart),
each succeeding (unfreeze frozen→0) but each FULL (freelist=NULL, inuse==objects) → ___slab_alloc keeps
acquiring full slabs, none has a free object → infinite loop in get_partial/redo. ROOT = higher-level
SLAB ACCOUNTING/LIST corruption from an EARLIER DBT bug: a slab that became full wasn't removed from
n->partial, OR `inuse` was over-counted (a free that should decrement inuse didn't), OR the partial-list
next-pointer is circular. The corrupting op is in the slab ALLOC/FREE path (__slab_free uses its own
cmpxchg_double + the bitfield inuse computation `ubfx x0,x0,#0x10,#0xf` + bfi @ 0x831f0ec). This is the
SAME CLASS as the old dcache corruption (a miscompiled store/atomic writing wrong slab metadata).
NEXT (next session): trap the FREE path's cmpxchg_double (find where a slab's inuse hits ==objects
wrongly, OR where a full slab is left on n->partial), OR trace stores to a specific slab's counters
across its lifetime. The diagnostic cmpxchg trap (pc==0x831f248, 6 dumps) + MAX_ITERS=130M are LEFT IN
boot_x86 for continuation; restore MAX_ITERS=2_000_000_000 + remove the trap once fixed. 5 fixes landed
this session (timer-DTB, 2MB-align, virtual-time, kprobe-blacklist, CAS-width); the new display-capable
kernel boots frozen-start_kernel → /init + /system mount → userspace; this slab-corruption deadlock is
the one remaining wall before the userspace grind to SurfaceFlinger resumes.
**★★ ROOT CAUSE PINNED (self-cycle catcher in aether_mmu_store: record self-pointer stores value==va-8
in vmemmap with storing-PC in slab region 0x831xxxx):** the corrupting store is **`str x0,[x19,#8]` @
PC=0xffffffc00831e640** (`slab->next = x0`, x19=slab) in **put_cpu_partial**. Caught: va=0x...73a788
(slab+8), val=0x...73a780 (=slab, MATCHES the deadlock slab from the chain walk), count=2 (rare, NOT
noise — the narrowed filter excluded 178K INIT_LIST_HEAD self-inits @ 0x8ef region). DISASM: every path
to 0x831e640 sets `x0=#0` via **`movz x0,#0`** (raw 0xd2800000) in the predecessor block (e.g. Block C
`0x831e624: movz x0,#0; 0x831e628: b 0x831e640`). So slab->next SHOULD be NULL — but x0 entering the
0x831e640 block was `slab` (= the func's first arg, still in x0), i.e. the `movz x0,#0` DID NOT PERSIST
x0=0 across the block boundary. MovWide lift is CORRECT (opc=0b10 MOVZ → v_res=const_i64(0);
write_reg(rd,v_res)). HYPOTHESIS: a register whose value is a CONSTANT (const_i64) and is LIVE-OUT (used
only by the SUCCESSOR block, not within its own block — `movz x0,#0; b` writes x0 then branches, x0 not
read locally) is NOT materialized+spilled to ctx[rd] at block exit → ctx[0] keeps the stale value
(slab). count=2 fits: most movz results are used locally (get a reg + spill); a constant-live-out-only
def is the rare case. NEXT: examine the block-exit register-commit / spill in regalloc+lower_int — does a
guest-reg write of a CONSTANT value get an `emit mov [ctx+rd*8], imm` even when the value has no later
in-block use? If DCE/liveness drops the const-live-out def, that's THE bug — fix = treat all guest regs
as live-out at block boundaries (or always commit guest-reg writes to ctx). VERIFY via at_exec_proof:
two-block `movz x0,#0;b` then `str x0,[x19+8]` with x0 pre-set non-zero → store must write 0 not x0.
This single regalloc/spill fix likely also explains other rare/intermittent corruptions (the old
"std::string frame-zeroing RET-to-0", dcache). HIGH-VALUE, kernel-independent core-correctness fix.
**UPDATE: exec-proofs PASS in isolation — bug is PRESSURE/IRQ-specific, not the simple path.** Added
at_exec_proof tests `movz_liveout_only_commits_to_ctx` (movz x0,#0 with x0 unused in-block) and
`movz_then_branch_commits_to_ctx` (movz x0,#0; b) — BOTH PASS (ctx[0]=0 committed). Verified statically:
MovWide lift correct, ConstI64 lowering handles spilled dst (dest_work+store_dest), WriteGpr always
stores ctx[reg] + is side-effecting (DCE keeps it), Store lowering uses src_in (handles spilled val),
read paths correct. So the codegen is right in isolation. Yet the live boot has ctx[0]=slab at the
0x831e640 block entry (the str reads it correctly → stores slab). So the PREDECESSOR block (movz x0,#0
@ 0x831e624 Block C, or the 0x831e63c fall-through) left ctx[0]=slab — only under the REAL conditions
(high register pressure in put_cpu_partial x19-x28 live → spills, AND/OR a timer IRQ injected between
the movz-block and the 0x831e640-block). count=2 = very rare timing/pressure. NEXT (boot bqolixc65):
block-entry trap at 0x831e640 when x0==x19 (self-cycle imminent) dumps the recent block-PC ring =
PREDECESSORS. If predecessor = 0x831e624 (movz block) → that movz's commit was lost (spill/IRQ); the
ring also shows if an IRQ vector (0x...8011xxx) ran between. THEN: reproduce with a high-pressure
exec-proof (16+ live values forcing x0/const0 spill across a block boundary) OR check IRQ inject/restore
of ctx[0] across the put_cpu_partial blocks. The tb-size=512 QEMU accel tweak is now in run-x86-auto.py
(1.2-2x). 5 session fixes hold; new kernel at /init+userspace; this slab self-cycle (put_cpu_partial
0x831e640 ctx[0] stale) is the one wall left.

## ═══ 2026-06-17 (later) — LSRV+ptp VALIDATED; new blocker = IRQ/scheduler spin ═══
The LSRV W-form fix + ptp BUG-skip are LIVE-VALIDATED: the new GCC simpledrm kernel now boots WAY
past the old blockers — through srcu_init, "LSM: Security Framework initializing", "SELinux:
Initializing", vfs_caches_init ("Mount-cache hash table entries", "Mountpoint-cache hash table
entries") — i.e. deep into start_kernel, far beyond anything before. Then it SPINS: watchdog killed
it as INFINITE_LOOP at iter 0xa500000 (172M, +134M dispatches, no new printk for 600s).
DIAGNOSIS (sampled spin PCs, disassembled @ correct file offset = VA − 0xffffffc008001000):
the hot cluster is the IRQ/softirq/scheduler subsystem — a per-CPU `atomic_add` LL/SC helper @
0xffffffc008ef1e90 (`ldxr w2,[x1]; add; stlxr w3,[x1]; cbnz w3,retry` — uses LL/SC not LSE since
ID_AA64ISAR0.Atomic=1; StoreExclusive status is hardcoded 0=success so the loop itself exits — NOT
the spin) + 0xffffffc008f0126c (reads per-CPU via tpidr_el1, calls irq/softirq fns 0x8ef21a0/
0x8ef1d80) + 0xffffffc008f01250 (`mrs x0,sp_el0; ldr x0,[x0]; tst w0,#2` = TIF_NEED_RESCHED check;
`msr daifclr,#3` enables IRQ). So a CALLER loops 134M× invoking the scheduler/IRQ path. KEY CLUE:
ALL printk timestamps are `[0.000000]` — TIME IS NOT ADVANCING → a timer-IRQ storm (tick fires too
often) OR NEED_RESCHED stuck-set → start_kernel never finishes. mmio counts low (gicd=0x13d) so it's
NOT a GIC-MMIO IRQ storm — timer EOI/ack is via ICC_* SYSREGS, consistent with a generic-timer
storm. NOTE the recurring far=0x3300000000 esr=0x96000004 (only 65 faults, NOT the spin). The OLD
clang kernel passed this point (it reached /init), so this is new-kernel-specific code hitting a DBT
timer/IRQ-emulation gap. NEXT DIAGNOSTIC (focused): trace the generic-timer path — is CNTV_CVAL
honored vs CNTVCT advancing too fast (RDTSC-based, "throttled timer every 16 blocks" per memory)? Is
the timer IRQ (PPI 27) re-firing immediately after EOI? Dump CNTVCT/CVAL + the IRQ-inject count at
the spin. Candidate fixes: throttle CNTVCT advance, honor CVAL compare, or rate-limit the PPI-27
inject. boot_x86 hotpatches were also cleaned this session (the 4 stale old-kernel band-aids removed;
only a guarded file-offset ptp BUG-skip @ file 0x154219c remains — applied cleanly, confirmed).

## ═══ 2026-06-17 — ★★ DCACHE OOPS ROOT-CAUSED + FIXED: LSRV W-form bug ═══
The new GCC simpledrm kernel's `__d_lookup_rcu` Oops (iter ~0x700000, early kernel) is FIXED.
ROOT CAUSE: the **LSRV W-form `lsr w4, w11, w4`** (variable right shift, 32-bit) operated on the
FULL 64-bit Xn instead of masking to 32 bits. `x11` = qstr hashlen (hash in low 32, string **LEN in
high 32**, from `ldp x11,x14,[x1]`); `d_hash_shift`=15 (CORRECT — verified). `w11>>15` should be
`0x2fe13f6b>>15 = 0x5fc2`, but the DBT did `x11>>15 = 0xc2fe13f6b>>15 = 0x185fc2` (1.6M) — the len
bits leaked into the bucket index → OOB read past the 131072-entry hashtable → adjacent heap holds
leftover UTF-16 string data → "ptr = string" corruption Oops. NOT store corruption, NOT a shift
mis-computation (both RULED OUT by host exec-proof: `ilog2(2^17)=17`, `32-17=15`, all correct).
FIX (`lift/mod.rs` `Shift{!sf}` LSL/LSR + ROR arms): `And Rn, 0xFFFFFFFF` before the shift — the old
code's "read_reg returns zero-extended Wn" assumption is FALSE when Rn was last written by a 64-bit
load (ldp/ldr X). Other W-form shift sites on 64-bit-loaded values had the same latent leak.
EXEC-PROOF: `at_exec_proof::lsrv_wform_masks_operand_to_32bit` (0x5fc2 correct vs 0x185fc2 buggy).

METHOD that cracked it (record for reuse): TWO-PASS runtime trace under the "fix-before-boot" rule.
(1) Confirmed the symptom statically: kernel printk "Dentry cache hash table entries: 131072" + RAM
518MB → table is 2^17, shift should be 15. (2) Disassembled `alloc_large_system_hash` (Image file
0x151d0e4) + `dcache_init` (0x1520c94) by finding the printk/string refs via PC-relative ADRP deltas
(file-offset == VA-offset since both share the kernel text base 0xffffffc008001000), then HOST-EXECUTED
the exact shift instructions via `tests/at_exec_proof.rs translate_straight_line + enter_block` → proved
the shift computation correct. (3) Added a LOAD trap in `aether_mmu_xlate` (loads read inline via
returned PA, so read `*(pa)` in the runtime + match a UTF-16 pattern, BOTH byte alignments —
chars-in-high `0x6400650069006600` AND chars-in-low `0x007300660066004e`) + snapshot guest x3/x4 →
the bucket was 0x18ad87 (1.6M) >> table → OOB confirmed → pointed straight at the `lsr w4,w11,w4`.
All diagnostic instrumentation REMOVED (load trap, x3/x4 capture, kind=10 dump); MAX_ITERS back to
400M. Translator 34 groups green. (Helper fns left dead_code in mmu.rs/lower_int.rs/boot_x86.)

## ═══ 2026-06-17 (cont'd) — REAL /system/bin/init EXECUTING; deepest run ever ═══
Three decisive results this session (all test-validated; first two live-validated):
1. **RET-to-0 ROOT-CAUSED + FIXED (was task #29, the intermittent SIGSEGV killer).** Pre/post-index
   writeback memory ops (`stp x29,x30,[sp,#-N]!` prologue) committed the base-reg (sp) writeback
   BEFORE the access. On a demand-page fault the block re-runs → writeback DOUBLE-applied → sp
   double-decremented → saved x30 lands in the wrong slot / stays 0 → RET-to-0 → SIGSEGV. FIX in
   `lift/mod.rs`: defer writeback — `LiftCtx.pending_wb: Option<(Reg,IrValueId)>` set in
   lift_addr_mode Pre/PostIndex, `flush_wb()` emits it AFTER the memory op (called in all 6 callers
   Ldr/Str/Ldp/Stp/LdpFp/StpFp). LIVE-VALIDATED: exitcode flipped 0x0b (SIGSEGV) → 0x04 (SIGILL),
   init advanced past every prior crash point.
2. **The kernel reaches the REAL Android init via the `/bin`→`/system/bin` symlink — NO `init=`
   needed.** The cmdline (android_handoff.rs ~267) has no `init=`, so the kernel runs its DEFAULT
   chain: `/sbin/init` (ENOENT, silent) → `/etc/init` (EACCES -13: it's Android's *.rc DIRECTORY,
   harmless) → **`/bin/init` = `/system/bin/init`** (the real combined init — `/bin`→`/system/bin`
   symlink) → RUNS. So `Starting init: /etc/init exists but couldn't execute it (error -13)` is a
   NON-issue; do NOT mistake it for failure. (Could add `init=/system/bin/init` to skip the 2 failed
   tries, but it already works — left as-is to avoid a new variable.)
3. **NEON grind cleared 2 more op-groups; init now in genuinely NEW territory (iter past 0x4440000,
   was stuck ~0x3f30000):**
   - **UMINP (+UMin/SMin/SMax pairwise byte)**: `lower_vecpair` (lower_simd_ctx.rs) only had
     `Add|UMax` for byte size → UMINP (bionic strlen zero-byte finder) hit UD2. Generalized the
     per-pair reducer to pminub/pmaxub/pminsb/pmaxsb. Live-validated: init blew past the old strlen
     wall (0x3f23) with 0 UNSAFE.
   - **REV16/REV32/REV64 GENERALIZED**: decode_simd_2reg_misc only decoded REV64 (U=0,op 0b00000);
     REV32 (U=1,op0b00000) + REV16 (op0b00001) fell to AdvSimd→UD2 (bionic byteswap/htonl @
     0x7fb46cf550). Added a `container: u8` field (8/4/2) threaded through SimdRev64→VecRev64
     (decoder/mod.rs, ops.rs, serialize 0x72, lift, lower). lower_vecrev64 now BUILDS the pshufb mask
     algorithmically from (esize=1<<size, container) — verified it reproduces the 3 old REV64 masks
     exactly. Tests rev/uminp added to at13_simd_ctx init_block table. Boot b15p9bpu6 validating.
GRIND DEBUG PROBE (reusable): write tests/zz_probe_blocks.rs that runs each `arm:` word through
pipeline() (decode→lift→lower) under catch_unwind (empty_alloc trips csel debug_assert — ignore) and
prints which word emits the UD2 sentinel [0x0F,0x0B]. Pinpoints the gap instantly. Delete after.

4. **ARMv8 SHA-256 CRYPTO implemented (sha256su0/su1/h/h2).** After UMINP+REV, init advanced to
   iter 0x4440000 and the dispatch loop EXITED via **`[dbt] TranslateFail pc=0x7fb46cf550
   word=0x5e2828a4 kind=1` = `sha256su0 v4.4s,v5.4s`**. KEY INSIGHT: BoringSSL/libcrypto emits SHA
   crypto UNCONDITIONALLY — it does NOT gate on HWCAP_SHA2 (the guest kernel detected only CRC32+RAS,
   NO SHA2 — ID_AA64ISAR0_EL1 ctx slot 51 = 0x0000_1000_1011_0000 has SHA2[15:12]=0 — yet init still
   ran sha256su0). So HWCAP suppression does NOT work; the crypto MUST be executed. TWO bugs fixed:
   (a) DECODE: the 2-reg SHA dispatch mask `0xFFFF_FC00`==`0x5E28_0800` wrongly pinned opcode[16:12]=0
   so ONLY SHA1H matched — SHA256SU0 (opcode 00010) TranslateFailed. Fixed to `0xFFFE_0C00` (opcode
   varies). (b) LOWER: crypto was `emit_nop()` (would compute a WRONG hash). Implemented via a
   RUNTIME HELPER (correctness over fiddly x86 SHA-NI mapping): new `runtime/crypto_rt.rs`
   `aether_crypto_sha256(ctx=R15, packed=kind|d<<8|n<<16|m<<24)` applies the exact ARM ARM pseudocode
   to the guest q-regs in ctx memory. Verified the ARM SHA256H/H2 4-round decomposition maps exactly
   to standard SHA256 rounds; SELF-TEST drives all 4 ops through a full SHA256("abc") and checks the
   published digest (ba7816bf…). New ctx-template IR op `CryptoSha256{kind,d,n,m}` (8-pt plumbing:
   ops.rs def + remap-self list, serialize tag 0x75, dce side-effecting, lift maps 2-reg op2→SU0 /
   3-reg op4→H/op5→H2/op6→SU1, lower_int emit_crypto_sha256_call mirroring emit_hvc_call:
   RCX=ctx,RDX=packed,MMU_SAVE_REGS guard). SHA-1 + AES still fail-loud (Hint→UD2) — implement when
   they block (likely next; BoringSSL/TLS uses AES+PMULL+SHA1). CALL pattern model = emit_hvc_call/
   emit_svc_call in lower_int.rs. Boot bheuipvne validating.

DISPATCH-LOOP-EXIT decode: `[x86] host-mode dispatch loop exited. Halting.` with a `[mmu]` ring of
trampoline VAs (0xfffffffdfdbf…) is NOT the real cause — scroll up for the LAST `[dbt] TranslateFail
pc=… word=…` (decode gap) or `block UNSAFE` (lower gap). The fetch-aborts at 0x7fa5xxx PCs with
streak=1 are NORMAL demand-paging of code pages (resolved each time), not the blocker.

5. **★ DISPLAY-SHOWSTOPPER KERNEL BUILT + BOOTS (simpledrm).** The cert blocker (#45) was the
   SYSTEM_DATA_VERIFICATION→SYSTEM_TRUSTED_KEYRING→certs/extract-cert chain needing host openssl
   (no WSL network). FIX: `scripts/config -d DM_VERITY FS_VERITY CFG80211_REQUIRE_SIGNED_REGDB
   SYSTEM_DATA_VERIFICATION SYSTEM_TRUSTED_KEYRING MODULE_SIG_FORMAT` (safe for bring-up: DT fstab
   mounts pmem0 directly, no verity). Build then cleared, `CONFIG_DRM_SIMPLEDRM=y`. Image = 27 MB
   (uncompressed, GCC `aarch64-buildroot-linux-gnu-` 12.3.0) at ~/gki-src/out/arch/arm64/boot/Image.
   **Repacked into boot.img** via NEW `tools/repack_bootimg.py <in> <Image> <out> [pad]` — v3/v4:
   keeps header cmdline + ramdisk, patches kernel_size@8, drops AVB sig (AETHER bypasses verified
   boot), pads to 64 MiB. The runner's boot.img is `qemu/efi-x86/EFI/AETHER/boot.img` (old clang
   kernel backed up to boot.img.clang-orig.bak). STAGED_BOOT_IMG_SIZE=64MiB holds it; 27 MB kernel
   fits the ~960 MB working RAM. **NEW KERNEL BOOTS through the DBT**: "Booting Linux on physical CPU
   … Linux version 6.1.79 … aarch64-buildroot-linux-gnu-gcc 12.3.0". Version is 6.1.79 (vs the orig
   boot.img's 6.1.60-android15) — NEWER patch level, but HAS the Android stack: ANDROID_BINDER_IPC=y,
   BINDERFS=y, ASHMEM=y, DMABUF_HEAPS=y, DRM_SIMPLEDRM=y, FB=y. ⚠ TODO for the display phase:
   CONFIG_DMABUF_HEAPS_SYSTEM is OFF (gralloc needs /dev/dma_heap/system) + CONFIG_LOCALVERSION=""
   — enable DMABUF_HEAPS_SYSTEM in the next kernel rebuild (incremental, most objects cached). To
   resume the kernel build: ~/kbuild_resume.sh (scripts/config + olddefconfig + make -j8 Image), log
   ~/kbuild.log. Userspace grind is kernel-INDEPENDENT (same system.raw bionic/libcrypto/init), so
   switching kernels doesn't change the NEON/crypto gap order — only kernel-side gaps may differ.
   STILL TODO for a frame: simple-framebuffer DT node (kernel.rs build_android_dtb) pointing at an FB
   region + AETHER scanout to the GOP/std-vga FB (boot_x86::FramebufferInfo{base,width,height,
   pitch_px,bgr_format} captured pre-EBS; GOP FB PA stays identity-mapped in OVMF's CR3 which the DBT
   walker uses — point the FB IPA at the GOP FB PA + add to the MMU window so SF's pixels land in
   QEMU's display). WSL VM wedges under QEMU's 8.7 GB (32 GB box) — run kernel builds with QEMU OFF.

6. **NEW-KERNEL GRIND (GCC-codegen gaps differ from clang). Two found:**
   - **PRFM (register offset)** `prfm <prfop>,[Xn,Xm]` (0xf8a06a90, size=11/opc=10/V=0) decode→NOP
     in load_store.rs decode_register_offset (mirrors the unsigned-offset PRFM NOP). GCC emits this
     form heavily; clang used the unsigned-offset form. Fixed → boot advanced 0x4b→0x700000.
   - **★ BLOCKER (new-kernel, UNRESOLVED): dcache corruption Oops @ __d_lookup_rcu+0x4c, iter
     0x700000.** `Internal error: Oops: 0x96000005` (data abort, translation fault L1) in the VFS
     dentry RCU hash walk: `ldr x1,[x1]; cbz x1; ldur w10,[x1,#-4]` faults — **x1 = 0x6400650069006600**
     (NOT a pointer; it's a UTF-16-like "fied" string w/ interleaved nulls, shifted 1 byte). So a
     dentry's d_hash.next (or the hashtable bucket head) holds STRING data = heap corruption.
     VERIFIED the lookup's own instructions ALL decode CORRECTLY (ldp x11,x14,[x1]=0xa940382b,
     ldr x1,[x3,x4,lsl#3]=0xf8647861 → RegOffset Uxtx shift3, and x1,x1,#~1=0x927ff821 → AndImm
     imm=0xfffffffffffffffe CORRECT, lsr x12,x11,#32=0xd360fd6c → Bfm opc2 immr32 imms63, ldur
     w10,[x1,#-4]=0xb85fc02a). So the bug is an UPSTREAM mistranslated STORE during dcache population
     (the interleaved-null UTF-16 pattern → suspect a 16-bit-stride store, possibly EFI/ucs2 string
     handling or a NEON memcpy variant the GCC kernel uses). Disasm of __d_lookup_rcu is at Image
     file offset 0x377d3c (Code pattern 12000989 14000003 f9400021 b4000461 b85fc02a). NEXT DIAGNOSTIC:
     two-pass store-trace — mmu.rs has `aether_arm_ebpf_store_trace(lo,hi)` + VMM_TRACE ring (1024:
     VA/PA/VAL/SIZE/PC) + `aether_arm_ebpf_store_value_max`. Pass 1: capture the faulting dentry's
     d_hash node ADDRESS (the x1_old before `ldr x1,[x1]` — add a trap that dumps it at the Oops).
     Pass 2: arm the store trace over [dentry-0x100, dentry+0x100], re-boot, find the store (PC +
     value + size) that wrote the UTF-16 bytes into the next-pointer slot → that PC's guest insn is
     the mistranslated store. NOTE the userspace gaps (crypto/NEON) are SHARED with the old kernel —
     this dcache bug is KERNEL-side + new-kernel-only. boot.img.clang-orig.bak = old working clang
     kernel (no simpledrm) if a fallback is needed. tools/repack_bootimg.py swaps kernels.
     **UPDATE — store-trap INCONCLUSIVE, corruptor is NOT an 8-byte store.** Built a value-pattern
     trap (mmu.rs is_utf16_store_pattern + force_vmm_record kind=9 + aether_fpstore_trace for the
     FP/vector path, since Vec128/F64/F32 stores write INLINE via movdqu/movsd and BYPASS
     aether_mmu_store — lower_int.rs:1716 — so the integer trap can't see them; emit_fpstore_trace =
     MMU_SAVE_REGS-guarded CALL after the inline store; boot_x86 loop-exit dumps kind=9; MAX_ITERS
     temp 7.5M). RESULT: caught 176 integer 8-byte stores (all page-ish 0x2000-0x7000 = false
     positives) but ZERO multi-char-string stores, integer OR FP. CONCLUSION: 0x6400650069006600 is
     LEFTOVER UTF-16 heap data — the bug is a MISSING/wrong hash-insertion next-pointer write
     (n->next=h->first in hlist_bl_add_head) OR sub-8-byte stores OR an OOB bucket index, NOT a
     single 8-byte store. Oops reg dump: x3=0xffffff803d300000 (dentry_hashtable base), x4=0x185fc2
     (bucket idx = hash 0x2fe13f6b >> ~9; valid iff table ~8M entries, else OOB), x5=0xffffffc00983e000
     (adrp VALID). Shift via ldr w4,[x5+0xca0] + lsr w4,w11,w4 (Image off 0x377d74/0x377d78). ALL
     diagnostic instrumentation REMOVED (MAX_ITERS back to 400M; the FP trap added a heavy per-store
     CALL); helpers left dead_code for reuse. NEXT: two-pass — (1) at the Oops capture the corrupted
     node ADDRESS (x3+(x4<<3) if first iter), (2) force-record ALL store sizes to that exact address;
     OR instrument hlist_bl_add_head. REVERTED to the old clang kernel (gzip, boots to userspace) for
     autonomous shared-gap progress; new simpledrm boot.img saved = boot.img.simpledrm-gcc.bak.
Kernel build for the display gate: resumed in WSL with DRM_SIMPLEDRM+FB configs folded in (~2800 obj),
but `wsl --shutdown` was needed (WSL VM wedges under QEMU's 8.7GB — 32GB box, memory contention; run
the build in a window with QEMU stopped). Still blocked on `certs/extract-cert.c: openssl/bio.h` —
olddefconfig re-enables SYSTEM_TRUSTED_KEYRING; no WSL network for libssl-dev (task #45).

## ★★ GATE PASSED 2026-06-16 — /system MOUNTED (PMEM pivot) ★★
The virtio approach was a DEAD END: the staged GKI kernel `.config` has CONFIG_VIRTIO_MMIO/
BLK/PCI all UNSET — `mmio[other]=0` proved the guest NEVER touched the virtio-mmio window. But
it HAS **CONFIG_OF_PMEM=y / LIBNVDIMM / ND_PFN / ND_BTT**. PIVOT: stage `system.raw` as a PMEM
block device. Live boot log (com1.log) shows the gate:
```
nd_pmem namespace0.0: unable to guarantee persistence of writes   (expected: volatile region)
init: [libfs_mgr] superblock s_max_mnt_count:65535,/dev/block/pmem0
EXT4-fs (pmem0): mounted filesystem without journal. Quota mode: none.
init: [libfs_mgr] __mount(source=/dev/block/pmem0,target=/system,type=ext4)=0: Success
init: Switching root to '/system'
```
**How it works (5 pieces, all landed, builds clean, 1317 hv + translator tests pass):**
1. **`qemu/run-x86-auto.py`** — `-device loader,file=qemu/images/system.raw,addr=0x300000000,
   force-raw=on`. QEMU's generic loader native-memcpys the 3GB ext4 image into guest RAM at
   machine init (NO virtio, NO DMA loop). Also: QMP socket timeout 1s→120s (3GB load delays the
   QMP greeting past init) + kill QEMU on handshake failure (a timed-out QMP previously left
   QEMU running detached — it still booted to mount, but locked com1.log).
2. **`hypervisor/src/android_handoff.rs`** — `PMEM_SYSTEM_PA=0x3_0000_0000` (12 GiB),
   `PMEM_SYSTEM_SIZE=0xC000_0000` (3 GiB == system.raw). 12 GiB chosen to clear the translator
   **JIT cache + bump arena at 8 GiB (0x2_0000_0000 — PDPT slot 8)** — my first pick (8 GiB)
   COLLIDED with the JIT cache (it still mounted, but corruptly). default_dtb_config sets
   cfg.pmem_base/size + fstab dev=/dev/block/pmem0.
3. **`hypervisor/src/kernel.rs build_android_dtb`** — root-level `pmem@<base>{compatible=
   "pmem-region"; reg=<base size>; volatile;}` (of_platform_default_populate -> of_pmem ->
   /dev/pmem0). New AndroidDtbConfig fields pmem_base/pmem_size (0=omit; ARM main.rs + tests
   pass 0). fstab system dev changed vda -> /dev/block/pmem0.
4. **`aether-translator/src/runtime/mmu.rs`** — SECOND disjoint guest-PA window:
   `aether_mmu_set_window2(base,size)` + WIN2 OR'd into `in_window` (the primary handoff window
   can't cover the disjoint 12 GiB PMEM region). 0/0 = disabled (ARM + tests).
5. **`hypervisor/src/boot_x86.rs`** — KEY x86 fact: Android DBT lifted code runs **host-CALL in
   VMX-ROOT** (NOT VMRUN/EPT — see lines ~2719/2725), so its loads go through AETHER's CR3, and
   OVMF identity-maps ONLY the low 4 GiB. New `host_pt_map_identity_1g(base,count)` writes
   1-GiB-leaf PDPTEs into PML4[0]'s EXISTING PDPT (free slots 12..15 — no new page alloc; CR0.WP
   dance like host_pt_make_handoff_rw). The `[p3]` block (was virtio enum/self-test, now removed)
   calls set_window2 + host_pt_map_identity_1g + a sanity read of the ext4 superblock magic at
   PMEM_SYSTEM_PA+0x438 (logs `[p3] pmem window2 base=.. ext4_magic=53 ef` — proves loader staged
   it AND the host-CR3 map derefs the high region). `read_to(idx,lba,count,dst_pa)` added to
   virtio_blk_pci.rs (direct-DMA, UNUSED now — loader path won; kept as fallback).

**CLEAN-12 GiB blocker (deterministic) = VMAP-stack walker fault, FIX IN FLIGHT:** the clean
12 GiB build (no JIT collision) reaches "init: init first stage started!" + reads the DT fstab,
then enters a nested-abort LOOP: pc cycles the EL1h sync vector (real_vectors 0xffffffc008010800
+0x200), each `stp x0,x1,[sp]` faulting (esr=0x96000045 write translation fault) on the kernel's
VMAP exception stack at far=0xffffff80_3eea_xxxx (VA_BITS=48; vmalloc region, NOT linear map).
ROOT CAUSE: guest RAM window was only 306 MiB — the UEFI alloc was RELIABLE for just 256 MiB
(GUEST_RAM_ALLOC_SIZE) and the probe BORROWED ~50 MiB of un-tagged pages past it; those borrowed
top pages carry sub-page UEFI holes (writes silently drop → the kernel's vmalloc PTE / vmap
backing page reads back 0 → walker reports translation fault → nested abort on the exception
stack itself → runaway loop). The 8 GiB run dodged it via a different UEFI window placement.
My PMEM changes are ADDITIVE and cannot cause a kernel-VA fault. **FIX (user-approved "bigger
window first"):** boot_x86.rs `GUEST_RAM_ALLOC_SIZE` 256→512 MiB. Confirmed live: alloc succeeded
at 0x5be00000, window grew 306→**562 MiB** (size 0x23200000), NPT+DTB+dispatch-window all track
it (derived from the same probed `region_size`). Validation boot in flight. If 562 MiB still
fault-loops, escalate: raise TOP_SAFETY_MARGIN, or stage guest RAM HIGH (fixed PA, fully
QEMU-backed, no holes) via host_pt_map_identity_1g like the PMEM region. NOTE: heap BSS is 1.5 GiB
(lib.rs HEAP_SIZE=3*512MiB) — can't shrink (leaks ~KB/cold block over the full boot); 512 MiB
guest fits below the q35 ~2.75 GiB PCI hole alongside it, 1 GiB does not (contiguity).

**Post-gate (second-stage) — NEW GATE = DISPLAY STACK (user, 2026-06-17):** after mount,
`init: Switching root to '/system'` then `Unable to move mount at '' to '/system': Invalid
argument` -> `Kernel panic: Attempted to kill init! exitcode=0x7f00` (init exit 127). AOSP
switch_root.cpp calls `mount(mnt_dir,'/system'+mnt_dir,MS_MOVE)`; the empty source means bionic
`getmntent()` returned an empty `mnt_dir` (a `/proc/mounts` sscanf-%n parse the DBT mis-executes)
-> `mount("",..)`=EINVAL -> botched switch_root -> execv(/system/bin/init) fails -> exit 127.

**PIVOT (in flight): system-as-root, skip the ramdisk + switch_root.** debugfs on system.raw
proved it's a SYSTEM-AS-ROOT image: root has `/init`->`/system/bin/init` (symlink, target exists,
3.17MB), `/system/`, `/bin`/`/etc` symlinks, and mount-point dirs (/dev /proc /sys /vendor /data).
So boot it DIRECTLY as root, bypassing the failing ramdisk first-stage init. Changes (all gated by
`android_handoff::BOOT_SYSTEM_AS_ROOT=true`): (1) prepare_android_handoff SKIPS setting
initrd_start/end so the kernel mounts root= instead of running the ramdisk /init; (2)
default_dtb_config cmdline += `root=/dev/pmem0 rootwait ro androidboot.force_normal_boot=1`. Kernel
mounts pmem0 ext4 as /, execs /init -> /system/bin/init (the real combined init), no switch_root.
WSL has debugfs/dumpe2fs (`wsl.exe -e debugfs -R 'ls -l /' /mnt/d/AETHER/qemu/images/system.raw`)
— use it to inspect the image.

**VALIDATED 2026-06-17: system-as-root WORKS.** `VFS: Mounted root (ext4) on device 259:0` then
kernel exec's `/system/bin/init` (the REAL combined init — bypasses ramdisk switch_root entirely).
`/etc/init error -13` is just the kernel trying default init paths (/etc/init is a dir) before
/init. Then init SIGILL'd (exitcode=0x04) on a DBT instruction gap: **USHLL** (`block UNSAFE ->
inject undef at pc=0x7fb7b80700`; bionic NEON hash routine). decode_simd_shift_imm returned the
coarse AdvSimd→UD2 for the ENTIRE shift-imm family.

**FIXED: USHLL/SSHLL/USHLL2/SSHLL2 (shift-left-long, widening).** Full pipeline added mirroring
SHRN: decoder SimdUshll (dp_simd_fp.rs decode_ushll, routed from decode_simd_shift_imm opcode
0b10100) + IR VecShiftLong (ops.rs, serialize tag 0x6F, dce, remap list) + lift + lower_simd_ctx
lower_vecshiftlong (pmovzx/pmovsx for low half, punpckh-with-zero for high-half unsigned; psllw/
pslld/psllq by shift; signed-high + esize4-high fail-loud) + lower_int ctx-delegation list. Test
ushll_shift_left_long_no_ud2 (at13_simd_ctx.rs). All translator tests pass. Validation boot in
flight. NOTE: SHL/USHR/SSHR also fall to AdvSimd in decode_simd_shift_imm (have VecShift IR but
NOT lowered in lower_simd_ctx — line ~79 fail-loud list) — wire those next if they block.

**NEON GRIND PROGRESS (2026-06-17, each validated by init advancing):**
- USHLL/SSHLL (done, validated: pc 0x7fb7b80700 → 0x7f9e30b734).
- EXT (vector extract; done, validated: advanced past 0x7f9e30b734). decode_simd_extract now
  typed → IR VecExt (serialize 0x70) → lower_vecext (palignr for .16b; punpcklqdq+palignr for .8b;
  added emit_palignr 66 0F 3A 0F). Test ext_extract_no_ud2.
- UMLAL/SMLAL/UMLSL/SMLSL/UMULL/SMULL (integer multiply-long; done, in-flight validation). TWO
  parts: (1) DECODER BUG FIX — the 3-different dispatch mask 0x9F208C00 pinned bit15=0, dropping
  EVERY multiply-long opcode (1xxx) into a fatal TranslateFail; changed to 0x9F200C00. (2) decode_
  simd_3diff now emits typed SimdMulLong for opcodes 1000/1010/1100 → IR VecMulLong (serialize
  0x71) → lower_vecmullong (pmovzx/sx widen + pmullw[.8b→.8h]/pmulld[.4h→.4s] + paddw/d|psubw/d for
  MLAL/MLSL; pshufd 0x0E for the high `2` variant; size=2 .2s→.2d fail-loud). Test
  mul_long_no_translatefail_no_ud2. All translator tests pass.

GRIND METHOD (proven, repeatable): boot → `grep 'inject undef at pc='` (UD2) or `grep TranslateFail`
(decode fail) → capstone-decode the dumped `arm:` words (`python -c capstone`) → identify the
unsupported op → add decode/lift/lower + a no-UD2 test mirroring an existing op → rebuild → reboot.
The block dump shows 24 ARM words + host bytes + UD2 host-offset; the first AdvSimd/Hint op in lift
order is the UD2.

**BOOT WATCHDOG (user-requested 2026-06-17): `qemu/grind_boot.sh` + `qemu/boot_watchdog.sh`.**
Launch every boot via `bash qemu/grind_boot.sh` (background) instead of raw run-x86-auto.py — it runs
the boot AND an independent stuck-detector, then prints a self-contained report (watchdog verdict +
next UD2/TranslateFail/panic + iter). The watchdog kills QEMU (→ runner exits → grind loop
re-invoked) on: FROZEN (iter marker unchanged FROZE_SECS=150s), INFINITE_LOOP (iter raced +33M
dispatches but ZERO new kernel/init lines for LOOP_SECS=360s — catches the vmap-stack fault storm
where serial flows so SETTLE_S never fires), or WALL_TIMEOUT (HARD_WALL=1800s, covers runner/QMP
wedging). TERMINAL states (UD2/panic) are left to the runner's own exit. Kill = `taskkill //F //IM
qemu-system-x86_64.exe` (Git Bash). Verdict → qemu/_boot_verdict.txt. boot_watchdog.sh can also be
run standalone against an already-running boot.

**NEON GRIND ops done (8 op-groups this session, each validated): USHLL/SSHLL, EXT, UMLAL(+3diff
mask fix), REV64, LD1R(+no-offset Rm!=0 reserved fix the fuzz caught), MLA/MLS, SCALAR-FP
(UCVTF/SCVTF via new FpCvtIntScalar IR carrying an IrValueId src lowered in IntLower; FMUL/FADD/
FSUB/FDIV/FMIN/FMAX via FpBin in lower_simd_ctx; FCMP/FCMPE via FpCmpN branchless ucomiss→ARM NZCV;
+ a LATENT FCMP-DISPATCH-MASK BUG fixed: 0xFF200C00→0xFF20FC00, the old mask left bit13 unpinned so
the 0x..2000 target could never match and every FCMP fell to Reserved). The FpScalar{raw} lift arm
now re-decodes FP 2src/compare/int-convert into typed ops. init PCs advanced to 0x7f8fa70b08.** init PCs advanced
0x7fb7b80700→0x7f9e30b734→0x7f871d777c→0x7fa928f77c→(MLA boot in flight). LD1R = Load(zero-ext)+
VecDupGpr (reused existing ops, decode+lift only). MLA/MLS = lower_vecbin Mla/Mls arms (pmullw/
pmulld + paddw/d|psubw/d, H/S only). LDP-Q already works.

**KERNEL REBUILD (background, for the display SHOWSTOPPER) — WSL HAS NO NETWORK.** apt + git clone
in WSL FAIL ('Network is unreachable'). WORKAROUND: the Windows/Bash side HAS network. Clone via
Windows git → `D:\AETHER\gki-src` (branch is now `deprecated/android15-6.1`, NOT android15-6.1) +
curl a Bootlin aarch64 toolchain (`_aarch64_tc.tar.bz2`, aarch64--glibc--stable-2024.02-1) — both
to Windows paths WSL reads via /mnt/d. Then BUILD in WSL: `make ARCH=arm64 CROSS_COMPILE=<bootlin>/
bin/aarch64-linux-gnu- O=out` with qemu/kernel.config + CONFIG_DRM_SIMPLEDRM=y (+ simple-framebuffer
DT node AETHER scans out to QEMU GOP/std-vga) → make Image. Log: D:\AETHER\_gki_clone.log. GCC
build of GKI may need clang-only configs disabled (CC_IS_CLANG/LTO_CLANG/etc). Only path to a frame.

**KERNEL BUILD LAUNCHED 2026-06-17 (compiling, ~30min -j8).** Prereqs DONE: toolchain
~/aarch64--glibc--stable-2024.02-1 (Bootlin GCC 12.3.0 — PREFIX IS `aarch64-buildroot-linux-gnu-`
NOT aarch64-linux-gnu-), GKI src ~/gki-src (1.5G, via `git --git-dir=/mnt/d/AETHER/gki-src.git
archive HEAD|tar -x` — the WSL re-clone from the bare repo failed 'invalid index-pack'; git archive
worked). Build = ~/kbuild.sh (log ~/kbuild.log): base=staged qemu/kernel.config, GCC-ify via
scripts/config (-d LTO_CLANG/CFI_CLANG/SHADOW_CALL_STACK/CC_IS_CLANG/RUST/KCSAN/UBSAN/KASAN/
GCC_PLUGINS/MODVERSIONS/MODULE_SIG/TRIM_UNUSED_KSYMS) + enable DRM/DRM_KMS_HELPER/DRM_SIMPLEDRM/
DRM_FBDEV_EMULATION/FB/FB_SIMPLE/FRAMEBUFFER_CONSOLE/SYSFB_SIMPLEFB → olddefconfig → make O=out -j8
Image → ~/gki-src/out/arch/arm64/boot/Image. WHEN BUILT: cp to qemu/Image + add a simple-framebuffer
DT node (compatible="simple-framebuffer", reg=<fb_pa size>, width/height/stride/format=a8r8g8b8) in
kernel.rs build_android_dtb + allocate FB region + AETHER scans it out to QEMU GOP/std-vga. Iterate
kbuild.log if GCC build fails.

- UMLAL validated: init advanced 0x7f9e30b734 → 0x7f871d777c (UD2). 4 ops, each advancing init.

**IMMEDIATE NEXT GAP (confirmed, ready to implement): REV64.** UD2 block @ 0x7f871d777c starts
with `rev64 v3.8b, v5.8b` (0x0e2008a3) — REV64 reverses byte order within each 64-bit lane. Decode
path = decode_simd_2reg_misc (opcode 0b00000, U=0; add a typed SimdRev + IR VecRev). LOWER: pshufb
with a per-lane reversal mask — but the ctx-template lowerer has no constant pool, so materialize
the 16-byte pshufb mask in two GPRs (low lane bytes [7,6,5,4,3,2,1,0], high [15..8]) → movq to an
XMM (mask byte i = source index for result byte i), then `pshufb Vn, mask`. For .8b (q=false)
only the low lane + D-form fixup. Same block also has `ld1r {v3.4s}` (LD1R load-replicate — next
after REV64) and `ldp q3,q6` (should already work). `tools/`: capstone decode via
`python -c 'from capstone import *...'`.

NEXT walls (after the NEON grind clears init): /vendor not mounted (HALs/gralloc/drm_hwcomposer
live there — need a 2nd pmem region for vendor.raw at 15 GiB, contiguous with system → window2
covers [12,16) GiB, host_pt_map slots 12-15), SELinux policy load, services, SurfaceFlinger.

**DISPLAY-FRAME SHOWSTOPPER (kernel-level):** the staged GKI kernel (qemu/kernel.config) has DRM
CORE only — DRM=y, KMS_HELPER, TTM, GEM_SHMEM, MIPI_DSI, PANEL, BRIDGE — but ZERO leaf display
driver: no SIMPLEDRM, no VIRTIO_GPU, no MSM, no VKMS, no CONFIG_FB. No virtio transport either
(MMIO/PCI unset). system_dlkm/lib/modules is EMPTY (no .ko). GKI ships GPU drivers as vendor
modules for REAL Adreno — they can't bind to emulated nothing. So a literal rendered frame needs
the GKI kernel RECOMPILED with CONFIG_DRM_SIMPLEDRM=y (+ a simple-framebuffer DT node AETHER scans
out to the QEMU GOP/std-vga display) OR CONFIG_DRM_VIRTIO_GPU=y + virtio transport. This is a
separate workstream (kernel source + aarch64 cross-compile; source not in repo). Reaching
SurfaceFlinger's STARTUP (the SW display stack) is doable via the NEON grind; an actual frame is
gated on the kernel rebuild. Display gate is multi-session; TCG ~11min/boot.

**NOT committed** (user hasn't asked). Branch sandbox/aether-translator.

## User decisions (2026-06-16)
- Backend = **on-demand block driver** (AETHER drives QEMU virtio-blk-pci, serves sectors live
  to the guest virtio-mmio block model). User cares about FPS/perf — but disk is read-mostly +
  page-cached, so it is NOT the FPS bottleneck (DBT throughput / ch66 is).
- Partition model = **pragmatic bring-up**: direct devices, AVB OFF, no super/liblp, no
  slotselect. DT fstab (read first by /init) overrides the ramdisk fstab.aether.

## Images: USB **E:\EFI\AETHER\** (sparse Android) → raw at **D:\AETHER\qemu\images\**
`tools/simg2raw.py` (magic 0xed26ff3a; chunked DONTCARE zeros). Raw: system 3.0GB ext4,
vendor 1.0GB ext4, product 512MB ext4, userdata→f2fs (DROPPED — sparse declared 77GB, latemount,
not needed for /system). boot.img/vendor_boot.img have the real /init + fstab.aether (ramdisk
identical content to staged). vbmeta*.img = AVB (unused, bypassed).

## DONE this session (all committed-ready, builds clean)
1. `tools/simg2raw.py` — sparse→raw converter.
2. `qemu/run-x86-auto.py` — attaches images as modern `virtio-blk-pci,disable-legacy=on`
   (system=vda dev4, vendor=vdb dev5, product=vdc dev6) when `qemu/images/*.raw` exist.
3. **`hypervisor/src/virtio_blk_pci.rs` (NEW)** — host virtio-blk-pci read-only driver:
   **legacy CF8/CFC** config I/O (ECAM @0xB0000000 returned 0xFFFF in AETHER's VMX-root ctx;
   CF8/CFC port I/O works — `out dx,eax`/`in eax,dx` inline asm), virtio-modern cap parse,
   reset→ACK→DRIVER→features(VERSION_1)→FEATURES_OK→queue0 setup (static BSS split rings; PA==VA
   in VMX-root identity map)→DRIVER_OK. `read(idx,lba,count,dst)` = 3-desc chain (hdr/data/status)
   + notify + busy-poll used.idx. **VALIDATED: init()=3 disks, disk0 (system) cap=0x600000 sectors
   = exactly 3GB.** So enumeration + feature-neg + queue setup + BAR-MMIO access all WORK.
4. `virtio_blk.rs` — `MemoryBackedSource.pci_disk` (-1=RAM, >=0=PCI disk); `register_pci_backed`;
   read_sectors routes to `virtio_blk_pci::read` when pci_disk>=0 (cfg x86).
5. `kernel.rs build_android_dtb` — added `/firmware/android/fstab` node: system →
   `dev=/dev/block/vda`, ext4, `wait,first_stage_mount` (NO logical/avb/slotselect). (x86 path
   uses build_android_dtb, NOT build_production_android_dtb — that's why DT fstab was missing.)
6. `boot_x86.rs` — `[p3]` block: enumerate PCI disks, register disk0(system) on the virtio-mmio
   backend. Bus-scan dump confirms dev4/5/6 = 0x10421af4.

## BLOCKER hit on the mount run (2026-06-16) — KPTI trampoline EL1-vector UD2 storm
The /system-mount validation boot did NOT reach the mount — it died at iter ~74.7M with a
`block UNSAFE storm at pc=0xfffffffdfdbfba00` BEFORE "first stage started". Chain:
`[exc] DATA ABORT -> EL1 vector=0xfffffffdfdbfba00 far=0x7fdca8d024 esr=0x96000007` (EC=0x25
EL1 data abort, DFSC L3, read), curEL=1, elr=0xfffffffdfdbfbc0c (the kernel was executing the
EL0-sync KPTI trampoline). It read USER addr 0x7fdca8d024 which is unmapped (L3 desc=0) → EL1
abort → vectored to trampoline+0x200 (EL1h-sync) = 0xfffffffdfdbfba00, which reads ALL-ZERO ARM
(UDF) → "inject undef" storm → halt. The trampoline page's EL0-sync slot (+0x400=0xbc00) WORKS
(elr there executed), but the EL1-sync slot (+0x200=0xba00) is zeros — same page, so the page
GENUINELY has zeros at the EL1 vector offset. In real Linux the KPTI trampoline either branches
EL1 slots to the real `vectors` (kernel VBAR seen elsewhere = 0xffffffc008010800) OR the
trampoline is written to never fault. So the ANOMALY is the trampoline ACCESSING a bad/unmapped
user addr (0x7fdca8d024) — corrupted guest state (likely the intermittent std::string RET-to-0
corruption, or a demand-paging gap in the trampoline window). This + the intermittent corruption
is the same instability cluster. NEXT-SESSION FIX OPTIONS: (a) when injecting an EL1 same-EL
abort while VBAR==KPTI-trampoline, redirect to the real `vectors` (0xffffffc008010800) since the
trampoline EL1 slot is unusable; (b) root-cause why the trampoline reads 0x7fdca8d024 (corrupted
user-context ptr) — tie to the std::string corruption; (c) ensure demand-paging maps the user
page the trampoline reads. The Phase 3 disk path is UNTESTED end-to-end because the boot dies
before the mount — but the driver ENUMERATION is proven (disks=3, system cap=3GB).

## 2026-06-16 — Trampoline blocker FIX implemented (validating)
`exceptions.rs inject()` now redirects EL1-source (cur_el!=0) exceptions away from the KPTI
trampoline's zero EL1 vector slots to the REAL kernel-image vectors. Mechanism: snapshot
`REAL_VECTORS_EL1` (AtomicU64, no unsafe under deny(unsafe_code)) whenever VBAR top32 ==
0xFFFFFFC0 (kernel image); when an EL1-source abort is injected with a non-kernel-image
(trampoline, e.g. 0xFFFFFFFD) VBAR, vector to `REAL_VECTORS_EL1 + offset` instead. EL0-source
(0x400+) untouched (trampoline lower-EL slots are valid). Translator exceptions tests 11/0,
x86 build clean. Boot b6ex7uxm9 validating whether the 0xfffffffdfdbfba00 UD2 storm is gone and
/init reaches the mount. NOTE: this is a band-aid for the SYMPTOM (the kernel shouldn't fault in
the trampoline at all — the underlying unmapped-user-addr fault may be the intermittent
corruption). If the kernel's real do_page_fault resolves it → boot continues; if it SIGSEGVs →
cleaner panic (still progress vs UD2 storm).

## GPU SR-IOV verified (haiku, 2026-06-16): CORRECT, 1 minor bug
gpu_sriov.rs verified correct on all 9 properties (SR-IOV cap walk, VF-enable order
NumVFs-before-CTRL+DSB, MaxVFs check, VF BDF math, SMMU STE words1-7→DSB→word0, barriers,
QUALCOMM 0x17CB vendor, unsafe safety); 1316 hv tests pass. ONE bug: GpuSrIovGate.vf_bars_mapped
requires BOTH VF0+VF1 to have BARs (loop 0..AETHER_GPU_NUM_VFS at ~line 492-502), but the spec
(lines 168-170) + sibling network_passthrough.rs (only checks Android VF0) say VF0-only → gate
can FALSELY FAIL if VF1 (future Windows) lacks BARs. FIX: loop only VF0 / `return NoVfBarsFound`
if VF0 has no BAR (match network code). Low priority (doesn't block boot).

## 2026-06-16 — Trampoline fix VALIDATED ✅ ; new blocker: DT fstab parse (slotselect)
Boot b6ex7uxm9: the 0xfffffffdfdbfba00 UD2 storm is GONE (0 occurrences), /init now reliably
reaches "init first stage started!" — the trampoline EL1-vector redirect WORKS, instability
cleared. /init even FOUND the DT fstab node I added: `init: [libfstab] Using Android DT directory
/proc/device-tree/firmware/android/`. BUT the parse then fails:
`[libfstab] Error updating for slotselect` → `ReadFstabFromFileCommon failed (/fstab.aether)` →
`ReadDefaultFstab(): failed to find device default fstab` → `Failed to read vbmeta partitions`.
Host DTB build tests pass 22/0 (FDT structurally valid; the "OF: fdt CRC check failed" is the
benign /sys/firmware/fdt re-CRC, NOT fatal — /init read the dir fine). So the issue is
ANDROID fs_mgr's slotselect transform erroring on my DT fstab even though my `system` entry has
NO slotselect flag — likely fs_mgr requires a slot-suffix/boot-config context. NEXT-STEP FIXES
to try: (a) add `androidboot.slot_suffix=` or a default to the kernel cmdline so the slotselect
transform succeeds; (b) check exact Android fs_mgr_update_for_slotselect logic for this AOSP
version (why it errors with no slotselect entries) — maybe it needs ro.boot.slot_suffix set OR
the fstab node needs a different property; (c) alternatively fix the boot.img ramdisk
`/fstab.aether` read path (the file IS in the ramdisk per cpio dump — why does
ReadFstabFromFileCommon fail to load it? maybe path/encoding). The Phase 3 disk path is STILL
untested e2e (blocked before mount), but driver enumeration + trampoline fix are solid wins.

## 2026-06-16 — ★ on-demand DMA path PROVEN + slotselect + AVB cleared
Progress chain (all boot-validated):
- slot_suffix fix: added `androidboot.slot_suffix=_a` to the cmdline (android_handoff.rs ~228) →
  "Error updating for slotselect" GONE (build is A/B per fstab.aether; fs_mgr needs a slot ctx
  even though our DT entry is non-slotselect).
- AVB: `init: Failed to read vbmeta partitions` is NON-FATAL (0 panics) — /init proceeds past it.
- **DMA WORKS**: boot-time self-test `virtio_blk_pci::read(disk0, lba=2, 1)` returned ok=1 with
  `sb[0x38..0x3a]=0x53 0xEF` = the EXT4 superblock magic 0xEF53 read LIVE from system.raw. Full
  path proven: AETHER virtio-blk-pci driver → QEMU DMA → AETHER BSS ring buffer → guest. Disk0
  addrs: common=0xc000000000 (64-bit BAR), notifybase=0xc000003000, notifymult=4,
  descpa=0x140036000 (BSS, VA==PA holds in VMX-root). The earlier "hang at iter 0x4900000" was
  the OLD 200M-spin timeout being slow under TCG, NOT a broken DMA — reduced to 20M.
Diagnostics added: virtio_blk_pci::debug_addrs() + boot self-test in the [p3] block (boot_x86.rs).
NOW VALIDATING (grab b6r57cik5): does /init mount /system end-to-end (EXT4-fs vda mounted)?
If yes = THE GATE REACHED. If a new blocker (DBT gap in ext4 mount, multi-sector read bug, etc.)
→ fix it. Single-device (system→vda) suffices for the /system gate; vendor/product later.

## 2026-06-16 — virtio-blk COMPLETION IRQ fix (the mount hang)
The mount hung (iter frozen at 0x47d0000) NOT because the DMA was broken — expanded boot self-test
proved read(0,1)=read(2,1)=read(0,8)=ok with ext4 magic 0x53EF, so virtio_blk_pci is correct for
single+multi-sector+lba0. The hang was the GUEST in WFI waiting for the virtio-blk COMPLETION
INTERRUPT that AETHER never raised: `emulate_virtio_blk` (mmio_emu.rs:435) called handle_mmio_write
(which pushes the used-ring entry + sets self.interrupt|=0x1) but NEVER called
`aether_gic_raise(VIRTIO_BLK_SPI_INTID=48)`. FIX: after a virtio_blk write, if `be.interrupt != 0`,
raise SPI 48 (level-high, idempotent; guest's handler ACKs via INTERRUPT_ACK). Guest enables SPI 48
(DT interrupts=GIC_SPI 16). x86 build clean. Boot bi9huycae = the GATE attempt.
Also reduced virtio_blk_pci read busy-poll timeout 200M→20M. Boot self-test in [p3] now does
read(0,1)/read(2,1)/read(0,8) + ext4-magic check.

## ═══ END-OF-DAY 2026-06-16 — RESUME HERE TOMORROW ═══
**FARTHEST EVER.** /init is PAST the old exit point (it used to exit(127) at DoFirstStageMount
with no fstab/disk). Now: fstab found, AVB non-fatal, and /init is ACTIVELY EXECUTING the real
ext4 mount of system.img — iter climbing past 0x4930000, qemu cpu 1000s+, varied kernel PCs
(ext4 mount machinery, not a loop). The on-demand disk path is PROVEN (self-test reads ext4
magic 0x53EF off system.raw). NOT yet confirmed: "EXT4-fs (vda): mounted" — the mount is grinding
slowly under TCG (each metadata read = a virtio IRQ round-trip). Grab bji89whxx was watching for
the mount-complete line or the next blocker (whatever it shows is saved in the §NEXT-BLOCKER
section below / appended).

ALL FIXES THIS SESSION (committed-ready, builds clean, NOT git-committed — user hasn't asked):
- exceptions.rs: KPTI trampoline EL1-vector redirect (REAL_VECTORS_EL1) → boot stable thru
  first-stage, the 0xfffffffdfdbfba00 UD2 storm GONE.
- mmu.rs: cross-page gather/scatter bounce buffer (earlier); SCATTER counters.
- decoder/mod.rs + load_store.rs + lift/mod.rs: FP scalar LDR/STR is_fp routing (earlier).
- android_handoff.rs:~228: cmdline += androidboot.slot_suffix=_a (fixes fs_mgr slotselect).
- virtio_blk_pci.rs (NEW): host virtio-blk-pci driver, CF8/CFC config, 20M poll timeout,
  debug_addrs(). virtio_blk.rs: pci_disk source + register_pci_backed.
- kernel.rs build_android_dtb: /firmware/android/fstab node (system→/dev/block/vda, ext4,
  wait,first_stage_mount; no logical/avb/slotselect).
- mmio_emu.rs:435 emulate_virtio_blk: raise aether_gic_raise(VIRTIO_BLK_SPI_INTID=48) after a
  completing write → THE mount-hang fix (guest was WFI-waiting the completion IRQ).
- boot_x86.rs [p3] block: PCI enum + register disk0(system) + boot self-test (read 0/2 + 8-sector).
- qemu/run-x86-auto.py: attaches system/vendor/product .raw as virtio-blk-pci.
- tools/simg2raw.py: sparse→raw (system 3GB/vendor 1GB/product 512MB at qemu/images/).

NEXT SESSION TODO (in priority order):
1. Confirm /system mount completes (EXT4-fs vda mounted) — give the boot enough time (TCG mount
   is slow); if it hangs/errors mid-mount, that's the §NEXT-BLOCKER.
2. If a DBT instruction gap surfaces in the ext4 mount kernel code or second-stage init → fix it
   (the boot→fix loop). Watch for `block UNSAFE`/`TranslateFail`.
3. Perf: the per-read IRQ round-trip is slow under TCG. Consider POLLING completion in virtio_blk
   (process inline, the guest virtio-blk can use VIRTIO_F_RING_EVENT_IDX) OR larger reads. ch66.
4. Multi-device (Phase 3b): add vendor/product (vdb/vdc) once /system mounts — N backends +
   mmio_emu routes 0x0A00_0000+i*0x200 + DTB N virtio nodes + fstab vendor/product.
5. Intermittent std::string RET-to-0 (~50%, non-gating) still lurking — task #29.
6. GPU SR-IOV gate VF1-BAR bug (task #34, cosmetic).

## 2026-06-16 (late) — GPU gate bug FIXED + long mount run launched
- GPU SR-IOV gate bug FIXED (gpu_sriov.rs ~491-502): the VF-BAR loop now maps ALL VFs' BARs but
  gates `vf_bars_mapped` on the ANDROID VF (VF 0 == ANDROID_VF_INDEX) only — VF 1 (future
  Windows) lacking BARs no longer falsely fails Android GPU bring-up. Matches spec + network
  code. 1317 hypervisor lib tests pass.
- LONG MOUNT RUN LAUNCHED: HARD_TIMEOUT=7200 (2h), SETTLE_S=600. Uses the already-built binary
  (all mount fixes). Goal: let the slow ext4 mount finish → `EXT4-fs (vda): mounted` → second
  stage. Watch com1.log for that line + `init: second stage started!` / SELinux policy load.
  If it crosses → /system GATE REACHED. If a new blocker → save + fix next.

## ★★★ §DECISIVE FINDING (2026-06-16) — the guest kernel has NO VIRTIO; use NVMe-over-PCI ★★★
Extracted the user's boot.img kernel .config (kernel is gzip; decompress, find IKCFG_ST → inner
gzip → .config). RESULT:
  CONFIG_VIRTIO_MMIO   = NOT SET   (no virtio-mmio driver!)
  CONFIG_VIRTIO_BLK    = NOT SET   (no virtio-blk!)
  CONFIG_VIRTIO_PCI    = NOT SET
  CONFIG_VIRTIO=y      (core only)
  CONFIG_PCI=y , CONFIG_PCI_HOST_GENERIC=y   (generic PCI host bridge BUILT-IN)
  CONFIG_BLK_DEV_NVME=y                        (NVMe driver BUILT-IN)
=> The ENTIRE virtio-mmio approach is IMPOSSIBLE against this kernel — it has no driver, hence
`other=0` (guest never touched 0x0A00_0000). The virtio_blk_pci host driver / completion-IRQ /
DMA-proof work is all CORRECT but for a device this guest can't speak to.
**TOMORROW'S PIVOT: expose the disk as NVMe on a generic PCI host bridge** (both built into the
guest kernel). The guest's own NVMe driver will enumerate /dev/nvme0n1 and fs_mgr mounts it.
PLAN:
1. DTB: add a `pcie@<base>` / `pci` host-bridge node (compatible "pci-host-ecam-generic") so the
   guest's CONFIG_PCI_HOST_GENERIC driver scans an ECAM window + maps the 32/64-bit MMIO + IO
   ranges + the INTx/MSI interrupt-map. (Model on QEMU virt's `pcie@10000000` node.)
2. NVMe device on that bus: EITHER (a) PASS THROUGH the QEMU disk — add it to QEMU as
   `-device nvme,drive=...` (or keep virtio-blk-pci and pass IT through; but guest has no virtio-
   pci, so use `-device nvme`), expose its ECAM config + BARs into the guest's PCI window via
   Stage-2/EPT so the guest's NVMe driver drives the REAL QEMU NVMe controller directly; OR
   (b) EMULATE an NVMe controller in AETHER (reuse nvme_namespace.rs ch37/avb_boot.rs ch43 NVMe
   queue code) backed by the on-demand disk read path we already proved (virtio_blk_pci reads
   sectors → serve the guest's NVMe IO queue). (a) is less code if PCI passthrough works on the
   DBT path; (b) reuses our proven read path + the existing NVMe spec code.
3. fstab: change `dev=/dev/block/vda` → the NVMe by-name/path (e.g. /dev/block/nvme0n1 or a
   by-name link); the guest's NVMe enumerates nvme0n1.
4. Keep ALL the other fixes (trampoline, slot_suffix, FP-load, cross-page, etc.) — they're
   orthogonal and validated.
Note: the ARM tier ALREADY boots Android off NVMe (ch37 NVMe Namespace, ch43 AVB boot) — that
infra + the x86 boot_x86_avb path are the templates. This is the right, kernel-supported path.

## §REAL-BLOCKER (2026-06-16, CORRECTED after 2h run) — kernel never enumerates virtio-mmio vda
The 2h run (HARD_TIMEOUT=7200) went to iter 0x17d70000 (~400M, no panic/UNSAFE/error) but the
mount NEVER happened. CORRECTED diagnosis (my earlier "mount in progress / just slow" was WRONG):
the [dbt] mmio counter shows **`other=0x0`** = the guest made ZERO accesses to the virtio-mmio
region 0x0A00_0000 — it never even read the device MAGIC. So the guest kernel did NOT probe
virtio_mmio@a000000 → no /dev/vda → /init is stuck FOREVER in
`BlockDevInitializer::InitDevices(...): partition(s) not found in /sys, waiting...` (the fstab
`wait` flag). The ~320M dispatches (78M→400M) were that POLL LOOP, not the ext4 mount. The
completion-IRQ fix + DMA proof were correct but MOOT — the guest never issued a virtio read.
LIKELY CAUSE (log): `init: Unable to open /lib/modules, skipping module loading` → if the user's
boot.img kernel has CONFIG_VIRTIO_MMIO / CONFIG_VIRTIO_BLK as MODULES (=m, in vendor ramdisk /
system/lib/modules) rather than built-in (=y), they're never loaded (no /lib/modules pre-mount,
chicken-egg) → no virtio device. OTHER candidate causes to check: (a) DTB virtio_mmio node reg/
interrupts cells wrong for the root #address-cells/#size-cells (verify root cells == 2/2 and the
node `reg=<0 0x0A000000 0 0x1000>`); (b) the node not matched by the kernel's virtio_mmio driver
(compatible "virtio,mmio" ok, but maybe needs to be on a recognised bus).
TOMORROW — DIAGNOSE THE VIRTIO ENUMERATION (this is the gate now, NOT throughput):
1. Determine if the kernel has virtio built-in vs module: extract the boot.img kernel config
   (CONFIG_IKCONFIG → /proc/config.gz if present, OR `strings vmlinux | grep VIRTIO`, OR check if
   ANY virtio probe message appears). The user's kernel config is decisive.
2. If virtio is a MODULE: options — (a) put virtio_mmio.ko + virtio_blk.ko in the first-stage
   ramdisk + load them in first-stage init (init.rc `insmod` or the kernel cmdline), (b) use a
   block backend the kernel HAS built-in. Check what the kernel built in (e.g. virtio-pci? NVMe?
   the q35 already exposes virtio-blk-PCI to QEMU — maybe pass it to the GUEST via PCI instead of
   re-emulating virtio-mmio, if the guest kernel + DTB have a PCI host bridge).
3. If virtio_mmio is built-in but not probing: fix the DTB node (verify reg/interrupts/cells, add
   `status="okay"`, check root #address-cells/#size-cells; compare against a known-good QEMU virt
   virtio_mmio node).
4. Quick experiment: add a one-shot log when the guest FIRST touches 0x0A00_0000 (or confirm it
   never does) to verify the probe; and dump the built DTB's virtio node + root cells
   (tools: the dump_dtb_for_inspection test writes qemu/test.dtb; decompile it).

## §NEXT-BLOCKER (SUPERSEDED — was wrongly attributed to throughput; see §REAL-BLOCKER above)
The /system ext4 mount is FUNCTIONALLY WORKING and IN PROGRESS but did NOT complete in the
25-min boot window. Single clean run: 1 ExitBootServices, **panic=0, UNSAFEstorm=0, no
TranslateFail, no EXT4 error**. /init reached the mount; iter climbed to **0x4a80000** (~78M =
FARTHEST iter ever; last init: line "Failed to read vbmeta partitions" then kernel-side ext4
mount, no init prints). The boot hit HARD_TIMEOUT=1500 with the mount still grinding. Root cause:
throughput — userspace/mount runs ~3.5K dispatch/s under TCG, and each ext4 metadata read is a
full virtio round-trip (guest issues read → WFI → AETHER virtio_blk → virtio_blk_pci DMA →
aether_gic_raise(48) → dispatcher injects IRQ → guest handler → ACK). The mount reads a LOT
(superblock, group descs, inode tables, then second-stage init binaries from /system).
TOMORROW — pick one or both:
  (A) Just give it TIME: run with HARD_TIMEOUT=5400-7200 (90-120 min). If it completes you'll see
      `EXT4-fs (vda): mounted filesystem` then second-stage init (`init: second stage started!` /
      SELinux policy load / servicemanager). That likely CROSSES THE /system GATE.
  (B) Speed up the virtio-blk completion round-trip (the per-read WFI→IRQ→handler is the dominant
      cost on top of slow TCG): options — (i) inject the virtio SPI IMMEDIATELY in
      emulate_virtio_blk instead of waiting for the next dispatch pending_irq poll; (ii) avoid the
      WFI entirely if the guest polls; (iii) larger guest readahead; (iv) general DBT throughput
      (ch66). (B) also helps the eventual home-screen FPS.
Recommended: do (A) first (a long overnight-style run) to CONFIRM the mount completes + see
second-stage, THEN (B) for speed. No code change is strictly required to reach the gate — just
runtime. Everything is committed-ready; rebuild not needed unless changing the timeout (that's a
runner env var: `$env:HARD_TIMEOUT="7200"`).

## NEXT
- VALIDATE: /init reads DT fstab → mounts /dev/block/vda → guest virtio-mmio reads → AETHER
  read_sectors → DMA from system.raw. Grab buoueoy39 watches the mount (~13 min). DMA round-trip
  (QEMU writes RINGS[0].data BSS PA, AETHER reads) is the unproven piece.
- THEN multi-device: virtio_blk.rs is single global backend; need N backends + mmio_emu routes
  N windows (0x0A00_0000 + i*0x200) + DTB N virtio_mmio nodes + fstab vendor/product (vdb/vdc).
- Expect new DBT instruction gaps in the kernel ext4 mount path + second-stage init.
- f2fs /data deferred (FBE keys); strip fileencryption for bring-up later.
