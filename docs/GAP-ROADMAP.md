# AETHER Gap Roadmap

Audited 2026-10-05 against the code, not the chapter docs. Baseline at commit
`d8abb61`: both UEFI targets and all tools build with **0 warnings**, and
**2,165 host tests pass deterministically** (3 consecutive full runs).

Status per chapter is in `CLAUDE.md` → *Chapter Progress*. This file is the
ordered work plan. Each item names the files to touch and how to verify it
without a boot where possible. Per the standing RULE, boot only to confirm.

---

## Done: ARM tier end-to-end (2026-10-08, commit `9f34e2f`)

QEMU `virt` (`-cpu max`, EL2): hypervisor → GKI 6.1 → initramfs userspace, with
`PROOF ch34 userspace=1`, `ch35 online_cpus=4`, `ch36` timer ticks on all CPUs plus IPIs.
Required 12 hypervisor fixes (see CLAUDE.md, "EL2 Runtime Rules"). Reproduce with
`qemu/run-arm-auto.py`.

**Next on the ARM tier (all QEMU-testable):**
| # | Gap | Where |
|---|---|---|
| A.1 | Program SMMUv3 (ch8/38) and prove a DMA translation (`-machine virt,iommu=smmuv3`) | `memory.rs` SmmuStreamTable, `pcie_assignment.rs` |
| A.2 | Exercise the HVC vendor ABI from the guest (ch64/47): EL0 cannot issue HVC, so a tiny guest kernel module or `guest_stub` mode calls `0x8600_0001..6` and prints results | `hvc_paravirt_abi.rs` → replace ad-hoc `dispatch_aether_hvc` |
| A.3 | Secondary cores run EL2 with the MMU off; give them `el2_mmu` too (needed for atomics/unaligned access on real HW) | `smp.rs`, `el2_mmu.rs` |
| A.4 | Restore EL2 W^X: the image is mapped RW+X (WXN cleared). Split code/data with a level-2/3 table from PE section bounds | `el2_mmu.rs` |
| A.5 | PSCI SYSTEM_OFF/RESET loop forever (`cpu.rs` TODO ch33): forward to firmware via SMC | `cpu.rs` |
| A.6 | Replace QEMU-specific constants (UART/DTB/kernel load) with ACPI SPCR/MADT + an on-disk kernel (AVB path) for Snapdragon | `main.rs`, `avb_boot.rs` |
---

## Tier 0: x86 Android to SurfaceFlinger (critical path, in progress)

The deepest-running path in the project. Already cleared: kernel → init → apexd
(33 APEX) → bpfloader. Fixed but not yet boot-confirmed: `update_verifier`
reboot, and the 15 Fable-5 silent miscompiles (2026-07-03).

| # | Gap | Where | Verify |
|---|---|---|---|
| 0.1 | Confirm boot of current tree past zygote-start | `qemu/run-x86-auto.py`, `strong_watch.sh` | boot (`SIG11_MAX=30 EXIT1_MAX=500 NOPROG_POLLS=40`) |
| 0.2 | **FCCMP/FCCMPE** UD2 gap (clang chained FP compares) | `lift/mod.rs` scalar FP cond-compare → new IR or Csel+Cmp | `at_exec_proof` + oracle |
| 0.3 | Vector FADDP/FMAXP/FMINP/FMAXNMP/FMINNMP, FMULX, FACGE/FACGT, FRECPS/FRSQRTS | `lift_simd_3same` FP arms, `lower_simd_ctx.rs` | exec-proof + oracle |
| 0.4 | Scalar FP16 incl FCVT S/D↔H (ART Half, Skia F16) | `lift/mod.rs` ftype gate, `lower_simd_ctx.rs` (F16C `vcvtph2ps`) | exec-proof |
| 0.5 | SQDMULH/SQRDMULH/PMUL | int 3-same opcodes in `lift/mod.rs` | exec-proof |
| 0.6 | LD2/LD3/LD4 de-interleave (hard-stops translation) | `decoder/load_store.rs:135` → lift → `lower_simd_ctx.rs` | exec-proof |
| 0.7 | Remaining adversarial reviews: decoder mis-routes (FRECPE siblings), load/store + atomics *decode*, regalloc/spill, `opt/*`, dispatcher/block-chaining, `mmu.rs` fault delivery, `crypto_rt`, `ir/serialize` | per `docs/phase-g/fable5-*.md` | review agents → exec-proof |
| 0.8 | SDiv/UDiv RDX clobber (latent) | `lower_int.rs` div arms (mirror MulHU/MulHS save) | exec-proof |
| 0.9 | Composer/allocator HAL (frame to screen) | `docs/phase-g/composer-hal-batch.md`; vendor.raw + `file_contexts` | boot to SF |
| 0.10 | PSCI SYSTEM_RESET parks forever (`halt()`), so every Android reboot needs a manual relaunch | `boot_x86.rs` reset path → warm reboot to OVMF (`0xCF9` reset) | boot |
| 0.11 | `/data` is tmpfs, so ART/odsign/bpf derivation redoes every boot (~2 h) | DTB fstab in `kernel.rs`; a persistent pmem/virtio-blk userdata image | boot |
| 0.12 | Extend the oracle corpus to **kernel** code (eBPF verifier etc.; currently userspace only) | `tools/corpus-extract`, `tools/dbt-oracle` | oracle sweep |

## Tier 1: make the Android image real (no new hardware needed)

| # | Gap | Where |
|---|---|---|
| 1.1 | Sensors HAL registers **no** sensors → implement against HVC `0x8600_0004` SENSOR_READ (Gaussian noise already in `paravirt.rs`) | `aosp/device/aether/aether_arm64/hal/sensors/service.cpp` |
| 1.2 | Radio HAL → paravirt modem page `0x0B00_0000` (AT cmds; "No SIM" gate) | `hal/radio/service.cpp` |
| 1.3 | Health / power / camera HALs are idle stubs | `hal/*/service.cpp` |
| 1.4 | x86: route the HVC vendor range via VMCALL/host-mode trap (today ARM-only in `arm64/exception.rs`) | `dbt_dispatch.rs`, `hvc_paravirt_abi.rs` |
| 1.5 | AETHER Manager app (ch63) has no source in repo | `packages/apps/AetherManager/` |

## Tier 2: wire spec-only modules into real boot paths (QEMU-testable)

| # | Module | Wiring |
|---|---|---|
| 2.1 | `avb_boot::run_avb_boot_pipeline` | Replace structural-only AVB in `boot_x86_avb.rs` / ARM path with real vbmeta signature + rollback check |
| 2.2 | `setup_wizard::init_setup_wizard` + `try_apply_preconfig` | Call from both boot paths before guest launch (read `setup-config.json` from ESP via `boot_x86_esp`) |
| 2.3 | `ota_update` | Implement `OtaRuntime` for the EFI host (NVMe/virtio-blk writes + UEFI vars); only `MockRuntime` exists |
| 2.4 | `recovery_mode` | Implement `RecoveryRuntime`; hook ch58 rollback guard |
| 2.5 | `configuration_app` | UEFI-variable read/write path, reachable from the Manager app via HVC |
| 2.6 | `hvc_paravirt_abi` | Make it *the* dispatcher (version check) instead of the ad-hoc `virtual_sensors_modem::dispatch_aether_hvc` |
| 2.7 | `app_compat` / `userspace_boot` | Already used as scanners; add the actual APK harness once SF is up |

## Tier 3: device passthrough (mostly QEMU-testable before hardware)

QEMU can emulate most of this, so it doesn't need to wait for hardware:
`-machine virt,iommu=smmuv3` (SMMUv3), `-device nvme` with an `nvme-subsys`
(Namespace Management), `-device igb` (SR-IOV NIC, QEMU ≥ 8), `-device qemu-xhci`.

| # | Module | Notes |
|---|---|---|
| 3.1 | `memory.rs` SMMU stream table | Never programmed today; prerequisite for every row below |
| 3.2 | `pcie_assignment` + `passthrough` | ECAM map + FLR + BAR map + STE; test with igb/nvme |
| 3.3 | `nvme_namespace` | QEMU nvme-subsys supports ns-mgmt |
| 3.4 | `network_passthrough` | igb VFs |
| 3.5 | `usb_passthrough` + input switch | qemu-xhci + usb-kbd |
| 3.6 | `gpu_sriov` / `adreno_render` / `android_x86_userspace` GPU | **Needs real hardware** (Adreno SR-IOV; NVIDIA/AMD/Intel Arc) |

## Tier 4: architecture decision (x86)

The live x86 path runs the Android kernel as **translated code in host mode**
with a software MMU. It doesn't run in VMX non-root (`boot_x86.rs` ~1874).
VMLAUNCH/VMRUN are only reached on the no-kernel smoke path. Either:
- (a) run the DBT dispatch loop *inside* a VMX/SVM guest (EPT/NPT isolation as the spec describes), or
- (b) formally accept host-mode DBT and amend ch3/ch18/ch25 isolation claims.

Decide before ch65 (security audit), because the audit's scope depends on it.

## Tier 5: hardware bring-up

| # | Gap |
|---|---|
| 5.1 | ARM tier on Snapdragon X: UART from ACPI SPCR, GIC/timer from MADT/GTDT (MADT path exists), no QEMU loader. Kernel/DTB must come from disk (AVB path, 2.1) |
| 5.2 | x86 on real Intel + AMD (ch54 gate): currently QEMU/WHPX only |
| 5.3 | Installer `--apply` on a real machine (elevated): ESP GPT probe is real now; also check Boot#### index scan (only probes `Boot0000–000F` on Windows) |
| 5.4 | Installer: Windows NVMe namespace creation (today Linux `nvme-cli` only); config-partition write is a stub (`install.rs` step 10) |

## Tier 6: chapters 65–70

| Ch | Starting point |
|---|---|
| 65 Unsafe audit | Hypervisor `unsafe` blocks + translator exec paths; scope depends on Tier 4 |
| 66 Performance | DBT throughput (~346K dispatch/s under WHPX); block chaining, AOT queue (`runtime/aot.rs` has placeholder scan) |
| 67 Fingerprint audit | `fingerprint.rs` strategy table vs the real image (`ro.*` props, CPUID/MIDR exposure) |
| 68 CI/CD | `.github/workflows/aether-translator.yml` covers the translator only, on Ubuntu (where `at_exec_proof` is compiled out). Add: hypervisor host tests, both UEFI builds, tools, a Windows runner for exec-proofs |
| 69 Docs | Note: `.gitignore` excludes `*.md` and `docs/` (code-only push directive, 2026-06-18) |
| 70 Release | After tiers 0–5 |

---

### Verification commands (clean baseline)

```powershell
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
cargo +nightly test -p hypervisor -p aether-translator      # 2,101 tests
cargo test -p aether-install -p compat-check -p dbt-oracle # 64 tests
cargo +nightly build -Z build-std=core,alloc,compiler_builtins -Z build-std-features=compiler-builtins-mem --release --target x86_64-unknown-uefi -p hypervisor --features qemu,whpx_hostmode,fex_linked
cargo +nightly build -Z build-std=core,alloc,compiler_builtins -Z build-std-features=compiler-builtins-mem --release --target aarch64-unknown-uefi -p hypervisor
```
