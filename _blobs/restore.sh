#!/bin/sh
# Rebuild the large artefacts that GitHub cannot hold as single files.
# Run from the repo root:  sh _blobs/restore.sh
set -e
cd "$(dirname "$0")/.."
unpack() { # $1 = chunk prefix in _blobs, $2 = destination path
  mkdir -p "$(dirname "$2")"
  echo "-> $2"
  cat _blobs/"$1".xz.part* | xz -d -T0 > "$2"
}
unpack qemu_images_system.raw  qemu/images/system.raw
unpack qemu_images_vendor.raw  qemu/images/vendor.raw
unpack qemu_images_product.raw qemu/images/product.raw
unpack tools_dbt-oracle_corpus_simd_from_framework.txt tools/dbt-oracle/corpus/simd_from_framework.txt
unpack tools_corpus-extract_disasm_libart.txt          tools/corpus-extract/disasm/libart.txt
cat _blobs/_aarch64_tc.tar.bz2.part* > _aarch64_tc.tar.bz2
echo "-> _aarch64_tc.tar.bz2 (Bootlin aarch64 glibc toolchain; extract to /root in WSL/Linux)"
# GKI kernel source (public; was a local bare clone, not uploaded):
#   git clone --bare --branch deprecated/android15-6.1 https://android.googlesource.com/kernel/common gki-src.git
echo done
