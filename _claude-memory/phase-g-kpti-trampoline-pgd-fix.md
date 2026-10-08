---
name: phase-g-kpti-trampoline-pgd-fix
description: "KPTI tramp-pgd fallback fixes the el1h stack-fault loop; init reaches mount; next wall = el1_abort kernel-uaccess CoW loop on init's exe"
metadata: 
  node_type: memory
  type: project
  originSessionId: 9cacf9ad-18f9-4930-870c-8e108713751b
---

2026-06-19. Phase G (x86 DBT, WHPX, simpledrm/GCC 6.1.79). **LANDMARK FIX + new wall.**

**ROOT CAUSE FOUND & FIXED — KPTI trampoline pgd.** After the FIPS-crypto unblock, init wedged the kernel in a tight 3-PC loop `vectors+0x200 (el1h_64_sync) → el1h_64_sync` — the **el1h_64_sync vector recursively faulting**: `stp x0,x1,[sp]` couldn't save regs because the **kernel vmap stack** (`0xffffff80_3ee2_xxxx`, vmalloc region) translation-faulted (esr=0x96000045, DFSC=0x05 translation L1) → nested abort → recursion. `walk_debug` proved `L1[0]` of `ttbr1=0x614fd000` is genuinely 0. **`ttbr1=0x614fd000` is the KPTI `tramp_pg_dir` (maps ONLY the trampoline — no vmalloc/no vmap-stack/no linear map); the kernel pgd is `swapper_pg_dir=0x614ff000`.** Confirmed by the arm64 linker layout: `tramp_pg_dir, reserved_pg_dir, swapper_pg_dir` are consecutive PAGE_SIZE pgds → **swapper = tramp + 0x2000** (live: 0x614ff000 = 0x614fd000 + 0x2000). The DBT redirects exception entry straight to the real vectors (exceptions.rs inject REAL_VECTORS_EL1), so the entry trampoline's `tramp_map_kernel` TTBR1 switch is **never applied** — the kernel runs at EL1 with `tramp_pg_dir`. Kernel ran 1334 syscalls anyway because kimg+linear accesses use the kimg-fallback; only vmalloc (vmap stacks) had no fallback.

**THE FIX (in aether-translator/src/runtime/mmu.rs aether_mmu_xlate):**
- **Err-branch KPTI fallback**: on a high-VA walk miss, retry against the proven swapper. `KERNEL_PGD_SNAPSHOT` is set ONLY by the fallback's differential resolve (`cur` fails, `cur+0x2000` succeeds → snap=cur+0x2000=swapper); bootstrap uses the +0x2000 offset. NEVER snapshot from a plain successful walk (early-boot transient pgds idmap/create_kpti_ng_temp_pgd would poison it → corrupted TTBR1 → `queued_spin_lock_slowpath+0x54` deadlock at 0xefc144).
- **Fast-path**: when live TTBR1 == proven tramp (`snap-0x2000`), walk swapper DIRECTLY (1 walk, not walk-fail-then-fallback). Restricted to the EXACT proven tramp base so early-boot temp pgds are untouched. `walk_from_ttbr(sysregs,va,is_w,base)` added (refactor of `walk`).
- `kernel_pgd_snapshot()` safe accessor; `MMU_KPTI_FALLBACK_HITS`/`MMU_FB_CUR`/`MMU_FB_KPGD` telemetry.

**FAILED approaches (don't repeat):** (1) forcing swapper as PRIMARY for all high VAs → breaks early boot (temp pgds). (2) inject/eret TTBR1 switch to emulate tramp_map_kernel/tramp_unmap_kernel — NEVER FIRES (`t1sw=0`): the kernel sets tramp DURING EL1 via the exit-trampoline MSR, after inject; at EL0-fault inject time cur_base != tramp. Reverted; SR_TTBR1/TTBR1_SWITCH_FIRED/kernel_pgd_snapshot left in place but inactive.

**RESULT:** el1h stack-fault loop GONE. init now reaches **mount() (syscall total=0x536, nr=0x28)** and demand-pages a large post-mount region (anon FARs advance monotonically 0x7fb8471000→0x84a3→stack 0x7fd475xxxx; ~2 faults/page = read→RO-zero-page then write→CoW, NORMAL). kpti fast-path hits ~265M (kernel runs entirely on tramp at EL1; fbcur=0x614fd000/fbkpgd=0x614ff000).

**NEW WALL = el1_abort kernel-uaccess CoW loop.** A 600M-stall-budget run PROVED a real wedge (NOT slowness): total frozen at 0x536 for **130M+ dispatches**, PC ring stuck in `el1h_64_sync_handler / enter_from_kernel_mode / el1_abort / __swpan_entry_el1`. The kernel does uaccess (copy_to/from_user / put_user) on init's exe at **0x5583d072e8 (esr=0x96000007 translation L3) / 0x5583d072e9 (esr=0x9600004f permission L3)** — alternating translation+permission on consecutive bytes = a CoW-on-uaccess that never resolves. NOT a TLB-cache-stale bug (aether_mmu_tlbi_va flushes the WHOLE software TLB on any TLBI). NOT an EL0-fault loop ([wstore] never fires; only first-40 [uflt] dumps, all curEL=0). Likely a PTE-coherence / fault-delivery bug in the EL1-source uaccess path (kernel writes the CoW PTE but the retry doesn't see writable; same class as the move_page_tables `curmem=0` symptom seen earlier).

**NEXT SESSION:** add an EL1-source (curEL=1) low-VA fault LOOP detector (the current [uflt] UF_REPEAT path is EL0-biased and the EL1-uaccess faults alternate FARs so never trip it) → capture the exact looping far + walk + does the kernel's CoW PTE write land where the TTBR0 walk reads (a [wstore]-style watch armed on the EL1-uaccess far). Build/boot: `cargo +nightly build -Z build-std=core,alloc,compiler_builtins -Z build-std-features=compiler-builtins-mem --release --target x86_64-unknown-uefi -p hypervisor --features qemu,whpx_hostmode,fex_linked`; `WHPX=1 HARD_TIMEOUT=900 FROZE_SECS=400 bash qemu/grind_boot.sh`. STALL_NO_SVC_LIMIT now 80M. Diagnostics live: [kflt] kernel-VA fault walk, fbcur/fbkpgd/t1sw/kpti in [sys] heartbeat. 660 host tests green.
