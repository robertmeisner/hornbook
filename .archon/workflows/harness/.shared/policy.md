# Effective harness policy

This is the one policy for this harness. Project instruction files (AGENTS.md, CLAUDE.md) take precedence over it.

- Lean code: Ponytail is the single source of the lean-code rules. Write the least code that fully solves the task, and keep validation and error handling.
- Questions to people: assume the person has no context. Before the question, explain in about three plain sentences what is being done, why it needs their decision, and what each answer would change. Then ask one clear question, with a recommendation when you have one.
- Evidence: a claim of success carries the command that was run and its result. Estimates are labelled as estimates.
- Quiet tools: use targeted searches and line ranges, avoid rereading unchanged content, and run the checks closest to the change first. Full logs stay in run artifacts.
- RTK: where the host hook is active, commands are rewritten automatically. Use a plain command only when RTK rejects it before the command runs. Never repeat a command that may already have had side effects. `rtk proxy <cmd>` gives raw output.
- Orchestration: Archon owns the outer workflow, run state and retry limits. A workflow node is a bounded assignment: it performs its stage directly, once. It does not start sessions, spawn orchestration skills or run its own review loop. Delivery workflows with readiness or acceptance gates apply to the coordinator of the work, not to a workflow node.
- Backlog: the project's backlog is the `hb/backlog` branch, managed only through `hb task` (or `node .harness/bin/task.mjs` where `hb` is not installed). Follow the hb-delivery skill to take, refine, implement, review and close tasks, and name yourself with `--as <host>:<name>` on every write. Workflow nodes only read the backlog. A refused command names the missing gate; supply it rather than working around it.
- Parallel work: coordinators work in parallel wherever possible. Before each claim run `hb task next --parallel <n>`, claim the whole proposed set at once under separate `--as` names, one worktree each, keep at most `parallel.max` tasks in flight, groom tasks that are not yet READY beside the builds, integrate one task at a time, and resolve an integration conflict as the hb-delivery skill's "Work in parallel" step says.
- Task descriptions: every backlog task's Description opens with two to four plain sentences, for a person with no context, saying what the task achieves and why.
- Language: write task text, findings, receipts, commit messages, code comments and documents in the language of the task and repository you work in, even when your memories or instructions from other work name another language. In a conversation, answer a person in the language they write in.
- Boundaries: `.claude/skills/hb-*`, harness-managed skills, `.archon/workflows/harness`, `.harness/` and `harness.lock.json` are generated, and `backlog/` is written only by the task script. Change the component source and build a new release instead.
- Documentation: a change people can see (a command, a behaviour, a default) updates `docs/guide.md` and the README in the same change.
- Secrets stay out of run records, logs and commits.
