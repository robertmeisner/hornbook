# dev-harness

`hb` builds versioned AI coding harnesses from remote and local components and installs them into any project. It adds files beside your own and never overwrites `AGENTS.md`, `CLAUDE.md`, your settings or your skills.

Three things are versioned separately:

- **Builder:** this repository, the `hb` CLI (`package.json`).
- **Harness release:** an immutable build, such as `dev-harness-0.2.0`.
- **Active harness:** the release a project has activated, in `.harness/active.json`.

Building a candidate or editing a component never changes the active harness. Only `hb activate` and `hb rollback` do.

New here? Start with the [guide](docs/guide.md). Design: [docs/decision-record.md](docs/decision-record.md). What works and what is blocked: [docs/capabilities.md](docs/capabilities.md).

## Requirements

Node 22+, Git and Git Bash on Windows. Agent CLIs are optional per surface: Claude Code, Codex. Archon and RTK are pinned downloads handled by `hb tools`.

Install `hb` once on a machine:

```bash
npm install -g C:/Users/rober/Documents/Projects/dev-harness
```

Or call it directly as `node <path>/bin/hb.mjs`.

## Add it to a project

```bash
cd your-project
hb init --local-remote
hb apply
hb tools
git add -A
git commit -m "Add dev harness"
git push
```

`--local-remote` is only for repositories with no remote; Archon worktrees need one. Skip it if you have `origin`.

`hb apply` writes `harness.json`, which you own, and detects your test commands into `checks`. A project with no checks fails its gates until you set some in `harness.json`. Commit the generated paths: Archon worktrees contain tracked files only. `.codex/config.toml` and `.codex/hooks.json` are machine-local and stay out of git.

Teammates install `hb`, clone, and run `hb sync`. It rebuilds the release that matches the clone's commit, installs the tools and adds the machine-local entries. Plugins load after they accept the Claude Code workspace trust dialog, because Claude Code skips repository plugins in folders it does not trust. Codex needs the project trusted, and `/hooks` review for the RTK hook.

On one machine, Archon registers one clone per remote. A second clone needs its own `ARCHON_HOME`.

## Extend it

Your own skills, rules and instructions keep working as they are, so anything in `.claude/`, `.agents/`, `AGENTS.md` or `CLAUDE.md` stays yours. To add something to the harness itself:

```bash
hb component add my-rules skills --local ./harness/my-skills
hb component add their-plugin plugin --git owner/repo
hb component disable read-guard
hb component remove shunt
hb component set ponytail source '{"type":"git","repo":"DietrichGebert/ponytail","constraint":"5"}'
```

Then build, validate and activate. In `harness.json` you can also set `checks`, `archon` (provider, model, effort) and project policy lines:

```json
{
  "name": "shop-api",
  "version": "0.1.0",
  "extends": "hb:default",
  "checks": { "test": "npm test", "lint": "npm run lint" },
  "policy": { "append": ["Database migrations need a rollback script."] }
}
```

## Everyday commands

To update the harness in one step (update pins, build, validate, activate only if valid):

```bash
hb upgrade
```

The same steps one by one:

```bash
hb build --bump minor
hb validate .harness/build/my-project-0.2.0
hb install .harness/build/my-project-0.2.0 --no-activate
hb activate my-project-0.2.0
git add -A
git commit -m "Activate harness 0.2.0"
git push
```

```bash
hb update
hb diff .harness/build/my-project-0.1.0 .harness/build/my-project-0.2.0
hb rollback
hb doctor
hb uninstall
```

`hb update` re-resolves remote versions and prints the lock diff. `hb uninstall` removes harness-owned content, keeps files you edited and reports them, and leaves `harness.json` and the lock.

`hb rollback` needs the earlier release in `.harness/releases`. In a fresh clone, go back through git history instead.

## Backlog

The backlog lives on its own branch, `hb/backlog`, shared through the project's remote, and is checked out at `backlog/` (excluded from your code branches). Each task is one Markdown file in the Backlog.md format, so you can also view it on a Backlog.md board. Every change is one pushed commit, so several agents can work at once without overwriting each other.

```bash
hb task init --prefix APP --as claude:me
hb task new "Rate-limit the export endpoint" --as claude:me
hb task save APP-1 --as claude:me
hb task groom
hb task status APP-1
hb task ready APP-1 --channel "chat: approved" --as human:pat
hb task next --as codex:worker-1
hb task who
hb task history --task APP-1
```

Edit a task's file in `backlog/tasks/`, then `save` it. State is derived from receipts, such as Grill findings, adjudications, PO and owner decisions, claims, runs, reviews and verification, and never from the `status` field. `status` shows every gate and what it still needs. `claim` and `next` are exclusive across clones: the first push wins, and the others are told who holds the task. A task cannot be taken while its paths overlap a claim on a task that is not yet in VERIFY, ACCEPTANCE or DONE. Claims are kept after review, but from VERIFY on they no longer hold their paths; a task that goes back to an earlier stage holds them again. `who` and `history` show who took what. Every write names its actor with `--as <host>:<name>`.

Releasing a claim on finished work keeps the work. If the task was at VERIFY, ACCEPTANCE or DONE by the receipts recorded before the release, it keeps its stage and every review, verify and acceptance; only the claim ends. Releasing unfinished work returns the task to the pool, and it needs a new PO decision before it is claimed again. No write may quietly move a task back: a write that would is refused, naming the task and both stages, unless it is an owner `reject`, a `scope-change`, a new task version, or a release of unfinished work. Those print a note on stderr instead. Add `--dry-run` to any write to see the files, receipts, refs and stage changes it would make, without writing anything; with `--json` it prints `{ dryRun, command, ledger, unchanged, files, receipts, refs, stages }`, described in [docs/guide.md](docs/guide.md). After each write, `backlog/` moves to the ledger tip and keeps your other unsaved edits. If an unsaved file also changed on the ledger, the checkout stays put and a note names the file. To update it, copy your edit of the file aside, run `git -C backlog checkout -- <file>` and `git -C backlog merge --ff-only refs/remotes/origin/hb/backlog`, then reapply the edit and save.

Agents follow the `hb-delivery` skill, which ships to Claude Code and Codex. Without `hb` installed, run `node .harness/bin/task.mjs <command>`.

## Run workflows

```bash
hb run harness-groom --task APP-1 --as claude:me
hb run --check <run-id> --as claude:me
hb run harness-task --task APP-1 --as codex:worker-1
hb run harness-adjudicate --task APP-1 [--subject task|code] --as claude:me
hb run --check <run-id> --as claude:me --digest <sha256>
hb run harness-selftest "check the gates"
hb ui
```

`hb ui` serves Archon's Web UI at <http://localhost:3090>. `hb run` prints its own verdict from Archon's event log and a host-side check of the harness files, and writes `run-record.json` into the run's artifacts. With `--task`, it also records the run's receipts on the backlog.

Before any Archon process starts, `hb run` checks what would otherwise fail late:

- **Actor:** a run with `--task` (except `harness-adjudicate`, which records nothing) refuses unless the actor, from `--as` or `HB_ACTOR`, has the form `<host>:<name>`. Name it with `--as <host>:<name>`.
- **Stale task branch:** `harness-task --task` in a worktree fetches origin's `hb/task/<ID>` and reads the release in its `.harness/ledger.json`. If that is not the project's active release, the run would fail its provenance check, so `hb run` refuses and prints a fix. When origin's integration branch (the task's `integration`, `main` by default) holds the active release, the fix is a list of commands to run in your checkout: they merge that branch into the task branch in a temporary worktree and push it, and leave your checkout's branch and files unchanged. A task branch with no commits since its claim also gets a restart route: release the claim, delete origin's task branch and claim again. When the integration branch does not hold the active release either, `hb run` says so: commit and push the activation first, or bring your checkout to the release the integration branch holds. A missing active release, task branch or ledger, or an unreadable origin, is refused the same way. `hb run` never changes branches itself.

Both backlog workflows loop with limits:

- **`harness-groom`:** repeats draft, two parallel fresh-context Grill reviewers and a synthesis until nothing material remains, three rounds at most. `hb run --check` (or the end of `hb run --task`) records each round: its draft, the round-1 Grill and the later rechecks. Only rounds whose files match what the workflow's own bash nodes printed, as Archon recorded it, are recorded: the round number, task version, proposal snapshot and Grill files. The gate also refuses to save a round twice, out of order, or from any node other than that round's own bash node. A run with a round mismatch is reported as blocked with "round mismatch" and leaves the task text unchanged. A settled run whose rounds all match replaces the task with its final proposal. The coordinator then adjudicates the findings, and the PO approves with `hb task ready`. There is no approval button in Archon, because Archon cannot record who clicked it.
- **`harness-task`:** plans, has the design reviewed, and implements until the checks pass. It then repeats review, fix and fresh re-review until a reviewer approves the current head, three rounds at most. A final gate follows.

**`harness-adjudicate`** prepares the coordinator's decision on one task's open blocker and should findings. A fresh-context node proposes `accepted`, `rejected` or `deferred` for each, with a reason and evidence references that must resolve. `--subject task` weighs the Grill and task rechecks, and `--subject code` weighs the batch reviews, branch rechecks and integrated-head rechecks. Without `--subject`, it picks `task` before IMPLEMENTING and `code` from then on. A paused task is refused, and a task with nothing open starts no run. The proposal is not a decision, and a run never records one. `hb run --check <run-id> --as <coordinator>`, like the end of `hb run --task`, prints the exact proposal bytes on stdout and their sha256 on stderr. The coordinator confirms with a separate `hb run --check <run-id> --as <coordinator> --digest <sha256>`. The host hashes the proposal on disk again and refuses a missing, malformed or different digest. On every write attempt, the task script then checks that the task is not paused, that the actor is the coordinator or a delegate named by a human coordinator, and that the version, the open findings and their receipt hashes are unchanged. An identical retry returns the existing receipt, and a retry with a different actor or digest is refused. A deferred finding keeps READY, VERIFY or the integration recheck blocked until a later adjudication accepts or rejects it, and deferring never counts as a repair or a recheck. See [Weighing findings](docs/guide.md#weighing-findings).

The builder unrolls each loop into visible rounds, so Archon's graph shows every round as its own branch. Rounds after one that settles are skipped. A step that fails before a loop skips every round of it, not only the first. Hitting a limit blocks the run. Workflow nodes may only read the backlog; `hb run` sets `HB_READONLY` for the whole run. Work lands on a branch in a worktree and is yours to merge.

## Shared prerequisites

Outside the project, the harness uses these locations:

| Path | Contents |
|---|---|
| `~/.dev-harness/tools` | SHA-256-verified Archon and RTK |
| `~/.dev-harness/cache` | Upstream snapshots |
| `~/.dev-harness/remotes` | Local bare remotes from `--local-remote` |
| `~/.archon` | Archon's database, providers and run artifacts |

Archon's Codex provider also adds a `trust_level` entry for each project to `~/.codex/config.toml`. The harness does not change any other agent settings.
