# SKILLS.md — Part VI: Production Hardening & Release (Chapters 65–70)

## Confidence Disclosure

**HIGH for Rust unsafe code auditing methodology, Spectre v2 mitigation concepts, GitHub Actions CI/CD structure, and release signing theory. MEDIUM for SMMU fault injection testing, VM exit profiling technique, and 2MiB large page promotion timing. LOW for specific fingerprint detection techniques used by current anti-cheat systems (they change frequently), HVC fuzzing corpus construction, and HSM-backed release signing infrastructure.**

This part is the difference between a hypervisor that works and a hypervisor that ships. Security hardening, performance tuning, and fingerprint elimination each require methodical verification against real hardware — QEMU numbers are not meaningful for any of these.

---

## Required Primary Sources

**ARM Security Advisories** (developer.arm.com/support/security-update):
- Spectre v2 variants — branch target injection (BTI) on ARM64
- CVE-2017-5715 (Spectre v2): branch predictor injection; mitigated by `CLRBHB` (Armv8.5+ FEAT_CLRBHB) or `BhbLoopFlush` software loop on older CPUs
- CVE-2017-5754 (Meltdown): fixed in hardware on Armv8.3+; AETHER targets Snapdragon X Elite which has the fix
- Check ARM advisory page for any new variants before shipping

**ARM Architecture Reference Manual `DDI0487`:**
- FEAT_CLRBHB: `CLRBHB` instruction — clears branch history buffer; available on Armv8.5+
- `BPIALL` (Branch Predictor Invalidate All) — available on older Armv8; higher overhead than CLRBHB
- `VBAR_EL2` flushing requirements on EL1→EL2 transitions

**Xen Security Advisories** (xenbits.xen.org/xsa):
- All advisories tagged ARM-relevant — each documents a real hypervisor vulnerability exploited on real hardware
- Pay particular attention to: XSA-254 (Spectre v2 on ARM), XSA-286 (guest-controlled hypervisor memory access via HVC)

**Linux Kernel Spectre mitigation source** (`arch/arm64/kernel/entry.S`):
- `__mitigate_spectre_bhb_loop` and `__mitigate_spectre_bhb_fw` — reference implementations for software BHB flush loop on older hardware
- `MITIGATE_SPECTRE_BRANCH_HISTORY` assembly macro — shows exactly where mitigations are inserted in the exception entry path

**GitHub Actions documentation** (docs.github.com/en/actions):
- `on: [push]` vs `on: pull_request` triggers — per-commit vs per-PR distinction
- `runs-on: [self-hosted, arm64]` — self-hosted runner registration for hardware test machines
- Composite actions for reusable steps (build, sign, upload)
- Artifact upload/download between jobs

**Sigstore / cosign documentation** — or traditional GPG/RSA release signing — for signing EFI binaries and release manifests. RSA-4096 with HSM backing is required for production.

---

## Secondary Sources

**Spectre / Meltdown checker** (github.com/speed47/spectre-meltdown-checker) — run inside the guest to verify mitigations are active; produces structured output showing which CVEs are mitigated.

**Linux kernel Self-Protection Project (KSPP)** (kernsec.org) — hardening techniques applicable to hypervisors: stack canaries, CFI, read-only data sections, minimal attack surface.

**AFL++ fuzzer documentation** (github.com/AFLplusplus/AFLplusplus) — for HVC fuzzing corpus generation and coverage-guided fuzzing of the HVC handler dispatch path.

**`perf` tool** — VM exit profiling via `perf kvm stat` on a Linux host running KVM; provides a reference distribution of exit reasons for comparison with AETHER's `ExitCounter` data.

**mdBook documentation** (rust-lang.github.io/mdBook) — for building AETHER's documentation as a static site; integrates well with GitHub Pages and GitHub Actions.

---

## Critical Concepts

**Every `unsafe` block requires a SAFETY comment.** The comment must explain exactly why the invariant holds, not just state "this is safe." Pattern: `// SAFETY: <specific reason>`. The `UnsafeAuditRecord` type formalizes this: file, line number, rationale, status (Reviewed/PendingReview/Unannotated). `status=Unannotated` is treated as a security bug.

**SMMU fault → terminate guest (not log and continue).** A guest that triggers an SMMU fault attempted DMA outside its allowed range. This is a security event. `SmmuFaultPolicy::TerminateGuest` is the only production-safe policy. `LogAndContinue` exists only for development builds and must be removed before any release. Continuing after an SMMU fault allows DMA to re-assert — the guest can use timing to extract data.

**Spectre v2 mitigations must be on EVERY EL1→EL2 transition path.** This includes: sync handler entry, IRQ handler entry, FIQ handler entry, SError handler entry. If any entry path omits the BHB flush, a guest can inject branch targets into the hypervisor's predictor state and speculatively execute hypervisor code paths with guest-controlled data. Check: grep the vector table for the mitigation macro — must appear in all eight relevant entry slots.

**`CLRBHB` vs `BhbLoopFlush` selection at runtime.** Snapdragon X Elite supports FEAT_CLRBHB (Armv8.5+). Older ARM64 hardware uses the software loop flush (`BhbLoopFlush{iterations: 32}`). The `SpectreV2Mitigation` enum must be selected based on the CPU's MIDR value at boot, not compile-time.

**HVC fuzzer must cover ALL dispatch paths.** Send 10M random HVC function IDs (not just the AETHER vendor range). Unrecognized function IDs must return `SMCCC_RET_NOT_SUPPORTED (-1)` without accessing any guest state. Function IDs that look like PSCI IDs must be handled by the PSCI dispatcher, not by the HVC fuzzer's "unrecognized" path. Coverage-guided fuzzing that monitors all `match` branches in `handle_hvc()` is preferred.

**VM exit profiling: identify top exit reasons before optimizing.** Common exit reasons in gaming workloads: timer interrupts (WFI trap), CPUID instructions (if HCR_EL2.TID3=1 for those registers), and instruction/data aborts from MMIO regions. Optimize the most frequent first. WFI halt-polling for <50µs eliminates most timer exit latency.

**2MiB large page promotion.** After a guest's working set is established (post-boot), convert 4KB Stage 2 mappings to 2MiB L2 block descriptors where the entire 2MiB region is contiguous, same type (Normal/Device), and same permissions. This reduces Stage 2 TLB pressure by 512×. Do NOT promote MMIO regions to large pages — MMIO requires page-granularity SMMU STE entries.

**Fingerprint detection is adversarial and evolves.** Anti-cheat systems update their detection heuristics regularly. The Chapter 67 test suite is a snapshot in time. Key stable fingerprints to eliminate: timer frequency (must be 19.2 MHz for Snapdragon X Elite, not QEMU's 62.5 MHz), CPU topology (Cortex-X4 + Cortex-A720 cluster count must match declared SoC), ACPI OEM strings (must match real Snapdragon X hardware), sensor ODR (exactly 100 Hz ±0.5 Hz — not 99.7 or 100.3).

**`MIDR_EL1` must never be trapped or modified.** HCR_EL2.TID3 traps certain CPUID-equivalent reads; leave MIDR-equivalent registers untrapped. Android reads the real CPU identity — this is a feature, not a bug. A hypervisor that intercepts MIDR to return a fake CPU identity produces a detectable inconsistency between MIDR and CPUID cache topology registers.

**Release signing must use an HSM-backed key.** The signing key for `hypervisor.efi` and `update-manifest.json` must be RSA-4096 in a Hardware Security Module. A key stored as a file on a developer machine can be extracted if the machine is compromised. HSM-backed signing means the key never leaves the HSM; signing operations happen inside the HSM.

**All 7 Phase 5 documentation deliverables are required.** Missing any one means `Phase5GateCriterion::documentation_delivered = false` and the release gate does not open. The architecture document must match the shipped code — not the aspirational design. `validate_architecture_doc_matches_source()` should be a CI check.

---

## Common AI Mistakes In This Domain

Claude generates Spectre v2 mitigation that is only inserted in the sync exception entry path, omitting IRQ, FIQ, and SError paths. All four must have the mitigation.

Claude generates `CLRBHB` unconditionally without runtime CPU detection. `CLRBHB` is undefined instruction on pre-Armv8.5 CPUs — must check FEAT_CLRBHB availability via `ID_AA64ISAR2_EL1.CLRBHB` at boot.

Claude generates SMMU fault handler that calls `icc::eoir1()` to acknowledge the fault interrupt then continues guest execution. SMMU faults must terminate the guest — not retry the DMA.

Claude generates HVC handlers that use guest-supplied addresses as direct Rust references (`unsafe { &*(ipa as *const T) }`) without `HvcInputValidator::validate_ipa_argument()`. This allows a guest to forge any address, including hypervisor stack addresses.

Claude generates large page promotion that promotes MMIO regions, producing guest data aborts when the SMMU's page-granularity permissions conflict with the 2MiB block descriptor's permissions.

Claude generates a CI pipeline where the nightly AOSP build runs on the per-commit path. AOSP check builds take 30–60 minutes — they must run nightly only, never on every commit.

Claude suggests committing the release signing key as a file in the repository. Release signing keys must be in an HSM or a secrets manager, never in a repository.

Claude generates a fingerprint test that only checks MIDR_EL1 and timer frequency, omitting CPU topology, ACPI OEM strings, and sensor ODR. Each is a separate fingerprint vector that anti-cheat systems check independently.

---

## Verification Protocol

**For unsafe audit (Ch 65):**
1. `grep -rn "unsafe" hypervisor/src/ | wc -l` — establish baseline count
2. Every line must appear in `UnsafeAuditRecord` with status=Reviewed
3. HVC fuzzer: 10M random `(function_id, x1, x2, x3)` tuples — zero EL2 crashes, zero data leaks to wrong guest

**For Spectre v2 (Ch 65):**
1. `spectre-meltdown-checker` inside guest — Spectre v2 must report "NOT VULNERABLE"
2. Inspect disassembly of exception entry paths — confirm mitigation instruction before first memory access
3. For Armv8.5+ (Snapdragon X Elite): `ID_AA64ISAR2_EL1.CLRBHB != 0` → use `CLRBHB`

**For performance (Ch 66):**
1. ARM tier: gaming workload (30-minute Free Fire session) — `ExitCounter` p99 exits/second ≤ 1000
2. ARM tier: app cold launch (10 trials) — p99 ≤ 800ms
3. ARM tier: frame time (glmark2-es2, 1000 frames) — p99 ≤ 17ms
4. x86 tier: same tests with x86 targets (33ms frame, 1800ms launch, 10000 exits/s)

**For fingerprint elimination (Ch 67):**
1. `cat /proc/cpuinfo` inside guest — CPU model matches declared SoC
2. `cat /sys/devices/system/clocksource/clocksource0/current_clocksource` — `arch_sys_counter`
3. `adb shell cat /proc/timer_list | grep "clock 0"` — frequency = 19200000 Hz
4. Run the DMA-Guard / GameGuard PoC test suite — zero detections

**For CI/CD (Ch 68):**
1. Push a trivial commit — CI completes in < 60 seconds
2. Open a PR — CI runs QEMU Tier 1 gate; all 3 tests pass; duration < 15 minutes
3. Release tag: signed `hypervisor.efi` produced; `cosign verify` or `gpg --verify` succeeds

---

## Pre-Flight Checklist

- [ ] Read all ARM Security Advisories from the past 5 years tagged ARM64 before starting Ch 65
- [ ] Read all Xen Security Advisories tagged ARM-relevant — especially XSA-254 and XSA-286
- [ ] Run `spectre-meltdown-checker` on AETHER's QEMU Tier 1 setup to establish baseline
- [ ] Establish a fuzzing harness for HVC dispatch before implementing the production HVC handlers in Ch 64
- [ ] Profile VM exit reasons on real hardware with a gaming workload before optimizing — measure first, optimize second
- [ ] Set up GitHub Actions self-hosted runners on Snapdragon X Elite, Intel Core Ultra, and AMD Ryzen 9 machines before Ch 68
- [ ] Write the architecture document alongside implementation — do not defer to end; it will be stale
- [ ] Procure HSM or cloud HSM (AWS KMS, Google Cloud HSM) for release signing before generating the release key
