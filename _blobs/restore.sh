#!/bin/sh
# Rebuild the large artefacts that GitHub cannot hold as single files, at the
# exact paths they have in D:\AETHER. Idempotent: anything already present is
# skipped, so it is safe to run on every session start (.claude/settings.json).
# Run from anywhere:  sh _blobs/restore.sh
set -e
cd "$(dirname "$0")/.."
unpack() { # $1 = chunk prefix in _blobs, $2 = destination path
  [ -s "$2" ] && return 0
  mkdir -p "$(dirname "$2")"
  echo "[restore] expanding $2"
  cat _blobs/"$1".xz.part* | xz -d -T0 > "$2.tmp"
  mv "$2.tmp" "$2"   # only a complete file ever appears at the real path
}
join() { # $1 = chunk prefix in _blobs, $2 = destination path
  [ -s "$2" ] && return 0
  echo "[restore] joining $2"
  cat _blobs/"$1".part* > "$2.tmp"
  mv "$2.tmp" "$2"
}
unpack qemu_images_system.raw  qemu/images/system.raw
unpack qemu_images_vendor.raw  qemu/images/vendor.raw
unpack qemu_images_product.raw qemu/images/product.raw
unpack tools_dbt-oracle_corpus_simd_from_framework.txt tools/dbt-oracle/corpus/simd_from_framework.txt
unpack tools_corpus-extract_disasm_libart.txt          tools/corpus-extract/disasm/libart.txt
# Bootlin aarch64 glibc toolchain (already .bz2; extract to /root on Linux/WSL)
join _aarch64_tc.tar.bz2 _aarch64_tc.tar.bz2
# GKI kernel source (public; was a local bare clone, not uploaded):
#   git clone --bare --branch deprecated/android15-6.1 https://android.googlesource.com/kernel/common gki-src.git
echo "[restore] large files present"
