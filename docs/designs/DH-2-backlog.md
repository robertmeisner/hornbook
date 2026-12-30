# DH-2 design: backlog management and grooming

Version 4, 2026-11-03. Task: DH-2 in `docs/backlog.md`. PO and acceptance owner: Robert. Versions 1 to 3 were grilled and rechecked; the dispositions are at the end.

## Requirements

From Robert, 2026-11-03:

- The harness cannot work without proper backlog management and grooming.
- It works the same in Claude Code and Codex, and later in other tools.
- It is easy to extend.
- Workflows are repeatable, and an eval (DH-4) can prove it.
- Several agents work the backlog at once. They take tasks, and anyone can see who took what.

Owner decisions:

- Backlog first.
- One file per task.
- This repository's `docs/backlog.md` moves into the new store.
- The harness ships its own delivery rules.
- Archon workflow nodes on the project's configured provider count as independent reviewers.

## Principles

- **Own branch.** The backlog lives on its own branch, `hb/backlog`, shared through the project's git remote. Code branches never contain it.
- **Atomic writes.** Every backlog write is one atomic, pushed commit: a task edit, a receipt, a claim or a heartbeat. The task script makes the commit with compare-and-swap. A rejected push means someone else wrote first, so the script re-evaluates and retries. The same rule covers every writer, so there is no local-versus-pushed split.
- **Remote required.** The project needs a remote. `hb init --local-remote` already provides one, and Archon needs one anyway.
- **Push permission.** Pushing to `hb/backlog` is a project permission. It is separate from the base branch, so branch protection on the base branch and CI on it are unaffected. Without that permission, backlog writes are refused with that reason.
- **Pinned gate code.** The gate logic ships inside the pinned release as `.harness/bin/task.mjs`.
- **Format.** The task file format is compatible with Backlog.md (MIT). We do not adopt its tool, because its setup writes agent instruction files and user-scope MCP config, its releases have no checksum file, and it has no gates.
- **State and gates.** Gates are pure functions of one ledger commit plus the git objects whose shas the receipts record. The checks are on reachability and patch-ids between those shas. Fetched code refs are inputs, and the output names them next to the ledger commit. State is derived. The checks are tamper-evident, not tamper-proof, as in DH-1.

## Ledger

**Branch and checkout.**

- **Branch:** `hb/backlog`. Its tip on the remote is authoritative.
- **Checkout:** `task.mjs init` creates the branch, or adopts an existing one. It also adds a git worktree of the branch at `<project>/backlog/` and excludes `backlog/` in the shared `info/exclude`. People and Backlog.md work in that folder like any other.
- **Fresh clones:** `hb sync` and `hb apply` run `task.mjs init --adopt`, which is idempotent. A fresh clone therefore gets the checkout and the exclude line. Without the exclude line, the folder would be staged as an embedded repository.
- **Saving:** `save` hashes the working file with `git hash-object -w --path=<rel>`, so `autocrlf` filters apply and Windows checkouts do not commit CRLF blobs.

**Reads.**

- A read first fetches `origin/hb/backlog`, the other `hb/*` branches and the integration branches the backlog names, each into its ordinary tracking ref and without tags (DH-3116), unless this repository fetched it less than `HB_FETCH_WINDOW` seconds ago (30 when unset; `0` fetches every time). It then evaluates that commit, never the working files. Writes always fetch.
- Output names the ledger commit.
- `--no-fetch` uses the last fetched commit.
- Two caches under `<git common dir>/hb/cache/<task script hash>/` save git processes: ledger snapshots and answers about fixed commits (ancestry, commit counts and patch ids). The delivered-diff answers (`d`) are filled by the reads that show or need a task's fast-lane facts: `status`, `show`, `fast-lane-diff`, and `next` and `brief` for the next action of a task at VERIFY; `list` and the stage gates never ask for them (DH-3124). When a call computes patch ids in groups, one id is computed for all ranges with the same paths, modes and contents on both sides, and remembered under each range. A read-only `loadLocal` load reads the stored answers and keeps its new ones in memory, writing no cache file (DH-1340). A new script version without its own `answers.json` takes the answers about fixed commits from the most recently used other version's folder; it also takes that folder's owner and version answers (`o` and `v`, who owned a task and which version it had at an old ledger commit) when the folder's `answers-code` file equals its own mark, the sha256 of `lib/format.mjs`, `lib/ledger.mjs` and `lib/state.mjs`, the code that decides them. A version writes that file when it creates its folder (a read-only load writes none), and a folder with no such file or another mark lends no `o` or `v` answer (DH-2333). A second mark, the sha256 of `lib/fast-lane.mjs` and `lib/ledger.mjs` (the git calls, diff arguments and digest that decide them), goes into a `read-code` file written the same way, and the version also takes the folder's delivered-diff answers (`d`) when its `read-code` equals its own (DH-2348); a folder with no `read-code` or another one lends none. A third, the result cache (DH-1272), saves building the task model: `result-<key>.json` holds the printed output of a successful `list`, `show` or `status` read, text or `--json`, keyed by the script hash, ledger commit, checkout, route, command and options, a hash of every listed ref, and the active release's `release.json` and `checks-declaration.json`. A `status` result stores its lease's expiry and misses after it; a hit of `status --json` shows the current `now`. `--now`, `--ref`, `--out`, a status a write prints and read-only `loadLocal` readers bypass it; a refused read stores nothing, and the newest 20 entries stay. Each may be deleted at any time, and a damaged entry is a miss.
- A ledger snapshot (DH-2307) is a file list per ledger commit, `files-<commit>.bin` in the version folder: each file's path and git blob id and the receipt order, with the text of `hb.json` alone. The texts themselves are kept once, by blob id, in one blob store that every task script version shares, `<git common dir>/hb/blobs/` (`hb/workflow/<route>/blobs/` for a route), so a new release or ledger commit adds only the texts it lacks. The store is a set of pieces, each checked by a CRC-32 and written whole; it is compacted to the texts the kept file lists name when it holds more than 64 pieces or twice its size after the last compaction. A missing, deleted or damaged piece is a miss whose texts are read from git again, and a read-only load writes neither lists nor pieces. A version folder starts with the valid file lists of the most recently used other folder whose `read-code` equals its own (DH-2348), so the first read of a listed commit, or of a descendant through its ancestor, in a new release asks git for no file list or receipt order; a list of another format, or a folder with no `read-code` or another one, lends none.
- The parsed store (DH-1513) saves rechecking unchanged ledger files when the model is built: keyed by git blob id, it holds each task file's version and each receipt's sha256, validation problems, task and type, never the receipt's parsed form, which would make it as large as the receipts and no faster to load (DH-2332 record). Only a task file that parses with a unique id and a receipt of a type this hb knows that names its task get an entry; anything else is recomputed on every build. The build looks a receipt up by blob id before parsing it: a receipt the store knows is grouped by its stored task and parsed only when that task's list is first read, so `status` parses its own task's receipts and a read of every list parses them all, with the same model either way (DH-2332). The store is add-only, because an entry is a pure function of its blob: it is every readable `parsed-<id>.base.json` and `parsed-<id>.added.json` in the same folder, unioned. A read that builds a model from a cached snapshot and computed something writes those entries to a new added file under a name no other file has; it never replaces, truncates or rewrites a store file, since on a busy disk a rename over a file waits for its data to reach the disk (DH-2307 record). A warm read writes nothing. When the read already found 16 added files, it merges instead: it writes a new base holding only the blobs of its snapshot, so old blobs drop out, then removes the files it read. A file another process removed meanwhile, or two bases from concurrent merges, is no error: the next read unions them and the next merge collapses them. Read-only `loadLocal` loads use no store. A damaged, deleted or wrong-shaped file or entry is a miss.
- Unsaved edits in the `backlog/` checkout are reported as "unsaved".

**Writes.**

1. Build the new commit with plumbing on top of the fetched tip: a temporary index (`GIT_INDEX_FILE`), `read-tree`, `update-index`, `write-tree` and `commit-tree -p <tip>`.
2. Push `<sha>:refs/heads/hb/backlog`. The push is a fast-forward or nothing.
3. On rejection, fetch, re-evaluate the gate and retry, at most three times. After that, report "contention".
4. After success, fast-forward the `backlog/` checkout if it is clean. Otherwise report that it is behind.

The working tree is never touched by the commit itself. `save <id> --as <actor>` commits the task file the person edited in `backlog/`, using the same procedure. If the edit changes the version, the same commit also records a `draft` receipt for the new version, with that actor.

**Multi-receipt writes.** A command that writes several receipts writes them in one commit, so a run can never be left half-recorded. `hb run --check` is one example. Commands of this kind are idempotent per run and node: receipts that already exist for the same run and node are not written twice.

**Layout.** The ledger branch's root is the store root. It holds `tasks/`, `receipts/`, `versions/`, `config.yml` and `hb.json` directly, so its checkout at `<project>/backlog/` is the `backlog/` folder Backlog.md expects.

**Spike, 2026-11-03, Windows 11, git 2.56.0.** Run from scratchpad scripts `ledger-spike.mjs` and `ledger-race.mjs`:

- **Nested worktree:** a worktree of the ledger branch inside the project, excluded through `.git/info/exclude`, works and leaves the main checkout clean.
- **Plumbing:** commits made with plumbing never touch the working tree.
- **Race:** four separate processes in four clones, three rounds, claimed one task at once. In each round exactly one won. The other three had their first push rejected, re-read the tip, and were refused with the name of the receipt holding the claim.

**Order.** The ledger is linear, because only fast-forward pushes are possible, so receipt order is ledger commit order. `at` is informational, and skew beyond 10 minutes from the commit's position is reported. `verify` checks four things:

- every ledger commit is a fast-forward of the one before it;
- no committed receipt is modified or deleted;
- every commit was made by the script's procedure, including a trailer recording the script hash;
- the script hash matches a release in the tracked `active.json` history, read from `origin/<base>`. A hash from a newer release than the reader's own is reported as "newer release", not as a failure.

**Archon runs.**

- **Reads:** runs fetch `hb/backlog` explicitly, then read it with `task.mjs show --ref origin/hb/backlog`.
- **Writes:** runs never write it.
- **Run baseline:** the first node of every harness workflow writes `git rev-parse HEAD` to `$ARTIFACTS_DIR/baseline`. Archon 0.13.2 has no checkout-baseline variable.
- **Final gate:** checks `git diff --quiet "$(cat $ARTIFACTS_DIR/baseline)" HEAD -- backlog/`, so a run cannot even add the folder to a code branch.

**Force-push detection.** `verify` can detect a force-push only against the last tip that clone saw. It stores that tip in `.git/hb/ledger-tip`.

## Task files

**Location:** `backlog/tasks/<prefix-lowercase>-<n> - <Sanitized-Title>.md`, named the way Backlog.md does. Tasks are looked up by the front matter `id`, for example `DH-2`.

**Front matter.** Backlog.md's fields:

- `id`, `title`, `status`
- `dependencies`, `ordinal`
- `created_date`, `updated_date`
- `labels`, `references`

The harness adds these fields:

- `po`, `owner`, `coordinator`
- `implementer`: one actor id, or a pool such as `pool:agents`
- `condition`, `next`
- `baseline`: the planning baseline
- `integration`, `environment`, `paths`, `permissions`

**Body.** Backlog.md's sections, using its markers:

- Description
- Acceptance Criteria
- Definition of Done
- Implementation Plan
- Implementation Notes
- Final Summary

The harness adds three marked blocks:

- `<!-- HB:SCOPE:BEGIN/END -->`
- `<!-- HB:EXCLUDED:BEGIN/END -->`
- `<!-- HB:QUESTIONS:BEGIN/END -->`, a checklist whose items are marked `material` or not.

**Configuration.**

- `backlog/config.yml` holds only these keys, all of which Backlog.md knows:
  - `task_prefix`
  - `statuses: [IDEA, REFINING, READY, IMPLEMENTING, REVIEW, VERIFY, ACCEPTANCE, DONE]`
  - `default_status: IDEA`
  - `remote_operations: false` and `check_active_branches: false`, so Backlog.md neither fetches nor scans other branches.
- Backlog.md is run from the project root.
- Harness settings go in `backlog/hb.json`: the stale threshold, the lease length, size limits and enabled rules.
- `init` refuses a store whose statuses it cannot map.
- The parser reads the YAML subset that Backlog.md writes. Its fixtures come from files Backlog.md saved.

## Task version

The version is SHA-256 over canonical JSON of the parsed normative values. Normative content:

- Description, Scope, Excluded
- Acceptance Criteria, Definition of Done, Implementation Plan
- `po`, `owner`, `coordinator`, `implementer`
- `dependencies`, `baseline`, `integration`, `environment`, `paths`, `permissions`

Normalization applies the following rules:

- Convert CRLF to LF.
- Strip the BOM.
- Remove trailing whitespace.
- Convert to NFC.
- Use a fixed section order.
- Keep list order.

Test vectors cover these rules.

No command writes normative fields as a side effect. Every version that gets a receipt is snapshotted to `backlog/versions/<hash>.json`.

## Receipts

**File:** each receipt is one file, `backlog/receipts/<id>/<stamp>-<type>-<sha8>.json`. `<stamp>` is compact UTC, for example `20261103T101500Z`, with no colons, so Windows can check it out.

**Fields:**

| Field | Content |
|---|---|
| `task`, `type`, `at`, `taskVersion` | |
| `stage` | Derived from the type |
| `actor` | `{kind, id, host, model, session}`, see Identity |
| `role` | |
| `channel` | Required for human decisions: an Archon run and event id, or a verbatim quote and where it was said |
| `revision`, `tree` | Where code exists |
| `scope`, `result`, `findings`, `evidence` | |
| `harness` | `{release, scriptHash}` |

**Types by stage:**

| Stage | Types |
|---|---|
| REFINING | `draft`, `grill`, `adjudication`, `recheck` (subject task) |
| READY | `po-decision` `{approve or decline, for: ready}` |
| IMPLEMENTING | `claim`, `heartbeat`, `run` |
| REVIEW | `review`, `adjudication`, `recheck` (subject code) |
| VERIFY | `verify` |
| ACCEPTANCE | `owner-decision` `{accept or reject, returnTo, scope, residuals}` |
| Any | `scope-change`, `checkpoint`, `resume`, `release`, `delegation`, `dependency-override`, `migrated` |

`record` refuses the types that have their own command: `claim`, `heartbeat`, `release` and the decisions.

## Derived state and gates

The front matter `status` is a copy that `hb` writes, and a mismatch is drift. The task is in the furthest stage whose gate passes on valid receipts, provided every earlier gate also passes.

**Invalidation.** These receipts invalidate later work, in ledger order:

| Receipt | Invalidates |
|---|---|
| `owner-decision` reject | The `returnTo` stage and later |
| `scope-change` | READY and later. Refining receipts stay valid, and the new version needs a `draft` and a `recheck` like any repair. The PO may set `regrill: true` to also invalidate the Grill. |
| `release` | IMPLEMENTING and later. Readmission needs a new `po-decision`; the Grill stays valid. |

A normative edit after READY with no `scope-change` receipt fails the READY gate on the new version anyway. `groom` reports it as `ready-invalidated`.

**Gates:**

| Into | Gate |
|---|---|
| READY | <ul><li>All normative sections are non-empty, and no question marked material is open.</li><li>A `draft` exists for V0 and for each later version.</li><li>A `grill` exists for V0, and a task `recheck` exists for V if V is not V0.</li><li>Reviewer actors differ by `id` and `session` from the draft actors of the versions they cover.</li><li>Every material finding in those receipts is dispositioned in an `adjudication`.</li><li>A `po-decision` approve exists for V, dated after the last `adjudication`, from the `po` actor or a delegate.</li></ul> |
| IMPLEMENTING | <ul><li>Each dependency is DONE or has a `dependency-override`.</li><li>Exactly one active `claim` exists for V, by an actor matching `implementer`.</li><li>The claim names the task branch `hb/task/<id>`, created and pushed by the claim from `origin/<base>`, and the claim baseline.</li><li>The batch baseline is the first claim baseline in the epoch. A takeover continues on the same task branch.</li></ul> |
| REVIEW | Code commits exist on the task branch after the batch baseline. |
| VERIFY | <ul><li>A `review` covers the batch baseline up to the reviewed task-branch head, from an actor that differs by `id` from every implementer actor.</li><li>Every material finding is adjudicated.</li><li>After a repair, a code `recheck` covers the new head.</li></ul> |
| ACCEPTANCE | <ul><li>A `verify` names the integrated revision (reachable from `integration`), the compared commit range and the checks that were run.</li><li>The patch from the merge base of the pinned target and reviewed head to the reviewed head (the review's three-dot range) equals the integrated range, or a code `recheck` covers the difference. A target merge alone is not a difference; a genuine refusal names the candidate commit and `hb task record <id> recheck --file <recheck.json> --as <reviewer>`. After `receipt-refused`, a later launch can merge the moved head over the candidate on the target and record its verify receipt.</li></ul> |
| DONE | An `owner-decision` accept that binds the `verify`, from the `owner` actor or a delegate. |

**Pause.** A `checkpoint` with PAUSED refuses claims and advances until a `resume` with a human channel.

**Identity checks.** `hb` compares `actor.id` with the task's role fields and with `delegation` receipts.

**Two claims.** Two active claims cannot both land, because each claim evaluates the gate on the tip it extends. If tampering produces two anyway, the first in ledger order wins and the other is reported as superseded.

**Migrated tasks.** A `migrated` receipt carries the legacy stage ("legacy, unverified") and the verbatim history. For a task in IMPLEMENTING or later, it also carries the legacy implementer, task branch and batch baseline, and acts as its claim.

## Identity

Every writing command takes `--as <name>`, or reads `HB_ACTOR`. A write without one is refused. Fields per host:

| Host | `id` | `host` | `session` | `model` |
|---|---|---|---|---|
| Claude Code session | `claude:<name>` | `claude` | `--session`, or `HB_SESSION`, or `unknown` | `--model`, or `unknown` |
| Codex session | `codex:<name>` | `codex` | the same | the same |
| Archon node | `archon:<run>:<node>` | the provider, e.g. `codex` | `<run>:<node>` | the model Archon records |
| Human | `human:<name>` | `human` | the channel | none |

- **Unknown values:** a value the host does not give is the literal `unknown`, so output has the same shape on every host.
- **One session per id:** a claim is refused when the same actor id already holds a live claim from a different session.
- **Sub-agents:** they inherit `HB_ACTOR`. Their reviews then fail the independence check, which fails safe. The skill tells agents to pass `--as` when they start sub-agents.
- **Strength:** every identity field is self-declared and tamper-evident only.

## Multiple agents

**Claiming.**

- **`claim <id>`:** evaluates the gate on the fetched tip: READY or re-claimable, no other active claim, and no `paths` overlap with another active claim. It then pushes the claim and the new task branch in one `git push --atomic`, with `--force-with-lease=refs/heads/hb/task/<id>:` so the push fails if that branch already exists. A re-claim or takeover pushes only the ledger. If `hb/task/<id>` exists while the task has no active claim, for example after a failed attempt, the claim is refused with that reason, and the coordinator resolves it.
- **`next`:** picks the first eligible task by `ordinal`, then claims it. If its push is rejected, it chooses again on the new tip rather than retrying the same task.

**Leases.**

- **Length:** 24 hours by default.
- **Renewal:** the claimant's receipts renew the lease, and so do `run` receipts naming the claimant and `heartbeat`. Every one of these is a pushed write, so other machines see it.
- **Expiry:** `who` and `groom` judge expiry by the wall clock. An expired lease is reported, but the task is not freed.
- **Takeover:** needs a `release` from the claimant, the `coordinator` or the `po`, with a reason.

**Seeing who took what.**

- **`who [--json]`:** for every active claim, shows the task, `actor` fields, task branch, paths, claim time, lease expiry and last activity.
- **`history [--actor] [--task] [--json]`:** shows every claim, release, run, review and decision, in ledger order.
- **Archon:** each `run` receipt names the claimant and the node actors, so the backlog and the Web UI link to each other.

## Commands

`hb task` forwards to `.harness/bin/task.mjs` after comparing the script with the installed release's content hash. The script's own check only catches accidents.

| Command | |
|---|---|
| `init` | Creates or adopts the ledger branch and the checkout |
| `new <title>`, `save <id>` | |
| `list`, `show <id> [--ref]` | |
| `groom [<id>]`, `status <id>` | |
| `who`, `history` | |
| `record <id> <type> --file` | |
| `ready <id> --channel` | |
| `claim <id>`, `next`, `heartbeat <id>` | |
| `accept <id> --channel`, `reject <id> --to <stage> --reason --channel` | |
| `pause`, `resume --channel`, `release --reason` | |
| `verify` | |
| `migrate <file> --stage <id>=<stage> …` | |

- **JSON output:** every read takes `--json`, and those outputs are deterministic for the same ledger commit and `--now`.
- **Time:** without `--now`, time-based rules use the wall clock. Tests and DH-4 pass `--now`.

## Grooming

The report is deterministic for one ledger commit and `--now`. Built-in rules:

- `missing-ready-items`, `material-questions`
- `stale`, `blocked-without-next`, `dependency-not-done-or-cycle`
- `ordinal-gap-or-duplicate`, `oversized`, `overlap`
- `ready-invalidated`, `duplicate-id`, `status-drift`
- `unadjudicated-findings`, `expired-lease`, `claim-without-activity`
- `unsaved-edits`

Rules are modules exporting `{ id, check(task, backlog, config) }`.

- **Project rules:** these are local components of kind `backlog-rules`. They install to the tracked, owned path `.harness/rules/<component>/` and load in sorted order. The build refuses duplicate rule ids.
- **Scope:** rules run only in `groom`.
- **Ownership:** `.harness/bin` and `.harness/rules` join the owned roots, the desired files, the surface files, the `gate.mjs verify` roots and `coreDigest`.
- **Uninstall:** it keeps edited owned files, and keeps `.harness/` while kept files remain. It never touches the `backlog/` checkout or the ledger branch.

## harness-groom workflow

1. **`load`** (bash): reads the task and its version from `origin/hb/backlog`.
2. **`draft`:** a context-holding author writes `$ARTIFACTS_DIR/proposal.md`.
3. **`grill-*`:** two or three parallel fresh-context, read-only reviewer nodes using EGM personas. They return structured findings.
4. **`synthesize`:** merges the findings, without dispositions.
5. **`po-decision`:** `wait: { attention, form: approval }`. The 2026-11-03 spike with Archon 0.13.2 showed:
   - the CLI exits 0 while paused;
   - `approve` and `reject` both continue the run;
   - the next node receives `{"decision","text"}`.
6. **`final-gate`** (bash, `# hb:gate`): checks that `backlog/` is untouched since the run baseline in `$ARTIFACTS_DIR/baseline`.

While the run is paused, `hb run` reports "paused" and no verdict. `hb run --check <run>` then records the outcome in one atomic, idempotent ledger commit:

1. **Proposal:** if a `draft` from this run and node already exists, skip this step, which makes `--check` idempotent. Otherwise, if the task's version on the tip still equals the version `load` saw, write the proposal and a `draft` receipt with the drafter node as actor. If the version has changed, the proposal is refused and the conflict reported. The `grill` and `po-decision` receipts are still recorded against the proposal's snapshotted version, so the review isn't lost.
2. **Grill:** write one `grill` per reviewer node.
3. **Decision:** write a `po-decision` from the PO's choice and words.
4. **Gate:** report the READY gate. It normally shows unadjudicated findings at this point.

The coordinator's `adjudication` and any repair then follow, then a recheck (a `harness-groom --recheck` run, or a native subagent), then a new `po-decision` dated after the adjudication. That completes READY.

## harness-task integration

`hb run harness-task --task <id>` works as follows:

- **Admission:** it requires an active claim by the actor that is running it.
- **Starting point:** it starts the run from the task branch with `--base hb/task/<id>`, so a re-run continues the earlier work.
- **Input:** it passes the full normative task.
- **Receipts:** it records `run` with `checkout_baseline`, and a `review` and code `recheck` bound to the heads those nodes saw. A bash node captures the head before `review`.
- **Review range:** the review node receives the batch baseline and reviews batch baseline..head. A re-run's review therefore covers the whole batch, not only that run's commits.
- **Final gate:** it includes the `backlog/` check.
- **Afterwards:** the coordinator fast-forwards or merges the run branch into `hb/task/<id>`.

## Delivery rules

The `delivery` local component is a plugin that ships the `hb-delivery` skill. Claude gets it as a namespaced plugin skill; Codex gets it through `.agents/skills`.

- **Fidelity:** it does not contradict managed-delivery. It uses the same roles, states and terms, and adds the commands and the owner decision on Archon reviewers. Work done without the script writes no receipts, so the gates refuse it, visibly.
- **Workflow nodes:** nodes get the rules through `systemPrompt` and `.shared/policy.md`.

## Extension points

- **Grooming rules:** `backlog-rules` components.
- **Workflows:** `workflows` components. The build refuses duplicate workflow paths.
- **Hosts:** DH-3.
- **Store:** an internal module with a fixed set of receipt types.

## Parity and repeatability

For one ledger commit and `--now`, the `--json` outputs of `list`, `show`, `groom`, `status`, `who`, `history` and `verify` are byte-identical in each of these cases:

- across two runs;
- between a direct run, a Claude Code session and a Codex session.

Host sessions run in isolated home directories:

- **Claude:** uses the isolated trusted config from `hb validate`.
- **Codex:** uses an isolated `CODEX_HOME`, which needs its own sign-in. If that sign-in is unavailable, the check is recorded as BLOCKED.

## Migration

`migrate docs/backlog.md --stage DH-1=DONE --stage DH-2=IMPLEMENTING --stage DH-3=IDEA --stage DH-4=IDEA --stage DH-5=IDEA` writes the ledger:

- **Tasks:** creates the task files.
- **Receipts:** writes one `migrated` receipt per task. DH-2's receipt carries its legacy implementer, task branch and batch baseline.
- **History:** copies DH-1's R1 to R5 receipts and acceptance verbatim, and DH-2's legacy record.

On the base branch, `docs/backlog.md` becomes a pointer.

## Acceptance criteria

1. **Gates.** Every gate refuses when its prerequisite is missing and passes when it is present. Tests cover:
   - a stale version
   - self-grill and self-review
   - unadjudicated findings, and a PO decision made before adjudication
   - a reject to IMPLEMENTING that keeps READY
   - a scope change with and without `regrill`
   - a normative edit without a scope change
   - a re-run on the task branch
   - release followed by readmission
   - pause and resume
   - a missing delegation
   - an integrated change that differs from the review
   - unrelated base-branch changes
   - a superseded duplicate claim
2. **Versioning.** A CRLF-only or whitespace-only edit keeps the version. A claim does not change the version.
3. **Ledger.**
   - Concurrent writes from two clones both land, or one retries.
   - A non-fast-forward or force-pushed ledger fails `verify`, unless a redaction receipt on the current head records it (DH-2192).
   - A modified or deleted receipt fails `verify`.
   - Duplicate ids are reported.
   - Skew is reported.
4. **Grooming.** Each rule fires on a fixture and stays quiet on a clean one. A `backlog-rules` component works in an Archon worktree and a fresh clone without builder edits.
5. **harness-groom.** A real run on DH-3 pauses in the Web UI, then records `draft`, `grill` and `po-decision` and reports the gate. A declined run keeps the Grill receipts. A concurrent task edit is refused.
6. **harness-task.** A real `--task` run on a small claimed task records `run`, `review` and a code `recheck`, each bound to the head that node saw. A re-run continues on the task branch. A run that touches `backlog/` fails.
7. **Parity and repeatability,** as defined above. A missing Codex sign-in is recorded as BLOCKED, not passed.
8. **Store safety.** Install, update, rollback and uninstall leave the `backlog/` checkout and the ledger branch unchanged.
9. **Migration.**
   - This repository is migrated.
   - DH-1's history is verbatim.
   - DH-1 derives as legacy DONE and DH-2 as legacy IMPLEMENTING with its claim.
   - `verify` passes.
10. **Rules fidelity.** An independent reviewer finds no contradiction between `hb-delivery` and managed-delivery.
11. **Backlog.md compatibility.** Set up a scratch project that holds a copy of the checkout as `backlog/`. Run `npx -p backlog.md@1.55.3 backlog` from that project's root:
    - Backlog.md lists our tasks.
    - After it edits a task, `save` commits the edit, the harness fields and `HB:*` blocks survive, and `verify` reads the file.
    - Files it saved become the parser fixtures.
12. **Multiple agents.**
    - Two agents racing for one task, from two worktrees and from two clones: exactly one wins, and the other is told who holds it.
    - Two agents calling `next` get different tasks.
    - A path overlap refuses the claim.
    - A heartbeat from one machine is visible on another.
    - An expired lease is reported but not freed.
    - A takeover needs a `release` and continues on the task branch.
    - `who` and `history` show the recorded actor fields.

## Excluded

- Hosted tracker adapters.
- A board UI.
- Offline writes.
- DH-3 to DH-5 content.
- Changes to Robert's global files.

## Review record

### Grill of version 1, 2026-11-03

Two actual subagents with fresh context:

- **A:** delivery fidelity, gate soundness and Archon integration.
- **B:** store, Backlog.md, invocation, extensibility and parity.

| Finding | Severity | Disposition |
|---|---|---|
| A1 Reject has no return | blocker | Stage-scoped invalidation |
| A2 Migrated tasks wedge | blocker | `migrated` receipt with a legacy stage |
| A3 Receipts in a worktree | blocker | Ledger branch written only by the script; runs never write it |
| A4 `approval:` deprecated | should | `wait` node, spiked. A reject does not cancel the run in that form. |
| A5 Repair needs a new Grill | should | Grill of V0 plus recheck of V |
| A6 Dispositions versus append-only | should | `adjudication` receipt |
| A7 Identity | should | Identity table; ids compared with role fields; tamper-evident |
| A8 Version spec | should | Parsed values, normalization, test vectors, snapshots |
| A9, B2 JSONL conflicts | should | One file per receipt on a linear ledger |
| A10, A11 Squash, rebase, integration | should | Patch-id comparison, `verify` with range |
| A12 harness-task bindings | should | Task branch, `--base hb/task/<id>`, head capture |
| A13 Pause and release | should | `checkpoint`, `resume`, `release` |
| A14 Provider rule | should | Owner decision: Archon nodes count |
| A15 Stricter than the skill | nit | Material questions only; `dependency-override` |
| A16, B8 Acceptance gaps | should | Criteria 1 to 12 |
| B1 Backlog.md format | should | Compatible format; `init` adopts or refuses |
| B3 `hb` unreachable | should | `.harness/bin/task.mjs` |
| B4 Rules bypass the pin | should | `backlog-rules` kind |
| B5 Over-built | nit | Internal store |
| B6 Workflow overwrite | nit | Build refuses duplicates |
| B7 Global instruction conflict | should | "Does not contradict"; the carve-out stays a user-side step |

### Recheck of version 2

All findings below are accepted.

| Finding | Severity | Disposition |
|---|---|---|
| Epochs drop earlier stages | blocker | Stage-scoped invalidation |
| DH-2 migrates to REFINING | should | `--stage`; legacy claim fields |
| Receipts not committed | should | Every write is an atomic ledger commit |
| READY with unadjudicated findings | should | Adjudication required; decision dated after it |
| PO decline recorded as `reject` | should | `po-decision` and `owner-decision` |
| Approval overwrites edits | should | Version check |
| Self-declared roles | should | Ids compared with task fields |
| Claim writes the baseline | should | No normative side effects |
| Tree equality | should | Patch-id |
| Batch head | should | Task branch |
| No `resume` | should | Added |
| `release` forces a re-Grill | nit | It needs only a new decision |
| Clock skew | nit | Ledger order |
| File names hidden from Backlog.md | should | Lowercase prefix and sanitizer |
| `hb:` block lost from config | should | `hb.json` |
| Rules install path | should | `.harness/rules/` |
| Clock-dependent `stale` | should | `--now` |
| Weak self-hash | should | Forwarder and release check |
| Uninstall deletes an edited script | nit | Keeps it |
| YAML subset | nit | Fixtures from Backlog.md |
| Wording | nit | Fixed |

### Recheck of version 3

Multiple agents was added in version 3. All findings below are accepted.

| Finding | Severity | Disposition in version 4 |
|---|---|---|
| A-N6 Local lock excludes nothing | blocker | Lock mode dropped; remote required; ledger branch with compare-and-swap |
| B-M1, A-N9 Pushed claims versus local receipts | should | One write rule for every write |
| B-M2 Receipt commits on task branches | should | The ledger is separate from code branches |
| B-M3 Lock mode corrupts checkouts | should | Lock mode dropped |
| A-N7 Two claims survive a merge | should | The ledger is linear; first wins; `record` refuses `claim` |
| A-N8 Untouched-backlog gate breaks | should | `$CHECKOUT_BASELINE..HEAD` |
| A-N10 Leases visible only after push | should | Heartbeats are pushed writes |
| A12 rest Re-run base, batch baseline | should | `--base hb/task/<id>`; first claim baseline |
| A2 rest DH-2 has no claim | should | `migrated` carries the claim fields |
| A1 rest Scope-change asymmetry | should | `scope-change` invalidates READY and later; `regrill` is optional |
| N5 rest Rebase reorders receipts | should | Ledger order; skew reported |
| B-M4 Identity parity | should | Identity table with `unknown` placeholders; one Archon form; one session per id |
| B-M5 Leases never expire on a quiet repository | should | Wall clock unless `--now` |
| B-M6 Old script hashes cannot be checked | nit | Ledger commit trailer and tracked `active.json` history |
| B-M7 Heartbeat unspecified | nit | `heartbeat` type; run receipts renew |
| A6 nit Decision before adjudication | nit | Decision dated after adjudication |
| A7 nit Id forms; no coordinator | nit | One form; `coordinator` field |
| A10 nit Compared range | nit | `verify` names it |
| A-N11 `next` retries the same task | nit | Re-chooses; reports "contention" |
| A-N12 Inherited `HB_ACTOR` | nit | Documented; fails safe |
| B N1 `npx` command | nit | Named |

### Recheck of version 4

Neither reviewer found a blocker, and all of their earlier items are resolved. All new findings below were accepted, and version 4 was amended in place.

| Finding | Severity | Disposition |
|---|---|---|
| B-P1 Colons in receipt file names fail checkout on Windows | should | Compact UTC stamp |
| B-P2 A fresh clone gets no checkout | should | `hb sync` and `hb apply` run `init --adopt` |
| B-P3 Layout and Backlog.md branch scanning | should | Tree root is the store root; `remote_operations` and `check_active_branches` set to false |
| B-P4 `verify` on an older checkout | nit | Reads `active.json` from `origin/<base>`; reports "newer release" |
| B-P5, A-N18 Two-ref claim push | nit | `--atomic` with an expect-absent lease; an existing branch is refused |
| B-P6 CRLF in saved files | nit | `hash-object --path` |
| A-N13 `$CHECKOUT_BASELINE` does not exist in Archon | should | First node records the baseline in artifacts |
| A-N14 Gates read code refs | should | Gates use the shas in receipts and reachability; inputs are named |
| A-N15 Re-run review covers only its own increment | should | Review gets the batch baseline |
| A-N16 `--check` half-recorded | should | One commit, idempotent per run and node |
| A-N17 `save` without a `draft` wedges READY | should | `save` writes a `draft` |
| A-N19 Fetch in runs; force-push detection | nit | Explicit fetch; last-seen tip stored |

**Confirmation at `9b8c752`.** Both reviewers confirmed every repair and found nothing material. Three nits, all fixed: a false conflict when `--check` re-runs, receipts kept when a proposal is refused, and the working directory for criterion 11.
