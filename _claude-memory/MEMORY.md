# AETHER — Memory Index

- ★[RULE — code-review agents, not multi-boot, for huge/multi-fault blockers](rule-codebase-review-not-multiboot.md) — 2026-06-26 user-set. Multi-fault/capture-resistant blocker → fan out focused code-review agents (sequential groups of ~2), root-cause by static analysis, fix+host-validate, boot ONLY to confirm. Always use strong_watch.sh.

- ★[FEEDBACK — fix bugs statically before re-running; capture runs, not guess runs](feedback-fix-before-rerun.md) — 2026-10-08 user-set.
- ★[ARM tier end-to-end PROVEN (2026-10-08, 9f34e2f)](arm-tier-e2e-proven.md) — EL2→GKI→userspace on 4 CPUs in QEMU after 12 fixes; run-arm-auto.py recipe; rules in CLAUDE.md "EL2 Runtime Rules".
- ★[2026-10-05 clean baseline + code-reality audit](baseline-2026-10-05.md) — "✅ chapter" ≠ wired (~50 spec-only modules); x86 runs host-mode DBT not a VM; tests now deterministic (one EXEC_LOCK); ranked plan in docs/GAP-ROADMAP.md; Bash needs Git usr/bin on PATH.

## Phase G — x86 DBT → SurfaceFlinger (current)
- ★[apexd/bpfloader/update_verifier walls all FIXED by 2026-07-02; 15 Fable-5 miscompiles fixed 07-03](phase-g-tbl-multireg-t12187.md) — apexd fix lives in images (/metadata+/data, uncompressed .apex w/ SELinux xattr), not the repo. Next: confirm boot → zygote → SF. Full history + boot recipe inside.
- [DBT atomic/store/SIMD/W-form audit = ALL CLEAN](phase-g-dbt-atomic-store-audit-clean.md) — 2026-06-29. 4 agents + manual verify: live lowering correct; lower_atomic.rs + lower_simd.rs DEAD; keystore2 SIGSEGV = RO-/data env, not a miscompile. Don't re-hunt.
- ★[TBL multi-reg + MAX_ITERS cap → record t12187](phase-g-tbl-multireg-t12187.md) — 2026-06-26. MAX_ITERS=2e9 silently capped EVERY boot at t5312 (→50e9 = real unlock); multi-reg NEON TBL/TBX landed (t11664 crash-loop cause). Reached t12187. Composer HAL prepped (docs/phase-g/composer-hal-batch.md). Boot+watcher recipe inside. Session-teardowns are the recurring boot-killer.
- [getmntent gate FIXED — LDPSW imm7 scale bug](phase-g-ldpsw-scale-getmntent-gate.md) — 2026-06-20. load_store.rs scaled LDPSW imm7 by 8 not 4 → switch_root EINVAL. Fix: scale = opc==0b10 ?3:2.
- [chained-block stale PC_SLOT fix (init SEGV)](phase-g-chained-block-pcslot-fix.md) — 2026-06-24. Block-chaining bypassed dispatcher PC_SLOT seed → stale resume PC memop fault. Fix: dbt.rs stamp PC_SLOT for ALL memops.
- [branch_patches OOM leak](phase-g-branch-patches-oom-leak.md) — 2026-06-24. Per-cold-block BTreeMap leak in translate_block → host bump-heap OOM. Fixed to reused Vec.
- [display path to SurfaceFlinger](phase-g-display-path.md) — 2026-06-21. Gap1 simple-framebuffer DT node+vblank copy (hypervisor); Gap2 SwiftShader EGL + Gap3 gralloc are image-side.
- [mount/SIGILL/switch_root chain](phase-g-mount-sigill-switchroot-chain.md) — 2026-06-19. 5 walls: KPTI tramp-pgd, PEND spurious-fault clear before SVC, ADDP lowering, root=rw.
- [KPTI tramp-pgd fix; init reaches mount()](phase-g-kpti-trampoline-pgd-fix.md) — 2026-06-19. mmu.rs Err-branch KPTI fallback (snapshot swapper from cur+0x2000) so vmap kernel stack resolves.
- [Android init RUNS; deadlock fixed; WHPX](phase-g-userspace-init-reached.md) — 2026-06-18. SLUB + iattr_mutex/nd_async deadlocks fixed (EL1-preemption deferral); init runs at EL0. WHPX accel impl.
- [REACHED exec/init LANDMARK + LSE atomics fix + 3.9× perf](phase-g-reached-init-exec.md) — 2026-06-11→13. Kernel reached "Run /init"; EXTR operand-swap fix; LSE atomics were silent no-ops (SWP/CAS) → implemented in lower_int; block-safety verdict cache.
- [x30=0x42 OOPS resolved + host-stack-overflow fix](phase-g-x30-hunt-results.md) — 2026-06-11. ptp BUG fall-through (NOP cbnz, not BRK); 2MiB BSS dispatch stack; 32MiB RAM top-margin.

## Phase E/G kernel-boot lifter fixes (all resolved — detail in topic files if a regression appears)
- [TBZ/TBNZ/CBZ/CBNZ preserve ARM NZCV](phase-g-tbnz-nzcv-preserve.md) — internal Cmp+Csel corrupted NZCV; bracket with Mrs/Msr.
- [LDXP/STXP pair + CLZ/CLS W-form](phase-g-ldxp-clz.md) — STXR ignored pair flag; CLZ W-form lzcnt-32.
- [RBIT + UMULH + UD2 sentinel + cache flush](phase-e-rbit-umulh-cache.md) — RBIT was NOP; UMULH lifted as Madd low; flush block_cache after code_buf.reset.
- [AT/UMADDL fix + pcpu BUG](phase-e-at-modeling.md) — AT S1E1R+PAR_EL1 ends spurious-fault loops; UMADDL/SMADDL split.
- [LDPSW + probe + spurious-fake](phase-e-ldpsw-fix.md) — LDPSW sext; probe_handoff_writable_extent (UEFI non-RAM holes); fake-zero walker fallback.
- [BPF JIT bypass hotpatch](phase-g-bpf-jit-bypass-hotpatch.md) / [ptp insn[20]=0](phase-g-ptp-bpf-jit-blocker.md) / [fortify-thunk](phase-g-fortify-thunk-identified.md) / [stack_chk→RET](phase-g-stack-chk-fail-ret.md) / [unwind-1-frame stub](phase-g-unwind-1-frame-stub.md) / [x30 clobber investigation](phase-g-x30-clobber-investigation.md) — 2026-06-08→09 kernel-boot hot-patches + lifter hunts, all superseded.
- [Phase F — cpio parser + gates PASS](phase-f-cpio-gates.md) — 2026-06-07. hypervisor::cpio newc parser + PhaseFGate, 11 tests.

## Reference / environment
- [Kernel rebuild recipe (GKI 6.1.79)](kernel-rebuild-recipe.md) — WSL guest-kernel rebuild config + qemu/_kbuild_step2.sh; fixes /dev/null-missing init crash.
- [WHPX unblocked + /dev/null root cause](whpx-ovmf-amd-blocker.md) — WHPX ~30-70× TCG (-cpu kvm64 + main.rs gate-bypass); cross-page FAR fix.
- [Phase 3 — AOSP images → /system mount](phase3-aosp-images.md) — PMEM pivot (CONFIG_OF_PMEM; system.raw at PA 0x300000000 → /dev/pmem0); system-as-root.
- [x86 JIT-everything is non-negotiable](x86-jit-everything-nonnegotiable.md) — never pitch native-x86 AOSP; kernel must be real ARM64 translated live.
- [Windows cargo build invocation](windows-cargo-build-invocation.md) — cargo at C:\Users\VAJRA\.cargo\bin; host-test + x86-build commands.
- [FORGE coding-AI blueprint in D:\VirtualAI](forge-coding-ai-blueprint.md) — separate project; 21-file strategy doc + ch06/P1 working code.

## Phase A–D kernel bring-up + M4b DBT bootstrap (all resolved — historical)
- [ADR/ADRP per-insn PC fix](adr-adrp-per-insn-pc-fix.md) / [printk LIVE Android15](phase-d-printk-live-android15.md) / [walker-kimg-fallback](phase-d-walker-kimg-fallback.md) / [BRK injector](phase-d-brk-injector-blocker.md) — 2026-06-06 Phase D: kernel reached printk + start_kernel C.
- [REV/BSWAP r32 fix](rev-bswap-r32-fix.md) / [Phase B step1 setup_machine_fdt](phase-b-step1-symbolize.md) / [Phase B→C entry](phase-b-done-phase-c-entry.md) / [Phase C shift-spill](phase-c-shift-spill-fix.md) / [Phase C step1+3](phase-c-step-1-3-done.md) / [Phase A DTB+initrd](phase-a-dtb-initrd-complete.md) — 2026-06-06 DTB validate → VBAR → fault drill.
- [M4b-6 SIMD coverage](m4b6-simd-coverage.md) / [M4b-5 first HW boot](m4b5-first-hw-boot-log.md) / [M4b design pointer](m4b-design-blueprint-pointer.md) / [JIT engine missing](x86-jit-execution-engine-missing.md) / [QEMU x86 boot loop](qemu-x86-boot-loop.md) / [fixmap trace](m4b6-fixmap-trace-findings.md) — 2026-06-04→06 DBT engine bootstrap + first real-HW ARM64-on-x86 execution.
