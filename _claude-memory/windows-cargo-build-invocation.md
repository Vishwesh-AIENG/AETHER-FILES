---
name: windows-cargo-build-invocation
description: On this Windows box cargo is NOT on PATH — it lives at C:\Users\VAJRA\.cargo\bin; prepend it before any cargo/rustup command
metadata: 
  node_type: memory
  type: reference
  originSessionId: d96e1e3d-2e7a-43cf-8af1-9151f976b2b7
---

This is a **Windows** dev box (PowerShell), even though CLAUDE.md's build commands are written Unix-style (`cd ~/AETHER`, bash). Two gotchas that cost wasted invocations:

1. **`cargo` is not on PATH** in either the PowerShell tool or the Bash tool. The rustup shim is at `C:\Users\VAJRA\.cargo\bin\cargo.exe`. Prepend it every command:
   ```powershell
   $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"; cargo +nightly ...
   ```
   The Bash tool's `/usr/bin/bash` has no cargo at all — use the **PowerShell** tool for cargo.

2. **Host translator tests** (the "cargo +nightly on host" gate): `cargo +nightly test -p aether-translator` — runs the lib unit tests (incl. `runtime::mmu`) AND the `tests/at_exec_proof.rs` exec proofs (which VirtualAlloc RWX + execute emitted x86 on the Win64 host; this is why a SysV-vs-Win64 ABI mistake in the lowering would crash here, not just on silicon). Fast (~3 s once cached).

3. **x86 hypervisor build** (no-regression check): `cargo +nightly build -Z build-std=core,alloc,compiler_builtins -Z build-std-features=compiler-builtins-mem --release --target x86_64-unknown-uefi -p hypervisor` — note `alloc` IS required (the embedded aether-translator uses Vec/BTreeMap; omitting it → E0152 duplicate `sized` lang item). ~12 s incremental once build-std is cached. For QEMU boots add `--features qemu` (beep busy-wait fix).

4. **aarch64 hypervisor build** also needs `alloc` now (same translator dependency): same command with `--target aarch64-unknown-uefi`. CLAUDE.md's core-only invocation is stale → E0152. Verified building 2026-06-11 (after the `dbgout` shim fix).

Do NOT run a bare `cargo build` at the workspace root (pulls aether-translator under build-std → duplicate-lang-item). Always `-p <crate>`. See [[x86-jit-execution-engine-missing]].
