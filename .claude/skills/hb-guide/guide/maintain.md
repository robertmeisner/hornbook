# Hornbook guide: Maintenance

The read-only `hornbook-maintain` workflow, started by hand with `hb run hornbook-maintain --as <you>`, proposes fixes for what fills the disk and for overdue upkeep, keeps those whose proofs pass and writes `maintenance-report.md`; it changes nothing.

The `hornbook-maintain` workflow finds what fills the disk and which upkeep is overdue, and proposes a fix for each item. Every proposal is measured again by a guard and kept only when its proofs pass, so the report lists only fixes that are safe to apply as written. The run changes nothing: the coordinator reads the report and applies the proposals it accepts. [Workflows explained](../workflows.md#hornbook-maintain-propose-disk-and-upkeep-maintenance) shows its steps.

## Running it

Start it by hand, for example when the disk runs low or once a week:

```bash
hb run hornbook-maintain --as claude:me
hb run --check <run-id> --as claude:me
```

It needs no `--task` and no message. Neither `hb pump` nor a timer starts it. A passed run leaves `evidence.json`, `draft-proposals.json`, `proposals.json` and `maintenance-report.md` in its artifacts folder.

## What it reads

The `evidence` step writes `evidence.json` from read-only reads of the file system, git, `/proc` and the ledger, on the project's main checkout. It makes no network read, so it never fetches from origin; the weekly `hb outdated` check stays the coordinator's own. Each kind is a list, or `{ "unavailable": <reason> }` when its source could not be read:

| Kind | What it lists |
|---|---|
| `disk` | free bytes, bytes lost per hour since the last maintenance run, hours until full, and `crisis` under 20 GB or 12 hours |
| `topWriters` | the ten folders whose files grew most in the last 24 hours |
| `worktrees` | the linked worktrees, with size, branch and whether git can prune them |
| `checkTemp`, `agentTemp`, `gitTemp` | Temporary folders of `hb lane check`, of the merge of a single task and of acceptance; Claude Code session folders of this project; git temporary pack files older than an hour |
| `gitLoose` | loose git objects, for context |
| `releases` | releases that are neither active, previous nor used by a run in progress |
| `runRecords` | the Archon run artifacts and logs, and the run journal |
| `processes` | processes of this project left to init, with start time, memory and ports |
| `claims` | claims with no commit or run for 72 hours |
| `optimisation` | optimisation log entries overdue for a re-test or archive |
| `overlaps` | open tasks whose paths overlap |

A fresh model step then reads the evidence as leads, may read files in the checkout, and returns a draft proposal per item (kind, target, apply command and reason) and source-fix task proposals for the top writers.

## Proofs and tiers

The `guard` step measures every draft again and drops it, with the first failing proof as its reason, unless all the proofs of its kind pass:

- a path must belong to the project, its state folder, its Archon workspace, its worktrees or their Claude Code session folders (`attribution`); have nothing changed for 24 hours, one hour for a git temporary file (`quiet`); be held open by no process (`idle`); lose no untracked, changed or unpushed git work (`git-safe`); and lie under no `.hb-keep` file (`unprotected`);
- a process must still run with the start time the evidence recorded;
- a claim, an optimisation entry or an overlap must still be in the evidence.

A draft that is missing a field is dropped as `malformed`, and one whose target no longer exists as `gone`. The kind sets each kept proposal's tier, the cost if it were wrong:

| Tier | Kinds | Meaning |
|---|---|---|
| lossless | `gitTemp` | loses nothing |
| regenerable | `checkTemp`, `releases` | hb makes it again when needed |
| orphan | `agentTemp`, `worktrees` | a finished leftover nobody reads again |
| judgment | `runRecords`, `process`, `claim`, `optimisation`, `overlap` and any other kind | needs a person to decide |

The first three tiers are marked `batch`: they can be applied together. A judgment proposal is decided one at a time.

## Keeping a folder

Put an empty file named `.hb-keep` in a folder to keep it and everything below it out of every proposal. The guard looks for it inside the target and in every folder above it up to the project, state, workspace or worktree root, and drops a proposal it finds one for with the reason `unprotected`.

## The report

`maintenance-report.md` is written after the guard, from the kept proposals only. Its first three lines give free disk, hours until full and the bytes the kept proposals would free, with the share in the batch tiers. Then it has one section per kind in tier order, lossless first and judgment last, each row with its target, size, reason and apply command; a kind with more than five rows is folded into one line with its count and total size, and `proposals.json` lists every row with its proofs. After the kinds come the source-fix task proposals, the dropped proposals with their reasons, and any kind of evidence that could not be read.

## What it never does

The workflow applies no proposal: it deletes no file, ends no process, releases no claim, archives no optimisation entry and merges no task. It writes no task, receipt or note on the ledger, files nothing and pushes nothing; it writes only in its own artifacts folder, and its final gate checks that `backlog/` and the worktree are unchanged. Filing a source-fix task or applying a fix is the coordinator's own step.
