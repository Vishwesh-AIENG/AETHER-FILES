---
name: phase-g-x30-hunt-results
description: "2026-06-11 — Phase G x30=0x42 OOPS RESOLVED. NOT a lifter bug. Root cause: ptp_classifier_init's bpf_prog_create fails (bpf converter miscompile) → BUG_ON; the prior NOP-of-BUG hot-patch let execution fall through compiler-emitted unreachable garbage into ANOTHER function's epilogue → fake canary check on a stale 0x42 stack local → __stack_chk_fail stub RET'd to 0x42. Fix: NOP the cbnz BUG-branch at 0x9a28838 instead of the BRK. Boot now reaches PID-1 initcalls (PF_NETLINK)."
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

# Phase G — x30=0x42 OOPS — RESOLVED (2026-06-11, second session)

## RESOLUTION (supersedes the "load-path bug" hypothesis below)
Built an **invalid-branch-target trap** in `run_android_dispatch_loop` (boot_x86.rs):
when a block writes a PC `< 0x1000`, freeze + dump block_pc, all GPRs (flagging which
reg == target), the faulting block's guest insns, physical stack around SP + the suspect
slot, the PC ring, and the eBPF load/store ring; halt with `exit_code=9`. Also added
**eBPF load-value capture** (`ebpf_load_record` in mmu.rs, flag 0x40) so a load's physical
value is recorded — comparing slot-physical-value vs resulting GPR distinguishes a
load-side bug from a store-side one.

**Trap output was decisive:** block_pc = `__stack_chk_fail` @ `0xffffffc008f52378` (the
hot-patched stub `ldp x29,x30,[sp]; xpaclri; ret`). It loaded x30 from `[sp+8]=[0xba68]`,
and the physical stack dump showed `[0xba68]=0x42`. So the LDP is **CORRECT** — the slot
genuinely holds 0x42. **NOT a load bug.** The prior session's "load-path bug" conclusion
was wrong.

**The real chain (from the PC ring + disasm):**
1. `ptp_classifier_init` @ `0x9a287f8` calls `bpf_prog_create` (`bl 0x8cdf214`); it returns
   nonzero (the bpf_convert_filter `insn[20]=0` converter miscompile — still unfixed).
2. `cbnz w0, 0x9a28864` (at `0x9a28838`) branches to its `BUG_ON` (`brk #0x800`).
3. The PRIOR hot-patch NOP'd that BRK. BUG()/BUG_ON is **noreturn**, so the compiler emits
   unreachable garbage after it. NOP'ing the BRK let execution fall through:
   `0x9a28868 tbz w6,#22,0x9a2c11c` → jumped into a DIFFERENT function's epilogue at
   `0x9a2c11c`.
4. That epilogue's canary check (`ldr x9,[sp,#8]` = stale `0x42` local left by ptp;
   `mrs x8,sp_el0; ldr x8,[x8,#0x638]` = real canary) mismatched → `bl __stack_chk_fail`
   @ `0x9a2c154`.
5. The `__stack_chk_fail` stub assumes `[sp]/[sp+8]` are a saved x29/x30 pair (FALSE — it's
   function-specific; here `[sp+8]=0x42`) → RET to `0x42`.

**FIX (boot_x86.rs ptp hot-patch):** patch the `cbnz w0` at VA `0x9a28838` (enc
`0x35000160`) → NOP, instead of the BRK at `0x9a28864`. Now ptp ignores the bpf failure,
runs its own (intact) canary check, and RETs cleanly. The `0x9a28864` BUG patch is removed.

**The `__stack_chk_fail` stub is a TIME BOMB** — it RETs to garbage on ANY real canary
failure (its `[sp]/[sp+8]` premise is wrong for most callers). The new `[x30!]` trap now
catches that failure mode with a clean dump instead of a silent jump-to-0x42. The 0x42
STRH at 0x9a28830 IS the kernel's intended local write (prior session was right about THAT).

## Perf fix landed same session
The `"[dbt] ^ looped Nx"` collapse line was printed un-gated on every loop-exit → during
loop-heavy initcalls it floods COM1 + the (TCG-slow) framebuffer ~17k× → ~1000x boot
slowdown. Gated it behind the same `distinct_blocks<=DBT_TRACE_FIRST || iter%TRACE_PERIOD`
condition as the heartbeat. `0x8f1e370` = strlen; the big `0x59128`-count loop is a
legit string-table scan, not a bug.

## Post-x30 progress (same session) — boot now reaches a large memzero phase
After the ptp cbnz fix, the boot advances FAR past the x30 OOPS (iter 0xcb762a) — through
SMP bringup ("smp: Brought up 1 node, 1 CPU", "All CPU(s) started at EL1"), CRC32/RAS
detect, `NET: Registered PF_NETLINK/PF_ROUTE`, the cmdline param parser (`parse_args` @
0x80d9xxx — N=0x16f params, sane), into a **large legitimate memory-zeroing phase**
(`clear_page` via DC ZVA, loop block @ 0x8f1b4c4) at iter ~0xcd0000+ (13.5M).

That memzero was first MISREAD as an infinite self-loop. A block-A(0x8f1b4b8)/block-B
(0x8f1b4c4) counter probe settled it: **A:B ≈ 1:64** ⇒ clear_page is re-called per page,
`tst x0,#0xfff; b.ne` exits correctly — it is NOT a runaway, just a huge memzero (x0 swept
0x37e00000→0x3ef38540+ in the linear map). The only barrier to going further is **TCG
execution speed** (a from-scratch DBT booting a full kernel) + the QEMU runner's `SETTLE_S`
quitting during the quiet zero phase — NOT a correctness bug. Use `SETTLE_S ≈ HARD_TIMEOUT`
(e.g. 880/900) for long uninterrupted runs.

## Perf fixes landed this session (all verified, host tests 66/0 + clean x86 build)
1. **block cache 4096 → 262144** (`aether-translator/src/dbt.rs` BLOCK_CACHE_CAPACITY). The
   AT-16 default was tuned for ~1000 PCs; a kernel boot has 50–150K unique blocks, so the
   param/string phase thrashed (drop→re-translate→code_buf reset→re-translate-all). Pure
   host-heap Vec, no JIT-PA/EPT interaction.
2. **DC ZVA → new `IrOp::ZeroBlock { addr }`** (ir/ops.rs + serialize.rs 0x58 + lift/mod.rs
   + backend/lower_int.rs). Was 8 separate `Store` ops = 8 Win64 MMU-store CALLs + 9 SSA
   temps per ZVA (brutal under TCG; clear_page does 64 ZVAs/page). Now ONE walk
   (emit_mmu_xlate_call write,64) + 8 inline `mov [PA+k*8], 0`. Aligns the VA down to 64 in
   SCRATCH0 (a copy — source reg stays live for the following `add x0,x0,x1`).
3. **"looped Nx" log gate** (boot_x86.rs) — was un-gated → flooded COM1+framebuffer once per
   loop-exit; framebuffer text under TCG is so slow it was ~1000x boot slowdown. Now gated
   behind `distinct_blocks<=DBT_TRACE_FIRST || iter%TRACE_PERIOD`.

## Diagnostics added (reusable; in boot_x86.rs dispatch loop + host_idt.rs)
- `[x30!]` invalid-branch trap: new_pc<0x1000 ⇒ dump GPRs+block bytes+stack+PC ring+ring,
  exit_code=9. Catches function-pointer/x30 corruption at the source.
- eBPF LOAD capture (`ebpf_load_record` in mmu.rs, size flag 0x40) — records the physical
  value a load reads, so slot-value-vs-dest-reg disambiguates load-side vs store-side bugs.
- `DBG_GUEST_PC_RING` (module-global, 16 entries) dumped by the host IDT (#PF/#GP/#UD/#DF)
  handler — names the culprit guest block on a host fault in translated code.
- `[parse_args]`/`[zva]` PC-targeted hooks for the cmdline-parse and clear_page phases.
- `tools/dva.py` — VA→disasm against ./Image (KERNEL_VA_BASE 0xffffffc008000000), validated
  against the hot-patch VAs.

## RESOLVED — 0x8323088 triple-fault was a HOST STACK OVERFLOW (+ IDT now catches faults)
QEMU `-d int,cpu_reset` (wired into run-x86-auto.py behind `QDBG=1`) showed the real
sequence: `#PF (v=0e, CR2≈RSP)` → `#PF` while vectoring → `#DF (v=08)` → **Triple fault**.
The faulting access was AT the host RSP — a **host stack overflow**, not a guest bug. The
dispatch loop ran near the bottom of the nearly-exhausted UEFI stack (heartbeat RSP stable
at `0x7fe62fc0`), and a per-block call chain (enter_host_block → block → MMU xlate → walk)
descended into the unmapped page at `0x7fe61000`. The `#PF` handler then couldn't push its
own frame on the bad stack → `#DF` → triple, which is why **NO `[idt]` log ever appeared**.

**FIX (boot_x86.rs):** run the dispatch loop on a dedicated **2 MiB BSS stack**
(`DISPATCH_STACK`) via a tiny RSP-switch trampoline (`run_android_dispatch_loop` stashes
regs → `mov rsp` → `call run_android_dispatch_loop_inner`). BSS is part of the loaded .efi
image → mapped+writable under the host CR3. Verified: heartbeat RSP now `0x14023e600`
(BSS), stable; the boot advances PAST 0x8323088 through more of mem_init/sparsemem.

**Bonus FIX:** with a healthy stack the **host IDT now CATCHES faults** — the `#PF`
handler can push its frame, so `[idt] HOST EXCEPTION vec/rip/cr2` + the `DBG_GUEST_PC_RING`
dump now fire (previously silent). Every future host fault is now self-locating.

## RESOLVED — it was a GUEST-RAM over-advertisement, not control-flow corruption
Correction to the note below: `rip=0x140533965` is in `.data` because **the translator's
`code_buf` is a heap `Vec` in the ~1 GB `.data` heap** (NOT at 0x2_0000_0000) — so that rip
IS translated code, executing normally. The IDT guest-GPR dump proved the access is sane:
`x8=0xffffff803fffffa0` (linear-map VA → PA 0x7fffffa0), faulting `ldr x8,[x8,#8]` → PA
0x7fffffa8; `x20=0x7ec20` (PFN 0x7ec20 → PA 0x7ec20000, valid). The kernel's `struct page`
array (mem_map) sits at the TOP of advertised RAM and a top-PFN `mem_section` read hit a PA
the host CR3 doesn't back. Root cause: `probe_handoff_writable_extent` **over-reports** — its
write/read-back passes pages near the q35 2 GiB PCI-hole boundary / OVMF-reserved top-of-low-
RAM (writes echo) that aren't reliable guest RAM at dispatch time. Probe claimed 146 MiB; the
fault was at ~130 MiB in.
**FIX (boot_x86.rs):** subtract a 32 MiB `TOP_SAFETY_MARGIN` from the probed extent before
2-MiB-aligning (region 0x9200000 → 0x7200000 = 114 MiB). Verified: zero `[idt]` faults, boot
advances PAST the old death — now reaches "Serial: AMBA PL011 UART driver", KASLR, DMA pools,
audit netlink subsys (device_initcall phase), iter 0xd60000+ (was dying at 0xcd0000).
ALL THREE of the turn's blockers are fixed: (1) 2 MiB BSS dispatch stack, (2) IDT now catches
faults, (3) 32 MiB guest-RAM top margin. Diagnostics still in tree: host IDT dumps rip/cr2 +
guest-PC ring + guest GPRs; `[dw2]` per-block trace disabled (threshold set unreachable).

## (historical, DISPROVEN) NEXT BLOCKER — control-flow corruption (block branches into .data)
Past 0x8323088, the IDT catches: `#PF vec=0xe rip=0x140533965 cr2=0x7fffffa8`, guest PC ring
all in `0x8322xxx` (sparsemem `__pfn_to_section`/mem_section lookup loop, near the memzero
end). **`rip=0x140533965` is in `.data`** (PE: .text ends RVA 0x286c1; .data RVA 0x30000–
0x402a46a0, ~1 GB — the heap), NOT code. So a translated block in `0x8322xxx` RET'd/branched
to a wild `.data` address (corrupted host return address) and the CPU executed heap garbage,
which deref'd `0x7fffffa8`. Next session: dump the faulting block's translated x86 + the host
stack around RSP at the fault (enhance the IDT handler) to find which store/spill overwrites
the `call {code}` return address, or which indirect branch goes wild. Guest RAM window is
fine (base=0x77e00000 size=0x9200000 = the DTB 0x77e00000–0x80ffffff node).

## (historical) NEXT BLOCKER (precisely localized) — host triple-fault @ guest 0x8323088
After the memzero, `clear_page` RETs (0x8f1b4d4), the caller loop at 0x8321xxx resumes,
calls 0x82ef68c → `bl 0x8323088` (from 0x82ef698), and QEMU **"exits on its own" while
executing the block at guest PC 0x8323088** (iter ~0xcdcf33; varies 0xcd970d–0xcdcf33 by
timing). Found via a COM1-only per-block `[dw2]` trace (iter>0xcd9000): the last fully
printed line is `pc=0xffffffc008323088`. The function at 0x8323088:
```
paciasp; sub sp,#0x20; stp x29,x30,[sp,#0x10]; add x29,sp,#0x10
mov w8,#1; lsl w1,w8,w1   ; <-- W-FORM LSLV, dst==count==w1 (Shl lowering uses 64-bit
                          ;     shl_r64_cl; may not 32-bit-truncate the result)
cmp w1,#2; b.lt +; <loop: subs x10,x10,#1; str w8,[x9],#0x40; b.ne>
```
**It is NOT caught by the host IDT** even though the IDT is installed (`[idt] host IDT
installed, CS=0x38` is logged) — NO `[idt] HOST EXCEPTION` appears. So it's a true triple
fault that bypasses the IDT (the #PF/#GP handler itself faults → #DF → triple), OR the IDT
entries' segment is wrong so the ISR can't be entered.

### Two next-session leads (do the IDT one FIRST — it makes everything else self-locating):
1. **Fix the host IDT so it catches faults in translated code.** Then the
   `DBG_GUEST_PC_RING` dump (already wired into the IDT handler) names the culprit block,
   and `[idt] HOST EXCEPTION rip/cr2` shows the host fault. Suspect: the IDT gate's CS
   selector (0x38) or the ISR stack (no IST / bad RSP at fault time → #DF). Verify the GDT
   has a valid 0x38 code descriptor and the ISRs use a known-good stack.
   Alternatively run QEMU with `-d cpu_reset,int -D qemu/qdbg.log -no-shutdown` to capture
   the triple-fault host RIP directly (no rebuild).
2. **Audit block 0x8323088's lowering** — the W-form `lsl w1,w8,w1` (dst==shift-count) is
   the standout: the Shl arm (lower_int.rs ~970) emits `shl_r64_cl` (64-bit) for all widths;
   a W-form needs a 32-bit shift + zero-extend. Also check the `stp x29,x30,[sp,#0x10]`
   StorePair and the `str w8,[x9],#0x40` post-index store in the following loop.

## STILL-OPEN (lower priority)
(a) `bpf_convert_filter` insn[20]=0 converter miscompile still UN-fixed (ptp band-aided;
seccomp may hit it — [[phase-g-ptp-bpf-jit-blocker]]); (b) DBT perf under TCG (memzero +
general dispatch slow); reaching /init is a long grind even once 0x8323088 is fixed.

## Diagnostics currently ACTIVE in boot_x86.rs (next session: trim/gate as needed)
`[x30!]` invalid-branch trap (keep — cheap+valuable), eBPF load capture (mmu.rs),
`[parse_args]` hook @0x80d9f04, `[zva]` A/B counters @0x8f1b4b8/0x8f1b4c4, `[dw2]` per-block
COM1 trace (iter>0xcd9000, cap 60000 — HEAVY, narrow it or disable once 0x8323088 is fixed).
Build: `--features qemu` (beep busy-wait fix). Run: `qemu/run-x86-auto.py` with
`SETTLE_S≈HARD_TIMEOUT` for long uninterrupted boots.

---
# (ORIGINAL hunt notes — hypothesis later DISPROVEN, kept for context)
# Phase G — Diagnostic hunt for x30=0x42 lifter bug (2026-06-11)

## What was built
1. `aether_arm_ebpf_store_value_max(max)` in `mmu.rs` — filters the existing per-store ring tracker to only record stores whose value is < threshold. Lets the 8192-entry ring focus on suspicious low-value stores instead of overflowing with legitimate high-VA frame saves.
2. Re-armed the tracker over the swapper/0 init_thread kernel stack `[0xffffffc008008000, 0xffffffc00800c000)` with `EBPF_STORE_VAL_MAX = 0x10000`.
3. Added a progressive dump in the dispatch-loop heartbeat (every TRACE_PERIOD iters) so the ring is drained even when the kernel hits a recursive Oops loop and never reaches the "Halting" path.

## What the hunt found
With value filter `< 0x10000` and the full stack window armed, 35,924 captures fired. Filtering for `val=0x42` returned 14 distinct stores; only ONE landed inside the OOPS frame range:

```
seq=0xcb07 pc=0xffffffc009a287f8 va=0xffffffc00800ba68 sz=2 val=0x42
```

That's a 16-bit STRH writing 0x42 to address `0xffffffc00800ba68`. Disasm shows the actual store insn is at PC `0xffffffc009a28830` (the PC field captures `LAST_GUEST_PC` = block-entry PC, which for this block is `0x9a287f8`):

```
0x9a287f8  PACIASP                       ; <- block entry, captured as PC
0x9a287fc  SUB SP, SP, #0x30
0x9a28800  STP x29, x30, [SP, #0x20]    ; saved-x30 slot = SP+0x28 (not 0xba68)
0x9a28804  ADD x29, SP, #0x20
...
0x9a2882c  STP xzr, x10, [SP, #8]       ; clears SP+8 to 0
0x9a28830  STRH w9, [SP, #0x8]          ; <- the STRH; w9 = MOV w9, #0x42
0x9a28834  BL  <printk-like helper>
```

The STRH is correctly lifted (2-byte write, value 0x42). It writes to the function's OWN local stack at `SP+8`, which equals `0xffffffc00800ba68` when SP_body = `0xba60`. THIS IS THE KERNEL'S INTENDED BEHAVIOR — the kernel is storing 0x42 as a local 16-bit struct field (probably a length, flags byte, or similar).

After this function RETs, its frame is popped. The address `0xffffffc00800ba68` holds the value `0x0000000000000042` (since the STRH wrote 0x42 to bytes 0-1 and the prior STP cleared bytes 2-7).

## Where the actual bug lives
The OOPS shows `pc = lr = x30 = 0x42` — some LATER function's epilogue did `LDP x29, x30, [...]` (or `LDR x30, [...]`) that read `0xffffffc00800ba68` as its saved-x30 slot, getting `0x42`, and `RET` jumped to `0x42`.

For SOME function with body-SP = `0xba60` and saved-x30 at `SP+8`, that LDP loads `0x42`. The hunt could not identify WHICH function does this without load-tracking instrumentation.

Two scenarios:
(a) A `LDP x29, x30, [SP, #N]` lifter bug — wrong N decoded, loading from the wrong slot.
(b) A different function's prologue STP didn't actually store its x30 (lifter bug elsewhere), leaving the slot stale with the leftover 0x42 from the prior function.

## Productive code changes left in place
1. `aether-translator/src/decoder/branch_sys.rs:281` — added decode + lift for BRAA/BLRAA/BRAB/BLRAB (treat as plain BR/BLR since PACIASP/AUTIASP are no-ops in this DBT). Previously these returned Unimplemented and the DBT silently skipped the indirect call — likely starving some init paths.
2. `aether-translator/src/runtime/mmu.rs` — added `EBPF_STORE_VAL_MAX` filter + `aether_arm_ebpf_store_value_max()` API. Tracker still works without filter; arm via boot_x86.rs to enable.
3. `hypervisor/src/boot_x86.rs` — `__stack_chk_fail` body now `LDP x29, x30, [SP]; XPACLRI; RET`. The XPACLRI (not AUTIASP) is correct because PACIASP/AUTIASP are no-ops in our DBT, so XPACLRI's strip-without-auth handles a plain saved-x30 correctly.

The diagnostic instrumentation (re-arm tracker + progressive dump) is commented out — re-enable when running another hunt iteration.

## Next-session attack plan
The static analysis from this session narrows the problem to: **a function whose body-SP at LDP time is 0xba60 and whose saved-x30 slot is at SP+8**. To find it:
1. Add a LOAD tracker mirroring `ebpf_store_record` — log every load from the stack window with PC + VA + loaded value. The LOAD of value 0x42 from VA `0xba68` IS the buggy LDP.
2. OR: hook the DBT just before any `RET` instruction; dump x30, SP, [SP], [SP+8] each time. The trap-on-low-x30 case identifies the offending RET.
3. Once the loading PC is known, decode its insn (LDP/LDR), check the imm offset, verify the lifter produces the correct address.

## Sanity numbers
- 1316 hypervisor + 66 translator tests still pass (host-side regressions: zero).
- Boot still reaches Linux Oops at PID 1 swapper/0 — same blocker, but now we have an actual lead on where to drill next.
- 18,016 UART lines, DBT iter at OOPS ~0x2570000 with the diagnostic build.
