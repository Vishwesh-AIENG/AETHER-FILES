---
name: phase-a-dtb-initrd-complete
description: "2026-06-06 commit ae21f54 — Phase A done (FDT header validated + initrd wired); DTB PASSES all 9 libfdt checks but kernel still parks; bug is upstream of DTB validate, root cause confirmed as 1st_far=0x140040000"
metadata: 
  node_type: memory
  type: project
  originSessionId: 7eb1ceb7-7316-442e-a7ce-fddf112016ef
---

**Phase A status:** all three deliverables complete and verified at runtime. Phase A is structurally done — but did NOT unblock the kernel boot, which means the original premise ("DTB rejection is the root cause") was wrong and the actual root cause lies upstream of `fdt_check_header`.

## What Phase A actually proved

Runtime banner on every boot (added in `boot_x86.rs` after `prepare_android_handoff_at`):
```
[android] boot.img found at PA=0x77e00000 kernel_pa=0x7c000000
[android] DTB PA=0x7be00000 len=0x5c3 FEX x0=0x7be00000
[fdt] magic=0xd00dfeed totalsize=0x5c3 off_struct=56 off_strings=1232
[fdt] off_rsvmap=40 version=17 last_comp=16 boot_cpu=0 sz_strings=243 sz_struct=1176
[fdt] checks: PASS
[android] initrd: start=0x78aad000 size=0x15b2a9
```

All 9 libfdt checks pass:
- magic == 0xD00DFEED ✓
- version ∈ [16, 17] ✓
- last_comp ≤ 17 ✓
- off_rsvmap + 16 ≤ off_struct (40+16=56 ≤ 56) ✓ (exactly equal — packing is tight)
- off_struct + sz_struct ≤ totalsize (56+1176=1232 ≤ 1475) ✓
- off_strings + sz_strings ≤ totalsize (1232+243=1475 ≤ 1475) ✓
- off_struct % 4 == 0 ✓
- off_rsvmap % 8 == 0 ✓
- totalsize == h.dtb_len ✓

Initrd populated from `AndroidBootLayout.ramdisk_pa/ramdisk_size`. Ramdisk at PA `0x78aad000` size `0x15b2a9` (1.4 MB) — sits inside the boot.img window (which is part of the pinned `HANDOFF_REGION_SIZE` 1 GiB span), so kernel reads it in place; no copy required.

## Why: the kernel still panics

Boot output is identical to pre-Phase-A: same park-spin PC `0xffffffc0099e5838` (the `panic("Error: invalid device tree blob ...")` call site), same iteration count `0x58cf08`, same `flt=0x41` faults, same `1st_far=0x140040000` (~5.25 GiB write). The DTB-PA hits=2 unchanged.

So the kernel reaches the SAME panic with the SAME state regardless of DTB content. That means **the kernel panics BEFORE actually validating the DTB content**. The panic is reached via a fall-through path — likely `fixmap_remap_fdt` returning NULL because the kernel's `create_mapping_noalloc` writes its TTBR1 fixmap page-table entries to a PA we don't have mapped.

## How to apply (next session, Phase B)

The actual root cause is the 1st-fault chain:
1. Kernel enters head.S, sets up initial page tables
2. Writes to PA `0x140040000` (5.25 GiB) — likely the kernel's stack pointer or init_pg_dir
3. Our walker's flat-path `in_window` clamp rejects (window is 1 GiB at ~0x40000000)
4. We record a Data Abort, kernel may or may not handle it
5. Kernel proceeds with corrupted state → fixmap_remap_fdt internal pgtbl writes go to vacuum → returns NULL → "invalid device tree blob" panic

**Investigation order:**
1. Symbolize PC of first-fault block (from `[mmu] FIRST LIVE FAULT block_pc=...` heartbeat). What kernel function writes to 5+ GiB at boot?
2. Check if the kernel's compiled-in `__PHYS_OFFSET` / `KIMAGE_VADDR` math matches where we loaded it. If kernel was compiled assuming a high PHYS_OFFSET, all its calculated PAs will be high.
3. If (2) is the culprit, options:
   - (a) Move STAGED_BOOT_IMG_PA to align with the kernel's expected PHYS_OFFSET
   - (b) Widen HANDOFF_REGION_SIZE + EPT/NPT identity-map (and DTB /memory size) to cover the kernel's actual PA range
   - (c) Patch the kernel's kimage_voffset / PHYS_OFFSET (most invasive)
4. Audit `android_handoff.rs` — does it pin a window large enough for the GKI kernel's compiled assumptions? GKI is typically built for `CONFIG_ARM64_PA_BITS=48` and uses `memstart_addr` from the DTB, but its initial idmap might be hardcoded.

## Files changed (commit ae21f54)

- `hypervisor/src/kernel.rs` — `AndroidDtbConfig` adds `initrd_start`/`initrd_end`; `build_android_dtb` emits `linux,initrd-start/end` in /chosen when set
- `hypervisor/src/android_handoff.rs` — `prepare_android_handoff_at` wires `layout.ramdisk_pa/size` into the DTB config
- `hypervisor/src/boot_x86.rs` — 40-byte FDT header decode + 9-pt validation, plus initrd location summary
- `hypervisor/src/main.rs`, `kernel_defconfig.rs`, `linux_boot.rs` — initrd field defaults for non-android-handoff call sites

Tests: hypervisor 1305/1305, translator 66/66 still green.

Linked: [[m4b6-fixmap-trace-findings]] [[x86-jit-execution-engine-missing]].
