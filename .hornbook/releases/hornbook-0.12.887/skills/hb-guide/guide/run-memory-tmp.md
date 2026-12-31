# Hornbook guide: A run's temp folder in memory

Builds and checks write many temporary files. With many runs at once on one machine those writes can make the disk the bottleneck. So on Linux, hb gives every fresh workflow run a temp folder in memory, and the run's steps and checks write their temporary files there instead of on disk.

## The folder

When hb starts a fresh workflow run (`hb run`, and so `hb pump` and `hb deliver`), the process that starts the run's Archon process and waits for it does the following. That process is the detached supervisor, or hb itself for a foreground run such as a landing.

1. It makes the per-user folder `/dev/shm/hb-run-<uid>` with mode 0700 if it is missing.
2. It makes a private folder `run-<random>` inside the per-user folder, with mode 0700, and records itself as its owner in `owner.json`. As soon as a look at a detached run shows the process that works on the run, the supervisor names that process as the owner instead, so the folder belongs to the run and not to its supervisor.
3. It sets `TMPDIR`, `TMP` and `TEMP` of the Archon process to the private folder, so every agent step, check command and tool the run starts inherits it.
4. It removes the private folder when the Archon process has exited and Archon reports the run as over. While Archon lists the run as active, or gives no answer, the folder stays. At a pause the supervisor removes it once the run's own process has ended on this machine, because no continuation uses it; the run's message stays. When hb ends before its landing's run does, it names the run's process as the owner, if Archon says which one it is.

The run's worktree stays on disk. Only temporary files move.

## When a run keeps its usual temp folder

A run keeps the temp folder it would have had in any of these cases. `hb doctor --all` prints one `memory tmp:` line that names the free space of `/dev/shm` when runs get the folder, or the reason when they do not.

- `run.memoryTmp` is `false` in `hornbook.json`.
- The machine does not run Linux. On Windows and macOS you may point `TMPDIR` (`TMP` and `TEMP` on Windows) at a RAM disk or a Windows Dev Drive yourself before you start hb.
- `/dev/shm` is not a writable tmpfs, or it is mounted `noexec`, which would break tools that run programs from their temp folder.
- `/dev/shm` has less than 2 GB free.
- `/dev/shm/hb-run-<uid>` is a symlink, is not a folder, belongs to another user or has a mode other than 0700. `/dev/shm` is shared by every user, so hb never uses a folder it cannot trust.
- The run is a resume (`hb run --resume`), an adopt (`--adopt`), an answer to a paused run or a protected recheck in the step boundary. A protected recheck already has its own `/tmp` inside the sandbox.

hb commands that run checks outside a workflow run, such as `hb lane check`, the merge of a single task with `hb deliver` and acceptance packets, keep the temp folder of whoever started them. When a step inside a run starts one of them, that caller is the run, so their temporary worktrees go into the run's folder too and are removed with it.

## Cleanup

A run can outlive its supervisor, or be left without an answer about its end, and then its folder stays. At each fresh launch, hb removes the folders under `/dev/shm/hb-run-<uid>` whose recorded owner process has ended, and those that have no readable owner record and are over a day old. A folder whose owner still runs is kept, so a run that goes on without its supervisor keeps its folder until its own process has ended. Only a run whose process no look had shown yet is known by its supervisor alone, and loses the folder at the next fresh launch after that supervisor ended.

## Turning it off

Add this to `hornbook.json`:

```json
"run": { "memoryTmp": false }
```

The only other key under `run` is [`rebuildable`](cut-off-files.md#files-that-can-be-made-again). The manifest check refuses any further key and a `memoryTmp` that is not `true` or `false`, and names the setting.

## Risks

- The folder counts against the machine's memory. A run that fills `/dev/shm` gets "no space left on device" (ENOSPC). The 2 GB check is made once, at launch, and does not count other runs' folders. A large project whose checks copy a whole checkout into the temp folder, such as the gate's baseline checkout with its installed dependencies, may need more.
- A tool that renames a temp file into the worktree fails across file systems (EXDEV), because the folder and the worktree are on different file systems.

Turn the folder off with `run.memoryTmp` when one of these hits your project.
