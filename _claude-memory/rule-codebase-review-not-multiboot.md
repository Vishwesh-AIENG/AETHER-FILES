---
name: rule-codebase-review-not-multiboot
description: "For a huge/multi-fault or capture-resistant blocker, fan out code-review agents (static analysis) instead of iterating boot-based diagnostics"
metadata: 
  node_type: memory
  type: feedback
  originSessionId: 9cacf9ad-18f9-4930-870c-8e108713751b
---

**RULE (user-set 2026-06-26):** When a blocker turns out to be HUGE / have MULTIPLE candidate faults in the codebase, or resists fault-capture, do NOT iterate with multiple boot-based diagnostic captures. Run code-review agents over the codebase to root-cause it by static analysis instead.

**Why:** each AETHER x86-DBT boot is ~35 min under WHPX, so guess-and-boot is slow and hits red herrings. The keystore2 SIGSEGV (2026-06-26) burned 3 diagnostic boots on 2 red herrings (clear_page `far=0x502558`; the 78×-each FETCH ABORTs = normal code demand-paging) and the crash was capture-resistant (keystore2 catches its own SIGSEGV; `EL0FLT_HITS=0`). Then 4 sequential code-review agents (control-flow/stack, big-int crypto, SIMD-crypto, atomics/LSE) found the exact root cause — `SimdScalarDup` wipe-before-read at lift/mod.rs:1225 — in one pass. Static review was faster AND decisive.

**How to apply:**
1. Recognize the trigger: a blocker with several plausible fault sites, OR one the fault-capture infra can't pin in 1–2 boots.
2. Fan out FOCUSED code-review agents over the candidate subsystems (control-flow, arithmetic/carry, SIMD/crypto, atomics/LSE, MMU, etc.), each hunting silent miscompiles grounded in the actual lowering code, each giving a ranked TOP-N + concrete fix.
3. Run them in SEQUENTIAL GROUPS OF ~2 — a parallel fan-out of ~10 agents overloaded the API ("all agents failed due to load"); groups of 2 are reliable.
4. Synthesize the candidates, apply the strongest fix(es), add a host exec-proof/unit test, validate with `cargo test` (no boot), build the efi.
5. Boot ONLY to CONFIRM the fix — not to discover the bug.

See [[phase-g-chained-block-pcslot-fix]] for the worked example. Single-fault, well-localized blockers can still use a targeted diagnostic boot; this rule is for the multi-fault / capture-resistant case.

**RULE 2 (user-set 2026-06-26) — STRONG watchers, never waste hours on a wedged boot.** A boot can crash-loop or spin forever ("continuously produce waste") without ever hitting a clean halt/success — a watcher that only checks for success/hard-stop then sits idle wastes HOURS before notifying. ALWAYS arm `qemu/strong_watch.sh` (or equivalent) which exits/wakes FAST on wasted-cycle states, not just terminal ones: (a) CRASHLOOP — `received signal 11` ≥2 or `exited with status` ≥12; (b) STUCK_SPINNING — guest clock `[t]` frozen AND the recent `[dbt]` ring shows only a FEW distinct block PCs (a true tight loop); (c) NOPROGRESS — neither guest-clock nor service count advances for ~13 min; (d) QEMU_DOWN; plus SUCCESS (precise `started service 'X'`/`Boot is finished`, NOT `.rc`-parse substrings) / HARDSTOP (panic/reboot/Halting) / DBTWALL (TranslateFail/[dbt-arm]). Poll ~25s. Pass an extra early-success regex as `$1`.

**Watcher false-positive lessons (learned the hard way 2026-06-26):** (1) A frozen guest clock ALONE is NOT a hang — a slow-but-healthy op (apexd loop-mount of apex pkgs ~280s, dex2oat, zygote preload) pauses printk for minutes while executing VARIED code. STUCK must also require a TIGHT PC loop (`≤6` distinct PCs in the recent `[dbt]` ring); varied PCs = progressing, reset. (2) The kernel `[ t.tttttt ]` timestamp only appears on printk lines; `[dbt]/[sys]/[exc]` diagnostic lines have none, so `grep [t] | tail -1` returns the LAST printk's stamp even as diagnostics scroll — a stale-looking clock means "no printk lately," NOT necessarily hung. (3) On a STUCK/NOPROGRESS fire, ALWAYS re-check that the clock is *still* frozen 30s later before concluding it's a real hang — apexd's ~280s pause made me wrongly suspect the SimdScalarDup fix as a regression; the boot was fine and resumed.
