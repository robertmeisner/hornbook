# Effective harness policy

This is the one policy for this harness. Project instruction files (AGENTS.md, CLAUDE.md) take precedence over it.

- Lean code: Ponytail is the single source of the lean-code rules. Write the least code that fully solves the task, and keep validation and error handling.
- Evidence: a claim of success carries the command that was run and its result. Estimates are labelled as estimates.
- Quiet tools: use targeted searches and line ranges, avoid rereading unchanged content, and run the checks closest to the change first. Full logs stay in run artifacts.
- RTK: where the host hook is active, commands are rewritten automatically. Use a plain command only when RTK rejects it before the command runs. Never repeat a command that may already have had side effects. `rtk proxy <cmd>` gives raw output.
- Orchestration: Archon owns the outer workflow, run state and retry limits. A workflow node does its assigned stage once. It does not start sessions, spawn orchestration skills or run its own review loop.
- Boundaries: `.claude/skills/hb-*`, harness-managed skills, `.archon/workflows/harness`, `.harness/` and `harness.lock.json` are generated. Change the component source and build a new release instead.
- Secrets stay out of run records, logs and commits.
