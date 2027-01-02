# Hornbook guide: run records

This page says how much disk the project's run records use, as `hb doctor --all` shows it.

Every workflow run leaves files behind: Archon's artifacts and log for the run, a line in the state folder's `runs.jsonl` and, for a launch, a `last-run-*.log` file. A run whose way of paying is recorded also has lines in `hb/run-spend.jsonl` in the project's Git folder, which all its checkouts read ([What counts](models.md#spend-limits)); `hb clean --records` leaves that file alone. Archon also keeps a row for each run in the database of its engine home. These records are kept as evidence, so they grow with every run, until `hb clean --records` archives the old runs of finished tasks (below). `hb doctor --all` shows how much disk they take, so the growth is seen before the disk is full. It only reads file sizes and `runs.jsonl`: it never opens `archon.db`, starts Archon or changes a record.

## The run records line

```
run records: archon runs 911 folders 600.3 MB; archon logs 920 files 85.1 MB; runs.jsonl 1.4 MB; launch logs 310 files 2.2 MB; oldest run 52 days old
```

- `archon runs`: the `artifacts/runs/<run>` folders, and the bytes of every file in them, summed over every Archon workspace folder of this project in every engine home (the legacy base and each versioned home).
- `archon logs`: the `logs/*.jsonl` files of the same workspace folders.
- `runs.jsonl`: the size of the state folder's run log.
- `launch logs`: the `last-run-*.log` files in the state folder.
- `oldest run`: the whole days since the earliest `at` time in `runs.jsonl`; `none` when no line has one.

A part that cannot be read, such as a missing `runs.jsonl` or an artifacts folder hb may not read, shows `unknown`; it never stops `hb doctor`. When the whole measurement fails the line reads `run records unavailable: <reason>`.

The line is the same from a linked worktree as from the main checkout. A workspace folder belongs to the project when its `source` link leads to the main checkout or to one of its linked worktrees; one without that link belongs to it when it holds a run that `runs.jsonl` names. When only folders without the link are found and `runs.jsonl` cannot be read, the figures are `unknown`. This wider search is only for the report: every command that removes something still needs the link.

## Folders beside the runs

```
beside artifacts/runs: ~/.archon/workspaces/_local/shop/artifacts/groom-shared 118 KB
```

One line for each folder that lies in a workspace's `artifacts` folder beside `runs`, with its size. hb shows them so that nothing large stays unseen. It does not say whether one is still needed, and no hb command removes them. When they cannot be read the line is `beside artifacts/runs: unknown`.

## The archon.db lines

```
archon.db ~/.archon 3.0 GB, shared by every project of this home
```

One line per engine home that holds an `archon.db`, with its `-wal` and `-shm` files counted in. Every project that home serves shares the database, so its size is never added to the project's own run records.

## In hb doctor --json

`hb doctor --json` carries the same figures under `records`: `runs` and `logs` and `launchLogs` as `{ "bytes", "count" }`, `runsJsonl` as `{ "bytes" }`, `oldestDays` as a number or `null`, `beside` as a list of `{ "folder", "bytes" }`, and `databases` as a list of `{ "home", "bytes" }`. A part that could not be read is the string `unknown`; a failed measurement is `{ "unavailable": "<reason>" }`. `hb apply` runs doctor without this measurement, so it pays no walk over the run folders.

## Archiving run records

```
hb clean --records --older-than 30          # lists, writes nothing
hb clean --records --older-than 30 --yes    # archives exactly the listed runs
```

The listing names each run it would archive with its task, workflow, verdict, age in days and size, then a total. A run is listed only when all of these hold:

- its last verdict in `runs.jsonl` is passed, blocked or interrupted, and at least the given number of days old;
- its task, read from the run's launch line (or an older line that names `run`, `workflow` and `task`), is DONE or CLOSED on the freshly fetched backlog;
- it has no unresolved operator stop;
- Archon's run list does not show it running, pending, queued or paused.

Every other run stays, a run with no task included. When Archon's run list or the backlog cannot be read, or the run list is cut short, the command stops before it writes anything.

With `--yes`, each listed run goes into `.hornbook/records-archive/<run-id>.tar.gz`: its Archon artifacts folder (`artifacts/runs/<run-id>`), its Archon log (`logs/<run-id>.jsonl`) and its launch log (`last-run-*.log`), each stored relative to its own folder. hb lists the archive back, appends `{ run, task, workflow, verdict, at, archive, sha256, bytes }` to `.hornbook/records-archive/index.jsonl`, and only then removes the originals. A run whose archive could not be written or read back keeps its files, and the command names it and exits 1. An existing archive is never overwritten: a run that already has `<run-id>.tar.gz` (left with some files after a removal that failed partway) is named and kept, for a person to compare with the archive. `runs.jsonl`, `archon.db` and the workflow sources stay as they are. The state folder's `.gitignore` keeps the archives out of Git, and `hb uninstall` keeps them as records.

To restore a run, unpack its archive into an empty folder with `tar -xzf <run-id>.tar.gz`; move `artifacts/` and `logs/` back into the Archon workspace folder and the `last-run-*.log` file back into `.hornbook/`. Check the archive first against the `sha256` its index line records.

`hb profile`, `hb runs report`, `hb metrics` and `hb ui` read an archived run as a missing record, as they read any run whose files are gone. The Builds table of `hb runs report` still counts such a build, from its receipt in the ledger ([Why builds stopped](runs.md#why-builds-stopped)).

## Workflow storage across drives

If a foreground or detached start reports that `staged-source` and the workspace store need the same real volume, Archon hit `EXDEV` while renaming a staged workflow into its store. Check both ends in the selected engine home, for example `<base>/hornbook-engines/0.21.2`.

- The source is `<engine home>/staged-source/<id>`.
- The destination is `<engine home>/workspaces/<owner>/<repo>/workflow-source/store/<key>`.

Check the nearest existing parent on each side. Follow every junction, symlink and mount along both paths. On Windows, inspect junction targets with PowerShell `Get-Item -Force` and compare the volumes of the resolved targets in Disk Management. On Linux, compare `findmnt -T <folder>` for each parent, including the mount points. A common drive letter or path prefix can hide a volume boundary.

**On a shared engine**, changing where either folder points can disrupt every project using the home. Leave it in place and coordinate with the engine owner.

**On a dedicated engine**, first reconcile any unconfirmed start against the launch log and run list. Wait for all work to finish and stop the engine before changing storage. Back up the home. Keep the workspace store in place and arrange for `staged-source` to use that same filesystem and mount, preserving its contents and permissions. Verify both targets again before restarting. Retry only after confirming the first attempt did not start a run.

[Moving a checkout registration](customising.md#a-checkout-that-replaces-a-registered-clone) changes the checkout address only. A tool renaming a temporary file into a worktree has a [separate EXDEV risk](run-memory-tmp.md#risks). Changing `run.memoryTmp` leaves workflow storage where it is.

## Workflow copies of finished runs

Archon keeps the workflow files each run started with in `<engine home>/workspaces/<owner>/<repo>/workflow-source/runs/<run id>`: older engines a full copy of about 2 MB, engines from 0.18.0 a small link into a `store/` folder beside it. The copies stay after the run ends. `hb clean` looks in every known engine home (the Archon base and each `<base>/hornbook-engines/<version>`) for the copies of runs a line of this project's `runs.jsonl` names, and lists each, in its own `clean: workflow-copies` progress phase, with its run id and size. A folder of a run this project never recorded belongs to another project and is never listed.

A copy is listed for removal when its run's last verdict is passed, or is blocked, interrupted, retired or repaired and the run can no longer be continued: its home's Archon run list does not name it, Archon no longer has it failed, or its worktree is gone. It is kept, with the reason, when:

- hb has not recorded a verdict for the run;
- Archon lists the run pending, queued, running or paused;
- the run is failed and its worktree exists, so `hb run --resume` may still continue it;
- the run has an unresolved operator stop;
- its home has no engine program here, or hb did not read that home's run list, so hb cannot tell whether the run can be continued.

`hb clean --yes` reads the verdicts, the operator stops and every home's run list again before the first copy goes, and reports a copy whose run changed since the listing as failed instead of removing it. A link is removed as the link: the `store/` it points into is never changed. A run list that cannot be read stops `hb clean` before it lists anything, as it does for worktrees. A run's own retirement after its check (`hb run --check`) never looks at the copies, so a check neither walks nor sizes them.

A run whose copy is gone is not proved again by a later check: before it records a verdict, `hb run --check` may read the copy to prove an older run's billing cohort or a groom's surfaces, but a copy goes only after the verdict is recorded, and a repeated check records nothing new. Run artifacts, logs, `runs.jsonl`, `archon.db`, the engine homes and programs and the shared `store/` stay.

## Message folders that runs left behind

hb hands a long run message to Archon through a file in a small folder of its own, `hb-run-message-<random>` in the temporary folder ([the message file](runs.md#long-run-messages-and-the-message-file)). The folder normally goes when the run is over. It stays when the process that watched the run ended first, or could not learn how the run ended, and when Archon accepted the start but had not begun the run as that process ended.

`hb clean` lists such a folder as `message-folder`, in its own `clean: message-folders` progress phase, with its run and size, and `hb clean --yes` removes it. It finds the folder through the message Archon recorded for each run a line of this project's `runs.jsonl` names, so runs started on an older release are covered too. The folder of a start that never became a run is therefore not listed: once that start no longer waits in Archon, you can delete it by hand. It lists the folder for removal once hb has recorded the run's result. It is kept, with the reason, when:

- hb has not recorded a verdict for the run;
- Archon lists the run pending, queued, running or paused;
- the run has an unresolved operator stop;
- it is no longer exactly what hb made: it is a link, holds anything besides `message.md`, or its `message.md` does not have the recorded digest.

Every one of these is checked again right before the removal. A failed run may lose its folder: `hb run --resume` and `hb run --answer` put the file back from the copy in the run's artifacts.

## Browser folders that stopped commands left behind

On Linux a full Chrome cannot start under a temporary folder with a long path, so hb gives it a short one, `/tmp/hb-browser-<random>` ([the browser](ui-inspect.md#the-browser)). The folder goes when the command ends, also with an error. It stays when the command was stopped with Ctrl-C or a kill.

`hb clean` lists such a folder as `browser-folder`, in its own `clean: browser-folders` progress phase, with its size, and `hb clean --yes` removes it. It lists the folders of your user on this computer, whichever project made them. A folder is kept, with the reason, while it is less than a day old or the command that made it still runs, and both are checked again right before the removal. A folder from an older release does not name its command and goes by its age alone. A link, a file and another user's folder are not listed.

## Old engine folders and programs

Each Archon engine version a machine ran keeps its own home, `<base>/hornbook-engines/<version>`, and its own program, `<hb home>/tools/archon/<version>`, and both stay after every project has moved to a newer engine. `hb clean`, `hb clean --yes` and `--json` (under `engines`) report them, in their own `clean: engines` progress phase, after the listing. A version counts as used when the active release of this project or of any project `hb projects` lists pins it; used homes and programs are not named.

For each other home the report names its size, the number of runs its Archon run list names and its program with that program's size, and says either that no project uses it or why it is still in use:

- Archon lists one of its runs as pending, queued, running or paused;
- one of its runs of this project has no recorded verdict;
- it has no engine program here, so hb cannot list its runs;
- hb did not read its run list (no run of this project is recorded there), so it cannot tell what the home holds.

A program whose version has no home and no pin is named on its own line with its size. The legacy Archon base (engine 0.14.0) is never named as a home, and its program 0.14.0 counts as in use while the base holds runs. When the active release of a listed project cannot be read, the report names that project and calls no home or program unused. A run list that cannot be read stops `hb clean` before it reports anything.

hb never removes an engine home or program, not even with `--yes`: deleting a home deletes that engine's run records (its database, artifacts and logs), so removing one is a person's decision, made once the report says no project uses it.

## When the journal blocks work

A damaged entry anywhere in `.hornbook/runs.jsonl` (legacy `.harness/runs.jsonl`) can hide a launch. The refusal gives the path, line number counting from one and byte count. A valid entry appended later leaves the damaged line in place. A complete final object needs no trailing newline.

Leave the journal and branch untouched. Give the coordinator only the location and size. Keep raw lines, parser messages and launch logs out of chat and tickets. The coordinator should wait for writers to finish, check file access and compare the original host’s launch records privately with Workflows in `hb ui`. The tail check below covers only the last line. A clean tail cannot clear an earlier refusal.

If a task launch still lacks a run ID, check for the original run before retrying. Keep work on hold while its identity or the history remains uncertain. Delivery waits for a run ID before claiming a READY task. While the journal refuses, `hb pump` claims no READY task and says once that [builds wait for the run journal recovery](pump-journal-wait.md). A journal refusal also stops quota handoff before it records custody or delivers the stopped build’s work.

### Review a gap without changing history

1. As the current project coordinator, run `hb recover run-journal --as <actor>` on the original checkout. This read-only preview lists up to ten damaged ranges, their total count, checks and a token. Keep the token private.
2. Independently match each host launch and its log to Archon history, the run record, any stop or pause and the corresponding ledger decisions. Check all sharing checkouts, hosts and containers. Stop every writer, including older tools and manual writes, through confirmation. A stable file or an empty active list proves too little.
3. If any launch, stop, writer or missing evidence remains unexplained, keep work on hold. Resolve outstanding runs and reservations through their normal recovery routes. Check access and repeat the preview after any change or refusal. Never edit the journal or acknowledgement.

   A refinement run retired with `hb run --retire` no longer blocks the preview when its retirement is complete and proves that run: its hornbook-groom launch names one task, it was never paused, and the retirement line, with its reason, actor and a valid time, is the last line naming the run. An old finished run of any workflow no longer blocks it either, paused in the journal or launched without a task, when the last line naming it is a complete retirement that kept Archon's final status (`archonStatus`: completed, failed or cancelled, which `hb run --retire` writes) and Archon still lists the run with that same status; its supervisor log may then lack the `archon exited` line, as a killed supervisor leaves it, so long as the supervisor is dead. A retirement without `archonStatus`, written by an older hb, counts only under the refinement rule above; run `hb run --retire` on that run once more to add one, which it allows only while that retirement is the last line naming the run. When `hb clean --yes` (or the retirement after `hb run --check`) abandons a run retired as failed and Archon reports it cancelled, hb appends a line that restates the retirement with `archonStatus: cancelled`, `archonStatusFrom: failed` and `abandonedBy: hb clean`, so the preview then accepts the run as cancelled. A retired run Archon no longer lists, or lists with another status, refuses with its run id. A retired task build without `archonStatus`, a later launch, continuation or verdict, a pause of a run without such a retirement, an operator stop, an active Archon run, a live supervisor or incomplete retirement evidence still blocks.

   A task build result whose run record hb marked unfinished as `receipts not recorded` or `delivery or receipts refused` counts as settled only while the ledger shows the task its host launch names as DONE or CLOSED, and a run record left unfinished for any other reason still blocks.

   An old launch log without the `archon exited` line, which releases before December 2026 did not write, passes when its supervisor is dead and a journal line settles its run with a result other than a pause or a complete retirement, and a log the journal names under the former `.harness` folder counts as the same log in `.hornbook`; a launch log that no journal line names and that names no run is left out when its supervisor is dead or, with no `supervisor-pid` line, it was last changed over an hour ago, while any other unsettled, live or recent launch log still blocks.

   In an Archon home several projects share, a finished task build that hb cannot attribute to any repository is left out of the preview when the task its message names is not in this project's ledger; one that is running or paused, names a task this ledger holds or names no task still blocks.
4. Only after those checks, substitute the same actor and exact token in `hb recover run-journal --as <actor> --expect-journal <token> --confirm-reconciled --confirm-inactive-everywhere`. Hornbook rechecks authority, inventory and the snapshot under launch exclusion. It saves a private acknowledgement in Git’s common directory. It starts nothing and leaves every byte in place.
5. Retry the original authorized operation once. Check its run ID and verdict in Workflows and follow the tail verification below. The unreadable count of `hb runs report` should still include the reviewed gaps, while the Workflows page's note about the damaged lines goes away once the review is valid. Changed bytes, new damage or an unverifiable acknowledgement require another review. An intact pause or pending launch still needs its own resolution.

## Inspect the last journal line

An interruption can leave a complete entry without its final line feed or a fragment of an entry. Hornbook keeps every old byte and adds the missing line feed with the next record. A fragment still counts as unreadable. A line that starts with zero bytes, where an interrupted write lost a row of an unknown run, counts as one unreadable line, and the complete row after the zeros on that line is read; the Workflows page names the line and its zero bytes until the coordinator reviews it as in [Review a gap without changing history](#review-a-gap-without-changing-history), while builds keep waiting on that review. This cannot recover missing bytes or separate entries already joined together. If another writer fails partway between inspection and append, the new entry can still be hidden.

1. Wait until all writers have finished, including other coordinators and background runs. If unsure, wait and check again. Leave the journal untouched. Never trim it, add a newline by hand or replay a write to test it.
2. From the project root, inspect the selected state folder's journal twice. Use `.harness/runs.jsonl` for a legacy installation. This read-only command prints only metadata and a classification.

```sh
node -e '
const fs = require("node:fs");
const file = process.argv[1];
const before = fs.statSync(file);
const bytes = fs.readFileSync(file);
const after = fs.statSync(file);
let tail = bytes.length ? "terminated" : "empty";
if (bytes.length && bytes.at(-1) !== 10) {
  try {
    JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes.subarray(bytes.lastIndexOf(10) + 1)));
    tail = "complete JSON missing line feed";
  } catch { tail = "invalid or incomplete last line"; }
}
const changed = ["ino", "size", "mtimeMs"].some(k => before[k] !== after[k]);
console.log({size: after.size, modified: after.mtimeMs, inode: after.ino, changed, tail});
' .hornbook/runs.jsonl
```

3. If either read fails, resolve the path or access problem first. If anything changes, or a writer might still be active, wait and repeat both inspections. Stable results alone cannot prove writers have stopped. Note the unreadable count from `hb runs report`. After a failed append, check Workflows and the run's own records for an existing result before considering a retry. If the outcome is uncertain, preserve the evidence and escalate to the coordinator.
4. Let the next authorized operation record its run normally. Once writers are idle, repeat the inspection. Expect a larger file ending in a line feed. Verify the new verdict in Workflows and compare the unreadable count in `hb runs report`. A complete previous verdict remains visible without a new warning. A torn JSON fragment still contributes one unreadable line. If the new verdict is missing or the count grew, stop and investigate before further writes.

## When a run's release or baseline cannot be found

`hb run --check` and `hb run --wait` read a run against the release it started on and the activation recorded at its baseline commit. When that is not possible they refuse, say what they could not find, and end with `restore the recorded release and its baseline before retrying`:

- `release <id> is missing`: the folder is absent. When possible, hb [brings the folder back](updating.md#restoring-a-missing-rollback-payload) from the integration branch and goes on. If the branch, history or files are missing, the message names the fetch that helps. A write failure gives the system error. A damaged copy is discarded and the message names its commit. If the complete history has no copy, the message ends with the usual advice to restore the release and its baseline.
- `release <id> folder <state folder>/releases/<id> has no release.json (it holds ...)`: the folder is there but lost its release record; the refusal lists up to ten of the files it still holds.
- `run baseline commit <commit> is not in this checkout`: the run started on a commit this checkout does not have.

If files of the history or the ledger settings are unavailable, check the workflow remote and follow the recovery instructions first. hb refuses to retire the run while it cannot tell which release is available. If only the history is cut off, a retirement records that limit.

For other refusals on a run Archon reports completed, failed or cancelled, one option needs no old release. `hb run --retire <run-id> --reason "<why>" --as <you>` writes one retirement line, and the brief then stops listing the run as one to record. Nothing is recorded by the refused check itself. Restore the release instead when its result still matters.
