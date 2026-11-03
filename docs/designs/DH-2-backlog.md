# DH-2 design: backlog management and grooming

Version 2, 2026-11-03. Task: DH-2 in `docs/backlog.md`. PO and acceptance owner: Robert. Version 1 was grilled; the dispositions are at the end.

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
- The harness ships its own delivery rules.

## Principles

- **Pinned gate code.** The gate logic ships inside the pinned release, so a project's gates are versioned with its harness and do not depend on which builder a teammate has.
- **Host-side writes.** `hb` writes every receipt on the host, in the main checkout. An Archon run never writes `backlog/`; its final gate fails if it does.
- **Format.** The task file format is compatible with Backlog.md (MIT). We do not adopt its CLI or MCP server, because its setup writes agent instruction files and user-scope MCP config, its releases have no checksum file, and it has no gates. A person may still view our tasks on a Backlog.md board.
- **Derived state.** State is derived from receipts and gates are tamper-evident, as in DH-1. Agents can edit files, so `hb` detects tampering but cannot prevent it.

## Task files

Tasks live at `backlog/tasks/<id> - <Title>.md` and are looked up by the front matter `id`, not the file name. Front matter uses Backlog.md's names where they exist:

- `id`, `title`, `status`
- `dependencies`, `ordinal`
- `created_date`, `updated_date`
- `labels`, `references`

The harness adds its own fields, which Backlog.md preserves:

- `po`, `owner`, `implementer`
- `condition`, `next`
- `baseline`, `integration`, `environment`
- `paths`: the edit ownership claim
- `permissions`

Body sections:

| Section | Marker |
|---|---|
| Description | Backlog.md marker |
| Acceptance Criteria | Backlog.md marker |
| Definition of Done | Backlog.md marker |
| Implementation Plan | Backlog.md marker |
| Implementation Notes | Backlog.md marker |
| Final Summary | Backlog.md marker |
| Scope | `<!-- HB:SCOPE:BEGIN/END -->` |
| Excluded | `<!-- HB:EXCLUDED:BEGIN/END -->` |
| Open Questions | `<!-- HB:QUESTIONS:BEGIN/END -->`; each question is a checklist item marked `material` or not |

`backlog/config.yml` holds:

- `task_prefix`
- `statuses: [IDEA, REFINING, READY, IMPLEMENTING, REVIEW, VERIFY, ACCEPTANCE, DONE]`
- harness settings under `hb:`, for example the stale-days threshold and the size limits

`hb task init` refuses when an existing store has statuses it cannot map. It adopts a Backlog.md store whose statuses it can map.

The parser and writer handle only the YAML subset this format uses. The builder stays zero-dependency.

## Task version

The version is SHA-256 over canonical JSON of the parsed normative values. Normative content:

- Description
- Scope
- Excluded
- Acceptance Criteria
- Definition of Done
- Implementation Plan
- `po`, `owner`, `implementer`
- `dependencies`, `baseline`, `integration`, `environment`, `paths`, `permissions`

Before hashing, each value is normalized:

- CRLF becomes LF.
- A leading BOM is removed.
- Trailing whitespace on each line is removed.
- Text is converted to Unicode NFC.
- Sections are put in a fixed order.
- List order is kept.

Test vectors are part of the test suite. A CRLF-only or whitespace-only edit keeps the version.

Every version that gets a receipt is snapshotted to `backlog/versions/<hash>.json`. The content behind any receipt can therefore be recovered.

## Receipts

Each receipt is its own file, `backlog/receipts/<id>/<utc>-<type>-<sha8>.json`. A file is never modified or deleted; `hb task verify` checks that against git history. Separate files make concurrent appends conflict-free.

| Field | Content |
|---|---|
| `task`, `type`, `at` | |
| `taskVersion` | |
| `actor` | `{kind, id, host, model, session}`. `kind` is `human`, `agent`, `subagent` or `workflow-node`; `session` is a session id or an Archon run and node id |
| `role` | `po`, `owner`, `delegate`, `coordinator`, `drafter`, `reviewer`, `implementer` or `verifier` |
| `channel` | For human decisions: an Archon run and event id, or a verbatim quote of the person's words with where they were said |
| `revision`, `tree` | Where code exists: commit and tree hash |
| `scope`, `result` | |
| `findings`, `dispositions` | |
| `evidence` | |
| `harness` | `{release, scriptHash}`: the code that wrote the receipt |

Receipt types are a fixed set:

| Type | Records |
|---|---|
| `draft` | Who wrote this version |
| `grill` | A reviewer's findings on a version |
| `adjudication` | The coordinator's dispositions of findings by id, and the repairs made |
| `recheck` | A reviewer's check of a repaired version, against the diff from the grilled version |
| `ready` | The PO publishes |
| `claim` | Implementer, baseline as `origin/<base>` commit, branch, paths |
| `run` | Archon run id, release, `checkout_baseline`, head and tree, host verdict |
| `review` | Covers baseline..head of the whole batch |
| `verify` | Integrated revision and tree, the target it was integrated into, the checks run, and the reviewed tree |
| `accept`, `reject` | `reject` names the stage it returns to |
| `scope-change` | |
| `checkpoint`, `release` | Pause and release |
| `delegation` | The user names a delegate for a role and a scope |
| `dependency-override` | |
| `migrated` | The legacy stage, and a pointer to the verbatim history |

## Derived state and gates

The state is computed from receipts. The front matter `status` is a convenience copy that `hb` writes. A mismatch is drift, so an edit made on a Backlog.md board shows up and is not trusted.

An **epoch** starts at the last `reject`, `scope-change` or `release`. Every gate counts only receipts from the current epoch. A `reject` or `scope-change` returns the task to the stage it names: REFINING for a scope change, otherwise the stage the reject names.

| Transition | Requires, within the current epoch |
|---|---|
| to READY | Every normative section is non-empty. No open question marked material. A `grill` receipt for version V0. If the current version V differs from V0, an `adjudication` and a `recheck` for V. The grill and recheck actors differ from every `draft` actor of the versions they cover. A `ready` receipt for V, whose actor has role `po` or holds a `delegation` for READY. |
| to IMPLEMENTING | The `ready` version equals the current version. Each dependency is DONE or has a `dependency-override`. A `claim` exists. A re-claim by the same implementer during IMPLEMENTING is allowed, so a blocked run can be run again. |
| to REVIEW | Commits exist between the claim baseline and the head. |
| to VERIFY | A `review` covers baseline..head of the whole batch. Its actor differs from every implementer actor in `claim` and `run` receipts. Each material finding has a disposition in an `adjudication`. After any repair, a `recheck` covers the new head. |
| to ACCEPTANCE | A `verify` receipt whose integrated revision is reachable from `integration`. Its tree equals the reviewed tree, or a `recheck` covers the difference. |
| to DONE | An `accept` receipt that binds the `verify` receipt and records scope and residuals. Its actor has role `owner` or holds a `delegation` for acceptance. |
| While paused | A `checkpoint` with condition PAUSED refuses `claim` and every advance until a human-channel receipt resumes it. |

**Independence:**

- **What counts:** an actor counts as independent when its `actor.id` and `session` differ from the author's. A fresh-context Archon node or a native host subagent has its own session.
- **What is checked:** `hb` compares ids, so this is tamper-evident only.
- **Human decisions:** they need a `channel`. `hb` cannot prove who typed a command.

**Migrated tasks:** a `migrated` receipt sets a legacy starting stage, labelled "legacy, unverified". Gates apply from there on, so DH-1 derives as DONE (legacy) and DH-2 continues from REFINING. Nothing is certified retrospectively.

## Commands

The release carries one zero-dependency script, `.harness/bin/task.mjs`, as an owned, tracked file. Skills, Archon nodes, CI and teammates without `hb` run `node .harness/bin/task.mjs <command>`. `hb task <command>` forwards to it. Before any gate or verify, the script checks its own ledger hash and refuses on drift.

| Command | Does |
|---|---|
| `init` | Creates or adopts a store |
| `new <title>` | Allocates the next id on the current branch; `verify` and `groom` report duplicate ids |
| `list [--status] [--json]`, `show <id> [--json]` | |
| `groom [<id>] [--json]` | |
| `record <id> <type> --file <receipt.json>` | Validates the type and fields, stamps `harness`, and writes the file |
| `ready <id>`, `claim <id>`, `accept <id>`, `reject <id> --to <stage> --reason` | |
| `pause <id>`, `resume <id>`, `release <id>` | |
| `done <id>` | |
| `status <id> [--json]` | The derived state, and every gate's result with its reason |
| `verify [--json]` | Append-only check, drift, duplicate ids, unreadable files |
| `migrate <file>` | |

Every `--json` output is deterministic: given the same files, receipts and git state, the bytes are the same. DH-4 consumes these outputs.

## Grooming

The report is deterministic. Built-in rules:

- `missing-ready-items`
- `material-questions`
- `stale`: no receipt for N days while in an active state
- `blocked-without-next`
- `dependency-not-done-or-cycle`
- `ordinal-gap-or-duplicate`
- `oversized`: more than N acceptance criteria or plan steps
- `overlap`: active claims with overlapping `paths`
- `ready-invalidated`
- `duplicate-id`
- `status-drift`

Rules are modules exporting `{ id, check(task, backlog, config) }`. Project rules are ordinary local components of a new kind, `backlog-rules`. They are therefore locked, hashed, released and ledger-tracked. The build refuses duplicate rule ids. Rules run only in `groom`, never in gates or `verify`.

## harness-groom workflow

1. **`load`** (bash): runs `node .harness/bin/task.mjs show <id> --json` and saves the task to artifacts.
2. **`draft`**: a context-holding author reads the task, its references and the repository. It writes a proposed revision to `$ARTIFACTS_DIR/proposal.md`, never to `backlog/`.
3. **`grill-*`**: two or three parallel fresh-context, read-only reviewer nodes using EGM personas. Each writes structured findings.
4. **`synthesize`**: merges and deduplicates the findings. It does not disposition them.
5. **`po-decision`**: `wait: { attention, form: approval }`. A spike on 2026-11-03 with Archon 0.13.2 found:
   - The CLI exits 0 while the run is paused.
   - `approve` and `reject` both continue the run.
   - The next node receives `{"decision":"approve|reject","text":"..."}`.
6. **`final-gate`** (bash, `# hb:gate`): checks that the run left `backlog/` untouched.

After the CLI exits, `hb run` reports "paused" and does not issue a verdict. `hb run --check <run>` re-checks after a decision. For the finished run, `hb` then does the following on the host, in the main checkout:

1. It writes a `draft` receipt for the proposal, with its version.
2. It writes a `grill` receipt per reviewer node, from the node outputs in the event log.
3. If the PO approved, it applies the proposal to the task file, checks that the resulting version equals the proposal's, and writes `ready` with the PO's words as `channel`.
4. If the PO rejected, it writes `reject` with the PO's words.

**Adjudication:** dispositioning findings and repairing the draft is the coordinator's work, outside the workflow. The coordinator records `adjudication`, edits the task, and gets a `recheck`, either from a second `harness-groom` run in recheck mode or from a native subagent. Only then does the PO publish.

## harness-task integration

`hb run harness-task --task <id>` works as follows:

- **Admission:** it accepts READY, or IMPLEMENTING with an active claim by the same implementer. It records `claim` on the first run.
- **Input:** it passes the full normative task as the workflow input.
- **Head capture:** a bash node captures the head and tree before `review`.
- **Final gate:** it also checks that `backlog/` is untouched.
- **After the run:** `hb` writes `run` on the host, plus `review` and `recheck`, each bound to the head that node actually saw.

These receipts are a run-level review. The REVIEW-to-VERIFY gate still needs a `review` covering the whole batch, baseline..head. When a task has one run, the run's review covers the batch.

## Delivery rules

A new local component, `delivery`, is a plugin with one skill, `hb-delivery`. It is delivered to Claude as a plugin skill, which is namespaced, and to Codex through `.agents/skills`.

- **Compatibility:** the skill is a compatible superset of managed-delivery, with the same roles, states and terms, plus the commands. An agent following either the skill or Robert's global managed-delivery produces the same receipts, and the script enforces them.
- **Plain fallback:** the plain-instruction fallback stays usable without the script.
- **Workflow nodes:** nodes get the rules through `systemPrompt` and `.shared/policy.md`, not through the skill.

## Extension points

This version has three:

1. **Grooming rules**, as `backlog-rules` components.
2. **Workflows**, as `workflows` components. The build refuses two components writing the same workflow path, so a replacement must be explicit.
3. **Hosts**, deferred to DH-3.

The store sits behind one internal module, and the receipt types are a fixed set. A public store adapter waits until a task needs a hosted tracker.

## Parity and repeatability

- **Same host:** `list`, `show`, `groom`, `status` and `verify` produce byte-identical `--json` output when run twice.
- **Across hosts:** the same outputs are byte-identical whether run directly, by a Claude Code session or by a Codex session.
- **Host sessions:** they run in isolated home directories, so personal skills and global instructions do not differ by machine. Claude uses the isolated trusted config that `hb validate` already uses. Its login works as of 2026-11-03.

## Migration

`hb task migrate docs/backlog.md` creates the following:

- **Task files:** `backlog/tasks/DH-1 - … .md` to `DH-5`.
- **DH-1 history:** receipts R1 to R5 and the acceptance are copied verbatim into DH-1's Implementation Notes.
- **Receipts:** one `migrated` receipt per task: DH-1 DONE, DH-2 REFINING, DH-3 to DH-5 IDEA.
- **Old file:** `docs/backlog.md` becomes a short pointer.

## Acceptance criteria

1. **Gates:** every row of the gate table refuses when its prerequisite is missing and passes when it is present. Refusal cases cover:
   - a stale version
   - self-review and self-grill
   - a reject followed by a return to the named stage
   - a re-run after a blocked run
   - a pause
   - a missing delegation
   - a tree difference without a recheck

   Covered by tests on a temp project.
2. **Versioning:** a normative edit after READY returns the task to REFINING. A CRLF-only or whitespace-only edit keeps the version.
3. **Concurrency:** receipts from two branches merge without conflicts. A duplicate id is reported. Editing or deleting a committed receipt fails `verify`.
4. **Grooming:** each rule fires on a fixture and stays quiet on a clean one. A `backlog-rules` component adds a rule without builder edits.
5. **harness-groom:** a real run on DH-3 produces `draft` and `grill` receipts written by the host, pauses in the Web UI, and records the PO's decision. A second run is rejected and records `reject`.
6. **harness-task:** a real `harness-task --task` run on a small READY task writes `claim`, `run`, `review` and `recheck`, each bound to the head that node saw. Its final gate fails when the run touches `backlog/`.
7. **Parity and repeatability:** as defined in the section above. Byte-identical outputs across two runs, the direct invocation, a Claude Code session and a Codex session.
8. **Store safety:** install, update, rollback and uninstall leave `backlog/` byte-identical.
9. **Migration:** this repository's backlog is migrated, DH-1's history is preserved verbatim, and `verify` passes.
10. **Rules fidelity:** an independent reviewer checks `hb-delivery` against managed-delivery and finds no contradiction.

## Excluded

- Hosted tracker adapters.
- A board UI.
- Pinning reviewed commits under `refs/hb/`. The tree hash is recorded instead.
- DH-3 to DH-5 content.
- Changes to Robert's global files.

## Open owner question

Archon nodes run on the project's configured provider, which is Codex here, while the coordinator may be Claude. Managed-delivery says "do not start another provider to obtain reviewers". Should `hb-delivery` treat Archon workflow nodes on the configured provider as the harness's native delegation? DH-1 already worked this way. READY waits on the answer.

## Grill of version 1 and dispositions

Grill on 2026-11-03, two actual subagents with fresh context:

- **A:** delivery fidelity, gate soundness and Archon integration.
- **B:** store, Backlog.md, invocation, extensibility and parity.

The coordinator adjudicated all findings; every one is accepted unless noted.

| Finding | Severity | Disposition |
|---|---|---|
| A1 Reject has no return; old receipts re-derive the state | blocker | Epochs; `reject --to <stage>` |
| A2 Migrated tasks wedge | blocker | `migrated` receipt with a legacy stage |
| A3 Receipts written in an agent-writable worktree | blocker | Host writes receipts; final gate checks `backlog/` is untouched |
| A4 `approval:` deprecated; paused runs judged early | should | `wait` approval node, spiked; `hb run --check`. The claim that a reject cancels the run does not hold for the `wait` form: the spike showed the run continues |
| A5 A repaired version needs a whole new Grill | should | Grill of V0 plus `recheck` of V |
| A6 Dispositions conflict with append-only receipts | should | `adjudication` receipt |
| A7 Identity cannot be checked | should | Actor ids and sessions, `draft` receipt, `channel`, `delegation`; tamper-evident only |
| A8 Version scope and normalization unspecified | should | Parsed values, normalization rules, test vectors, snapshots |
| A9 and B2 JSONL conflicts | should | One file per receipt |
| A10 Commits lost to squash or rebase | should | Tree hash recorded; `refs/hb` pinning excluded |
| A11 Integration not gated | should | `verify` binds integration and tree; `accept` binds `verify` |
| A12 harness-task re-run wedge and wrong bindings | should | Re-claim; `checkout_baseline`; head before review; full task passed; batch review gate |
| A13 No pause or release | should | `checkpoint`, `release`, PAUSED |
| A14 Provider rule | should | Raised as the owner question above |
| A15 Gates stricter than the skill | nit | Material questions only; `dependency-override` |
| A16 and B8 Acceptance criteria gaps | should | Criteria 1 to 3, 5 to 7 and 10 |
| B1 Field names differ from Backlog.md; store collision | should | Backlog.md-compatible format; init adopts or refuses |
| B3 `hb` unreachable in worktrees | should | `.harness/bin/task.mjs` in the release |
| B4 No component kind; local rules bypass the pin | should | `backlog-rules` kind; `backlog/rules/` loader dropped |
| B5 Adapter and validators over-built | nit | Internal store, fixed types |
| B6 Workflow replacement silently overwrites | nit | Build refuses duplicate workflow paths |
| B7 Instruction conflict with global files | should | Compatible superset; a carve-out line in Robert's global files stays a user-side step, offered and not done |
