# Backlog

This is the project's one authoritative task record.

## Order

Confirmed by Robert on 2026-11-03. Backlog management comes first because the requester stated that the harness cannot work without it, and the other tasks should be groomed and tracked through it.

1. DH-2 Backlog management and grooming
2. DH-3 Same harness on every host
3. DH-4 Harness eval
4. DH-5 Full Elephant-Goldfish workflow

## DH-2: Backlog management and grooming in the harness

- **State:** IMPLEMENTING on branch `hb/task/DH-2` from `main` at `6edf808`. Next action: coordinator implements batch 1.
- **Owner decision after the batch review, 2026-11-03:** the PO approves groomed tasks outside Archon, with `hb task ready` or in chat with his words recorded. Archon cannot record who clicked an approval, and the coordinator's adjudication must come before the PO's decision. `hornbook-groom` therefore ends once the task is refined and reviewed, with no approval node. Criterion 5 changes accordingly: a real groom run records the drafts, the Grill of round 1 and the rechecks of later rounds. The coordinator then adjudicates, and the PO decides.
- **Owner requirement during implementation, 2026-11-03:** workflows recur, as loops with limits. `hornbook-groom` repeats draft, Grill and synthesis until no material findings remain or the limit is hit. `hornbook-task` repeats review, fix and recheck until approval or the limit. Hitting a limit blocks the run. This changes the shape of the two workflows inside DH-2's existing scope; the batch review covers it.
- **READY, 2026-11-03.** Robert, as PO, published READY for design v4 as recorded at `6edf808`. His words in the Claude Code chat: "Publish READY".
- **Design:** `docs/designs/DH-2-backlog.md` v4, final at the commit that records this line. Its acceptance criteria 1 to 12 are this task's acceptance criteria.
- **Baseline:** `main` at `9b8c752`.
- **Integration and environment:** `main` of this repository, pushed to its local bare remote. The environment is this Windows 11 machine with Node 24, git 2.56, Archon 0.13.2, Codex CLI and Claude Code.
- **Ownership:**
  - **Coordinator and integrator:** the Claude Code session in this repository.
  - **Implementers:** the coordinator and `hornbook-task` runs on Codex.
  - **Reviewers:** actual subagents with fresh context, plus the review nodes in the workflows. No implementer reviews its own batch.
  - **Edit ownership:** `src/`, `bin/`, `components/`, `test/`, `profiles/`, `docs/` and the generated harness paths. One writer at a time.
- **Permissions and resources:**
  - Pushes to the local bare remote only.
  - Real runs on the existing Codex and Claude logins. These are the runs criteria 5 to 7 and 12 need, similar in number to DH-1.
  - No GitHub push and no global settings changes.
  - The isolated Codex home for the parity check needs its own sign-in. Without it, that check is recorded as BLOCKED.
- **Plan, one batch per step, each with tests:**
  1. **Store core.** A new `backlog` component kind shipping `.harness/bin/task.mjs`, covering:
     - the parser and writer;
     - versioning;
     - receipts;
     - the ledger plumbing;
     - gates;
     - identity;
     - claims and leases;
     - `who`, `history` and `groom` rules.

     Builder support for the `backlog` and `backlog-rules` kinds, the new owned roots, the `hb task` forwarder, and `init --adopt` from `hb sync` and `hb apply`.
  2. **Workflows.** The baseline node, `hornbook-groom`, `hornbook-task --task`, `hb run` paused and `--check`, and host-side recording.
  3. **Delivery component.** The `hb-delivery` skill on Claude and Codex, and the policy update.
  4. **Migration and evidence.** Migrating this repository; parity and repeatability sessions; the Backlog.md compatibility check; the real `hornbook-groom` and `hornbook-task` runs; the multi-agent race tests.

  An independent batch review covers the whole batch, then integration is verified on the final commit and the result goes to Robert for acceptance.
- **Evidence producers:** the coordinator runs the tests and the real runs. The reviewers produce the batch review and the rules-fidelity check (criterion 10).
- **Owner decisions, later on 2026-11-03:** Archon workflow nodes on the configured provider count as independent reviewers. Added requirement: several agents work the backlog at once, take tasks, and who took what is visible.
- **Owner decisions, 2026-11-03:** order as above; one file per task; migrate this file into the new store; the harness ships its own delivery rules. Added requirement: the harness stays easy to extend.
- **PO / acceptance owner:** Robert. **Coordinator:** Claude Code session in this repository.
- **Outcome:** every project using the harness has one authoritative backlog that agents on any supported host groom and move through managed-delivery states, with the gates checked by the harness instead of by agent memory.
- **Draft scope:**
  - A backlog component with a task store. Default store: plain files in the project. The existing project store stays authoritative where one exists; `hb` reads and writes it through a store adapter.
  - `hb task` commands: create, list, show, groom, ready, claim, record a receipt, accept, done. A transition fails visibly when its gate is missing, for example READY without a Grill receipt for the current task version, or DONE without the owner's acceptance.
  - Grooming: report tasks that are missing READY items, stale, blocked, unordered, too large or overlapping, and propose splits. Grooming may draft; only the PO publishes READY.
  - A `hornbook-groom` Archon workflow: draft refinement, fresh-context Grill reviewers, synthesis, PO decision gate.
  - `hornbook-task` takes a task id, reads its acceptance criteria and writes its run, review and verdict receipts back to the task, bound to commits.
  - Acceptance on the task page (DH-168, 2026-11-07): every write sets each touched task's ticks and Final Summary `hb-acceptance` record from its receipts, in the same commit as its status line. Ticks and the record appear only for a DONE task whose owner decision (by the owner or a delegate) binds its last verify receipt and its current version; reject, scope change, a new version and a reopened child or parent clear them. The record holds the accepting actor and delegation, the decision's channel, scope and residuals, the version, the verify receipt with each check, and the reviews before it. `hb task save` notes when it changed a tick or the record; `hb task backfill-acceptance` applies the rule to every task in one commit and reports the changed and the unbound DONE ids. Documented in [docs/guide.md](guide/tasks.md#a-task-from-idea-to-done) and the README.
  - Decision records (DH-182, 2026-11-12): `hb task decision record`, `list` and `show` write and read decisions as Markdown files in `decisions/` at the ledger root, in the form Backlog.md 1.55.3 reads, with the task they belong to; a later decision supersedes an earlier one in full (`--supersedes`) or in part (`--partly-supersedes --replaces`), and the earlier one stays on record. Documented in [docs/guide.md](guide/roles.md#decisions-in-the-backlogmd-browser) and the README.
  - The same commands and skill text on Claude Code and Codex.
- **Excluded (draft):** hosted trackers such as GitHub Issues or Linear in the first version; only the adapter boundary for them.

## DH-3: Same harness on every host

- **State:** IDEA. Depends on nothing; DH-2's commands must follow it.
- **Outcome:** the harness behaves the same in Claude Code and Codex, and a new host is added by writing one adapter, not by editing the builder.
- **Known gaps today:** `read-guard` and Ponytail's hooks run only on Claude; EGM reviewers are plugin agents on Claude and plain persona files on Codex; Codex Archon nodes run no hooks; the builder sets one provider per workflow.
- **Draft scope:** a host adapter interface (policy, skills, hooks, agents, workflow provider); a Codex `read-guard` on shell reads; Ponytail hooks on Codex; per-node provider and model in workflows (proved possible on 2026-11-03: one Archon run with a Codex node and a Claude node); a parity matrix generated from the adapters, with each gap stated.

## DH-4: Harness eval

- **State:** IDEA. Paid runs BLOCKED on a run cap from Robert.
- **Outcome:** each candidate release is measured against the active release and against no harness, and activation is blocked when it degrades.
- **Requirement from Robert, 2026-11-03:** be prepared to update external dependencies such as Archon and release new versions safely. Add behaviour probes for every Archon behaviour the harness relies on to `hb validate`, so a new Archon that passes its own validator but changes behaviour blocks the candidate. The behaviours are output quoting, `wait` approvals, loop limits and trigger rules.
- **Draft scope:** free deterministic checks on every build; a fixed task set in disposable repositories with hidden tests; arms for no harness, active, candidate and one-component-off ablations; metrics for pass rate, tokens, cost where reported, time, large whole-file reads and gate compliance; repeatability measured as the same stages, gate verdicts and outcome across repeated runs; parity measured as the same result on each host; `hb eval compare` with thresholds as a release gate. `claude plugin eval` covers single Claude plugins.

## DH-5: Full Elephant-Goldfish workflow

- **State:** IDEA.
- **Outcome:** design work follows EGM: a context-holding author drafts the spec, a panel of fresh-context reviewers attacks it in parallel, a synthesizer merges the findings, and the PO approves before implementation.
- **Gap today:** `hornbook-task` plans in a fresh context, uses one reviewer persona, has no synthesizer, keeps the plan only as a run artifact, and its design gate is automatic.

## DH-1: Modular AI harness builder, self-hosted

- **State:** DONE. Accepted by Robert on 2026-11-03: builder 0.7.1 with active harness 0.10.1, as is.
- **Outcome:** `hb` builds versioned harnesses from remote and local components, installs them additively into any project, and develops itself under an installed release.
- **PO / acceptance owner:** Robert (requester; no other PO or delegation was appointed).
- **Implementation / integration:** Claude Code coordinating session, this repository.
- **Baseline:** empty directory, `requirements.md` of 0 bytes, no git history.
- **Scope:** sections 1 to 11 of the request, plus: never overwrite `AGENTS.md`; projects can extend the harness; own tools inspired by upstream are allowed where upstream cannot run.
- **Excluded:** pushing to GitHub, global agent settings, external paid services.
- **Acceptance:** section 10 criteria, evidence in `docs/evidence.md`.
- **Design:** `docs/decision-record.md`.

### Receipts

**R1. Grill, decision record v1, 2026-11-02.** Two actual subagents with fresh context: lifecycle and additive safety; scope and enforcement. Coordinator adjudicated:

| Finding | Disposition |
|---|---|
| Marketplace names are per user; scope contradiction | Accepted. Replaced by tracked skills-directory plugins (tested). |
| Drift hash fails with `core.autocrlf` | Accepted. Hashes normalize CRLF. |
| Activation does not reach unpushed worktrees; gate self-attesting | Accepted. Release id and digest in generated workflows; host post-run verdict; claim is tamper-evident only. |
| No transaction; crash wedges retry | Accepted. Preflight, `pending.json`, adoption, `active.json` last. |
| Existing Codex config means refusal; hooks trust; ignore rules; team clones; modified files | Accepted. Entry-level ownership, non-gating Codex hooks, `check-ignore` report, `hb sync`, `--force`. |
| Codex policy and hooks not delivered in Archon | Accepted. Per-node `systemPrompt`; hooks marked unavailable there. |
| Skipped nodes do not fail a run; `evidence_policy` is presence-only | Accepted. Gate rules enforced at build. |
| Run record and capability matrix missing | Accepted. Added. |
| Nested loops; unenumerated skills; Ponytail undecided | Accepted. Allowlist, workflow-safe subset, Ponytail is the lean-rule source. |
| APM rejected on wrong grounds | Accepted. Row corrected after a real spike. Decision unchanged, with stated reasons. |
| read-guard should be deferred | Rejected. The user asked for own inspired tools. Kept small, labelled unmeasured, disableable. |

**R2. Targeted recheck, v2, same reviewer.** Findings 1 to 8 and 10 resolved, 9 partly open (how a teammate obtains `hb`). New, accepted as doctor checks: same-named plugin shadows `hb-*` silently; tracked `.claude/skills` stops read-through of personal untracked skills in worktrees; desktop worktrees load the main checkout's copy. No blockers remain.

**READY, 2026-11-02.** Outcome, ownership, baseline, criteria and route are recorded above. Implementation is in the session's working directory; there is no other integration target.

**R3. Independent batch review, commit `52782ba`, 2026-11-03.** One actual subagent with fresh context; `npm test` rerun; repros in temp copies. Disposition, all accepted unless noted:

| Finding | Severity | Route |
|---|---|---|
| `hb sync` fails on a real clone | blocker | Harness batch A |
| Rebuild not idempotent | blocker | Harness batch A |
| Lock pin not enforced on source change or tampering | should | Harness batch A |
| Installed releases not verified | should | Harness batch A |
| Gateless workflow reported as passed | should | Harness batch B |
| Stray files under owned roots undetected | should | Harness batch B |
| Reused skills unpinned | should | Harness batch B |
| Rollback can no-op | should | Harness batch B |
| Uninstall deletes an identical pre-existing file | should | Harness batch B |
| No real preflight for hooks file; interrupted activation orphans | should | Harness batch B |
| Zero configured checks pass | should | Harness batch B |
| `agents: ["codex"]` crashes doctor and gate | should | Harness batch B |
| Block-style `depends_on` evades gate rules | nit | Rejected: only our own templates reach it, and the host check catches a skipped gate |
| Shared bare remote for same basename; exclude lines; doctor `exercised` wording | nit | Harness batch B |

Batch A's run `b730ddb3` was blocked: its final findings were all migrations from older formats, which do not apply because there are no external users. The coordinator kept the core commit, dropped the migration commit and regenerated this repository's lock. Batch B's run `d00361fb` passed.

**R4. Targeted recheck, commit `1fad325`, same reviewer.** 8 of 12 resolved, no regressions. Open items go to harness batch C, except: rollback in a clone and sync after an uncommitted or later manifest are accepted limits and documented, because a clone can only rebuild the release that matches its own commit. Open nits accepted as residual: tracked Codex config block is not reported on uninstall; `release.json` gates sit outside `content`; `init --local-remote` needs a branch.

Batch C's run `8b2d769c` was blocked on one narrow new issue, which the coordinator fixed with a test.

**R5. Final rechecks, same reviewer.** At `c016c18`: stray files and reused skills resolved; two new issues, uninstall on a wrong-shape hooks file and a false tamper error on a path change. At `13d5c47`: both resolved, 48 of 48 tests passing. Accepted limit: a tampered cache at a newly selected path has no pinned hash to compare with.

**Integration.** Commit `18ac42f` on `main`, pushed to the local bare remote only. Harness 0.10.1 active, built from builder 0.7.1 at `13d5c47`. Selftest under it: `4902382d` passed, `c0d3b914` and `29153ff8` blocked as intended.

**Acceptance, 2026-11-03, DH-1.** Robert (acceptance owner) accepted builder 0.7.1 with active harness 0.10.1 as is, including the accepted limits in R4, R5 and `docs/evidence.md`. Open user-side steps, not part of DH-1: `claude auth login` for Archon's Claude provider, the Claude Code workspace trust dialog, Codex project trust and `/hooks` review.

Refresh the Backlog.md browser copy of the documents with `hb task docs refresh --as <actor>`. The read-only Documents view of `hb ui` is separate: it reads the committed Markdown of the project's `HEAD` at page start and does not use that copy.
