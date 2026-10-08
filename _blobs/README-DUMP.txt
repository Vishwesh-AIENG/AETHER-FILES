AETHER full dump (private) — everything in D:\AETHER except:
  * build output: target/, target-map/, hypervisor/third_party/fex/fex-stub/target/  (rebuild with cargo)
  * gki-src.git/  (public clone of android.googlesource.com/kernel/common, branch deprecated/android15-6.1)
  * stale duplicates: qemu/images/*.bak, vendor.raw.prekeymint, qemu/efi-x86/EFI/AETHER/boot.img.*.bak,
    out-images-run29-backup/, esp-staging/EFI/AETHER/{system,product}.img
Files >100 MB are xz-compressed and split into ~95 MB chunks here; run `sh _blobs/restore.sh`
from the repo root to rebuild qemu/images/{system,vendor,product}.raw, the two big corpus
files and _aarch64_tc.tar.bz2. The repo's own .gitignore is ignored for this dump
(it includes *.md, docs/, CLAUDE.md, aether-skills/, memory/ etc.).
Claude Code memory for this project is under _claude-memory/.
