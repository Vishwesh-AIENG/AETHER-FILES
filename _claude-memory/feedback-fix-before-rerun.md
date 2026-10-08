---
name: feedback-fix-before-rerun
description: User wants bugs found by static analysis / captured state BEFORE another boot — no trial-and-error boot rounds
metadata:
  node_type: memory
  type: feedback
  originSessionId: fa440304-52a3-41a3-b66b-5b09c4098a61
  modified: 2026-10-08T08:47:30.635Z
---

2026-10-08: user interrupted iterative QEMU boot debugging: "instead of rerunning rounds and failing, try to fix bugs before".

**Why:** each guess-boot that fails wastes their time; they want evidence-driven fixes, boots only to confirm. Same spirit as [[rule-codebase-review-not-multiboot]].

**How to apply:** before any re-run, (1) reason through the code path statically and rule causes in/out explicitly; (2) when a run is unavoidable, make it a *capture* run that pins the cause in one go (e.g. `run-arm-auto.py --dump-on-stop` + linker-map symbolization, an EL2 fault reporter) rather than a "try it and see" run; (3) also pre-trace what the fix unblocks next so the confirmation boot doesn't die on the obvious following wall. Tell the user briefly why a capture run is needed when you do one.
