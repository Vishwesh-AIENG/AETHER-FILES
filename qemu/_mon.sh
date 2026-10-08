#!/bin/bash
L=com1.log
prev_init=$(grep -cE '^\[ *[0-9]' $L 2>/dev/null)
for i in $(seq 1 30); do
  sleep 40
  it=$(grep -oE '\[dbt\] #0x[0-9a-f]+' $L | tail -1)
  un=$(grep -cE 'inject undef at pc=' $L)
  pk=$(grep -cE 'Kernel panic|exitcode' $L)
  newmark=$(grep -inE 'init: |second stage|servicemanager|surfaceflinger|avc: |SELinux: .*load' $L | grep -vE '\[dbt\]|\[mmu\]|\[uflt\]' | tail -3)
  echo "t=$i iter=$it unsafe=$un panic=$pk"
  [ -n "$newmark" ] && echo "  MARKERS: $newmark"
  if [ "$un" -gt 0 ] || [ "$pk" -gt 0 ]; then echo ">>> BLOCKER/PANIC at t=$i"; break; fi
  if [ -f _boot_verdict.txt ] && grep -q . _boot_verdict.txt; then echo ">>> VERDICT: $(cat _boot_verdict.txt)"; break; fi
done
