#!/bin/sh
# Compress + split AETHER's >100 MB artefacts into <95 MB chunks for GitHub.
set -e
cd /d/AETHER
for f in qemu/images/system.raw qemu/images/vendor.raw qemu/images/product.raw \
         tools/dbt-oracle/corpus/simd_from_framework.txt tools/corpus-extract/disasm/libart.txt; do
  name=$(echo "$f" | tr '/' '__')
  echo "== $f"
  xz -T0 -6 -c "$f" | split -b 95m -d -a 3 - "_blobs/$name.xz.part"
done
split -b 95m -d -a 3 _aarch64_tc.tar.bz2 _blobs/_aarch64_tc.tar.bz2.part
echo ALLDONE
