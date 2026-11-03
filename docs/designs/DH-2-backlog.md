# DH-2 design: backlog management and grooming

Version 1, 2026-11-03. Task: DH-2 in `docs/backlog.md`. PO and acceptance owner: Robert.

## Requirements

From Robert, 2026-11-03:

- The harness cannot work without proper backlog management and grooming.
- It works the same in Claude Code and Codex, and later in other tools.
- It is easy to extend.
- Workflows are repeatable, and an eval (DH-4) can prove it.

Owner decisions already made:

- Backlog first.
- One file per task.
- This repository's `docs/backlog.md` moves into the new store.
- The harness ships its own delivery rules rather than pointing at Robert's global `managed-delivery` skill.

## Model

- **Task:** one file. Its normative content is outcome, scope, exclusions, acceptance criteria, plan, PO, acceptance owner and implementer. Everything else is notes.
- **Task version:** SHA-256 of the normalized normative content. Any edit to it creates a new version.
- **Receipt:** an append-only, machine-readable record of a consequential event, bound to a task version and, where code exists, a commit. Receipt types:
  - `grill`, `recheck`
  - `ready`, published by the PO
  - `claim`
  - `run`, from Archon
  - `review`
  - `verify`
  - `accept`, `reject`
  - `scope-change`
  - `migrated`
- **State:** IDEA, REFINING, READY, IMPLEMENTING, REVIEW, VERIFY, ACCEPTANCE, DONE. A task also carries a condition (none, PENDING or BLOCKED), with an actor and next action.
- **Derived states:** READY and later states are derived from receipts, not trusted from the file's `state` field. `hb` reports a mismatch as drift.

## Store

The store is project data. Install, update, rollback and uninstall never write or delete it.

```
backlog/
  config.json            prefix, store adapter, grooming rule settings
  tasks/DH-2.md          front matter + sections
  receipts/DH-2.jsonl    append-only receipts
```

Front matter fields:

- `id`, `title`, `state`
- `condition`, `next`
- `order`
- `po`, `owner`, `implementer`
- `dependsOn`
- `baseline`, `integration`
- `created`, `updated`

Body sections:

- Outcome
- Scope
- Excluded
- Acceptance
- Plan
- Open questions
- Notes

A receipt carries these fields:

- `task`, `type`, `at`
- `actor`, which is `{kind: human|agent|subagent|workflow-node, id, host, model}`
- `role`
- `taskVersion`, `revision`
- `scope`, `result`
- `findings`, each `{id, severity, disposition, note}`
- `evidence`, as run ids, paths or URLs

## Gates

| Transition | Requires |
|---|---|
| REFINING to READY | All normative sections filled. No open questions. A `grill` receipt for the current version from an actor other than the drafter, with every material finding dispositioned. A `ready` receipt from the PO. |
| READY to IMPLEMENTING | The `ready` version equals the current version, and dependencies are DONE. A `claim` receipt records the baseline commit and branch. |
| IMPLEMENTING to REVIEW | Commits exist after the baseline. |
| REVIEW to VERIFY | A `review` receipt for the branch head, from an actor other than the implementer, with findings dispositioned. Any repair needs a `recheck` receipt for the new head. |
| VERIFY to ACCEPTANCE | A `verify` receipt bound to the integrated revision, with the checks run. |
| ACCEPTANCE to DONE | An `accept` receipt from the acceptance owner, or from a delegate the user recorded. |
| Any | A change to normative content after READY drops the task back to REFINING and needs a `scope-change` receipt. |

Agents can edit files, so the gates are tamper-evident, not tamper-proof. The same holds for DH-1's run gates. `hb task verify` checks that receipts only grow (from git history) and that derived states match.

## Commands

| Command | Does |
|---|---|
| `hb task new <title>` | Creates an IDEA in REFINING |
| `hb task list [--state] [--json]` | Lists tasks |
| `hb task show <id> [--json]` | Shows one task |
| `hb task groom [<id>]` | Deterministic grooming report |
| `hb task record <id> <type> --file receipt.json` | Appends a validated receipt |
| `hb task ready <id>` | Runs the READY gate and records the PO's publish |
| `hb task claim <id>` | Records the claim |
| `hb task accept <id>` / `hb task reject <id> --reason` | Records the owner's decision |
| `hb task done <id>` | Runs the DONE gate |
| `hb task verify` | Checks that all receipts and states are consistent |
| `hb task migrate <file>` | One-time import of a Markdown backlog |

## Grooming

The report is deterministic and runs from rules. Built-in rules:

- `missing-ready-items`: a normative section is empty.
- `open-questions`
- `stale`: no receipt for N days while in an active state.
- `blocked-without-next`
- `dependency-not-done-or-cycle`
- `order-gap-or-duplicate`
- `oversized`: more than N acceptance criteria or plan steps.
- `overlap`: two IMPLEMENTING tasks claim the same paths.
- `ready-invalidated`: the version changed since the `ready` receipt.

A rule is a module that exports `{ id, check(task, backlog, config) }`. Rules come from the backlog component and from project-local `backlog/rules/*.mjs`.

The `harness-groom` Archon workflow does the AI part, in these steps:

1. `load`: a bash node runs `hb task show --json`.
2. `draft`: a context-holding author reads the task, the linked design docs and the repository, and writes a proposed task revision to the run branch.
3. `grill`: two or three parallel fresh-context reviewer nodes, read-only, using EGM personas.
4. `synthesize`: merges and deduplicates the reviewers' findings.
5. `po-decision`: an Archon `approval:` node. It pauses until the PO approves or rejects in the Web UI or with `archon workflow approve <run> <comment>`.
6. `record`: a bash node writes the `grill` receipt. On approval it also writes the `ready` receipt with the PO's words.

## harness-task integration

`hb run harness-task --task <id>` refuses unless the task is READY. It records `claim` and passes the task's outcome and acceptance criteria as the task text. Afterwards the host verdict writes these receipts, bound to the branch head:

- A `run` receipt.
- A `review` receipt from the review node's verdict, whose actor is the review node.
- A `recheck` receipt.

## Delivery rules

A new local component, `delivery`, ships the `hb-delivery` skill. It contains the managed-delivery rules plus the `hb task` commands.

- **Delivery:** to Claude as a plugin skill and to Codex in `.agents/skills`.
- **Name:** different from `managed-delivery`, so Robert's personal skill does not shadow it. In Claude Code, personal skills take precedence over project skills.
- **Policy:** the policy says the harness copy governs in projects that use the harness.

## Extension points

- **Store adapter:** a module with `list`, `read`, `write` and `appendReceipt`. The built-in one is `files`; hosted trackers come later.
- **Grooming rules:** modules, as above.
- **Receipt validators:** per type, so a project can add types.
- **Workflows:** `harness-groom` is an ordinary workflow component, so it can be replaced or added to.
- **Hosts:** host adapters arrive in DH-3. DH-2 keeps its host-specific bits to skill delivery only.

## Migration

`docs/backlog.md` becomes `backlog/tasks/DH-1.md` to `DH-5.md` and `backlog/config.json`:

- **DH-1 history:** its receipts R1 to R5 and acceptance are copied verbatim into `DH-1.md` under "Historical receipts". They are legacy, not machine receipts, and each migrated task gets one `migrated` receipt.
- **Old file:** `docs/backlog.md` becomes a short pointer.

## Acceptance criteria

1. Every gate in the table refuses when its prerequisite is missing and passes when it is present. Covered by tests on a temp project.
2. Editing a READY task's normative content invalidates READY.
3. Each grooming rule fires on a fixture and stays quiet on a clean one. A project-local rule loads without builder edits.
4. A real `harness-groom` run on a real task produces grill receipts, pauses at the PO approval in the Web UI, and records the decision after `archon workflow approve`.
5. A real `harness-task --task` run on a small READY task writes `claim`, `run`, `review` and `recheck` receipts bound to the branch head.
6. Parity: a headless Claude Code session and a headless Codex session each list tasks and run `groom` through the `hb-delivery` skill. Each output is recorded.
7. Install, update, rollback and uninstall leave `backlog/` byte-identical.
8. This repository's backlog is migrated, DH-1's history is preserved verbatim, and `hb task verify` passes.

## Excluded

- Hosted tracker adapters, beyond the interface.
- A board UI.
- DH-3 to DH-5 content.
- Changes to Robert's global skills.

## Questions for Grill

- Should we adopt Backlog.md (MIT, `backlog/tasks/*.md`, CLI, MCP, board), stay format-compatible with it, or keep our own format?
- How do agents and teammates invoke `hb` in a project? Today it needs the builder checkout. This was open item 9 in DH-1 R2.
- Should gate logic ship inside the release, so that projects pin it, or live in the builder?
