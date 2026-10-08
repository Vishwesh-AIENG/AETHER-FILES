# SKILLS.md — Part IV: x86 Tier (Chapters 50–54)

## Confidence Disclosure

**HIGH for Intel VT-x VMCS field encoding and EPT structure theory. MEDIUM for AMD-V VMCB layout, FEX-Emu compilation and linking, and runtime CPU detection. LOW for `no_std` FEX-Emu integration specifics (no prior art exists for FEX inside a bare-metal hypervisor), AMD NPT INVNPT instruction operand encoding, and Intel EPT memory type field interaction with MTRR.**

The x86 tier is structurally Phase 1 repeated on a different ISA. Every mistake has the same consequences as ARM Stage 2 mistakes — silent memory corruption, missed VM exits, guest hangs — but debugged in a more complex environment (VMX root mode vs EL2).

---

## Required Primary Sources

**Intel SDM (Software Developer's Manual) Vol. 3C — Virtualization:**
- §24.2: VMCS field encoding — every VMCS field has a 32-bit encoding; wrong encodings cause VMREAD/VMWRITE to fault with error
- §24.6: VM-execution control fields — which operations cause VM exits (CPUID, RDMSR, HLT, etc.)
- §24.7: VM-exit information fields — VMEXIT reason codes; VMCS `EXIT_REASON` field
- §24.8: VM-entry control fields — host state must be saved/restored correctly on every VMEXIT
- §28: EPT (Extended Page Tables) — memory type field (bits [5:3]); EPT_VIOLATION exit reason; INVEPT types (single-context=1, all-context=2)

**AMD Architecture Programmer's Manual Vol. 2 Ch. 15 — Secure Virtual Machine:**
- §15.5: VMCB (VM Control Block) layout — two 4KB pages; control area offsets vs state save area offsets
- §15.6: NPT (Nested Page Tables) — same 4-level structure as AMD long-mode paging; INVNPT types
- §15.14: VMEXIT codes — exit code in VMCB control area offset 0x70

**FEX-Emu documentation** (github.com/FEX-Emu/FEX):
- `README.md` — build requirements and configuration options
- `Source/Tools/FEXLoader/` — understand how FEX initializes its JIT context, allocates the code cache, and dispatches ARM64 blocks

**IA32_FEATURE_CONTROL MSR (MSR 0x3A):**
- Bit 0: Lock bit — if set, cannot modify FEATURE_CONTROL without reboot
- Bit 2: Enable VMX outside SMX — must be set before VMXON
- Bit 18: Enable VMX inside SMX

**AMD EFER MSR (MSR 0xC0000080):**
- Bit 12: SVME — must be set before VMRUN; detect SVM with CPUID.0x80000001.ECX[2]

---

## Secondary Sources

**Linux KVM x86 source** (`arch/x86/kvm/vmx/vmx.c`, `arch/x86/kvm/svm/svm.c`) — reference implementations for VMCS initialization sequence, EPT setup, and VMCB initialization. The most mature open-source reference for these surfaces.

**Xen x86 source** (`xen/arch/x86/hvm/vmx/`, `xen/arch/x86/hvm/svm/`) — second reference for EPT/NPT management; useful for cross-checking KVM's approach.

**FEX-Emu JIT source** (`Source/Frontend/IR/`, `Source/Backend/X86_64/`) — how ARM64 instructions are lowered to x86; how system register accesses are emulated.

**QEMU x86 TCG** — reference for ARM64→x86 instruction mapping; useful for validating FEX output for edge cases.

---

## Critical Concepts

**VMCS field encodings must be exact.** VMCS fields are accessed via VMREAD/VMWRITE with a 32-bit field encoding. The encoding encodes: field type (control=0, read-only=1, guest-state=2, host-state=3), width (16-bit=0, 64-bit=1, 32-bit=2, natural=3), and field index. An off-by-one in any encoding causes a VMFAIL with "invalid VMCS field" — the encoding table in Intel SDM §24.11.2 is the authoritative source.

**EPT must use INVEPT after every mapping change.** Failing to call INVEPT after modifying EPT entries leaves stale TLB entries that allow the guest to access memory outside its allowed range. This is the most common AI mistake and the most dangerous — it silently breaks memory isolation. Use single-context INVEPT (type=1) for normal mapping changes; all-context INVEPT (type=2) only when switching EPTP.

**NPT similarly requires INVNPT after every mapping change.** AMD's INVNPT operand format differs from INVEPT — the operand is a memory address pointing to an NPT invalidation descriptor, not an inline operand. Always check the AMD APM for the exact encoding.

**UNRESTRICTED_GUEST must be set for pre-paging boot.** Without UNRESTRICTED_GUEST in the secondary VM-execution controls, the processor requires the guest to have CR0.PE=1 and CR0.PG=1 at VMENTRY. The Android kernel starts in real mode (or protected mode without paging) before enabling the MMU. UNRESTRICTED_GUEST allows non-paging, real-mode guests.

**Host state in VMCS must be valid on every VMEXIT.** Host CR3 must point to AETHER's valid page tables. Host RSP must point to AETHER's valid stack. Host RIP is the VMEXIT handler. Any corruption of host VMCS fields produces an immediate machine check or triple fault on the next VMEXIT — with no diagnostic information.

**FEX must run `InHypervisor`.** `FexEmuIntegrationMode::HostUserland` requires a host OS — rejected by the No-Boundary Principle. FEX's host OS dependencies (allocator, threading, file I/O) must be replaced with bare-metal equivalents: AETHER's bump allocator replaces malloc, spin locks replace pthreads, no file I/O needed at runtime (JIT cache goes to NVMe).

**Runtime CPU detection must branch on vendor string, not on feature flags alone.** At boot, read `CPUID.EAX=0` — `EBX/ECX/EDX` = "GenuineIntel" or "AuthenticAMD". All subsequent VT-x vs AMD-V branching follows this detection. A machine that reports Intel vendor but has SVM enabled (rare but possible in some Ryzen systems with compatibility mode) must still use the Intel path.

**Both Intel AND AMD must pass Phase 3 gate.** `Phase3GateCriterion::intel_vtx_boot_on_real_hardware` AND `amd_svm_boot_on_real_hardware` are separate booleans; both must be true. Supporting only Intel is exactly half the gate.

**FEX JIT cache is hypervisor memory — never guest-visible.** The JIT cache region must be in AETHER's address space, not mapped into the guest's EPT/NPT. A guest that can read or write the JIT cache can execute arbitrary code in the hypervisor.

**DBT frame time target: ≤ 33ms p99 (x86 tier).** The DBT overhead budget is the difference between 17ms (ARM native) and 33ms (x86 via DBT). AOT pre-translation of system libraries at first boot is mandatory to stay within this budget during gaming workloads.

---

## Common AI Mistakes In This Domain

Claude uses incorrect VMCS field encodings (off-by-one in field index or wrong width). The VMREAD/VMWRITE fault that results has a VM instruction error code in VMCS field `0x4400` — must be read to diagnose.

Claude sets VMCS host RSP to a fixed address instead of a per-core stack. On multi-core systems with simultaneous VMEXITs, two cores corrupt the same stack.

Claude omits INVEPT after EPT mapping changes. Memory isolation silently breaks — the guest can access memory it should not.

Claude omits UNRESTRICTED_GUEST in secondary VM-execution controls. VMENTRY fails for guests that start without paging enabled.

Claude generates FEX integration that links against libc or libpthread, requiring a host OS. FEX must compile as `no_std` with all host OS abstractions replaced.

Claude generates NPT invalidation using the Intel INVEPT encoding on AMD hardware. The instructions and operand formats are not interchangeable.

Claude generates a single shared VMCS across all vCPUs. Each vCPU requires its own 4KB VMCS structure (obtained from VMCLEAR + VMPTRLD per vCPU).

---

## Verification Protocol

**For Intel VT-x (Ch 50):**
1. `CPUID.1.ECX[5]` = 1 — VMX supported
2. IA32_FEATURE_CONTROL MSR: bits 0 (lock) and 2 (VMX outside SMX) set
3. VMXON succeeds (CF=0, ZF=0 in RFLAGS)
4. First VMEXIT reason = 12 (HLT) — guest executed HLT
5. VMRESUME succeeds — guest continues after HLT handler returns

**For AMD-V (Ch 51):**
1. `CPUID.0x80000001.ECX[2]` = 1 — SVM supported
2. EFER.SVME = 1 set before VMRUN
3. First VMEXIT exit code in VMCB offset 0x70 = 0x78 (HLT)
4. VMRUN after handler — guest continues

**For FEX integration (Ch 52):**
1. `nm hypervisor.efi | grep fex` — FEX symbols present in EFI binary
2. `nm hypervisor.efi | grep libc` — must return empty (no libc linkage)
3. ARM64 test binary (`hello-world` in ELF format) executes via FEX and prints output to PL011 UART
4. JIT cache region: `readelf -l hypervisor.efi` — JIT cache not in any PT_LOAD segment visible to guest

**For x86 tier hardware validation (Ch 54):**
1. Intel machine: Android home screen visible; `vulkaninfo` runs; `nproc` shows all cores
2. AMD machine: same test — both must pass independently
3. EPT/NPT invalidation: add a debug counter for INVEPT/INVNPT calls; confirm it increments on every mapping change
4. FEX in hypervisor: `lsof` inside guest shows no host OS file descriptors (none exist — confirms no host OS)

---

## Pre-Flight Checklist

- [ ] Read Intel SDM Vol. 3C §24.2 (VMCS encodings) and §28 (EPT) before writing any VT-x code
- [ ] Read AMD APM Vol. 2 Ch. 15 (VMCB layout) before writing any AMD-V code
- [ ] Set up a test machine with Intel VT-x AND a separate test machine with AMD-V before starting Ch 50/51
- [ ] Build FEX-Emu from source on Linux to understand its dependencies before attempting no_std port
- [ ] Study `arch/x86/kvm/vmx/vmx.c` VMCS initialization sequence before implementing Ch 50
- [ ] Verify INVEPT is called after every EPT modification in Ch 50 before moving to Ch 51
- [ ] Confirm both Intel and AMD machines independently boot to shell before advancing to Ch 52
