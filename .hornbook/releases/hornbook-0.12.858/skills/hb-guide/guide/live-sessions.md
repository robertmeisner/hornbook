# Hornbook guide: Another live chat acting as you

`hb start --as <actor>` and `hb brief --as <actor>` tell a chat when another live agent chat on the same project already acts as the same actor, so the person can choose which chat goes on before either writes anything.

Two chats acting as one coordinator start the same work twice and record the same decisions twice. This happens when a chat restarts and a person opens a second one to resume, or when an old window is still running. hb only tells both chats: it refuses and delays nothing, and the person decides.

## What is shown

At its end, after the files to read, `hb start --as <actor>` prints one line for each other live session of the actor, then one line on how to hand over:

```text
another live agent session acts as claude:coord on this project: process 4123, folder /work/project, hb start at 2026-12-16T23:12:00.000Z
to hand over: ask the person which chat goes on; the other chat writes nothing more and stops the watches it started
```

With `--json` the lines go to stderr with the rest of what follows the start screen. hb start prints them also when it finds no agent session of its own.

`hb brief --as <actor>` (or with `HB_ACTOR`) shows the same lines in a `sessions` section placed before `you`, and `--json` carries a `sessions` key with one entry per session: `pid`, `actor`, `folder` (`null` when it cannot be read) and `at`. Both are absent when no other live session of the actor exists or no actor is given. So the chat that was there first sees the new one the next time it reads the brief.

Each session is named by:

- its process id;
- its working folder, read from the process's current directory, or `folder unknown` when that cannot be read;
- the time of its newest hb start mark on this project that names the actor. hb keeps no record of a session's last command, so this is the time it last ran hb start here.

## Where it comes from

The listing reads the orientation records hb start writes in the user store (`sessions/<pid>-<start>.json`). A record counts while its process still runs with the same start time, and when any of its marks on this project (by its git common dir, so every worktree counts) names the actor. Where hb can find and record an agent session, a write refuses until that session has run hb start, so every such chat that can write has a record.

hb brief only reads these records; reading the brief changes no file. hb start writes the same records as before: its own mark, the project's relay mark and the removal of records whose process has ended.

## What is left out

- The calling chat's own session.
- The project's relay session (an agent reaching hb through the WSL relay or ssh), which several callers share.
- A session whose process has ended, or whose process id now runs another process with another start time.
- A session that marked only another actor, or only another project.
- Every session on a machine without `/proc` (Windows, macOS), where the process table cannot be read. `hb start` marks a chat there under a hash of its id ([updating](updating.md#keeping-the-harness-up-to-date)), but such a mark does not show whether the chat still runs, so it is never listed.

A person at a terminal or a script has no agent session of its own, so its hb start or hb brief lists every live session of the actor.

## Handing over

Ask the person which chat goes on. The other chat writes nothing more and stops the watches it started (such as `hb watch` and `hb events wait`). hb does not contact, message or end the other chat or its process, and the pump, its lock and `hb ui` are unchanged.

To move the work to a new chat, ask the old one for a handover first: it gives you a prompt for the new chat. See [hand over to the next coordinator](coordinator-note.md#hand-over-to-the-next-coordinator).
