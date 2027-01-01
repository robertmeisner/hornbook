# Hornbook guide: A build or groom cut off by a restart

When the computer restarts during a first build or a groom, [`hb pump`](parallel.md#keeping-the-places-full) saves the dead run's work, releases the run and starts the same build or groom again by itself.

It delivers the run's commits to the task branch, keeps its uncommitted edits inside the claimed paths as a checkpoint, abandons the run in Archon, records it as `interrupted` in `.hornbook/runs.jsonl`, and in a later cycle starts one build or groom per released run within its limits, `--total`, quota pacing and route holds. When some work could not be saved, it releases nothing and prints one `NEEDS COORDINATOR:` line naming the commits or files at risk, the [files Git ignores](cut-off-files.md) included, and their folder; a groom's uncommitted files are never saved, so they hold it; a review-repair build and a run of any other workflow keep the request line as before.

A run whose record lock is still held, because the process that ended it is still recording it, is neither released nor named until the lock is free or the pump has seen it held for 30 minutes; see [when a finished run is still being recorded](pump-recording-wait.md).

A landing cut off by a restart is prepared again too: when the check of a lane the pump prepared itself died with the restart before anything was pushed, `hb pump --land` drops that lane once and prepares a new one from the tasks at VERIFY. It also drops a lane it prepared itself that can no longer land: nothing was pushed, and the yes to one of its tasks [was taken back](landing-together.md#taking-a-yes-back), or a task was sent back or has a new reviewed commit. While the check of such a lane still runs, the pump says that it drops the lane once the check has ended; a lane whose check never began is dropped at once. The other tasks are then prepared again. A lane a person prepared, or one that already pushed something, stays as it is, with the pump's line that it never touches it. So does a lane whose check passed just before the pump ended, while all its tasks stand as they were agreed: `hb lane land` lands it. A lane whose check never began stays too while its tasks stand like that.

A landing [checked before the coordinator's yes](landing-together.md#checked-before-your-yes) stays open over a restart once its check has ended. The new pump goes on with it: it lands it after the yes, and checks it again first when the integration branch moved or another hb release is active. A check that still runs goes on and counts, unless the new pump has [a reason to stop it](landing-together.md#checked-before-your-yes).

## When no pump runs: go on with the build yourself

Without a pump, or for a build the pump only reports, nothing is lost and nothing has to start over. Archon still shows the build as running although its process is gone, and `hb brief` marks it `stale: its process is gone` with two ways on. The first one goes on with it:

```
hb run --resume <run-id> --as <claimant>
```

The same run goes on in the same working copy, with its commits and its unsaved files. Finished steps are not repeated; the step that was cut off starts again from its beginning. The command answers as soon as the run has a living process again, and `hb run --wait <run-id> --as <claimant>` then follows it as usual.

**Do it before anything else changes.** A build goes on only with the release it started on, so resume it before another release is activated; afterwards the command refuses and names both releases, and you can activate the first one again. A running pump releases a first build of its own and starts it again, so resume such a build before you start the pump.

**When the command refuses.** Nothing was started, and the message gives the reason:

- the run still has a living process, or another resume of it was a moment faster: the build is going on already, so wait for it;
- on Linux, a process from before still has the run's folder as its working folder: hb names its number and ends nothing. End it, or leave that folder if it is your own terminal, and resume again. On macOS and Windows hb cannot look for such processes, so check that none is left;
- the release, the claim, the task or the working copy is no longer the one the build started with;
- Archon did not accept the resume, for example because it cannot rule out that the old process still lives. Archon 0.14.0 refuses every such resume.

**On Windows** another program soon gets the number of the process that is gone. hb still sees that the build was cut off, because it [noted when it first saw the build's process](runs.md#starting-a-run-in-the-background-and-waiting-for-it). Archon keeps no such note, so it may still refuse to resume or to release the run while that other program runs; nothing is lost, and the same command can be given again once that program has ended.

**To give the run up instead**, use `hb run --wait <run-id> --as <you>`. It saves the run's commits and its unsaved files inside the claim, and prints the command that releases the run. Every refusal of a build whose process is gone names it too.

This is for builds (`hornbook-task`) only. A groom or any other workflow in this state has the one way on it had before, `hb run --wait`.
