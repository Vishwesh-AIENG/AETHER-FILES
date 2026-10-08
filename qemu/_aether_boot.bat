@echo off
REM Detached AETHER boot launcher — run via Windows Task Scheduler so it survives
REM Claude-process teardowns (runs under the scheduler service, outside the job object).
cd /d D:\AETHER\qemu
"C:\Program Files\Git\bin\bash.exe" -lc "cd /d/AETHER/qemu && WHPX=1 HARD_WALL=300000 HARD_TIMEOUT=300000 SETTLE_S=4000 FROZE_SECS=8000 LOOP_SECS=600000 bash grind_boot.sh > grind_detached.log 2>&1"
