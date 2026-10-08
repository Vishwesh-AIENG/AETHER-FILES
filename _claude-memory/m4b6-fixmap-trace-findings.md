---
name: m4b6-fixmap-trace-findings
description: "2026-06-06 walker tracer landed + first concrete data on why the kernel goes silent before init — the \"invalid DTB\" panic premise was wrong, actual symptom is silent halt at park spin with zero MMIO"
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

Session 2026-06-06: added targeted MMU walk tracer (`MMU_TRACE_*` statics in `aether-translator/src/runtime/mmu.rs` + `aether_mmu_trace_range()`); hypervisor arms it over the whole TTBR1 half and dumps the first 16 captured walks in the dbt heartbeat at `hypervisor/src/boot_x86.rs:~3196`. Heartbeat also now prints `1st_far` / `1st_esr` (first-ever MMU fault).

## What the trace actually shows

**TTBR1 walks SUCCEED.** First 16 captured walks all `st=0x01`, all walk through `ttbr1=0x7e047000` → L1[0]=0 (skipped, start_level=1) → L2 table at `0x7e048000` → L2 2 MiB block at `0x7c{e,c00}_0000` → PA. Math checks out (e.g. VA `0xffffffc008f66aa8` → PA `0x7cf66aa8` via L2 block `0x7ce00701`). The walker is **not the bug** for fixmap/kernel-image VAs.

## The fixmap-rejection premise was wrong

The user's task statement said the kernel rejects the DTB with `"Error: invalid device tree blob at physical address %pa"`. **This is no longer happening on this binary.** Current run shows:
- `mmio[pl011=0 gicd=0 gicr=0 other=0]` across 5.8M dispatch iterations — **earlycon never fires.** Zero MMIO of any kind.
- Park-spin at `pc=0xffffffc0099e5838` (yield + `b .-4`) after `iter=0x58cf08` with `NO-PROGRESS` (5M repeats).
- The "invalid DTB" message would itself require working earlycon to be visible — so even if hit, we wouldn't see it. The diagnostic premise needs to be rebuilt from the current state.

## The smoking gun: 1st_far=0x1_4003_f000 ESR=0x96000044

`ESR=0x96000044` → EC=0x25 (Data Abort same-EL), WnR=1 (write), DFSC=0x04 (Translation fault level 0). VA `0x1_4003_f000` is **5.25 GiB**, well above our 1 GiB pinned handoff window (`HANDOFF_REGION_SIZE = 1 GiB`, `STAGED_BOOT_IMG_PA = 0x8000_0000`, runtime DISPATCH_WINDOW typically `~0x40000000` size `0x40000000`). MMU was OFF at this point (level-0 fault from `regime_start_level(TCR=0)`), so this is the flat-path `in_window` clamp firing on a kernel write that fell outside our pinned span.

**Why:** QEMU `MEM=4G` gives kernel a 4 GiB UEFI memory map. The kernel's very first writes (initial stack / init_pg_dir / etc.) likely target UEFI-allocated buffers above 1 GiB. Our DTB advertises only 1 GiB via /memory, but pre-DTB-parse, the kernel uses whatever PA it was loaded relative to.

65 such faults pile up in iter 0..0x10000, then kernel "proceeds" (faults are recorded but injection-via-VBAR may not be reaching the guest properly). Eventually park.

## Why: **How to apply**

Next session — investigate in this order:

1. **Match `pc=0xffffffc0099e5838` against the kernel ELF** (`aarch64-linux-gnu-objdump -d qemu/Image` + locate that VA or its image-offset equivalent). Tells us whether park is `cpu_park` (after `panic`), `panic_smp_self_stop`, `BUG`, or something else. Symbol name is decisive.

2. **Verify data-abort INJECTION actually works.** The walker records `SLOT_PEND_PENDING/FAR/ESR`. Grep `dbt_dispatch.rs` / `boot_x86.rs` for who consumes `SLOT_PEND_PENDING` and writes guest `VBAR_EL1`/`ELR_EL1`/`ESR_EL1`/`SPSR_EL1` → PC = vbar+0x200/0x400 etc. If not properly wired, the kernel never sees its faults and silently corrupts state. **High-priority gap suspect.**

3. **Decide on the window-size mismatch.** Options:
   - (a) Reduce QEMU `MEM=1G` so the kernel never sees high RAM — **simplest unblock**.
   - (b) Widen `HANDOFF_REGION_SIZE` AND the EPT/NPT identity-map AND the DTB `/memory` cell to match (multi-touch change).
   Recommend (a) for this iteration to remove the variable.

4. **If still silent**, instrument `aether_mmio_bridge` to count *attempted* MMIO at any address (currently only successful PL011/GICD/GICR/other), so we can see if the kernel ever produces a PA in MMIO ranges that our allow-list misses.

## Files changed (this session)

- `aether-translator/src/runtime/mmu.rs` — `MMU_TRACE_*` statics + `aether_mmu_trace_range()` + walk-instrumentation (per-level descriptor capture, status byte: 0=empty, 1=ok, 0x80|kind<<4|level on fault). `MMU_TRACE_MAX = 16`. 66/66 host tests pass.
- `hypervisor/src/boot_x86.rs` — arm tracer over `0xFFFF_FF80_0000_0000..0xFFFF_FFFF_FFFF_F000`; heartbeat dump after MMIO counter line; first-fault FAR/ESR added to heartbeat. Trace gets dumped one-shot in the first heartbeat that sees count > 0.

Linked: [[m4b5-first-hw-boot-log]] [[m4b6-simd-coverage]] [[x86-jit-execution-engine-missing]].

---

## Session-end update (same day)

Tracer extended to ring-buffer + DTB PA hit counter. Three big confirms:

1. **Park IS panic.** Disasm at image+0x19e5838 (Image extracted from
   `qemu/efi-x86/EFI/AETHER/boot.img`, gzip-decompressed):
   ```
   adrp x0, fmt ; add x0, x0, #2
   bl 0xffffffc008f49760    ; panic()
   yield ; b .-4
   ```
   format-string ptr 0xffffffc0093e8002 == **image-offset 0x13e8002** — the EXACT "Error: invalid device tree blob..." string. The +2 strips Linux's "\001N" log-level prefix.

2. **Data-abort injection is wired.** `take_pending_abort` at `boot_x86.rs:2797` (data) and `:3551` (fetch); `exceptions::inject` at `exceptions.rs:137` correctly reads VBAR_EL1, saves SPSR/ELR/ESR/FAR, masks DAIF, sets PC=VBAR+vec_offset. Not the bug.

3. **Walker exonerated for DTB.** Run with PA filter `[0x7be00000, 0x7c000000)` showed `DTB-PA hits=2, first_va=0x7e200000` — kernel installs a 2 MiB TTBR0 identity block VA `0x7e200000` → PA `0x7be00000` and reads twice. **Walker returns correct PA.**

**Therefore the bug is in DTB CONTENT.** Prior "structurally perfect" check (magic / totalsize / version / alignment) covered only the first 32 bytes. Linux's `fdt_check_header` ALSO validates: `off_dt_struct`, `off_dt_strings`, `off_mem_rsvmap` (must be within totalsize, properly aligned), `last_comp_version` ≤ FDT_LAST_SUPP_VER (16), `size_dt_strings` + `size_dt_struct` (must fit). One of these is wrong in `build_android_dtb` (hypervisor/src/kernel.rs).

**MEM=1G test result:** breaks boot entirely (staging lands at wrong PA, entry PC reads as 0x0, UD2 on iter 1). **Stay on MEM=4G** — the early flat-path faults at 0x140_03f000 are benign garbage the kernel ignores; window size mismatch is not the load-bearing issue.

**Next session (very precise):**
1. Add a one-shot dump of all 40 bytes of the FDT header at PA = `handoff.dtb_pa` right after `build_android_dtb` returns in `android_handoff.rs`. Print: magic, totalsize, off_dt_struct, off_dt_strings, off_mem_rsvmap, version, last_comp_version, boot_cpuid_phys, size_dt_strings, size_dt_struct. All big-endian.
2. Cross-reference each against `linux-ref/scripts/dtc/libfdt/fdt.c` / `fdt_ro.c` `fdt_check_header` source. Whichever fails is the bug.
3. Fix `hypervisor/src/kernel.rs::build_android_dtb()` accordingly.
4. Re-run. Expected: kernel proceeds past `early_init_dt_verify`, hits earlycon parse from cmdline `earlycon=pl011,mmio32,0x9000000`, MMIO_PL011_W starts climbing. Kernel boot messages on COM1.

