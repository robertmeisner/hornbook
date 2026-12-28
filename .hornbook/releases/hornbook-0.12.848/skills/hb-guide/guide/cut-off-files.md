# Hornbook guide: The files of a cut-off run

A run cut off by a restart, a stop or a spend limit can leave files that are saved nowhere else. Giving the run up deletes its folder, so hb first names every file you would lose. While there is one, hb does not give the run up by itself.

hb looks into the folder each time before it gives a run up or names the command that does. This holds for a run of every workflow: a build, a groom, or any other.

## What is saved, what is only listed, what is lost

| In the run's folder | A build (`hornbook-task`) | Any other run, such as a groom |
| --- | --- | --- |
| Commits the task's branch lacks | delivered to the task's branch, or named when that fails | they stay on the run's own branch |
| Uncommitted files inside the task's claimed paths | saved as an `hb checkpoint:` commit on the run's branch | listed by name |
| Other uncommitted files | listed by name | listed by name |
| Files Git ignores | listed with their size | listed with their size |
| Files that can be [made again](#files-that-can-be-made-again) | not mentioned | not mentioned |

Whatever is only listed is lost once the run is given up. hb names files and sizes. It never copies them and never shows what is in them.

A message reads like this:

```text
Ignored by Git in the run's worktree <folder>, so in no commit: renders/ (3 files, 3.1 MB), notes.log (12 B). hb does not
save these: copy out what you need before you run the command, because workflow abandon deletes them with it.
```

A folder Git ignores as a whole is one entry with the number of its files. The largest entries come first, ten are named and the rest are counted. In a very long message hb shortens the lists, never the folder's path or what the command does.

Files inside a Git submodule (a project placed inside another one) are named with their path from the top of the run's folder, such as `module/clip.mp4`. hb looks into every checked-out submodule itself, also one inside another, so a submodule's `ignore` setting hides nothing. A file left in the folder of a submodule that is not checked out is listed with the ignored files.

## A run of an older release

A run is answered by the hb version of the release it started on. Versions up to 0.12.825 do not name every file: they list uncommitted files only for a build, and never the files Git ignores. So update hb first. An hb newer than 0.12.840 looks into the folder itself and names the files, whichever release started the run:

- `hb run --wait` and `hb run --check` name them after the older hb has answered, so a file it has just saved is not listed. `--check` saves nothing, so for a build its message adds that `hb run --wait` may still save files inside the task's claimed paths;
- `hb deliver` and a new `hb run <workflow>`, while your project is still on such an older release, name them for each cut-off run before the older hb takes over. For a build the message adds that the older hb may still save files inside the task's claimed paths.

This message begins with `files at risk:`. It goes to stderr and changes neither the older hb's answer nor its exit code. When hb cannot look into the folder, it says so. hb adds nothing when it finds nothing at risk, when the run worked in the project's own folder, when the run's process is still alive or belongs to another computer, and when the older hb names every file itself.

## What to do

1. Open the folder the message names and copy out what you still need. Do not commit it there by hand.
2. Give the run up with the command from the message.

A build is often better continued than given up: see [going on with a cut-off build](pump-restart.md#when-no-pump-runs-go-on-with-the-build-yourself).

## Where hb holds a run back

hb gives a run up by itself in five places. In each one it does so only when it could read the whole folder and nothing in it would be lost:

- [`hb pump` releases a run](pump-restart.md) whose process has gone;
- `hb run --cancel`, when Archon still shows the run after the cancel;
- a [spend limit](models.md#spend-limits) stops a run and Archon still shows it;
- `hb run --retire` settles a run that never started;
- a new build clears an older paused build of the same task.

Otherwise the run stays as it is and the answer names the folder and the files.

A run with an [operator stop](runs.md#operator-stops) is never given up by hb itself. Its recovery text names the same files, with their sizes, before the command that gives the run up. It names none when nothing would be lost, when the run worked in the project's own folder, when the run's folder is gone, or when another run took the folder over.

A folder that is already gone holds nothing. When the folder, or a part of it such as a submodule, cannot be read, hb names that part and holds the run back, because it cannot know what is there.

hb counts at most 20,000 entries in one look. When there are more, every ignored file or folder gets a part of that number, so one folder of very many small files does not hide a large render. The message then says `at least` for what was counted in part and `not counted` for what was not reached. When some of the unnamed rest was not counted in full, it says how many, for example `and 20 more (10 of them not fully counted)`. The run is held back too.

## Files that can be made again

Some ignored files cost nothing to lose, so they hold no run back:

- installed packages: everything in a `node_modules` folder or a Python environment (a folder with a `pyvenv.cfg`);
- hb's own state folder at the top of the run's folder, `.hornbook/` (`.harness/` in older projects);
- what your project declares with `run.rebuildable` in `hornbook.json`.

A software project declares its build output:

```json
"run": { "rebuildable": ["dist", "packages/app/coverage"] }
```

A film project declares the previews its editing program draws again, and leaves out its renders:

```json
"run": { "rebuildable": ["preview-cache", "scenes/proxies"] }
```

- A name without a slash, such as `dist`, means a file or folder of that name anywhere.
- A path with a slash, such as `packages/app/coverage`, starts at the project's top folder.
- Both cover everything below them. Wildcards, absolute paths, `.`, `..` and backslashes are refused.

The setting is only about files Git ignores. A file that is merely not committed is always listed, also inside a declared folder. hb reads the setting from the project's own `hornbook.json`, not from the run's copy and not from a [base file](customising.md), so a run cannot declare its own files unimportant.

The setting needs an hb newer than 0.12.825. An older one refuses it by name, so remove it before you go back to such a version.

## What hb does not look at

- **A run in the project's own folder** (`--no-worktree`). Giving it up deletes no folder, so the ignored files there are not listed.
- **Links.** A link, or a junction on Windows, goes with the folder, but what it points at stays. hb neither follows nor counts it.
- **Commits made only inside a Git submodule.** hb looks for files there, not for commits that were never pushed. Check them yourself.
- **Copies elsewhere.** hb does not check whether you already keep a listed file in another place.
