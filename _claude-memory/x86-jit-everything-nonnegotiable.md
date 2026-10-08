---
name: x86-jit-everything-nonnegotiable
description: AETHER x86 tier MUST run ARM64 Android via real-time JIT translation including the kernel — native-x86 AOSP is rejected
metadata: 
  node_type: memory
  type: project
  originSessionId: d96e1e3d-2e7a-43cf-8af1-9151f976b2b7
---

The AETHER x86 tier MUST deliver the complete ARM64 Android experience by JIT-translating ARM64→x86 in real time, **including the kernel and everything**. The user rejects building a native x86_64 AOSP image (the industry-standard approach used by Android-x86/BlissOS/Waydroid/emulators) — even though it would boot in days vs. months.

**Why (user's own reasoning):** the product revolves around the No-Boundary Principle and a "complete Android experience only." If the guest were native x86, it would be obvious to the user/apps that this is a PC with an emulator — a detectable boundary. The whole value proposition is that Android cannot tell it isn't on real ARM hardware. So the kernel itself must be the real ARM64 GKI binary, translated transparently.

**How to apply:** Do NOT re-pitch native-x86 AOSP. Treat the ARM64-translated-kernel path as fixed. All x86 work goes toward the DBT engine (`aether-translator/`) + the hypervisor execution/platform-emulation glue. FEX-Emu-style host-mode translation is the model the translator was actually built for (see [[x86-jit-execution-engine-missing]]).

**Reality the user must keep hearing honestly:** full kernel boot via from-scratch DBT is months of work (MMU walker, sysreg model, GICv3, timer, PSCI, SIMD lowering). "Android on next boot" is not achievable; the near-term milestone is proving one translated ARM64 instruction executes on the Ryzen.
