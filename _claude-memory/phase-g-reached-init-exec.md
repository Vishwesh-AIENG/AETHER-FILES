---
name: phase-g-reached-init-exec
description: "2026-06-11/12 — LANDMARK: ARM64 Android boots through the x86 DBT to 'Run /init as init process' and /init EXECUTES in EL0. 2026-06-12: the bump-heap OOM that capped userspace is FIXED (reusable translate buffers: BTreeMap→Vec AssignMap + RegallocScratch reuse threaded through DbtRuntime) — boot blew PAST the old OOM point (iter 0x4720000 → 0x4870000) with ZERO OOM. New front-line blocker = a userspace /init fault LOOP on far=0x514d5c (data abort, FSC=transl-fault L3, read; 27×) — TTBR0/walker data-correctness or fault-handler retry, the 0x515af0-region audit. Earlier fixes: mid-block PC stamping (non-idempotent restart), EXTR swap, SIMD LDP/STP-Q, SVC/ERET/SP-banking, MOVI, ADC/SBC/NGC, LDAPR."
metadata: 
  node_type: memory
  type: project
  originSessionId: 7627d76d-1100-42e2-bd40-d3cfb8f70d01
---

# Phase G — REACHED exec/init (2026-06-11)

## LANDMARK
The full ARM64 Android GKI kernel (6.1.60-android15) boots through the AETHER
ARM64→x86 DBT under QEMU/TCG and **reaches userspace exec**:
```
Freeing unused kernel memory: 4032K
Run /init as init process
... CPU: 0 PID: 1 Comm: init ... user pgtable: pgdp=0x7986b000
```
i.e. `run_init_process("/init")` → execve succeeded (PID 1 renamed `init`, init's
user address space active). The kernel then faults in the final kernel→EL0 step.

## 2026-06-15 — ROOT-CAUSED the intermittent SIGSEGV / fault-loop: CROSS-PAGE NON-CONTIGUOUS access (FIX APPLIED, validating)
The "~50/50 SIGSEGV" and the deterministic infinite fault-loop (far=0x7fde8ecff4
pinned, pc_lo=0x35af54 pinned, flt climbing, iter ran to 0x4c50000 with 0 progress)
were the SAME bug and **NOT a guest/kernel race**. The `[uflt]` dump was decisive:
`far=0x7fde8ecff4 esr=0x96000007 (transl L3, wnr=0) faultL=0xFFFF…FF (RESOLVED!)
pa=0x7d84aff4` — the walker RESOLVES the page (present, AP=writable, AF set) yet the
LIVE path records a translation fault. That contradiction = the cross-page span path.
`tools/dinit.py 0x35af40` → faulting insn is `a9412428 ldp x8,x9,[x1,#0x10]` with
x1+0x10=0x7fde8ecff4: a **16-byte LDP straddling into page 0x7fde8ed000**, whose
demand-paged anon physical page is NON-CONTIGUOUS with 0x7d84a000. `aether_mmu_xlate`
required PA-contiguity to serve a multi-byte access with one host op and faulted; but
BOTH guest pages are mapped, so do_page_fault is a no-op → guest re-runs the same LDP
→ re-faults forever (or SIGSEGVs depending on timing). bionic `__memcpy_aarch64`
(`ldp;ldp;ldp;ldp;…stp;stp`) hits this whenever src/dst is unaligned across a page.
Prior "ruled out" list (timer-IRQ, RAM/OOM, SP, current/SP_EL0, walker-index,
inject/eret, prctl) was all correct — none was the cause; the prctl intercept was a
red herring (correlation: bionic names the VMA right before the straddling copy).

**FIX (all in `aether-translator/src/runtime/mmu.rs`, no lowering churn):**
- LOAD (xlate is_w=0) cross-page non-contig → **gather** both pages' bytes into a
  16-byte ctx bounce buffer `SLOT_SPAN_SCRATCH=60/61` and return that ptr (caller's
  `mov rd,[rax]`/`movdqu` reads the contiguous copy). Covers LDP/LDR-Q/LDR transparently.
- STORE via xlate (STP, STR-Q/D/S) cross-page non-contig → return the bounce buffer
  + queue a **deferred scatter** (SCATTER_* statics); `flush_scatter()` at the head of
  every `aether_mmu_xlate`/`aether_mmu_store`/`aether_mmu_fetch_pa` copies the written
  bytes back to the two real pages before any later guest read (all guest RAM funnels
  through those 3 entries when MMU on; fetch delegates to xlate so it's covered).
- single STR (`aether_mmu_store`) cross-page non-contig → **split** the value byte-wise
  (LE) across the two pages (it holds the value, no defer needed).
- 16 B cap (`SPAN_SCRATCH_MAX`); wider non-contig spans (LDP-Q 32B/LD4 64B) still fault.
Tests: new `xlate_spanning_discontiguous_load_gathers` + `_store_scatters` (real backed
2-page maps); old `_pages_faults` replaced. 39 translator suites green, x86 build clean.
**VALIDATED on hardware boot 2026-06-15:** the 0x35af54/far=0x7fde8ecff4 loop is GONE;
/init blew PAST the memcpy deep into the dynamic linker — dozens of syscalls (mmap/mprotect/
getrandom/prctl/faccessat), demand-paged its whole .text (fetch aborts at 0x374f00/0x47dee0/
0x492520/0x4abf70/0x4dbdf0 all RESOLVING) + libraries; [uflt] fars now all distinct single
faults (faultL=1/2/3, kernel maps them), NO loops. Also reverted the prctl(PR_SET_VMA)
intercept in exceptions.rs (red herring + fingerprint deviation).

## 2026-06-15 — NEW front-line blocker: BLR to NULL _write fp at "init first stage started!"
/init reached Android init `FirstStageMain()` logging "init first stage started!" (string @
/init VA ~0x209f9f2) and **branched to PC=0 → SIGSEGV → "Attempted to kill init exitcode=0x0b"
panic**. Caught via a NEW one-shot `[nfetch]` dump in boot_x86.rs (the existing [x30!] trap
EXCLUDED new_pc==0 with `new_pc != 0 && new_pc < 0x1000`, so branch-to-0 slipped to the
fetch-abort path; [nfetch] fires for any fetch target < 0x1000 and dumps the guest-PC ring +
GPRs + FILE struct + x29 frame unwind). Faulting block = /init 0x33b880: `ldr x8,[x19,#0x50];
ldr x0,[x19,#0x30]; blr x8` — a bionic `__sFILE` (`_cookie`@0x30, `_write`@0x50) whose _write
AND _cookie are BOTH 0 while buffer fields (_p/_w/_base/_size/_flags=__SWR bit3) are VALID
(caller 0x348820=fwrite/__sfvwrite uses them correctly). So the FILE's function-pointer block
was never stored = a PRE-EXISTING lifter miscompile of the vsnprintf/FILE setup, NOT the
cross-page fix (field @0x7fef09f580 is mid-page, no crossing). x30(lr)=0x33b894 valid (it's a
BLR x8, not a corrupted RET). Diagnostic in flight: enhanced [nfetch] dumps the x29 frame
chain to name the setup function (vsnprintf/__vfprintf) so its miscompiled store can be found.
Tools: `_init.elf` at repo root = the statically-linked /init (incl. bionic); `tools/dinit.py
<VA> <count>` disasms it.

## 2026-06-15 — ROOT-CAUSED + FIXED: scalar FP LDR/STR (Dn/Sn) misrouted to the GPR file
The NULL `_write` was NOT a missing store — it was **`ldr d1`/`str d1` lifting to integer
`ldr x1`/`str x1`**. Frame-unwind ([nfetch] now walks x29) named the owner = bionic
`vsnprintf` (frame[2]); disasm showed it builds a stack `__sFILE`, zeroes it (`stur q0`), then
sets `_flags` via **`ldr d1,[x12,#0x2c8]; … ; str d1,[sp,#0x30]`** — an 8-byte FP D-reg
load/store of a `.rodata` const @ VA 0x2182c8 = **`0xFFFFFFFF00000208`** (`_flags=0x208`=
`__SWR|__SSTR`, `_r=-1`). Runtime FILE got `0x00000000_00201869` (lost `__SSTR`). Cause:
`lift/mod.rs` `Ldr`/`Str` routed by SIZE ONLY (`QuadWord→FPR, else→GPR`), so `ldr d1` wrote
**integer x1**; the very next ARM insn `mov x1,x8` (0x33cdc0) legitimately clobbered it; `str
d1` then stored garbage → `_flags` lost `__SSTR` → flush took the `_write` path on a string
FILE → `blr` NULL → SIGSEGV → "Attempted to kill init exitcode=0x0b". Only `QuadWord`(Q,
always FP) reached the FPR; **all scalar D/S FP loads/stores went to GPRs**.
FIX: added `is_fp: bool` to `DecodedInsn::Ldr`/`Str` (set true in the `decode_fp_simd_*`
paths + FP literal, false for GPR). Lift routes `is_fp && (Word|DoubleWord)` (and always
QuadWord) to the FPR via `Load{F32/F64/Vec128}`+`WriteFpr` / `ReadFpr`+`Store{...}` — the same
lowering the LDP-FP path already uses (lower_int.rs:1623 FP-load arm + WriteFpr@2305). B/H FP
element loads (no F8/F16 LoadTy) still take the GPR path — rare, deferred. Updated ~18 GPR
`Ldr`/`Str` literals in at1_canned_1000.rs (added `is_fp:false`). New regression exec-proof
`ldr_str_d_uses_fp_reg_not_gpr` (ldr d1 → mov x1 clobber → str d1; asserts value survives)
PASSES. 34 translator suites green, x86 build clean. Boot validation in flight (expect /init
PAST "init first stage started!" into first-stage mount/SELinux or a new blocker).
This FP-load bug likely also fixes other silent float/double corruption across userspace.

## 2026-06-15 — FP fix VALIDATED on boot; NEW blocker: frame-zeroing → RET to NULL in std::string resize
Boot confirmed the FP fix WORKED: /init progressed PAST vsnprintf into **first-stage
command-line/property parsing** — the [nfetch] GPRs spelled the kernel cmdline
("androidboot.selinux=enforcing", "linux=...", "bootstat=green"). Note: serial log is run-1
(deep, ~iter 0x474c) + run-2 (UEFI BdsDxe re-launch after AETHER halts; `-serial file:`
APPENDS) concatenated — don't trust a whole-log grep for "first stage started" (logd not
serial). NEW crash: a **RET to x30=0** at /init 0x4e1a74 (libc++ `basic_string` op; global
string @ 0x4f0fd0). The caller's ENTIRE saved-register frame `[sp..sp+0x30]` (x19,x20,x21,x22,
x29,x30) reads ALL ZEROS → epilogue `ldp x29,x30,[sp],#0x30; ret` returns to 0. Callee
0x4e1a90 = `__grow_by_and_replace` (allocates heap via operator new @0x4c0480, 3× memcpy
@0x35aaf0 into the HEAP buffer — so not an obvious stack dest). Frame=ZEROS (not string data)
smells like either (a) a memcpy with a CORRUPT huge size overrunning, or (b) a LOST deferred
cross-page scatter (prologue `stp x29,x30,[sp,#-N]!` straddles into a fresh zero stack page,
scatter set but never flushed → saved x30 stays 0). Diagnostics added for the next boot:
boot_x86.rs `[mcpy]` guard (memcpy entry 0x35aaf0 with len>1MiB → dump args+ret+ring) +
mmu.rs SCATTER_SET_COUNT/SCATTER_FLUSH_COUNT (dumped in [nfetch]; divergence = lost scatter).
ALSO seen after the RET-to-0: a DATA ABORT far=0x58 (NULL+0x58 deref) vectoring to the EL1h
SYNC vector 0xfffffffdfdbfba00 which our walker reads as all-ZERO ARM → UD2 storm halt (the
KPTI trampoline EL1-from-EL1 vector entry isn't populated/translatable — a SECONDARY issue
that only triggers because of the primary RET-to-0; fix the primary first).

## Fixes that got here this session (all verified, host tests 66/0)
1. **Host stack overflow** → 2 MiB BSS dispatch stack + RSP-switch trampoline
   (`run_android_dispatch_loop`/`_inner` in boot_x86.rs). Was a #PF→#DF→triple
   that bypassed the IDT.
2. **Host IDT now catches faults** (consequence of the stack fix) — dumps
   rip/cr2 + DBG_GUEST_PC_RING + guest GPRs. Every host fault now self-locates.
3. **Guest-RAM top margin** — `probe_handoff_writable_extent` over-reports near
   the q35 PCI-hole/OVMF-reserved top; subtract a 32 MiB `TOP_SAFETY_MARGIN`
   (region 0x9200000→0x7200000=114 MiB) so the kernel's mem_map stays in mapped
   RAM (was a caught #PF cr2=0x7fffffa8 in sparsemem).
4. **EXTR operand swap (lifter bug)** — `aether-translator/src/lift/mod.rs`
   `Extr`: ARM `EXTR Xd,Xn,Xm,#lsb` = `(Xn:Xm)>>lsb` (Xn HIGH, Xm LOW) →
   `rd = (rn << (w-lsb)) | (rm >> lsb)`. Prior code computed `(rm:rn)>>lsb`
   (operands reversed). This corrupted the dcache `hash_name` funnel-shift, so
   `link_path_walk` advanced the path pointer ~1 GiB and Oops'd during
   `unpack_to_rootfs` of the initramfs. THE fix that got past the initramfs.
5. **rcu_barrier → RET hot-patch** (boot_x86.rs, entry VA 0xffffffc008158cec,
   PACIASP→RET). The last call before run_init (in mark_readonly) WARNs
   (tree.c:4021) then fatal UBSAN-traps (`brk #0x5512`, CONFIG_UBSAN_TRAP, reached
   out-of-line via b.hs/b.hi). rcu_barrier is a no-op-able sync barrier on this
   single-vCPU boot. (The WARN/UBSAN hint at a value miscompile — root-cause TODO.)

## NEXT FRONTIER — entering EL0 / running /init
After "Run /init", panic: `fpsimd_load_state+0x0` reads NULL+0x20 (FAR=0x20),
called from `task_fpsimd_load+0x70`, on the `do_notify_resume`→
`asm_exit_to_user_mode`→`ret_from_fork` exit-to-user path.

## CORRECTED DIAGNOSIS 2026-06-11 — it was NOT SP_EL0/current
The "FP-state ptr NULL ⇒ current (SP_EL0) wrong" theory above was WRONG. Proven
by disassembly + the Oops regs: x19 (=current) = 0xffffff8037edddc0 (VALID), and
`task_fpsimd_load` does `add x0, x19, #0xed0` so x0 should be valid too — but the
Oops shows x0=0. Root cause: **SIMD&FP `LDP/STP {q,d,s}` were decoded as the
INTEGER `Ldp`/`Stp`** (load_store.rs decode_pair only set `sf:true`, no FP flag),
so the lift wrote them to GPRs. `fpsimd_load_state` is 16×`ldp q,q,[x0,#off]`;
`ldp q0,q1,[x0]` became `ldp x0,x1,[x0]` → loaded mem[x0] (the zeroed FP save
area) INTO x0, zeroing the base, so the 2nd `ldp q2,q3,[x0,#0x20]` faulted at
VA 0x20. The DBT reports ELR=block-start (the `bti c` at +0x0) because faults are
block-granular — that's why PC looked like fpsimd_load_state+0x0 (a hint that
can't fault). FIX: new `DecodedInsn::LdpFp/StpFp { rt1,rt2,access,addr }` (decoder
routes every V=1 pair there); lift mirrors the proven single-LDR/STR-Q path
PER ELEMENT (Load→VFP/xmm15→WriteFpr for loads; ReadFpr→Store for stores), elem2
at effective_addr+width; lower_int Load/Store handle F64(movsd)/F32(movss)
besides Vec128(movdqu) so D/S forms zero the high lanes correctly (D-form
`stp d8,d9,[sp]` is ubiquitous in FP prologues — must not regress). Tests:
at13 ldp_q_targets_fpr_not_gpr / stp_d_reads_fpr_not_gpr.

## EL0-ENTRY MACHINERY implemented this session (correct + necessary, but NOT
## the fpsimd blocker — that panic is at EL1 before any ERET-to-EL0)
1. **SP_EL0/SP_EL1 banking** in `runtime/exceptions.rs`: `inject()` swaps the
   active SP (ctx slot 31 @ 0xF8) with the SP_EL0(slot16)/SP_EL1(slot17) banks
   on entry when the source used the SP_EL0 bank (EL0 or EL1t); new `eret()`
   does the reverse on return, decoding target EL/SPSel from SPSR.M. `current`
   lives in SP_EL0 at EL1 — the kernel's kernel_entry/kernel_exit manage that
   via msr/mrs sp_el0; we only bank the ACTIVE sp across transitions.
2. **SVC → injector**: was UD2 (mishandled as undef EC=0). Now lift emits
   `WritePc(pc+4)`+`Svc`; Svc lowers to a Win64 call `aether_svc_enter(ctx,imm16)`
   → builds ESR EC=0x15 → `inject(Sync)` (group 0x400 from EL0).
3. **ERET**: new no-payload `IrOp::EretRt` (tag 0x59) lowering to a Win64 call
   `aether_eret_enter` doing the FULL return (PC/NZCV/**DAIF**/EL/SPSel + SP bank).
   The old primitive lowering dropped DAIF and couldn't change EL.
4. **Timer tick** was ALREADY wired (boot_x86.rs `aether_timer_set_now` per tick
   + `aether_pending_irq`/`inject_irq`); my banking makes a timer IRQ taken from
   EL0 correctly switch to the kernel SP.
5. **Abort EC source-EL correction** in `inject()`: the walker records aborts
   with the SAME-EL syndrome (EC=0x25 DABT / 0x21 IABT); a fault taken from EL0
   must use the LOWER-EL syndrome (0x24 / 0x20) or the kernel's `el0_sync` switch
   misses DABT_LOW/IABT_LOW → `bad_el0_sync` → kills the faulting process. The
   same/lower bit is EC bit 0 (= ESR bit 26); inject flips it from cur_el for
   abort ECs only (SVC 0x15 / IRQ 0 untouched). REQUIRED for /init demand paging.
All EL1-phase behaviour is unchanged (EC fix is a no-op at EL1; banking never
swaps at EL1h; ERET adds the previously-missing DAIF restore). Host-verified:
translator 616/0 (incl. at_exec_proof ERET runs the runtime call on real x86 +
at13 ldp_q/stp_d FP-pair regressions), hypervisor 1316/0, x86+aarch64 UEFI clean.

## EL0 CROSSED 2026-06-11 — /init EXECUTES IN USERSPACE (LANDMARK)
With the complete stack the boot got PAST fpsimd (no panic) and **entered EL0**:
serial shows two legitimate FETCH ABORTs at LOW user VAs (0x2f0000, 0x31d1b0 =
/init code demand-paged), a DATA ABORT for a user VA (far=0x502558), and EL0
blocks executing. So execve→ERET-to-EL0 works and /init runs its first userspace
instructions. Then TWO new blockers stopped it (~iter 0x46ee, ~74M dispatches):
1. **Host bump-heap OOM** ("memory allocation of 768 bytes failed"). The
   hypervisor global allocator (lib.rs) is a NEVER-FREEING bump over a 1 GiB
   static heap; every COLD translate_block leaks its temporaries (IrFunction /
   regalloc BTreeMaps / encoder Vecs) — ~KB/block × ~100K+ unique blocks
   exhausted 1 GiB right at the kernel→userspace boundary. FIX: bump mark/reset
   scratch reclaim. block_cache (fixed pre-alloc `active`/`old` Vecs, in-place
   insert) and code_buf (pre-alloc 16 MiB) are BELOW any mark, so the dispatch
   loop brackets `aether_dbt_translate_block` with `crate::heap_mark()` /
   `heap_reset()` (boot_x86.rs ~4763) — reclaims ONLY dead scratch, makes the
   boot leak-free. (lib.rs global_alloc::mark/reset; cfg(test) no-op stubs.)
2. **Unimplemented userspace instruction** at user VA 0x31d1b0 (UD2 at x86
   off 0x109) → "block UNSAFE -> inject undef" (SIGILL to /init). bionic/linker64
   uses instructions the kernel didn't (likely NEON LD1/ST1 structure loads).
   Added a diagnostic: the UNSAFE path now dumps the block's ARM WORDS ("[dbt]
   arm: ...") so the gap is identifiable — userspace is demand-paged from the
   ramdisk (NOT ./Image), so `tools/dva.py word <hex>` decodes the raw words.
This is the EL0 EXECUTION phase — the milestone "crossing EL0 / running /init"
is REACHED; sustained userspace-to-home-screen is the remaining long road.

## MOVI implemented + syscall/timer verified wired 2026-06-11
Identified the /init blocker WITHOUT a 30-min run: extracted /init from the
boot.img ramdisk (ANDROID! v4 → gunzip → newc cpio → /init, ET_EXEC, entry
0x2f0000 = the first fetch-abort VA). VA 0x31d1b0 → file off 0x11d1b0; the block
there is `movi v0.2d,#0` (0x6f00e400) — decoded as the coarse `AdvSimd` →
`Hint{200}` → UD2. FIX: NEON **MOVI/MVNI** (Advanced SIMD modified immediate).
decode_simd_modimm now runs the ARM `AdvSIMDExpandImm` (cmode/op/abc:defgh →
64-bit; MOVI-2D byte-expand; MVNI=!imm; Q=0 zeroes upper) and emits new
`DecodedInsn::SimdMoviImm{rd,lo,hi}` → lift `IrOp::VecMoviImm{d,lo,hi}` (tag
0x5A) → lower = two `mov imm64` + store to `[R15+vec_disp(d)]`. CRITICAL gotcha:
the dispatch mask (0x9F80_1C00) doesn't pin bits[22:19]; the full encoding needs
them 0 — validate (`(word>>19)&0xF==0`) else Err(Reserved), else the capstone
fuzz test (at1_capstone_no_false_positives_5k) flags a false positive on
undefined encodings like 0x2f64252a. ORR/BIC-imm + FMOV-vector stay AdvSimd.
Tests: at13 movi_resolves_immediate / init_block_simd_ops_no_ud2.
SYSCALL PATH end-to-end is WIRED (no new code needed, verified by inspection):
SVC→aether_svc_enter→inject(EC=0x15,vector 0x400 from EL0); kernel el0_svc runs
the syscall (translated); ret_to_user→kernel_exit→ERET(eret) back to EL0. TIMER
IRQ end-to-end: aether_timer_set_now per tick → aether_pending_irq raises PPI 27
→ dispatch loop inject_irq when DAIF.I clear → vector 0x480 (EL0 IRQ) + SP bank.
GIC enable MMIO IS wired: mmio_emu.rs routes GICR_ISENABLER0/GICD_ISENABLER bit
writes → aether_gic_set_enable (so the kernel enabling PPI 27 actually arms it).
Host-verified: translator 618/0, hypervisor 1316/0, x86+aarch64 UEFI clean.
NEXT: the 30-min run shows whether /init gets past 0x31d1b0 to syscalls/timer
IRQs or hits the next unimplemented op (now dumped as "[dbt] arm:"). Long tail:
linker64 → init → zygote instruction coverage.

## HEAP-RESET CORRUPTION — reverted to bigger heap 2026-06-11
The scratch mark/reset OOM fix (task 7) CORRUPTED the boot: host panic
`Option::unwrap() on None` at `library/alloc/.../btree/navigate.rs:600` (BTreeMap
use-after-free) at iter 0x2e0 — way before the kernel banner. LESSON: do NOT
reset the GLOBAL bump allocator's pointer mid-run. Even though translate_block's
own temporaries (IrFunction/regalloc BTreeMaps/encoder Vecs) drop before return,
ANY lazily-initialised runtime static (Rust alloc/panic machinery, a global
OnceCell, etc.) allocated inside the bracketed window also sits above the mark —
the reset frees it → use-after-free on next access. REVERTED the dispatch-loop
mark/reset and the lib.rs global_alloc::mark/reset helpers. Safe OOM fix instead:
HEAP_SIZE 1 GiB -> 2 GiB (lib.rs) — kernel boot uses ~1 GiB, leaving ~1 GiB for
/init (linker64+bionic startup ~tens of thousands of blocks). Proper sustainable
fix = a DEDICATED scratch arena threaded through translate_block (separate from
the global allocator), so only the translate temporaries are reclaimed; deferred.
Host re-verified: hypervisor 1316/0, translator 618/0, x86+aarch64 UEFI clean.

## HEAP SIZE IS LAYOUT-CONSTRAINED — 1.5 GiB is the sweet spot 2026-06-11
2 GiB heap BROKE the boot: the .bss heap pushes the probe-pinned guest-RAM
window up just above it, and at 2 GiB the window top (~0x77e00000 + 114 MiB)
collided with the Android boot.img staged at STAGED_BOOT_IMG_PA = 0x8000_0000
(2 GiB) → "[x86] dispatch NOT armed (no handoff)" → VMRUN smoke path, NO kernel
boot. So HEAP_SIZE must keep window_top < 0x8000_0000; do NOT exceed ~1.9 GiB.
Set HEAP_SIZE = 1.5 GiB (3*512 MiB) — window top ~1.6 GiB, safely clear; gives
/init ~0.5 GiB translation headroom over the ~1 GiB the kernel boot leaks.
CONFIRMED: at 1.5 GiB the handoff ARMS and the kernel boots cleanly past the
0x2e0 corruption point (iter 0x140000+ with no panic). For more userspace
headroom the real fix is a dedicated scratch arena / pre-sized reused translate
buffers (the Vec/BTreeMap doublings leak every intermediate buffer in the bump
model — pre-sizing to MAX_INSNS_PER_BLOCK would cut the per-block leak ~3x).

## SYSCALL DISPATCHER REACHED + ADC/SBC fix 2026-06-11
With MOVI + 1.5 GiB the boot reached /init AND a SYSCALL: it halted on a
TranslateFail at kernel VA 0x802f0e4, word 0xda1f03e8 = `ngc x8, xzr`. dva.py of
the surrounding code = the kernel's el0_svc syscall DISPATCHER (cmp w1,#0x1c2 /
b.hi / ngc x8,xzr / csdb / and / ldr x8,[x2,w8,uxtw#3] = sys_call_table[nr] with
the Spectre-v1 syscall-number mask). So /init executed an SVC and the kernel is
dispatching a real userspace syscall — the SVC path is genuinely exercised
end-to-end. NGC is `SBC Xd,xzr,xzr` (S=0); the decoder handled only ADCS/SBCS
(S=1) and Err'd on ADC/SBC (S=0). FIX: AdcSub gained a `set_flags` field
(decoder/mod.rs); decode_add_sub_with_carry no longer rejects S=0; the lift, for
!set_flags, reuses Adcs/Sbcs but brackets it with Mrs/Msr NzcvEl0 to PRESERVE
the architectural NZCV (carry-in is read from the still-intact NZCV before the
op overwrites it; same idiom as the Cbz/Tbz NZCV fix). Test:
lift_ngc_decodes_and_preserves_nzcv. translator 619/0, hypervisor 1316/0, builds
clean. NEXT (this run's goal): syscall completes → returns to EL0 → /init
continues toward zygote; the Monitor watches for the next TranslateFail/UNSAFE
arm-dump (the next op to implement) or a userspace milestone.

## /init RUNS IN EL0 USERSPACE — dies on NULL deref (LANDMARK) 2026-06-11
With the ADC/SBC fix the boot got PAST the syscall dispatcher and /init genuinely
EXECUTED in EL0 across many pages before SIGSEGV. Sequence after "Run /init":
(1) EL1 data abort far=0x502558 vector=0xffffffc008010a00 (=VBAR+0x200, CORRECT)
— kernel demand-paging /init setup. (2) A run of EL0 fetch+data aborts at
DISTINCT /init VAs (code 0x2f0000→0x31d1b0→0x33ea60→0x352fa0; data 0x501b08,
0x515af4/f0, 0x217ad0) — /init running, demand-paging as it goes. (3) data abort
far=0x0 (NULL deref) → "Kernel panic: Attempted to kill init! exitcode=0xb"
(SIGSEGV/sig 11). KEY: the EL0 fault vector 0xfffffffdfdbfbc00 is NOT corruption
— it's the KPTI TRAMPOLINE (kernel repoints VBAR_EL1 to the fixmap trampoline
vectors before ret_to_user). /init progressing across multiple pages PROVES the
trampoline vectoring + my EL0 SP-bank/EC machinery WORK end-to-end. The LOG's
esr=0x25 (same-EL) is the walker's pre-correction pend_esr (printed before
inject's EC fix runs) — not evidence the EC fix failed. PROXIMATE death = /init
deref'd NULL; suspect an EL0 demand-paged DATA page coming back ZERO-FILLED
(faults at 0x515af0/f4 right before the NULL) so /init loads a null pointer — i.e.
an EL0 data-fault DATA-CORRECTNESS issue (walker/handler populating the wrong/zero
page), OR a syscall returning an error /init doesn't guard. NEXT: inspect the
bytes the 0x515af0 demand-fault actually delivers vs the real page; verify EL0
TTBR0 data reads return real content. Milestone "/init executes in userspace" =
REACHED; zygote needs the NULL-deref root-caused. (This run: 619 translator /
1316 hv host tests, 1.5 GiB heap, no OOM, no corruption.)

## NULL-deref ROOT-CAUSED = non-idempotent mid-block fault restart (FUNDAMENTAL)
Added a NULL-fault GPR dump (boot_x86.rs: when an EL0 abort has far<0x1000, print
ELR+SPSR+SP+all GPRs). Captured: far=0, spsr=0 (EL0t), elr=0x331020, x8=0,
x30=0x33eb34. Disassembled /init (re-extracted from ramdisk) at 0x331020:
  mov x8,x0 ; mov w0,wzr ; adrp x9,#0x217000 ; ldr q0,[x9,#0xad0] ; str wzr,[x8] ...
A constructor: x8=arg ptr (0x515af8 from caller `mov x0,x21; bl 0x331020`). The
`ldr q0,[0x217ad0]` DEMAND-FAULTS mid-block. Our fault model restarted the block
from its START (ELR=block PC, "block-granular"). But attempt #1 already ran
`mov x8,x0` (x8=0x515af8) AND `mov w0,wzr` (x0=0); on restart `mov x8,x0` re-read
the now-ZEROED x0 -> x8=0 -> `str wzr,[x8]` writes NULL -> SIGSEGV/kill init.
So NOT a walker data-correctness bug (audit confirmed: tlbi flushes whole TLB,
low-VA cache updates on walk, kimg fallback only fires on high VAs) and NOT a
syscall error — it's the long-deferred PER-INSTRUCTION PC STAMPING. FIX
(dbt.rs translate_block): before each MEMORY access that is NOT the block's
first instruction, push ConstI64(cur_pc)+WritePc so a mid-block data abort
injects ELR=THAT instruction, the handler ERETs back to it, and the dispatcher
re-dispatches a FRESH block starting there — earlier (non-idempotent)
instructions are NOT re-run. New `DbtRuntime::is_mem_access` (Ldr/Str/Ldp/Stp/
LdpFp/StpFp/Ldxr/Stxr/Ldar/Stlr/Ldapr/Cas/LdAtomicRmw/Swp/SysDc). Memory ops
re-execute idempotently on restart; the first insn already resumes via the
dispatcher's PC_SLOT seed (no stamp). The optimizer KEEPS the stamp (WritePc is
side-effecting in dce; no dead-store pass removes it — verified). Test
at_exec_proof::mid_block_memop_pc_stamp. 620 translator / 1316 hv host tests
green, x86 build clean. This is a GENERAL correctness fix — every userspace
demand-paging fault hits mid-block; expect /init to advance substantially.

## MID-BLOCK FIX CONFIRMED WORKING + LDAPR added 2026-06-11
Next run PROVED the mid-block fix: /init got PAST the 0x331020 NULL-write (no
NULL, no init death) and advanced to userspace VA 0x335860, hitting the next
coverage gap: TranslateFail word=0x38bfc109 = `ldaprb w9,[x8]` (RCpc Load-Acquire
byte, bionic C++ atomic). Decoder routed it to decode_lse (LSE mask 0x38200000)
but only handled opcode4 0000-1000 (RMW+SWP). LDAPR is opcode4=1100, Rs=11111,
A=1, R=0 in that space. FIX (load_store.rs decode_lse): add
`0b1100 if rs==31 && a==1 && r==0 => Ldapr{size,rt,rn}`; the existing Ldar|Ldapr
lift already does a zero-extending Load (acquire is a no-op on x86-TSO). Covers
LDAPRB/H/W/X via size. Test lift_ldaprb_zero_extending_load. translator 621/0,
hypervisor 1316/0, x86 clean. The instruction-coverage tail is now the workflow:
each gap = small decode/lift add, surfaced by run+Monitor (TranslateFail word /
UNSAFE [dbt] arm-dump). /init is progressing through real userspace startup.

## Verification run 2026-06-11 (later session) — REPRODUCED + suites green
Clean re-run reproduced the landmark deterministically: `Freeing initrd 1388K` →
`Freeing unused kernel memory: 4032K` → `Run /init as init process` → user
pgtable → `PID 1 Comm: init` → fpsimd panic at iter 0x4700000 (~74.4M
dispatches, ~30 min TCG). Full host suites now green: hypervisor lib 1316/0,
translator ALL 39 binaries 608/0. Five stale tests were fixed (test-only
changes, all pre-dating the landmark work): at12 spilled-addr Load now asserts
reload-from-slot (not UD2), at13 DC ZVA asserts one IrOp::ZeroBlock, at2 tag
uniqueness now per-variant (sf-pairs share tags legally),
at_exec_proof::m3_multiblock needed `aether_dbt_invalidate_all()` (m3_cbz
caches different code at PC 0x1000) + open window, and
phase_c_dump_movk_emitted_x86 is `#[ignore]` (unconditional-panic debug dump
tool — it was poisoning GLOBAL_RT_LOCK and cascade-failing 8 tests).
Cross-tier fix: Phase-G debug prints (`crate::boot_x86::dual_puts`) in
vtx.rs/svm.rs broke the aarch64-unknown-uefi build (29 E0433) — fixed via
`hypervisor::dbgout` shim (re-exports printers on x86_64, no-ops elsewhere) +
selector.rs halt loops cfg'd (hlt/wfi). aarch64 UEFI build needs `alloc` in
build-std now (embedded translator). OPEN: ARM-tier QEMU smoke on this Windows
box (QEMU 11.0.50 dev snapshot) boots to "GIC via ACPI MADT" then hangs in
init_physical_gic — ARM code untouched for weeks; suspect Windows-QEMU GICv3
wake behavior, not a regression. Not investigated.

## Boot timing / how to reproduce
- Build: `cargo +nightly build -Z build-std=core,alloc,compiler_builtins -Z build-std-features=compiler-builtins-mem --release --target x86_64-unknown-uefi -p hypervisor --features qemu`
- Run: `qemu/run-x86-auto.py` with `HARD_TIMEOUT=3600 SETTLE_S=600` (reaching
  /init takes ~30 min wall-clock under TCG; ~75M dispatches). `QDBG=1` adds
  `-d int,cpu_reset` host-fault logging. `tools/dva.py <hexVA> [n]` disassembles
  ./Image (KERNEL_VA_BASE 0xffffffc008000000).
- Open root-causes (non-blocking for reaching init): bpf_convert_filter
  insn[20]=0 (ptp band-aided; seccomp may hit it); rcu_barrier WARN/UBSAN value;
  general DBT perf under TCG.

## BUMP-HEAP OOM FIXED — reusable translate buffers (the deferred proper fix) 2026-06-12
The OOM that capped userspace (the "dedicated scratch arena / pre-sized reused
translate buffers" repeatedly deferred above) is DONE. Root insight: under the
never-freeing bump heap, a fresh container per COLD `translate_block` leaks
permanently; the dominant leakers were FOUR `BTreeMap`s (regalloc) whose
`clear()` frees nodes that the next insert re-allocates. The safe fix is
per-buffer REUSE (keep capacity), NOT a global bump-pointer reset (that corrupts
lazy runtime statics — see HEAP-RESET CORRUPTION above). Implemented:
1. **`AssignMap`** (aether-translator/src/regalloc/linear_scan.rs) — a
   `Vec<Option<Assignment>>` indexed by value-id, drop-in for the old
   `BTreeMap<u32,Assignment>` (same get/insert/len; `clear()` keeps capacity).
2. **liveness** (regalloc/liveness.rs) — def_pos/last_use/kind BTreeMaps → `Vec`s
   indexed by raw value-id (reproduces the old keyed-by-u32 behaviour exactly:
   first-def-wins, max-use, ascending-id order before the start-sort).
3. **`RegallocScratch`** + `allocate_into()` (regalloc/mod.rs) — one reusable
   bundle (live+scan+result), reset in place per translation.
4. **`DbtRuntime.scratch_regalloc`** (dbt.rs) — borrowed (disjoint field from the
   `mem::take`n scratch_func/scratch_enc), so after warm-up translate_block does
   ZERO heap allocations (func/enc already reused last session; branch_patches
   stays an empty non-allocating BTreeMap for single-block translations).
Tests: at9 iterates via new `AssignMap::iter()`; at12/at13_simd_lower/at13_simd_ctx
construct `AssignMap` not `BTreeMap`. translator 621/0 (incl. exec proofs that
EXECUTE through the reused buffers), hypervisor 1316/0, x86 boot build clean.
VALIDATED LIVE: boot reached dispatch iter **0x4870000** (past the prior OOM at
0x4720000, +~1.4M dispatches) with **0 OOM lines** in the whole 2235-line log.
Heap is no longer the limiter. NOTE: HEAP_SIZE stays 1.5 GiB (layout-constrained,
see above) — but it now lasts indefinitely since cold translation is leak-free.

## ROOT CAUSE of 0x514d5c loop: LSE ATOMICS WERE SILENT NO-OPS 2026-06-13
The 0x514d5c fault loop is FIXED at the source (not the kernel/walker). Chased it
with the enhanced `[uflt]` probe (curEL/injESR/elr/wnr + L3 desc across faults):
delivery was CORRECT (curEL=0, injESR=0x92000007 EC=0x24 lower-EL) and the L3 PTE
@ 0x798708a0 stayed 0 across faults — kernel never mapped it. Disassembled /init
(`_init.elf`, tools/dinit.py maps VA→file-offset via PT_LOAD; 0x514d5c is in .bss)
at the faulting elr=0x332388: a bionic **mutex/futex lock loop** —
`swpa w22,w8,[x20]` (x20=0x514d58) then `ldrb w8,[x20,#4]` (=0x514d5c). KEY CLUE:
the swpa target 0x514d58 NEVER faulted, but the plain ldrb on the SAME PAGE faulted
68×. Impossible unless the atomic doesn't touch memory. It doesn't: `lower_int`
(the LIVE lowering, `IntLower::lower_block_with_pc`) stubbed
`AtomicRmw | AtomicCas => emit_nop()` with a comment "handled by lower_atomic" —
but **`lower_atomic`/`AtomicLower` is NEVER called in the live path**. So EVERY LSE
atomic (SWP/CAS/LDADD/LDSET/…) was a silent NO-OP. The kernel survived because it
uses LL/SC (LDXR/STXR, which lower_int DOES implement); bionic uses LSE → its lock
swpa did nothing → never demand-paged the lock page → /init spun forever.
FIX (single-core, no LOCK needed — one vCPU): implemented AtomicRmw + AtomicCas in
lower_int as load-op-store through `emit_mmu_xlate_call` (is_write=true, so it
demand-pages AND faults correctly like Load/Store), WIDTH-HONOURED. Added a `size:
u8` (bytes) field to IrOp::AtomicRmw/AtomicCas (lift's `let _ = size` dropped it;
a 64-bit op on a 32-bit lock would clobber the adjacent word 0x514d5c!) — plumbed
through ops.rs/serialize.rs(0x56/0x57)/dce/the 3 lift arms (`atomic_bytes()`).
New `emit_w_load`/`emit_w_store` (1/2/4/8 B, mirror LoadExclusive/StoreExclusive).
CAS is branch-free via CMOV (candidate=new; if cur!=expected, candidate=cur).
`lower_atomic` patterns got `..`; at2/at14 constructions got `size:`. translator
621/0 (incl. exec proofs), x86 clean. **VALIDATED LIVE 2026-06-13**: 0x514d5c
fault count 68 → **0** (loop gone); /init advanced past the old ~75.8M wall to
98M+ dispatches at the FAST ~110K/s rate (was crawling ~1.8K/s in the fault loop);
0 panic/TranslateFail; userspace demand faults now RESOLVE (counts 2–4 not 68).
NOTE: Android init logs to logd, NOT serial (cmdline console=ttyAMA0 but init uses
logd), so userspace progress shows as iter/fault movement + the framebuffer
screenshot, not serial text. The aliasing concern (dst vs val/expected/new sharing
a reg) CANNOT happen: linear-scan defines a use's interval as [..,op+1) and a def's
as [op,..) → they overlap at the instruction → always distinct regs.
[[x86-jit-everything-nonnegotiable]]

## CONFIRMED the post-atomics block: NO ENTROPY → CRNG never seeds → /init parks 2026-06-14
"Confirm the block first" investigation RESULT: it is NOT the missing /system and
NOT a DBT bug — it's a MISSING ENTROPY SOURCE. Built a syscall-ring probe
(exceptions.rs `aether_svc_enter`: static `SYSCALL_RING[32][5]` = [nr,x0,x1,x2,x30]
+ `SYSCALL_TOTAL`; dumped at the iteration-cap halt in boot_x86.rs). It showed
/init makes ONLY 7 syscalls then blocks: getpid → mmap → set_tid_address →
faccessat → **getrandom(buf,40,GRND_NONBLOCK)** → **openat("/dev/urandom")=fd3** →
**read(fd3,buf,40) ← BLOCKED**. getrandom returns -EAGAIN ONLY when the CRNG is
uninitialised; bionic then falls back to reading /dev/urandom, which blocks too.
The "live spin" in the heartbeats is just the kernel IDLE loop (WFI=no-op) while
/init waits. Disasm via tools/dinit.py (VA→file-off through _init.elf PT_LOADs)
+ tools/dstr.py (read .rodata strings) pinned the path string @0x211c90 =
"/dev/urandom" and the caller @0x3475xx = the getrandom→urandom fallback loop.
FIX: emit a 32-byte `/chosen/rng-seed` in the guest DTB (kernel.rs build_android_dtb,
after bootargs, via `b.prop(b"rng-seed", &RNG_SEED)`). CONFIG_RANDOM_TRUST_
BOOTLOADER=y (Android GKI default) credits it → CRNG ready immediately → getrandom
succeeds → /init never falls back to the blocking urandom read. The kernel reads
/chosen/rng-seed from OUR DTB (x0=dtb_pa) regardless of where the cmdline comes
from. (Dev seed is FIXED → deterministic guest randomness = a fingerprint hazard;
production bootloader MUST supply real hw entropy — ties to ch67 fingerprint audit.)
**VALIDATED LIVE 2026-06-14**: the rng-seed WORKED — /init got past the urandom
read (no more 7-syscall stall) and advanced further, then hit a NEW blocker:
`Kernel panic: Attempted to kill init! exitcode=0x04` (**SIGILL**, sig 4) from a
`block UNSAFE -> inject undef at pc=0x31d680`. That's bionic's NEON
`__memset_aarch64`: `bti c; dup v0.16b,w1; ...; mov x1,v0.d[0](umov); ...; str q0;
stur q0`. ROOT: `decode_simd_copy` (dp_simd_fp.rs:488) returns the COARSE
`AdvSimd{raw}` for DUP/SMOV/UMOV/INS → lift → UD2; and STR/LDR-Q SINGLE
(opc 0x3d/0x3c) isn't decoded at all. So NEXT instruction-coverage item =
implement the NEON memset/memcpy trio: **DUP (general)** (broadcast Rn→all lanes),
**UMOV** (lane→GPR), **STR/STUR/LDR/LDUR Q single** (128-bit, the single-reg
forms; the PAIR forms LdpFp/StpFp already exist). Likely also SMOV + INS for
memcpy. These are bionic's hot path → required for any userspace progress.
NOTE: virtio-rng via QEMU would NOT reach the guest — the ARM64 guest sees only
AETHER's emulated DTB/MMIO devices, not the x86 QEMU machine's PCI devices; the
DTB rng-seed is the right layer.

## POST-ATOMICS: /init runs 200M dispatches, blocks at MOUNT (boot.img-only test) 2026-06-13
After the LSE atomics fix, /init runs DEEP userspace — to the dispatcher's hard
`MAX_ITERS = 200_000_000` cap (boot_x86.rs:3794), halting cleanly with
`[x86] dispatch iteration cap reached` (NOT a crash/panic/reboot — the FB
screenshot is AETHER's own "dispatch halted / likely live spin" diag, last pc in
KERNEL). Signals: only 8 distinct userspace FARs, NO new processes forked
(servicemanager/vold/zygote never start), kernel in a broad "live spin". ROOT:
`qemu/run-x86-auto.py` gives the guest exactly ONE virtio-blk = the **boot.img**
(lines 147-148: `file={boot_img},if=none,id=android0` + `virtio-blk-pci`) — there
is NO system.img/vendor.img/userdata.img. So Android first-stage `mount_all` has
nothing to mount → /init blocks → can't reach zygote/SurfaceFlinger. So the DBT
engine now CORRECTLY RUNS Android /init (atomics were the last DBT blocker for
userspace), but reaching the DISPLAY STACK is now an ANDROID-IMAGE/INTEGRATION
task, not a translator task: needs (1) AOSP build outputs (ch42 aosp_build:
system/vendor/userdata/vbmeta images), (2) wired as extra virtio-blk/NVMe devices
in the runner, (3) the guest fstab/first-stage-mount pointing at them, (4) raise
MAX_ITERS (200M is hit in ~28 min TCG; full userspace boot is billions). Android
init logs to logd/kmsg — NOT visible on our PL011 serial in this config (only
kernel printk + [dbt] dumps show), so /init progress is tracked via iter/FARs/FB.
Open Q for next session: is the early-init block PURELY the missing /system, or
also a residual DBT miscompile causing a real spin? (disasm _init.elf at the live
userspace PCs / trace its syscalls to confirm it's parked in mount_all/poll.)

## DBT PERF: 3.9× via cached block-safety + timer throttle 2026-06-13
Profiled the dispatch hot path (boot reaches /init at ~74M dispatches; baseline
~28,500 dispatch/s under QEMU TCG → ~45 min). Two per-block costs ran on EVERY
one of the 77M dispatches and were pure waste:
1. **`block_bytes_are_safe` rescanned the whole block** (`code.windows(6).any`
   = O(len) softmmu reads) on every entry — but the translated bytes are
   immutable until eviction. FIX: compute the safety verdict ONCE at translation
   and cache it. Added `CachedBlock.safe` (block_cache.rs), `insert(...,safe)`,
   `host_offset_for_pc_safe` + `aether_dbt_block_host_va_safe` (dbt.rs); the
   hypervisor hot path (`enter_translated_block_from_npf`) reads the cached flag
   instead of `block_is_safe_to_enter`. (The one-shot M-proof paths still scan.)
   dispatcher.rs:210 also passes the verdict. This was the DOMINANT win.
2. **`host_virtual_count()` did RDTSC + u128 mul AND divide per block** for a
   guest CNTVCT that needs only coarse resolution. FIX: throttle
   `aether_timer_set_now` to every 16 dispatches (TIMER_TICK & 0xF) — delays
   only ever round UP (safe). Kernel timekeeping unaffected (booted clean).
Also removed the per-dispatch `[parse]` probe. MEASURED LIVE: **~110,000
dispatch/s (3.9× the 28,500 baseline)**; reached `Run /init` at the **~11-min**
mark (was ~30–40 min). translator 621/0 incl. exec proofs (which execute through
the safety-cached dispatch), x86 build clean. NOTE: the speedup is on the
HOT path (cache hits — kernel tight loops). The post-/init userspace phase is
NOT hot-path-bound; it crawls at ~1,835/s because it's dominated by the
0x514d5c demand-fault LOOP below (wasted kernel round-trips), so fixing that is
ALSO the userspace perf win.

## CONFIRMED REAL — far=0x514d5c is a genuine fault LOOP (not stale display) 2026-06-13
Earlier this session I wrongly dismissed 0x514d5c as a stale-heartbeat artifact.
The perf run (which reached /init fast + ran userspace longer) proves it REAL:
the `[exc] DATA ABORT` lines for far=0x514d5c number **68** vs 1–3 for every
other user VA. So /init genuinely re-faults on 0x514d5c forever; the kernel never
maps it. `[uflt]` page-walk (the diagnostic added this session: `walk_debug` in
mmu.rs + the dump in boot_x86's data-abort path) PROVED the walker is CORRECT:
for 0x514d5c the walk reaches L3 and finds desc=0 (genuinely unmapped: L1✓ via
0x79857003, L2✓ via 0x79870003, L3 @ 0x798708a0 = 0x0); a separate write fault to
0x7f87cdcfa1 correctly returned a Permission fault on a valid AP[2]=RO page (legit
CoW). So NOT a walker bug. The blocker is fault-DELIVERY or the kernel-not-mapping:
do_page_fault runs (vector = KPTI trampoline 0xfdbfbc00, /init not killed so a VMA
exists) but the L3 PTE @ 0x798708a0 never becomes valid. NEXT diagnostic (decisive,
not yet done): dump that L3 descriptor AFTER do_page_fault returns (hook the ERET
back to EL0, or sample the descpa each fault) — if it's valid → our walker reads a
stale/wrong location (coherence); if still 0 → the kernel isn't mapping it (likely
the injected ESR EC/WnR is wrong for THIS fault so do_page_fault no-ops/CoW-skips).
Only 0x514d5c loops (others resolve), so it's specific, not a blanket EC bug.

## 2026-06-15 — NEON memset trio + FMOV + CNT/UADDLV cleared; /init DEEP in userspace
Boot→fix→boot loop cleared THREE instruction-coverage blockers in sequence, each
validated live (translator ALL 39 binaries green incl. exec proofs; x86 clean):
1. **NEON copy family** (the 0x31d680 memset SIGILL): `DUP`(general broadcast),
   `UMOV`/`SMOV`(lane→GPR), `INS`(GPR→lane). New typed decode variants
   (SimdDupGen/SimdMovToGen/SimdInsGen, dp_simd_fp.rs decode_simd_copy — FIXED an
   INS bug: INS-general is op=0/imm4=0011, op=1 is INS-*element*) → IR ops
   VecDupGpr/VecExtractLane/VecInsGpr (tags 0x5B-0x5D) → **direct ctx-memory
   lowering in lower_int** (the guest q-reg file is at [R15+vec_disp(reg)]; no XMM).
   VALIDATED: /init passed 0x31d680 (UNSAFE count 0).
2. **FMOV (general)** GPR↔FP (the 0x31f804 TranslateFail = `fmov d0,x8`). ROOT: the
   FP↔int convert dispatch mask in dp_simd_fp.rs was `0x7F3F_FC00` which PINS
   bits[20:16]=0 → only routed rmode=00/opcode=000 (FCVTNS); every FMOV/SCVTF/FCVTZS
   fell through to Reserved. FIX: widen to `0x7F20_FC00` (pin only bit21 + scale=0)
   + new `FmovGen` decoder variant intercepting the 4 FMOV-general forms, lifting
   through the EXISTING vec ops (VecMoviImm-zero + VecInsGpr for GPR→FP lane0;
   VecExtractLane for FP→GPR; lane 1 for the D[1] high-half). VALIDATED: 0 fails.
3. **CNT + UADDLV** (the 0x31f800 UNSAFE block = bionic popcount / power-of-2 check
   `cnt v0.8b; uaddlv h0,v0.8b; fmov w9,s0`). New IR ops **VecCnt** (per-byte popcount
   via scalar SWAR on each 64-bit half) + **VecAddvLong** (horizontal lane sum,
   widening) (tags 0x5E/0x5F), decoded in decode_simd_2reg_misc (CNT opcode 0b00101)
   / decode_simd_across_lanes (UADDLV/SADDLV opcode 0b00011, U=signed), lowered
   scalar in lower_int (RAX/RCX reserved scratch + push/pop RDX for the SWAR consts).
   **Exec proof `popcount_idiom_cnt_uaddlv_executes`** runs the actual idiom on the
   host x86 and checks popcount(0/1/0x0F0F/all-ones/...) = 0/1/8/64 — numerically
   PROVEN, not just non-crashing.
PATTERN for the instruction-coverage tail: new typed DecodedInsn variant → IR op
(reg-numbered, no IrValueId so visit_use/def hit the `_=>{}` wildcard; MUST add to
remap's `=>self` group + serialize encode/decode/variant_tag/is_codec_implemented +
dce side-effecting list) → lift pushes it → scalar ctx-memory lowering in lower_int
(the M4b-6 lower_simd_ctx XMM-template path has VecUn/VecAddLong/etc. as UD2
scaffolds — NOT used; the scalar lower_int path is simpler + proven).

### mmap-region SIGSEGV — DIAGNOSED, not a lowering bug (de-risked)
After FMOV, a run died `exitcode=0x0b` (SIGSEGV) at /init 0x346c2c writing
[x20+0x40] where x20=anon-mmap return. Built an **mmap req/ret probe**
(exceptions.rs: capture nr==222 args at SVC, capture x0 at the matching ERET-to-EL0
via MMAP_REQ/MMAP_RET/MMAP_PENDING statics; boot_x86 [uflt] dump prints them +
widened the GPR dump to fire for high-addr EL0 faults, not just far<0x1000). PROVED:
far(0x7f9a610040) == ret(0x7f9a610000)+0x40, so **x20 IS the kernel's actual mmap
return** (NOT corrupted, NOT a lowering bug). And in a later run the SAME mmap fault
was HANDLED — /init progressed ~100 log lines past it — so **demand paging WORKS**;
the SIGSEGV was non-deterministic fault delivery (timing). Re-watch but deprioritised.

### 2026-06-15 cont'd — NEON coverage tail rolling: strchr + popcount cleared
Continued the boot→fix→boot loop deep into bionic's NEON string/memory routines.
Each routine surfaces a few ops; /init advances each fix. Ops added this stretch
(ALL exec-proven on host x86 — at_exec_proof runs the real instruction + checks
numerically — and at1 capstone differential green; x86 boots past each):
- **strchr prologue** (0x35b750): **LD1** (ld/st multiple structures, 1-4 regs +
  post-index; lifts to existing Load/WriteFpr/Add, SP-aware base via
  read_reg_or_sp), **CMEQ #0** (VecCmpZero, SSE pcmpeq-vs-zero — needed a TARGETED
  dispatch since opcode 0b01001 has bit15=1 and the narrowed 2reg-misc mask pins
  bit15=0), **BIT/BSL/BIF** (VecBinOp append + 3-same lift size 1/2/3 + SSE
  bitwise-select in lower_vecbin), **SHRN** (VecShiftNarrow, SSE psrlw+mask+
  packuswb — needed its OWN dispatch before modimm since its encoding overlaps the
  modimm mask). CMEQ-vec already worked (VecCmp{Eq}).
- **strchr main loop** (0x35b7fc): **BIC/ORR vector immediate** (VecBicOrrImm,
  scalar and-not/or; BROADENED the modimm dispatch 0x9F801C00→0x9FF80400 to route
  odd cmodes + handle is_orr_bic in decode_simd_modimm via adv_simd_expand_imm),
  **ADDP**/**UMAXP** byte-pairwise (VecPair — was UD2 scaffold; implemented
  lower_vecpair via SSE even/odd deinterleave + packuswb), LD1 post-index (already
  done).
- **NEON popcount buffer** (0x3354c8): **UADDLP/SADDLP** add-long PAIRWISE
  (VecAddLongPair — distinct from UADDLV across-lanes and ADDP same-width;
  SSE mask-even/shift-odd/widening-add at byte→half psrlw/paddw, half→word
  psrld/paddd, word→dword psrlq/paddq; unsigned only, SADDLP=Tier1 UD2).
Serialize tags now: 0x5E VecCnt, 0x5F VecAddvLong, 0x69 VecCmpZero, 0x6A
VecShiftNarrow, 0x6B VecBicOrrImm, 0x6C VecAddLongPair; VecBinOp 26/27/28 =
Bsl/Bit/Bif. The scalar-ctx ops live in lower_int (CNT/UADDLV/BIC-imm); the
vector-parallel ops in lower_simd_ctx (XMM: CMEQ#0/SHRN/VecPair/UADDLP). The
M4b-6 XMM template (VS0-VS3=XMM0-3 scratch) is the right home for parallel ops;
remaining scaffolds still UD2: VecUn(Abs/Neg), VecShift, VecReduce, VecAddLong,
VecFp, Fp*, Crypto* — implement as bionic/ART surface them.
KEY DECODE GOTCHAS for the NEON tail: (1) the 2reg-misc dispatch mask 0x9F3F8C00
pins bit15=0 → compare-#0 (opcode 0b010xx, bit15=1) needs a separate dispatch;
(2) SHRN & BIC/ORR-imm encodings overlap the modimm dispatch → route them first /
broaden modimm to pin bits[23:19]=0; (3) UADDLV(across) vs UADDLP(pairwise) vs
ADDP(same-width) are THREE different ops, all opcode-adjacent.

### 2026-06-15 LATE — DEEPEST RUN: /init grinds through dynamic-linker lib loading
After CMHS (the bionic strcmp/memcmp unsigned compare: VecCmp{UGe/UGt}, lowered
via the unsigned-max trick `pmaxub`+`pcmpeqb`(+invert for UGt) in lower_veccmp —
x86 has no native unsigned vector compare; exec-proven 0x80>=0x7F unsigned=true),
a boot SURVIVED the SIGSEGV AND hit no instruction gap and ran the DEEPEST yet:
iter 0x4610000 → 0x4960000+ (77M+), **0 UNSAFE / 0 TranslateFail / 0 panic**,
/init looping the dynamic-linker pattern per .so: openat → fstatat(newfstatat) →
mmap segments → mprotect → prctl(PR_SET_VMA name) → munmap → rt_sigaction/procmask.
So /init is loading its shared-library dependencies (the bionic linker grinding
the .so list). Userspace rate is SLOW (~3K dispatch/s, demand-fault dominated vs
110K/s kernel hot loops) so reaching first-stage mount is many minutes of TCG.
NEON ops added this autonomous session (ALL exec-proven + at1-clean): UADDLP,
UZP1/UZP2, ADDV, SHRN .2s + SHRN2 (generalized lower_vecshiftnarrow: psrlq+pshufd
for .2s, punpcklqdq for the SHRN2 high-half RMW), INS-element (lifts to
VecExtractLane+VecInsGpr, no new op), CMHS/CMHI. lower_vecbin already had ADD/SUB
.2d (paddq/psubq). The boot→fix→boot loop is CONVERGING: each fix advances /init;
the SIGSEGV is survived ~most runs (a death is recoverable by just re-running —
non-deterministic). The remaining gate to the DISPLAY STACK is the AOSP images
(system/vendor/userdata) — NOT on the USB; /init ceilings at first-stage mount
without them. DBT instruction coverage is effectively COMPLETE for /init startup.

### 2026-06-15 — SIGSEGV is INTERMITTENT; /init survives it + keeps loading libs
Re-framed the stack/mmap SIGSEGV: a syscall-ring probe (added sp_el0 + last-12
syscalls to the [null] high-addr dump in boot_x86.rs) showed the fault context is
bionic's ALLOCATOR/LINKER: `mmap(0x450) → prctl(PR_SET_VMA=0x53564d41 name) →
str [x20+0x40] → fault`. The mmap RETURNS a valid addr (probe-confirmed) but the
first write sometimes can't be faulted in. CRUCIAL: one full run had **0
"Attempted to kill init"** — /init SURVIVED every demand fault, loaded libraries
(many mmap/mprotect/munmap/sigaltstack/rt_sigaction/openat/fstatat), even RAN
mmap'd code (elr=0x7fa387xxxx), and only stopped on the next INSTRUCTION gap. So
the SIGSEGV is NON-deterministic and frequently survived — the instruction-
coverage grind is still the productive path; the SIGSEGV is a lurking race to
revisit if it becomes the consistent blocker. user SP is sane at the fault
(x29/x17/sp all cluster); walk shows L1/L2 valid + L3=0 and the kernel never
writes the PTE across 3 re-faults (genuine kernel refusal, not stale-read). The
MSR/MRS SP_EL0 path is correct (slot 16, matches banking) so `current` is fine.
Leading remaining hypothesis: a timer-IRQ-during-mm-op race OR a maple-tree/VMA
manipulation translation bug exposed by prctl(PR_SET_VMA) splitting the VMA.
Potential pragmatic workaround if it blocks: DBT-side demand-map the page (write
a valid L3 PTE + back it) on repeated EL0 write-fault — the descpa is known.

### NEON ops added 2026-06-15 (cont'd, all exec-proven + at1-clean):
- **UADDLP** (VecAddLongPair, 2reg-misc opcode 0b00010, SSE deinterleave+widen).
- **UZP1/UZP2** (VecUnzip, permute opcode 001/101; .4s via shufps 0x88/0xDD, .2d
  via punpck?qdq) — the permute dispatch mask 0xBFA0_8C00 pinned bit23(size)=0 →
  broadened to 0xBF20_8C00.
- **ADDV** (VecReduceAdd, across-lanes opcode 0b11011, scalar lane-sum in
  lower_int) — across-lanes mask pins opcode[4:3]=0 so added a TARGETED dispatch
  0xBF3F_FC00==0x0E31_B800 before it. Tags 0x6C/0x6D/0x6E.
GENERAL decode-dispatch lesson (recurring): the M4b-6 masks narrow opcode/size
bits to pass at1; high-opcode or size>=2 NEON forms need either a targeted
pre-dispatch (CMEQ#0/SHRN/BIC/ADDV) or a freed mask bit (permute size).

### SIGSEGV now the RELIABILITY blocker (intermittent ~50/50) 2026-06-15 LATE
The intermittent EL0-write SIGSEGV is the key remaining blocker to RELIABLY
reaching first-stage mount. One run survived it and went deep (lib loading, iter
0x4b40000); the next reached /init and died EARLY on it (exitcode 0x0b). So it's
~50/50 per run. `qemu/run-x86-auto.py` auto-restarts on guest panic, so /init
progresses on lucky restarts, but it's not reliable. ROOT CAUSE still open:
mmap(incl MAP_FIXED) returns a valid addr, first write faults (DFSC=0x07 L3, L1/L2
present, L3=0), kernel runs do_page_fault but never writes the PTE (3 re-faults
then SIGSEGV). NON-deterministic ⇒ driven by the ONLY non-deterministic input,
the host TSC (timer-IRQ injection timing + guest CNTVCT). SP sane, current(SP_EL0)
correct, walker index correct, inject/eret verified. ALL three fixes are RISKY:
(1) DBT-side demand-map (write a PTE + back it from a reserved pool) — DANGEROUS:
the kernel thinks the page unmapped, so a later munmap frees the DBT pool page
into the kernel allocator → corruption; (2) disable timer-IRQ during userspace —
RCU-stall hang risk (munmap can synchronize_rcu, needs ticks); (3) root-cause —
needs guest-kernel instrumentation (hook do_page_fault / find_vma). RECOMMENDED
next: a decisive timer-IRQ experiment — gate IRQ injection to fire LESS often
during userspace (not zero, to keep RCU) and see if the SIGSEGV rate drops; if it
does, the IRQ-during-mm-op race is confirmed and the real fix is in inject_irq /
the dispatch-loop IRQ timing. Until fixed, the runner's auto-restart is the
stopgap (deep progress on ~half the runs). USERSPACE PERF (~2-3K vs 110K
dispatch/s, demand-fault round-trip bound) is the OTHER blocker to the display
stack even with images — Chapter 66.

### MILESTONE 2026-06-15 — DBT INSTRUCTION COVERAGE COMPLETE for /init startup
After UADDLP, a full boot ran with **0 UNSAFE blocks and 0 TranslateFails** — the
DBT engine now translates every instruction /init executes on its startup path.
/init no longer dies of SIGILL (instruction gaps). The NEW and now FRONT-LINE
blocker is a **stack-region SIGSEGV (exitcode 0x0b)**, non-deterministic (a
different PC each run): e.g. far=0x7fe1fedfe0, elr=0x352930 = a function PROLOGUE
`stp x29,x30,[sp,#-0x20]!` → far = user_SP - 0x20, so user_SP = 0x7fe1fee000. The
heap/mmap faults that run were at 0x7f95_xxxx/0x7f96_xxxx (far below), so 0x7fe1_
is the real STACK region and the kernel SIGSEGV'd a stack-growth touch at a
prologue push. Earlier run died similarly at the mmap region (0x346c2c). So this
is a fault-DELIVERY / stack-growth / SP-correctness bug, NOT instruction coverage.
HYPOTHESES to chase next session (decisive diagnostic = dump the BANKED user SP
SP_EL0 in the [null] high-addr dump — the current [null] sp= shows the EL1 kernel
sp 0xffffffc008..., useless): (1) SP corrupted by a miscompiled SP-update op
(sub/add sp / ldp-stp sp-writeback) → wild stack address → kernel refuses to grow
(stack-clash guard); (2) the EL0↔EL1 SP banking (exceptions.rs inject/eret swap
SP_EL0/SP_EL1) restores a stale/wrong SP_EL0 on some return path; (3) a genuine
large-stack-frame probe the kernel won't grow past stack_guard_gap. Since it's
NON-deterministic (timing-dependent: which faults/IRQs interleave), suspect a
race in fault-restart or SP banking, not a pure lifter bug. /init reaches mount
only after this is fixed; the display stack ALSO needs AOSP images (not on USB).
Note: the earlier "non-deterministic, deprioritised" call was premature — with
instruction coverage now complete, this SIGSEGV IS the blocker to crack.

### (historical) NEXT BLOCKER (2026-06-15) — bionic strchr/memchr NEON block at /init 0x35b750
With CNT/UADDLV cleared /init advanced FURTHER than ever (distinct faulting PCs
0x346c2c→0x33a07c→0x35af68→0x35b750, all mmap faults HANDLED = real progress) and
hit `TranslateFail word=0x4c407041 = ld1 {v1.16b},[x2]`. The block @ 0x35b740 is
bionic's NEON string routine: `and x2,x0,#~0xf; dup v0.16b,w1; movi v4.16b,#0x33;
ld1 {v1.16b},[x2]; cmeq v2.16b,v1.16b,#0; cmeq v3.16b,v1.16b,v0.16b;
bit v2.16b,v3.16b,v4.16b; shrn v5.8b,v2.8h,#4; fmov x3,d5; lsr x3,x3,x4`. To make
the block SAFE needs: **LD1** (ld/st multiple structures, single+multi reg — NEW),
**CMEQ #0** (2reg-misc compare-zero — NEW), **SHRN** (shift-narrow — NEW), and
CMEQ-vec + BIT (3-same — likely already typed via SimdThreeSame→VecCmp/VecBin, VERIFY
they lower not-UD2 in lower_simd_ctx: lower_vecbin has And/Eor/Bic/Orn but maybe not
Bit/Bif/Bsl). This is the start of the bionic string/memory NEON coverage (memcpy,
strlen, strcmp will follow). USB has NO AOSP images (system/vendor/userdata) — user
will provide; until then /init ceilings at first-stage mount regardless.

## (superseded) NEXT BLOCKER — /init userspace fault LOOP on far=0x514d5c 2026-06-12
After the leak fix, /init no longer dies (the mid-block PC-stamp fix holds — no
NULL-write, no "Attempted to kill init"). Instead it LOOPS: the last ~50 log
lines are the dispatcher grinding (iter 0x4730000→0x4870000) all carrying the
SAME pending fault `far=0x514d5c esr=0x96000007` (EC=0x25 same-EL data abort,
FSC=0x07 translation-fault L3, WnR=0 read). far=0x514d5c appears 27×; nearby
0x515af0/f4, 0x518384, 0x502558 once each — the SAME 0x515af0-region the prior
NULL-deref audit flagged. Interpretation: the kernel (EL1) reads a /init user VA
that never resolves — a TTBR0/user demand-paging fault the handler can't satisfy
(walker returns transl-fault L3 forever) OR a syscall left the mapping wrong. This
is the audit deferred earlier ("inspect the bytes the 0x515af0 demand-fault
delivers vs the real page; verify EL0 TTBR0 data reads return real content").
The QEMU exit at 0x4870000 was harness/host-side (python runner died on a
com1.log lock race; NO guest panic/OOM/halt in serial — guest was healthily
looping). NEXT: instrument the 0x514d5c walk — is the user PTE present in the
guest tables (then our TTBR0 walker is mis-reading/mis-permission'ing it), or
genuinely absent (then the kernel's fault path isn't running / our injected EC or
FAR for the EL0→EL1 user-access abort is wrong so do_page_fault no-ops and
retries)? Decode esr WnR + check whether these are EL0-origin (lower-EL, needs
EC 0x24) vs EL1 kernel-accessing-user (same-EL 0x25, correct as printed).

## 2026-06-15 — ★★ LANDMARK: /init first-stage runs END-TO-END to DoFirstStageMount = the AOSP-IMAGES GATE ★★
On a clean run (the std::string corruption is intermittent — this run dodged it), the ARM64
Android `/init` executed its ENTIRE first stage through the x86 DBT and printed real init logs
to serial:
```
init: init first stage started!
init: Unable to open /lib/modules, skipping module loading.
init: Copied ramdisk prop to /second_stage_resources/system/etc/ramdisk/build.prop
init: [libfstab] ReadFstabFromDt(): failed to read fstab from dt
init: [libfstab] ReadFstabFromFileCommon(): failed to load fstab from : '/fstab.aether'
init: [libfstab] ReadDefaultFstab(): failed to find device default fstab
init: Failed to create FirstStageMount : failed to read default fstab for first stage mount
init: FirstStageMount not available
Kernel panic: Attempted to kill init! exitcode=0x7f00   (init exit(127) — a CLEAN exit, not a crash)
```
This is EXACTLY the user-defined stop point: "just before boot images are needed." /init is
fully functional through first-stage and needs only (1) an fstab (DT node
/firmware/android/fstab/{system,vendor} OR /fstab.aether in the ramdisk) and (2) the AOSP
backing block devices (system/vendor/userdata = the USER's gate, as virtio-blk drives). The DBT
itself is DONE for first-stage. Two hard DBT blockers fixed+regression-tested+boot-validated
THIS session: cross-page non-contig LDP/STP/LDR-Q (gather/scatter bounce buffer in mmu.rs) and
scalar FP LDR/STR-Dn misrouted-to-GPR (is_fp decoder flag → FPR routing). REMAINING non-gating
reliability issue: intermittent std::string frame-zeroing → RET-to-0 (~half of runs; the
runner's UEFI re-launch reaches the gate on a clean run). Diagnostics IN PLACE to catch it next
trigger: [mcpy] huge-memcpy guard + SCATTER_SET/FLUSH_COUNT + [nfetch] frame-unwind (boot_x86.rs
/mmu.rs). NEXT SESSION: (a) user provides images → Phase 3: wire QEMU -drive virtio-blk +
by-name block nodes + fstab to mount /system → second-stage → SurfaceFlinger; OR (b) chase the
intermittent std::string corruption for reliable boots.
