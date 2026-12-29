# Hornbook guide: Working in a clone with cut-off history

In a clone that holds only the newest commits of a project, hb cannot confirm that older work has landed, so it names the one command that brings the missing history back.

Services that build a project and cloud sessions often make such a clone (`git clone --depth 1`); git calls it a shallow clone. The backlog in it is complete, but the commits its records point to can be missing, and git then answers "no" when it cannot see far enough. This page also holds for such a clone with all branches (`git clone --depth 1 --no-single-branch`), which has the newest commit of every branch and still not the history between them.

## What it does to the stages

A task that has landed needs its commits to be at ACCEPTANCE or DONE: hb checks that the landed commit is on the integration branch and that the landed change is the reviewed one. Where the missing history prevents that check, the task shows at VERIFY, the stage before, although its landing is recorded. Nothing is lost and nothing has to be landed again. hb says so in these places:

- `hb task status <id>` gives one reason: `this clone's history is cut off, so hb cannot confirm the recorded landing; run git fetch --unshallow origin and ask again`. With `--json` the task also carries the command as `historyFetch`, and so does its row in `hb task list --json`.
- The next step (`hb task next-step <id>`), the start screen (`hb start`) and the brief's next actions name the same command for everyone, in place of a lane or a delivery.
- hb does not add the task to a lane it proposes for another task, and the [best next moves](flow.md#best-next-moves) leave it out and do not count it as waiting.

A task that has not landed shows at IMPLEMENTING in a clone with all branches, even when it is built and reviewed, if the commit it was built from is missing and hb cannot count its commits. `hb task status <id>` then says `cannot compare <baseline>..<head>: this clone's history is cut off; run git fetch --unshallow origin and ask again`. Its next step does not name the fetch: it still says that the task is being built. After the fetch the task is back at its real stage.

A task that really waits for its landing keeps its usual next step. The counts per stage in the brief's flow section and the views of `hb ui` still show the task at VERIFY.

## What hb doctor says

`hb doctor` cannot compare the project's release with the integration branch in such a clone. Its first line says that the clone holds only part of the history, and the `next:` line names a `git fetch --unshallow` command that also fetches the other branches, the backlog among them.

## How to repair it

Run the command hb names, in the clone:

```bash
git fetch --unshallow origin
```

It names the remote that holds the project's work: `origin`, or the project's private workflow remote. Then ask again; the task is back at the stage it had. hb never runs the command itself, because the history of a large project can be a big download.

If a reason remains after the fetch, it is a real one: in a shallow clone hb cannot tell a wrong record from missing history, so it asks for the fetch first. A complete clone, and one that only leaves out file contents (`--filter`), never shows this line.
