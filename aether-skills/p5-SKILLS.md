# SKILLS.md — Part V: Installer & Management (Chapters 55–64)

## Confidence Disclosure

**HIGH for UEFI application development (Rust `aarch64-unknown-uefi` target) and NVMe namespace creation concepts. MEDIUM for Secure Boot shim+MOK enrollment flow, SMCCC HVC ABI design, Tauri 2 Rust/TypeScript architecture, and Linux kernel module basics. LOW for platform-specific UEFI variable firmware quirks, Windows BCDEdit / UEFI variable interaction, efibootmgr edge cases on ARM64, and Android kernel module GKI compliance requirements.**

The installer stack is what users actually touch. Correctness is critical: a failed installer that leaves the machine in a broken boot state is worse than no installer. Every operation must be idempotent and recoverable.

---

## Required Primary Sources

**UEFI Specification v2.10** (uefi.org):
- §7.3: Boot Manager — `EFI_GLOBAL_VARIABLE_GUID` variables; `Boot####` variable format; `BootOrder` variable
- §7.2: Variable Services — `GetVariable` / `SetVariable` / `QueryVariableInfo` — `EFI_ATTRIBUTES` flags matter (NV+BS+RT for boot entries)
- §3.1: EFI System Partition — FAT32, must have `/EFI/` directory structure
- §33: Human Interface Infrastructure (HII) — AETHER does not use HII; use direct GOP framebuffer output instead
- Appendix D: Globally Defined Variables — `AuditMode`, `SecureBoot`, `SetupMode`, `PK`, `KEK`, `db`, `dbx`

**UEFI Secure Boot / shim documentation:**
- shim project (github.com/rhboot/shim): MokManager protocol; how `MokNew` UEFI variable triggers key enrollment on next boot
- Microsoft Secure Boot CA requirements — shim must be signed by Microsoft CA; AETHER's key enrolled in MOK (not in `db` directly)

**SMCCC (SMC Calling Convention) Specification `DEN0028`:**
- §2.8: Vendor-specific function IDs — range `0x8600_0000–0x8600_00FF` is the AETHER vendor range
- §2.3: Calling convention — x0=function ID, x1–x7=arguments, x0=return value (or x0–x3 for multiple returns)
- §2.6: Error codes — 0=SUCCESS, -1=NOT_SUPPORTED, -2=INVALID_PARAMETER

**NVMe Base Specification r2.1:**
- §3.5: NVMe Admin queue MMIO — creating a namespace requires Namespace Management (opcode 0x0D) via Admin queue
- From the HOST side (installer): use Linux ioctl `NVME_IOCTL_ADMIN_CMD` or `nvme-cli` library

**Tauri v2 documentation** (v2.tauri.app):
- Rust command system: `#[tauri::command]` — async Rust functions callable from TypeScript frontend
- Permissions system: each Tauri command requires explicit permission grant in `capabilities/default.json`
- Shell plugin: `tauri-plugin-shell` for invoking `aether-install` CLI subprocess
- Updater plugin: `tauri-plugin-updater` for OTA notification integration

**Android GKI kernel module requirements:**
- `Documentation/process/stable-kernel-rules.rst` — GKI module ABI stability requirements
- Module must use only stable KMI (Kernel Module Interface) symbols — checked by `abi_gki_aarch64_aether` ABI list

---

## Secondary Sources

**shim source** (github.com/rhboot/shim/blob/main/MokManager.c) — exact protocol for MOK enrollment: writes key to `MokNew` UEFI variable, sets `MokAuth` password hash, reboots; MokManager.efi presents enrollment UI.

**efibootmgr source** (github.com/rhboot/efibootmgr) — how to create UEFI `Boot####` variables in C; adapt the `create_boot_entry()` logic for AETHER's Rust installer.

**Linux kernel module writing guide** (`Documentation/kbuild/modules.rst`) — Makefile structure for out-of-tree GKI modules; how to export symbols; char device registration.

**update_engine source** (platform/system/update_engine in AOSP) — A/B OTA update protocol; `UpdateAttempterAndroid::ApplyPayload()` is the entry point for triggering an OTA from Android userspace.

**QEMU OVMF** (edk2 firmware) — UEFI Secure Boot test environment for Chapters 57–58 before testing on real hardware.

---

## Critical Concepts

**UEFI Boot entries use a specific binary format.** A `Boot####` variable is NOT just a string. It is: `Attributes(u32) + FilePathListLength(u16) + Description(UTF-16 NUL-terminated) + FilePathList(EFI_DEVICE_PATH_PROTOCOL[]) + OptionalData`. Wrong format causes firmware to silently ignore the entry or display garbage in the boot menu.

**`BootOrder` must be updated to include the new entry.** Creating `Boot0001` with the AETHER boot entry does nothing if `BootOrder` does not list `0x0001`. The installer must: (1) read current BootOrder, (2) prepend AETHER's entry, (3) write new BootOrder.

**UEFI variable attributes are not optional.** For boot entries: `EFI_VARIABLE_NON_VOLATILE | EFI_VARIABLE_BOOTSERVICE_ACCESS | EFI_VARIABLE_RUNTIME_ACCESS`. Without NV, the variable disappears after reboot. Without RT, the OS cannot read it.

**shim + MOK enrollment is a two-reboot process.** Reboot 1: shim detects `MokNew` variable and launches `MokManager.efi`. User physically approves the key. Reboot 2: shim loads `hypervisor.efi` using the enrolled MOK. The installer must inform the user of this two-step process and not claim installation is complete until after both reboots.

**The Secure Boot chain must be complete before shipping.** `SecureBootConfig::validate()` checks all four levels: PK → KEK → `db` (must contain Microsoft Windows Production CA) → `dbx`. Missing `db` entry for Windows CA causes Windows Boot Manager to fail verification.

**HVC function IDs in SMCCC vendor range.** `0x8600_0000–0x8600_00FF` is reserved for AETHER's use by SMCCC convention. Function ID layout: x0 holds the function ID; x1–x7 are arguments. x0 returns the primary result. x1–x3 can return additional values (used by `AETHER_GET_VERSION` which returns version+tier).

**Every HVC handler must validate all arguments before dereferencing any pointer.** `AETHER_SENSOR_READ`: validate `sensor_id` is in range before indexing. `AETHER_DIAG_LOG_READ`: validate `buf_ipa` falls within the calling guest's `GuestIpaRange` before writing to it. A guest supplying an out-of-range IPA is a security event, not an error to log and ignore.

**`/dev/aether` kernel module must be GKI-compatible.** Only stable KMI symbols may be used. `misc_register()` for a misc char device is stable. `kmalloc`, `copy_to_user`, `copy_from_user` are stable. Unstable internal kernel functions cause the module to fail to load on any kernel it was not built against.

**Tauri 2 IPC is async.** Every Rust command function must be `async fn`. Blocking inside a Tauri command (e.g., waiting on an `nvme-cli` subprocess for 30 seconds) blocks the Tokio runtime and freezes the UI. Use `tokio::process::Command` with proper timeout handling.

**Installer operations must be idempotent.** `aether-install install` must detect existing installations and offer repair vs fresh install. Writing the same `Boot####` variable twice must not create duplicate entries. Creating a NVMe namespace with the same size when one already exists must reuse it, not error.

**OTA rollback trigger: no "Hypervisor ready." within 30 seconds.** The UEFI boot selector monitors PL011 serial output on the AETHER boot path. If slot B does not emit "Hypervisor ready." within 30 seconds of handoff, the selector marks slot B as bad and chainloads slot A at next reboot. This requires the selector to keep a boot attempt counter in a UEFI variable.

**`recovery.efi` must never touch the Windows NVMe namespace.** This is an absolute hard constraint. `recovery.efi` opens NVMe namespaces by NSID; it must verify the target NSID matches the Android namespace NSID from AETHER's config partition before any write operation.

---

## Common AI Mistakes In This Domain

Claude generates UEFI Boot entry variables as plain UTF-16 strings without the required `Attributes + FilePathListLength + Description + FilePathList` binary structure.

Claude omits updating `BootOrder` after creating a new `Boot####` variable, leaving the new entry unreachable by firmware.

Claude generates Tauri commands as synchronous `fn` instead of `async fn`, causing UI freezes during long installer operations.

Claude generates HVC handlers that use the guest-supplied IPA argument directly as a pointer without `HvcInputValidator::validate_ipa_argument()`. This is a security vulnerability — a guest can supply any IPA to read or corrupt hypervisor memory.

Claude generates `AETHER_DIAG_LOG_READ` handler that copies up to `max_bytes` from the ring buffer without checking that `buf_ipa + max_bytes` does not overflow or exit the guest's IPA range.

Claude generates the `/dev/aether` kernel module using `ioctl` handlers that do not validate the userspace pointer before `copy_to_user`. Android's userspace is untrusted from the kernel's perspective.

Claude generates recovery.efi that formats the entire NVMe device instead of only the Android namespace NSID.

Claude generates the OTA rollback as a hypervisor-side panic handler that directly modifies the slot variable — but the hypervisor must have already panicked to trigger rollback, so the hypervisor cannot perform the rollback. Rollback must be in `selector.efi` which runs before the hypervisor on next boot.

---

## Verification Protocol

**For installer (Ch 56):**
1. Run `aether-install install` on a test machine
2. `efibootmgr -v` — AETHER entry appears in boot list; `BootOrder` includes it
3. Reboot — AETHER selector appears after firmware POST
4. Run `aether-install install` again — idempotent; no duplicate boot entries

**For Secure Boot (Ch 57):**
1. Enable Secure Boot in firmware settings
2. Run installer — MokManager.efi launches on first reboot
3. Enroll key (requires physical presence: enter password at MokManager prompt)
4. Second reboot — `hypervisor.efi` loads under Secure Boot
5. `mokutil --sb-state` — reports `SecureBoot enabled`

**For UEFI selector (Ch 58):**
1. Selector appears with 5-second countdown on cold boot
2. Press `A` — boots AETHER (Android)
3. Press `W` — chainloads Windows Boot Manager
4. Press `S` — opens settings menu; default target persists across reboots (stored in UEFI variable)
5. Let timer expire — boots default target

**For HVC ABI (Ch 64):**
1. `adb shell /dev/aether` (via ioctl) — returns AETHER_GET_VERSION with correct version and tier
2. AETHER_SENSOR_READ with valid sensor_id — returns accelerometer sample
3. AETHER_SENSOR_READ with invalid sensor_id (e.g., 0xFF) — returns error, not a crash
4. AETHER_DIAG_LOG_READ with out-of-range buf_ipa — hypervisor returns error, does not write to that address

---

## Pre-Flight Checklist

- [ ] Read UEFI Specification §7.2 and §7.3 (variable services, boot manager) before implementing the installer boot entry creation
- [ ] Test UEFI boot variable creation in OVMF/QEMU before running on real hardware — mistakes brick the boot sequence
- [ ] Read shim/MokManager.c to understand the exact UEFI variable protocol for MOK enrollment
- [ ] Read SMCCC DEN0028 §2.8 before finalizing HVC function IDs — verify the vendor range is correct
- [ ] Build a minimal Tauri 2 app that invokes a CLI subprocess before implementing the full setup wizard
- [ ] Read the GKI module ABI requirements before writing any line of the `/dev/aether` kernel module
- [ ] Test OTA rollback on QEMU: deploy a deliberately broken slot B; verify selector reverts to slot A on next boot
