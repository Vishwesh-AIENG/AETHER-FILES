---
name: forge-coding-ai-blueprint
description: "D:\\VirtualAI holds \"FORGE\" — a 21-file strategic blueprint (written 2026-06-12) for building a coding-focused AI via teacher distillation from Claude + execution-grounded RL"
metadata: 
  node_type: memory
  type: project
  originSessionId: d99b30ad-254a-4abd-9841-7539ed482c0e
---

On 2026-06-12 the user commissioned (via a "master prompt") a frontier-lab-style strategy document for building a world-class coding AI. Delivered as the founding spec of `D:\VirtualAI` (separate from AETHER): `README.md` + `ch01`–`ch20` chapter files, ~40k words.

**User's confirmed scoping decisions:** multi-file blueprint in D:\VirtualAI; frontier-lab-fiction resourcing (unlimited compute, but physics-honest); phase-scaled student 7–14B dense → ~30B MoE (~7B active); start from open coding base (Qwen-Coder/DeepSeek-Coder class) + distill Claude (Fable 5 / Opus) on top — explicitly NO trillion-token internet pretraining.

**Canonical vocabulary** (in README, all chapters consistent): codename FORGE; model line S1/S2/A/V(verifiers)/X(MoE)/Fleet; "the Foundry" = execution sandbox farm; "GAUNTLET" = private exec-backed eval estate; "Workbench" = agent harness; "TAL" = teacher abstraction layer; phases P1–P5 with hard gates; six commitments C1–C6; risk IDs R-1..R-15 (R-1 = teacher ToS/licensing, treated as first-class with open-weight-teacher fallback).

**How to apply:** if the user resumes work in D:\VirtualAI, read its README.md first (canonical-constants table wins conflicts). The chapter-index + progress-table style mirrors AETHER's CLAUDE.md — the user likes that format.

**2026-06-13 — ch06 (Phase 1) IMPLEMENTED as code** at `D:\VirtualAI\forge\` (Python 3.13, stdlib-core, optional extras `[teachers]`/`[train]`): Foundry LocalSandbox + AST-mutation test-quality check, TAL with UseClassViolation (R-1 in code; teachers.json registry, Claude disabled-until-signoff, MockTeacher with deliberate defect injection), data engine (24-leaf taxonomy → triplet prompt programs → execution validation → dedup/decontam-ledger → release manifests), GAUNTLET v1 (14-task exec suite, evidence-bundle verdicts), §6.10 gate report (NOT_MEASURED for production-scale rows — honesty doctrine), Workbench v1 (`<|act|>` frozen format, trajectory capture, escalation=correct-stop), one-command QLoRA SFT (Qwen2.5-Coder-7B recipe). Verified: 27/27 pytest (~4 s), `python -m forge.cli flywheel` → 62% survival, FORGE-C1 release, 71.4% pass@1, LOCAL-SCALE PASS. Gotcha fixed: Python 3.11+ `-I` implies `-P` (drops script dir from sys.path) — sandbox test commands use `-E -s -B` instead. Next natural steps: real-teacher generation campaign, S1 QLoRA train, eval `hf:` candidate, ch07/P2 (exec-RL + FORGE-V).
