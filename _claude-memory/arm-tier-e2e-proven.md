---
name: arm-tier-e2e-proven
description: "2026-10-08 ARM tier booted end-to-end for the first time (EL2 → GKI → userspace, 4 CPUs) after 12 hypervisor fixes; recipe + where the rules live"
metadata:
  node_type: memory
  type: project
  originSessionId: fa440304-52a3-41a3-b66b-5b09c4098a61
  modified: 2026-10-08T08:47:37.331Z
---

2026-10-08 (commit 9f34e2f, pushed): ARM tier went from "hangs before Hypervisor ready" to a full userspace proof in QEMU virt (-cpu max, EL2, TCG): `PROOF ch34 userspace=1 / ch35 online_cpus=4 / ch36 timer ticks all CPUs + ipi_delta / PROOF done` in ~9 s; -smp 1 also passes. Before this the ARM "Live" chapter labels were never run-verified (they were wrong).

Recipe: initramfs built in WSL with the local Bootlin toolchain (/root/aarch64--glibc--stable-2024.02-1) via qemu/initrd-src/build.sh → qemu/initrd-proof.cpio; run `py -3 qemu/run-arm-auto.py --kernel _kernel_new --initrd qemu/initrd-proof.cpio --smp 4 --until "PROOF done"` (`--dump-on-stop` for hangs). The 9 EL2 runtime rules (no EL2 state in guest RAM, Emulated ELR+=4, sysreg emulation+ID sanitize, EOImode=1, SMC conduit, MADT topology, MMU-off table switch, AMBA PL011 DT node, APK/API) are in CLAUDE.md "EL2 Runtime Rules". ARM next steps (SMMU, HVC ABI exercise, secondary EL2 MMU, W^X, PSCI off/reset, Snapdragon constants) in docs/GAP-ROADMAP.md.

**Why:** user asked to make the ARM side end-to-end with proof before documenting. **How to apply:** treat any ARM change as needing the run-arm-auto proof to stay green; see [[baseline-2026-10-05]], [[feedback-fix-before-rerun]].
