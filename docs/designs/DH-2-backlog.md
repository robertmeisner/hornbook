# DH-2 design: backlog management and grooming

Version 3, 2026-11-03. Task: DH-2 in `docs/backlog.md`. PO and acceptance owner: Robert. Version 1 was grilled and version 2 rechecked; the dispositions are at the end.

## Requirements

From Robert, 2026-11-03:

- The harness cannot work without proper backlog management and grooming.
- It works the same in Claude Code and Codex, and later in other tools.
- It is easy to extend.
- Workflows are repeatable, and an eval (DH-4) can prove it.
- Several agents work the backlog at once. They take tasks, and anyone can see who took what.

Owner decisions already made:

- Backlog first.
- One file per task.
- This repository's `docs/backlog.md` moves into the new store.
- The harness ships its own delivery rules.
- Archon workflow nodes on the project's configured provider count as independent reviewers, even when the coordinating session runs on another host.

## Principles

- **Pinned gate code.** The gate logic ships inside the pinned release, so a project's gates are versioned with its harness and do not depend on which builder a teammate has.
- **Host-side writes.** `hb` writes every receipt on the host, in the main checkout. It commits receipts in a commit that touches only `backlog/`, and refuses if other changes are staged. Pushing stays with the coordinator. An Archon run never writes `backlog/`; its final gate fails if it does.
- **Format.** The task file format is compatible with Backlog.md (MIT). We do not adopt its CLI or MCP server, because:
  - its setup writes agent instruction files and user-scope MCP config;
  - its releases have no checksum file;
  - it has no gates.

  A person may still view our tasks on a Backlog.md board. Acceptance criterion 11 tests this.
- **State and gates.** Gates are pure functions of the backlog files, the receipts and the git state. State is derived, and gates are tamper-evident only, as in DH-1.

## Task files

- **Location:** tasks live at `backlog/tasks/<prefix-lowercase>-<n> - <Sanitized-Title>.md`, named the way Backlog.md does: a lowercase prefix, and the title through Backlog.md's sanitizer. An example is `dh-2 - Backlog-management-and-grooming.md`.
- **Lookup:** tasks are looked up by the front matter `id`, which is `DH-2`, not by file name.

Front matter uses Backlog.md's names:

- `id`, `title`, `status`
- `dependencies`, `ordinal`
- `created_date`, `updated_date`
- `labels`, `references`

The harness adds its own fields, which Backlog.md keeps as source text:

- `po`, `owner`, `implementer`: actor ids
- `condition`, `next`
- `baseline`: the planning baseline
- `integration`, `environment`, `paths`, `permissions`

Body sections use Backlog.md's sections and markers:

- Description
- Acceptance Criteria
- Definition of Done
- Implementation Plan
- Implementation Notes
- Final Summary

The harness adds three marked blocks:

- `<!-- HB:SCOPE:BEGIN/END -->`
- `<!-- HB:EXCLUDED:BEGIN/END -->`
- `<!-- HB:QUESTIONS:BEGIN/END -->`: a checklist; each item is marked `material` or not.

`backlog/config.yml` holds only:

- `task_prefix`
- `statuses: [IDEA, REFINING, READY, IMPLEMENTING, REVIEW, VERIFY, ACCEPTANCE, DONE]`
- `default_status: IDEA`

Backlog.md rewrites this file from its own fields, so harness settings live in `backlog/hb.json`: the stale threshold, size limits and enabled rules.

`init` refuses an existing store whose statuses it cannot map, and adopts one it can.

The parser reads the YAML subset that Backlog.md writes. Its fixtures come from files a pinned Backlog.md has saved, as in acceptance criterion 11.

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

Test vectors are part of the test suite.

No command writes normative fields as a side effect. A `claim`, for example, records the claimed baseline in its own receipt.

Every version that gets a receipt is snapshotted to `backlog/versions/<hash>.json`.

## Receipts

Each receipt is its own file: `backlog/receipts/<id>/<at>-<type>-<sha8>.json`. A committed receipt is never modified or deleted. Receipts are ordered by `at`. `verify` fails when a receipt dated before the start of an epoch was committed after it.

Fields:

| Field | Content |
|---|---|
| `task`, `type`, `at`, `taskVersion` | |
| `stage` | Which stage it belongs to; derived from the type |
| `actor` | `{kind, id, host, model, session}`. `kind` is `human`, `agent`, `subagent` or `workflow-node`. A workflow node's `id` is `<run-id>:<node-id>` |
| `role` | |
| `channel` | Required for human decisions: an Archon run and event id, or a verbatim quote and where it was said |
| `revision`, `tree` | Where code exists |
| `scope`, `result`, `findings`, `evidence` | |
| `harness` | `{release, scriptHash}` |

Types:

| Stage | Types |
|---|---|
| REFINING | `draft`, `grill`, `adjudication`, `recheck` with `subject: task` |
| READY | `po-decision` with `{outcome: approve or decline, for: ready}` |
| IMPLEMENTING | `claim`, `run` |
| REVIEW | `review`, `adjudication`, `recheck` with `subject: code` |
| VERIFY | `verify` |
| ACCEPTANCE | `owner-decision` with `{outcome: accept or reject, returnTo, scope, residuals}` |
| Any | `scope-change`, `checkpoint`, `resume`, `release`, `delegation`, `dependency-override`, `migrated` |

## Derived state and gates

- **Status:** the front matter `status` is a copy that `hb` writes. A mismatch is drift.
- **Epochs:** a reset happens when one of these receipts is written:

  | Receipt | Invalidates receipts of |
  |---|---|
  | `owner-decision` reject | The `returnTo` stage and every later stage |
  | `scope-change` | REFINING and later |
  | `release` | IMPLEMENTING and later. The next claim also needs a new `po-decision` approve for the current version; the Grill receipts stay valid. |

  Receipts for earlier stages stay valid.

The task is in the furthest stage whose gate passes on valid receipts, provided every earlier gate also passes. The gates:

| Into | Gate |
|---|---|
| READY | <ul><li>Every normative section is non-empty, and no question marked material is open.</li><li>A `draft` receipt exists for V0 and for every later version.</li><li>There is a `grill` for V0. If V is not V0, there is a `recheck` (subject task) for V.</li><li>Grill and recheck actors differ by `id` and `session` from every `draft` actor of the versions they cover.</li><li>Every material finding in those receipts has a disposition in an `adjudication`.</li><li>A `po-decision` approve for V exists, from the actor named in `po` or a delegate for READY.</li></ul> |
| IMPLEMENTING | <ul><li>Each dependency is DONE or has a `dependency-override`.</li><li>A `claim` exists for V, the only active one, by an actor matching the `implementer` responsibility (see Multiple agents). It records the task branch `hb/task/<id>` and the claim baseline, which is the `origin/<base>` commit.</li><li>A re-claim by the same implementer is allowed.</li></ul> |
| REVIEW | Commits exist on the task branch after the claim baseline. |
| VERIFY | <ul><li>A `review` covers the claim baseline up to the reviewed task-branch head, so it reviews the whole batch.</li><li>Its actor differs by `id` from every implementer actor in `claim` and `run` receipts.</li><li>Every material finding has a disposition in an `adjudication`.</li><li>After any repair, a code `recheck` covers the new head.</li></ul> |
| ACCEPTANCE | <ul><li>A `verify` names the integrated revision, which must be reachable from `integration`, and the checks that were run.</li><li>The task's own change, as the patch-id of the claim baseline up to the reviewed head, equals its counterpart in the integrated revision, or a code `recheck` covers the difference.</li><li>Other tasks landing on the base branch in the meantime do not need a recheck.</li></ul> |
| DONE | An `owner-decision` accept that binds the `verify` receipt, from the actor named in `owner` or a delegate for acceptance. |

- **Pause:** a `checkpoint` with condition PAUSED refuses any claim or advance until a `resume` with a human channel.
- **Identity:** roles are checked by comparing `actor.id` with the task's `po`, `owner` and `implementer` fields and with `delegation` receipts, not by the role an actor claims. All checks are tamper-evident only.
- **Migrated tasks:** a `migrated` receipt sets a legacy starting stage, "legacy, unverified", and gates apply from there. It also carries the verbatim history.

## Commands

The release carries `.harness/bin/task.mjs`, an owned, tracked, zero-dependency script.

- **Who runs it:** skills, Archon nodes, CI and teammates without `hb` all run `node .harness/bin/task.mjs <command>`.
- **The real integrity check:** `hb task` forwards to the script after comparing it with the installed release's content hash. `verify` also compares each receipt's `scriptHash` with the hash recorded in that release.
- **The script's self-check:** it only catches accidental edits.

| Command | Does |
|---|---|
| `init` | Creates or adopts a store |
| `new <title>` | Allocates the next id on the current branch. `verify` and `groom` report duplicates. |
| `list [--status] [--json]`, `show <id> [--json]` | |
| `groom [<id>] [--json] [--now <iso>]` | |
| `status <id> [--json]` | The derived state, and each gate's result and reason |
| `record <id> <type> --file <receipt.json>` | Validates the receipt, stamps `harness`, writes it and commits it |
| `ready <id> --channel …` | Records a PO approve and reports the gate |
| `claim <id> --as …`, `next --as …`, `heartbeat <id> --as …` | |
| `who [--json]`, `history [--actor] [--task] [--json]` | |
| `accept <id> --channel …`, `reject <id> --to <stage> --reason … --channel …` | |
| `pause <id>`, `resume <id> --channel …`, `release <id>` | |
| `verify [--json]` | |
| `migrate <file> --stage <id>=<stage> …` | |

- **Determinism:** every `--json` output is deterministic for the same files, receipts, git state and `now`.
- **Time:** `now` defaults to the HEAD commit time and is printed in the output.

## Multiple agents

Requirement from Robert, 2026-11-03: several agents work the backlog at once. Each agent takes a task, and anyone can see who took what.

### Identity

Every command that writes takes `--as <actor-id>`, or reads `HB_ACTOR`.

- **Format:** the id is `<host>:<name>`, for example `claude:dh-coordinator`, `codex:worker-2` or `archon:<run>:<node>`.
- **Recorded detail:** each receipt also records `host`, `model` and `session` where the host exposes them.
- **Refusal:** a write without an actor is refused.
- **Strength:** identity is self-declared and tamper-evident, like every other check here.

### Claiming

- **Responsibility, not person:** a task's `implementer` field names a responsibility: one actor id, or a pool such as `pool:agents`.
- **Who may claim:** an actor may claim only when it matches that responsibility.
- **One claim at a time:** a task has at most one active claim.

**Atomic claims.** The coordination point is the project's shared git remote, on the base branch. Pushing a claim is a project permission: a project without push permission uses local mode only. `claim` works like this:

1. Fetch `origin/<base>`.
2. Evaluate the gate on that state: the task is READY or re-claimable, it has no other active claim, and its `paths` do not overlap any other active claim.
3. Make a commit on top of `origin/<base>` containing only the `claim` receipt.
4. Push it.

A rejected non-fast-forward push means another agent changed the backlog first. `claim` then fetches, re-evaluates and retries, at most three times. Exactly one of two racing agents wins, and the loser gets the reason, for example "claimed by codex:worker-2 at …".

Without a remote, a lock file created exclusively in the git common directory serialises claims between worktrees on one machine.

**Taking the next task.** `next --as <actor>` picks the first task by `ordinal` that is READY, has its dependencies done, matches the actor's responsibility and has no path overlap. It claims that task in the same atomic step.

**Leases.**

- **Length:** a claim holds a lease, 24 hours by default (set in `hb.json`).
- **Renewal:** any receipt written by the claimant renews it, and so does `heartbeat`.
- **Expiry:** an expired lease is reported by `who` and `groom`. It does not free the task by itself.
- **Takeover:** another agent can take over only after a `release` from the claimant, the coordinator or the PO, with a reason. The `release` keeps the history.

### Seeing who took what

- **`who [--json]`:** lists active claims. For each one it shows the task, actor id, kind, host, model, session, branch, paths, claim time, lease expiry and last activity.
- **`history [--actor <id>] [--task <id>] [--json]`:** lists every claim, release, run, review and decision, in order, from receipts.
- **Archon runs:** each run's `run` receipt names the claiming actor and the node actors, so the Web UI run and the backlog link both ways.

## Grooming

The report is deterministic. Built-in rules:

- `missing-ready-items`
- `material-questions`
- `stale`
- `blocked-without-next`
- `dependency-not-done-or-cycle`
- `ordinal-gap-or-duplicate`
- `oversized`
- `overlap`
- `ready-invalidated`
- `duplicate-id`
- `status-drift`
- `unadjudicated-findings`
- `expired-lease`
- `claim-without-activity`

Rules are modules exporting `{ id, check(task, backlog, config) }`.

- **Project rules:** these are local components of the new kind `backlog-rules`. They install to the tracked, owned path `.harness/rules/<component>/`, and load in sorted order.
- **Build:** the build refuses duplicate rule ids.
- **Scope:** rules run only in `groom`.

Both `.harness/bin` and `.harness/rules` join the owned roots, the desired files, the surface files, the `gate.mjs verify` roots and `coreDigest`. `uninstall` keeps an edited owned file in these roots, and keeps `.harness/` while anything kept remains in it.

## harness-groom workflow

1. **`load`** (bash): runs `node .harness/bin/task.mjs show <id> --json` and saves the task, including its version.
2. **`draft`**: a context-holding author writes a proposed revision to `$ARTIFACTS_DIR/proposal.md`.
3. **`grill-*`**: two or three parallel reviewer nodes, fresh-context and read-only, using EGM personas. They return structured findings.
4. **`synthesize`**: merges and deduplicates the findings, without dispositions.
5. **`po-decision`**: `wait: { attention, form: approval }`. A spike on 2026-11-03 with Archon 0.13.2 found:
   - The CLI exits 0 while paused.
   - `approve` and `reject` both continue the run.
   - The next node receives `{"decision","text"}`.
6. **`final-gate`** (bash, `# hb:gate`): `backlog/` must be untouched.

`hb run` reports "paused" and gives no verdict while paused. `hb run --check <run>` finishes the job on the host:

1. If the task's current version still equals the version `load` saw, apply the proposal and write `draft`, with the drafter node as actor. Otherwise refuse and report the conflict.
2. Write one `grill` per reviewer node.
3. Write `po-decision` from the PO's decision and words: approve or decline.
4. Report the READY gate. It passes only once an `adjudication` covers every material finding. Dispositions are the coordinator's work outside the workflow, so a first `harness-groom` run normally ends with the PO's approval recorded and the gate reporting unadjudicated findings.
5. After the coordinator's `adjudication` and repairs, a recheck (a `harness-groom --recheck` run or a native subagent) and a new `po-decision` for the repaired version complete READY.

## harness-task integration

`hb run harness-task --task <id>` works as follows:

- **Admission:** it accepts READY, or IMPLEMENTING with a claim by the same implementer.
- **Input:** it passes the full normative task.
- **Run branch:** each run starts from `origin/<base>`, as Archon does. Its `run` receipt records `checkout_baseline`, and a difference from the claim baseline is reported.
- **Head capture:** a bash node captures the head and tree before `review`, and its `review` and code `recheck` receipts bind the head that node saw.
- **Final gate:** it also checks that `backlog/` is untouched.
- **Merging runs:** the coordinator merges run branches into `hb/task/<id>`. The REVIEW gate reviews that branch. When a task has one run and its branch becomes the task branch, the run's review covers the batch.

## Delivery rules

The `delivery` local component is a plugin with the skill `hb-delivery`. It reaches Claude as a namespaced plugin skill, and Codex through `.agents/skills`.

- **Relation to managed-delivery:** the skill does not contradict managed-delivery. It uses the same roles, states and terms, and adds the commands and the owner decision on Archon reviewers. An agent that follows managed-delivery without calling the script writes no receipts, so the gates refuse: the harness makes that visible and does not hide it.
- **Workflow nodes:** nodes get the rules through `systemPrompt` and `.shared/policy.md`.

## Extension points

- **Grooming rules:** `backlog-rules` components.
- **Workflows:** `workflows` components. The build refuses two components writing the same workflow path.
- **Hosts:** deferred to DH-3.
- **Store:** an internal module with a fixed set of receipt types.

## Parity and repeatability

- **Repeated runs:** `list`, `show`, `groom`, `status` and `verify` produce byte-identical `--json` output across two runs.
- **Across hosts:** the outputs are identical between a direct run, a Claude Code session and a Codex session.
- **Isolation:** host sessions run with isolated home directories. Claude uses the isolated trusted config from `hb validate`. Codex uses an isolated `CODEX_HOME`, which needs its own sign-in. If that sign-in is unavailable, the Codex check is recorded as BLOCKED with that reason.

## Migration

`migrate docs/backlog.md --stage DH-1=DONE --stage DH-2=<current> --stage DH-3=IDEA …` works as follows:

- **Files created:** the task files, and one `migrated` receipt per task with its legacy stage.
- **Verbatim history:** DH-1's R1 to R5 receipts and its acceptance go, verbatim, into its Implementation Notes. DH-2's legacy record goes into its own notes the same way.
- **When:** migration runs during DH-2's implementation. DH-2 therefore migrates at its legacy stage then, IMPLEMENTING, after READY is recorded in `docs/backlog.md`. The real `review`, `verify` and `owner-decision` gates apply from that point.
- **Old file:** `docs/backlog.md` becomes a pointer.

## Acceptance criteria

1. **Gates:** every gate refuses when its prerequisite is missing and passes when it is present. Tests on a temp project cover:
   - a stale version;
   - self-grill and self-review;
   - unadjudicated findings;
   - a reject to IMPLEMENTING that keeps the READY receipts;
   - a scope change back to REFINING;
   - a re-claim after a blocked run;
   - release followed by re-admission;
   - pause and resume;
   - a missing delegation;
   - an integrated change differing from the reviewed one;
   - unrelated base-branch changes that need no recheck;
   - a clock-skewed receipt.
2. **Versioning:** a normative edit after READY returns the task to REFINING. A CRLF-only or whitespace-only edit keeps the version. A claim does not change the version.
3. **Concurrency:** receipts from two branches merge without conflicts. Duplicate ids are reported. Editing or deleting a committed receipt fails `verify`.
4. **Grooming:** each rule fires on a fixture and stays quiet on a clean one. A `backlog-rules` component adds a rule without builder edits, and the rule works in an Archon worktree and a fresh clone.
5. **harness-groom:** a real run on DH-3 pauses in the Web UI, then records `draft`, `grill` and `po-decision` on the host and reports the READY gate. A second run is declined and records the decline without resetting the Grill receipts. An edit made to the task during the run is refused.
6. **harness-task:** a real `harness-task --task` run on a small READY task records `claim`, `run`, `review` and a code `recheck`, each bound to the head that node saw. Its final gate fails when the run touches `backlog/`.
7. **Parity and repeatability:** as defined above. A missing Codex sign-in is recorded as BLOCKED, not passed.
8. **Store safety:** install, update, rollback and uninstall leave `backlog/` byte-identical.
9. **Migration:** this repository is migrated, DH-1's history is preserved verbatim, DH-1 derives as legacy DONE, DH-2 as IMPLEMENTING, and `verify` passes.
10. **Rules fidelity:** an independent reviewer finds no contradiction between `hb-delivery` and managed-delivery.
11. **Backlog.md compatibility:** with Backlog.md 1.55.3 run through `npx` in a scratch copy:
    - it lists our tasks;
    - after it edits a task, the `po`, `paths` and `HB:*` blocks survive and `verify` still reads the file;
    - files it saved become the parser fixtures.
12. **Multiple agents:**
    - Two agents race to claim one task and exactly one wins. This is tested in two worktrees of one checkout, and in two clones sharing a bare remote.
    - Two agents calling `next` get different tasks.
    - A path overlap refuses the second claim.
    - An expired lease is reported but not freed.
    - A takeover needs a `release`.
    - `who` and `history` report the actor, host, session and times recorded in the receipts.

## Excluded

- Hosted tracker adapters.
- A board UI.
- `refs/hb` pinning.
- DH-3 to DH-5 content.
- Changes to Robert's global files.

## Review record

**Grill of version 1, 2026-11-03.** Two actual subagents with fresh context:

- **A:** delivery fidelity, gate soundness and Archon integration.
- **B:** store, Backlog.md, invocation, extensibility and parity.

Every finding was accepted, except where a note follows:

| Finding | Severity | Disposition |
|---|---|---|
| A1 Reject has no return | blocker | Stage-scoped epochs |
| A2 Migrated tasks wedge | blocker | `migrated` receipt with a legacy stage |
| A3 Receipts written in a worktree | blocker | Written and committed on the host; final gates check `backlog/` |
| A4 `approval:` deprecated | should | `wait` approval node, spiked. The claim that a reject cancels the run does not hold for the `wait` form. |
| A5 Repair needs a new Grill | should | Grill of V0 plus a recheck of V |
| A6 Dispositions conflict with append-only | should | `adjudication` receipt |
| A7 Identity cannot be checked | should | Actor id compared with task fields and delegations; `channel`; tamper-evident only |
| A8 Version scope and normalization | should | Parsed values, normalization rules, test vectors, snapshots |
| A9, B2 JSONL conflicts | should | One file per receipt |
| A10 Squash or rebase | should | Tree and patch-id; `refs/hb` excluded |
| A11 Integration not gated | should | `verify` and the patch-id comparison |
| A12 harness-task bindings | should | Task branch, re-claim, head capture, full task input |
| A13 No pause or release | should | `checkpoint`, `resume`, `release` |
| A14 Provider rule | should | Owner decision: Archon nodes count |
| A15 Stricter than the skill | nit | Material questions only; `dependency-override` |
| A16, B8 Acceptance gaps | should | Criteria 1 to 7, 10 and 11 |
| B1 Field names, collision | should | Backlog.md format; `init` adopts or refuses |
| B3 `hb` unreachable | should | `.harness/bin/task.mjs` |
| B4 Rules bypass the pin | should | `backlog-rules` kind |
| B5 Over-built | nit | Internal store |
| B6 Workflow overwrite | nit | Build refuses duplicate paths |
| B7 Conflict with global instructions | should | "Does not contradict"; a carve-out line in the global files is offered as a user-side step |

**Recheck of version 2, 2026-11-03, same reviewers.** A: 7 resolved, 8 partly, 1 open. B: 5 resolved, 3 partly. New findings, all accepted:

| Finding | Severity | Disposition in version 3 |
|---|---|---|
| A1 rest, N4 An epoch drops earlier stages | blocker | Epochs invalidate only the named stage and later stages |
| A2 rest DH-2 forced to REFINING | should | `migrate --stage`; DH-2 at IMPLEMENTING |
| A3 rest Receipts not committed | should | `hb` commits a `backlog/`-only commit |
| A6 rest, N1 READY with unadjudicated findings | should | READY requires adjudication of every material finding |
| N2 PO decline recorded as `reject` | should | `po-decision` and `owner-decision` are separate types |
| N3 Approval overwrites edits | should | Version check before applying the proposal |
| A7 rest Self-declared roles; undefined node id | should | Ids compared with task fields; node id is `<run>:<node>`; a `draft` receipt is required |
| A8 rest Claim writes the baseline | should | No command writes normative fields |
| A10, A11 rest Tree equality is the wrong test | should | Patch-id of the task's own change |
| A12 rest Batch head undefined | should | Task branch `hb/task/<id>` |
| A13 rest No `resume` type | should | Added |
| A15 nit `release` forces a re-Grill | nit | `release` keeps the Grill; it needs only a new `po-decision` |
| N5 Clock skew | nit | Order by `at`; `verify` checks commit order |
| B1 rest, N1 File names hidden from Backlog.md | should | Lowercase prefix and its sanitizer; criterion 11 |
| N2 `hb:` block lost from `config.yml` | should | `backlog/hb.json` |
| B4 rest, N3 Rules have no install path | should | `.harness/rules/<component>/`, owned and tracked |
| N4 `stale` depends on the clock | should | `--now`, defaulting to the HEAD commit time |
| N5 Self-hash is weak | should | Forwarder and `verify` compare against the release |
| N6 Uninstall deletes an edited script | nit | Keeps it, and keeps `.harness/` while kept files remain |
| N7 YAML subset | nit | Fixtures from files Backlog.md saved |
| B7 rest Wording | nit | "Does not contradict" |
