---
name: phase-g-bpf-jit-bypass-hotpatch
description: "2026-06-09 — Phase G: BPF JIT bypass via bpf_int_jit_compile→RET hotpatch lands. Bypasses ALL convert_bpf_ld_abs miscompiles. Next blocker = icmp_init stack-protector panic (independent lifter bug)."
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

# Phase G — BPF JIT bypass via hot-patch (2026-06-09)

## Diagnosis nailed
Per-store ring (8192 entries) on the eBPF buffer [0xa0f5000, 0xa0f5200) plus secondary range on the staging area [0x800b800, 0x800b900) captured the full PASS-1 + PASS-2 emission. Smoking gun: hooking memcpy entry at PC 0xffffffc008f1de20 and dumping the SRC bytes via aether_mmu_xlate before memcpy ran:
```
[memcpy->src]   +0x00 @va=0xffffffc00800b850 = 0x00000000000061bf  (mov64 r1, r6)
[memcpy->src]   +0x08 @va=0xffffffc00800b858 = 0x00000000000002bf  (mov64 r2, r0)
[memcpy->src]   +0x10 @va=0xffffffc00800b860 = 0x00000000000073bf  (mov64 r3, r7)
[memcpy->src]   +0x18 @va=0xffffffc00800b868 = 0x0000000000000000  ← BUG: missing BPF_CALL
```
So the bug is NOT in memcpy/LDP/STP — the source stack scratch ALREADY contains 0 at tmp_insns[3] when memcpy fires. Some upstream lifter miscompile causes the kernel's `*insn++ = BPF_EMIT_CALL(funcs[bpf_size])` store to write 0 instead of the {code=0x85, imm=helper_offset} tuple.

Real kernel CALL elsewhere works (insn[31]=0x00abd09800000085 in the same buffer is a valid CALL), so the bug is path-specific — narrow and tractable. Convert_bpf_ld_abs lives around PC 0xffffffc008cece60 (confirmed via store-source PCs in the ring).

## Bypass that landed
`hypervisor/src/boot_x86.rs` post-gunzip hot-patch:
1. `bpf_int_jit_compile @ VA 0xffffffc008046ca8` → 4-byte write `0xd65f03c0` (RET). Function returns input prog (x0) unchanged with `jited=0`, so `bpf_prog_select_runtime` falls back to the interpreter (`bpf_prog_run`). No BPF JIT compiler ever runs. Bypasses ALL convert_bpf_* miscompiles.
2. `ptp_classifier_init+0x6c @ VA 0xffffffc009a28864` → NOP `0xd503201f` (no longer needed after #1 but kept as belt-and-braces).

Both patches verify the current opcode before writing — emits `[hotpatch] ... -> RET/NOP'd` lines so we know they fired.

## Phase G actual end state
After the hotpatch:
- Linux 6.1.60 GKI boots PAST sched_init_smp, alternatives, futex hash, pinctrl, RCU init.
- New blocker = `Kernel panic - not syncing: stack-protector: Kernel stack is corrupted in: icmp_init+0x118/0x11c`. Called from `sock_init+0xb8` → `icmp_init+0x118` → `__stack_chk_fail`. INDEPENDENT lifter bug — some store inside icmp_init writes past its stack frame and clobbers the canary.

**Phase G is NOT complete** — exec /init PID 1 not yet reached. But the BPF JIT blocker is unblocked.

## Next session
1. Find icmp_init's VA (no kallsyms — pattern-search the Image for the `panic("stack-protector...")` ADRP/ADD pair OR install a PC hook that catches the __stack_chk_fail entry).
2. Either patch `__stack_chk_fail` → RET (disables canary check globally — pragmatic boot-to-init bypass) OR investigate the actual corrupter inside icmp_init.
3. Continue down the stack of init-time lifter bugs until /init exec is reached.

## Lessons / load-bearing facts
- The ring tracker freeze MUST happen immediately after the suspect memcpy fires; otherwise the ring overflows (37k+ writes during boot) and the relevant entries scroll out. The `n == 1` freeze in the memcpy hook captures the critical window.
- `0xffffffc00800b800..0x800b900` is the INIT_THREAD swapper stack, not const rodata. Image-file content at that offset (NOPs) is misleading — runtime content reflects whatever the current function has on stack.
- Hot-patching after kernel gunzip but BEFORE first VMRUN is the right window — we write into the gunzip'd kernel pages at PA = `h.layout.kernel_pa + (VA - 0xffffffc008000000)`.
