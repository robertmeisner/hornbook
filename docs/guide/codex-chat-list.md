# Hornbook guide: Workflow steps and the Codex chat list

The conversations Codex shows you, in its desktop app for example, are your own. The sessions hb's workflow steps open stay out of that list, and stay saved, so a run can resume them and you can read their logs.

## What is hidden

- Every new session an ordinary Codex step of a run opens, from its first turn on Linux, macOS, WSL and Windows, with or without [the agent pool](agent-pool.md). That includes a conversation the pool [carries to another run](agent-pool-continue.md).
- Nothing of yours. A conversation you start in Codex, in the desktop app or in a terminal, is listed as before.
- Only the list changes. A step's session lies in the same Codex home as before, with the same sign-in, settings, instructions, tools, session id and log. hb archives, moves and deletes nothing.

Sessions that workflow steps opened before your project ran with this feature stay in the list, and a step can still resume them, which leaves them listed. A protected recheck (`--require-step-boundary`) keeps its own Codex home and is started as before.

## Going on with a hidden session

You do not need the list to go on with a step: `hb run --resume <run-id> --as <you>` resumes the run, and Archon opens the step's own session again by its id. See [continuing a stopped task run](runs.md#continuing-a-stopped-task-run).

## Reading what a step did

- `hb ui` shows each run with its steps, logs and artifacts ([Workflows](ui-workflows.md)).
- Codex's own log of the session is `sessions/<year>/<month>/<day>/rollout-<time>-<session id>.jsonl` in the Codex home the step used (`CODEX_HOME`, else `~/.codex`).

## How it works

Codex leaves a session out of its list when it is a fork attached to another session. hb puts a small wrapper between Archon and Codex, and the wrapper changes only the request that opens a session:

- For a new session it first opens an unused one with the same settings and names it `hb workflow step`. Then it sends Archon's request as a fork attached to that one. The unused session has no turn, asks no model and is not listed. It leaves one small file in the Codex home for each fresh step.
- A fork Archon or the pool asks for is attached to its source.
- A resume is not changed.

The wrapper also names Codex's experimental API when the connection opens, because attaching a fork belongs to it. Archon receives the answers to its own requests only.

On Windows the wrapper is started by a small program, because Archon starts Codex there without a shell. hb compiles it once for each hb and Codex path with the C# compiler that is part of Windows (.NET Framework 4) and keeps it in hb's own `run-bin` folder, apart from the folder on a step's `PATH`.

## When a session shows in the list after all

- Codex can refuse to hide a session, for example after an update that changes the request. The step then starts as it did without the wrapper, and its error output gets one line that starts with `hb:`, names the session and says that it will show in the Codex chat list.
- When the wrapper cannot be prepared, for example because a rule on a Windows computer blocks new programs, the launch prints one warning and the run starts as usual. Its Codex sessions then show in the list.
