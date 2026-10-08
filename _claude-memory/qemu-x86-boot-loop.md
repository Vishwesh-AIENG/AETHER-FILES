---
name: qemu-x86-boot-loop
description: How to build+boot the AETHER x86 hypervisor in QEMU and read DBT output without going to BIOS
metadata: 
  node_type: memory
  type: project
  originSessionId: 632de72d-25ac-4adb-833d-517a566a05f7
---

Automated QEMU dev loop for the x86 DBT path — build → boot → screenshot → read,
no real-hardware reboot needed. Established 2026-06-05. See [[m4b6-simd-coverage]].

**Runner:** `qemu/run-x86-auto.py` (Python 3.13 at `C:\Program Files\Python313`).
Launches QEMU q35/accel=tcg/AuthenticAMD with COM1→`qemu/com1.log`, a QMP socket
(screendump+quit), `-display none`. Waits for serial to settle, screenshots
(PPM→PNG pure-python, no Pillow) to `qemu/screen.png` (Read tool reads it).
Env knobs: `SETTLE_S` (quiet-seconds = done), `HARD_TIMEOUT`. Args: `--boot-img PATH`.
Run: `python qemu/run-x86-auto.py --timeout 90` then clean the log with
`cat -v com1.log | sed 's/\^\[\[[0-9;]*[A-Za-z]//g; ...'`.

**CRITICAL build flag — `--features qemu`:** the PC-speaker `beep_once` busy-waits
200M `pause` iters (≈150 ms on 3 GHz silicon, but TENS OF SECONDS each under TCG).
3 beeps fire before the first post-EBS `dual_puts`, so a plain build looks HUNG at
"Handing off to boot_x86_hypervisor (ExitBootServices)" (serial dies there because
OVMF's ConOut→serial mirror stops at EBS; the hypervisor's own COM1 hasn't printed
yet). The new `qemu` cargo feature (hypervisor/Cargo.toml) collapses BEEP_HOLD_ITERS/
BEEP_GAP_ITERS/BISECT_SILENCE_ITERS to negligible (boot_x86.rs ~line 116). Real-HW
diagnostics unaffected when the feature is OFF. Build:
`cargo +nightly build -Z build-std=core,alloc,compiler_builtins -Z build-std-features=compiler-builtins-mem --release --target x86_64-unknown-uefi -p hypervisor --features qemu`
(diagnose a "hang" by QMP `human-monitor-command`/`info registers`: frozen RIP +
EFER bit12=0 (SVME off) = stuck in the pre-SVM beep window).

**What the foundation-gate boot proves in QEMU (no boot.img, 2026-06-05):**
ExitBootServices→SVM→NPT→translator runtime→IDT all OK, then the embedded DBT
self-test blocks run inline:
- M4a (MSR/MRS SCTLR + MRS MPIDR + CMP/B.EQ): PASS
- M4b-1A/B/C/D (ADCS/SBCS 128-bit carry, CCMP/CCMN): PASS
- M4b-2 (software MMU walk + MMU-on LDR=0xFEEDFACEC0DE0042 + unmapped-VA fault): PASS
- **M4b-6 (NEON `ADD V2.4s,V0.4s,V1.4s`): PASS** — first EXECUTION proof of this
  session's SIMD work (decode SimdThreeSame→lift VecBin::Add→ctx-template
  movdqu/paddd/movdqu→run). q0=[1,2,3,4]+q1=[10,20,30,40]→q2=[11,22,33,44]. Added
  in boot_x86.rs just before "entering live dispatch"; seeds vec via regfile u64
  idx VEC_SLOT0=0x128/8=37 (vec[n].lo = 37+2n). Then HLT (Ch51 gate).
- **M3 (STORE/LOAD direct-host-VA + multiblock): FAIL — but NOT a defect.** M3 stores
  to `&M3_OBS` (a hypervisor static ~0x39f5xxxx). ALL loads/stores now route through
  emit_mmu_xlate_call → the windowed software-MMU walker (M4b-2b change so the
  kernel's `stp` works once SCTLR.M=1). That walker correctly REJECTS the host-static
  address as out-of-guest-PA-window (window pinned to 0x80000000) — the No-Boundary
  check working. So STR is skipped, pc never advances, caps at 64 iters. M3 is a
  STALE proof superseded by M4b-2 (which proves store+load through the proper MMU
  path). Not a kernel blocker. To green it: point its target in-window (note
  0x80000000 is ABOVE QEMU's 1G RAM → unbacked; use a <1G in-window addr).

**REAL KERNEL NOW TRANSLATING (2026-06-05):** the USB drive `E:` (removable,
label AETHER-ESP) holds `E:\EFI\AETHER\boot.img` — a real ARM64 Android v4
boot.img (kernel is Image.gz, 13.2MB → inflates to 31.6MB raw ARM64 Image,
magic 0x644D5241). Copy it (+ vbmeta.img) into `qemu/efi-x86/EFI/AETHER/` and
run with `MEM=4G` — AETHER's ESP shim auto-loads it, boot_x86_avb inflates the
gzip kernel (crate::inflate::gunzip), arms the host-mode dispatch loop, and
TRANSLATES THE REAL KERNEL. Entry pc=0x7c000000, dtb x0=0x7be00000. Got through
~13 distinct early head.S blocks (entry branch, BL, BTI hints, DC/TLBI/DSB,
MOVZ, UBFM) into `__create_page_tables`.

**GAP #1 FIXED — hints lowered to UD2:** lower_int.rs lumped `Hint{..}` with
Svc/Brk/Hlt → all UD2. A GKI kernel emits BTI (HINT #34) at every function entry
+ DC/IC/AT maintenance constantly → instant trap. Fix: split the arm — `Hint{imm}
if imm>=200` stays UD2 (unimplemented catch-all), `Hint{..}` (imm<200 = real
NOP/YIELD/WFE/WFI/SEV/PAC/BTI/CSDB + cache/AT maint) → emit_nop. This unblocked
many blocks.

**HALT CRACKED + 3 MORE BUGS FIXED → kernel now runs MMU-ON into printk (2026-06-05):**
The silent HLT at 0x14001fa7e was a **Rust OOM panic** (`handle_alloc_error`,
alloc.rs:573) — disasm via capstone/pefile (objdump can't parse the x86_64-uefi
PE; `pip install capstone pefile`, ImageBase 0x140000000). The panic handler
(main.rs) discarded PanicInfo and looped silently; FIXED to print
`[PANIC] {info}` to COM1 (polled 0x3F8). Root cause + fixes, in order found by
the run→fix→repeat loop:
  1. **OOM (dbt.rs `translate_block`)** — the dispatch loop calls
     aether_dbt_translate_block EVERY iteration; it had NO cache-hit guard, so a
     self-looping block (page-table fill) re-lifted + allocated fresh Vec/BTreeMap
     from the 32 MiB never-freeing bump heap every backward branch → exhaustion.
     FIX: cache-hit fast-path at top of translate_block (lookup(pc).is_some() →
     Ok, zero alloc). (Note: at_exec_proof shares ONE global runtime across tests
     and reuses PCs, so this guard makes stale entries stick there — but m3 was
     ALREADY failing pre-change via the windowed-store issue, and lib/at12/at13
     all pass. In the real hypervisor each PC = fixed bytes, so the guard is correct.)
  2. **UBFM/UBFX mask bug (lift/mod.rs Bfm)** — mask was (1<<(imms+1))-1; for the
     extract case (imms>=immr) the width is imms-immr+1. `ubfx x11,x6,#30,#9`
     returned 0x7c00000001 (leaked address bits via the over-wide mask + ROR
     wrap) instead of 1, corrupting __create_page_tables' loop bound → ~infinite
     loop. FIX: proper two-case ARM bitfield (extract via LShr+mask, insert via
     mask+Shl), correct for UBFX/SBFX/LSL/LSR/SXTW/UXTW. After this the MMU turns
     ON and PC moves to kernel VIRTUAL addrs 0xffffffc0…
  3. **PRFM decode (decoder/load_store.rs)** — PRFM/PRFUM (prefetch, size=11
     opc=10) was rejected by check_ls_opc (kind=1 decode fail). FIX: decode as
     DecodedInsn::Nop (pure perf hint). Ubiquitous in optimised kernel code.
  Result: from ~13 blocks → 1375+ distinct blocks, MMU on, into vsnprintf.

**ACTUAL ROOT CAUSE FOUND (commits 6375207, 8d780b5, 965067c, 942f7326 —
all Vishwesh-AIENG):** the YIELD park at VA 0xffffffc0099e5838 IS a kernel
panic. The `bl 0xf49760` immediately before yield calls vprintk_emit with the
string at file offset 0x13e8002:
  "Error: invalid device tree blob at physical address %pa (virtual address
   0x%px). The dtb must be 8-byte aligned and must not exceed 2 MB in size.
   Please check your bootloader."
= setup_machine_fdt() → early_init_dt_verify() REJECTED OUR DTB.

OUR DTB IS STRUCTURALLY PERFECT (dumped first 32 bytes at boot):
  magic = d00dfeed BE ✓
  totalsize = 0x577 = 1399 bytes ✓ (way under 2 MB)
  off_dt_struct = 0x38 ✓
  off_dt_strings = 0x4a8 ✓
  off_mem_rsvmap = 0x28 ✓
  version = 17 ✓
  last_comp_version = 16 ✓
  PA = 0x7be00000 = 8-byte aligned ✓

Diagnostics added (commit 6375207):
  * mmio_emu::aether_mmio_bridge — per-region MMIO write counters
    (PL011/GICD/GICR/other). ZERO across full run → kernel never reaches
    console_init / parse_early_param.
  * mmu::record_pending_fault — MMU_FAULT_COUNT + MMU_FIRST_FAR + MMU_LAST_FAR
    + MMU_LAST_ESR. 65 walker faults total, ALL from M3/M4 proof blocks; the
    real kernel never trips the walker.
  * boot_x86 — first 32 DTB bytes dumped post-build to verify FDT header.
  * boot_x86 — FIRST LIVE FAULT logger (block_pc, far, esr) baseline-tracked
    against M3/M4 proof faults.

CONCLUSION: the kernel maps the DTB via FIXMAP (a fixed VA range in arm64
kernel virtual space, near 0xffffffc0_07c00000 for VA_BITS=39) and our
software MMU walker can't translate the fixmap VA correctly — so
fdt_check_header(dt_virt) reads garbage at the wrong PA and panics with
"invalid device tree blob". Our walker handles standard 4K/2M/1G leaves
correctly + TLBI invalidation, so the bug must be in either:
  (a) handling the page-table flag combos fixmap_remap_fdt() uses (pgprot_t
      with PROT_DEVICE_nGnRE or specific MAIR attrs)
  (b) the early page-table write path: kernel allocates from memblock
      (early_pgtable_alloc), writes a new descriptor; if those writes don't
      land in our window or hit a perm-check, the fixmap entry never
      establishes → kernel reads stale identity-map garbage at dt_virt
  (c) a level-2 / level-3 transition the walker mis-handles for the high VA
      region where fixmap lives

NEXT SESSION: instrument xlate_page to log the first walker INVOCATION
where va matches the fixmap range. If walker succeeds but returns wrong PA,
it's case (a)/(c). If walker faults, kernel's early data-abort path may
have handled it silently before hitting the DTB check — different bug.

ROOT CAUSE direction: Linux `struct printf_spec` packs `field_width:24` at byte
offset 1 of x3 (signed 24-bit). At 0xffffffc008f3edc8 the helper extracts it
via `sbfx x27, x3, #8, #0x18` — which goes through the SAME Bfm path I just
rewrote. The EXTRACT case looks correct (LShr+mask(24)+Sext_24_to_64), but
either (a) the Sext op is lowered wrong for from_bits=24, OR (b) x3 itself is
already corrupted by an even earlier mistranslation. Need: one-shot log of
x3+x27 at first hit of pc=0xffffffc008f3ed64 (paciasp helper entry) to choose
between (a) and (b). The kernel keeps printing → loops processing many spec
structs → if x3 itself was corrupted upstream every spec would have the same
garbage; if SBFX/Sext was the bug, different x3 inputs would still yield small
widths sometimes. Heartbeats show CONSISTENTLY huge w9 → leans toward (a)
Sext-of-24-bit lowering bug, OR a much earlier word load/store of the spec
struct (LDUR/STR with the wrong width).

**Trace visibility added (boot_x86.rs dispatch loop):** DBT_TRACE_FIRST now =400
*distinct* blocks (consecutive same-pc collapsed to "^ looped Nx"); same-pc
heartbeat prints pc+reps+x9/x10/x11 every 0x1000 reps so bounded loops stay
visible. (Heartbeat did NOT fire before the halt → loop ran <4096 self-iters.)

Also: `--boot-img PATH` attaches a boot.img as virtio-blk instead of via ESP.
