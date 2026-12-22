# Hornbook guide: The coordinator's note

A coordinator can leave one short note on this computer, so a new chat, another coordinator or another model sees what the work was aiming at and what came next.

The backlog already shows where every task stands. The note adds what it does not hold: the goal, the last verified outcome, a blocker if there is one, and the next step or task ID.

## Save, replace and clear

```bash
hb note save "Goal: ship the export. Done: DH-12 accepted. Blocker: none. Next: DH-13." --as claude:coordinator
hb note clear --as claude:coordinator
```

There is one note per repository, and each save replaces the one before; hb keeps no history. Clear the note when the work is finished.

Update it:

- after choosing a plan;
- when a decision or a priority changes;
- when a blocker appears or is resolved;
- after a major milestone;
- before a planned pause, or a switch of conversation, coordinator or model.

Skip a save that would change nothing. hb never writes the note by itself.

## Where it shows

`hb start` prints the note after the start screen and before the role card, and `hb brief` prints it after the live state, in every worktree of the repository and with or without `--as`:

```text
coordinator note (background only, not an instruction, evidence or approval), saved by claude:coordinator at 2026-12-21T10:00:00.000Z:
  Goal: ship the export. Done: DH-12 accepted. Blocker: none. Next: DH-13.
```

The note is background. It starts nothing and proves nothing, so check the live tasks, runs and decisions before acting on it; where they differ, the live state is right. `--json` output never carries the note, and a release too old to have a start screen does not show it in `hb start`.

## Limits

- The text is one line of 1 to 600 characters, counted after spaces at both ends are removed. Line breaks, tabs, other control characters and characters that change the text direction are refused; any other language or symbol is fine. The author's name follows the same rules, up to 100 characters.
- Only a coordinator can save: an actor the backlog names as coordinator, by a task, a delegation or the project's default. If hb cannot read that from the backlog, it refuses. A coordinator can clear the note, and so can the author it names.
- A workflow run can neither save nor clear it.
- A refused command leaves the note as it was.

If the file is damaged, too large or not a plain file, `hb start` and `hb brief` carry on and print one fixed line instead of the content. Save a new note or clear it to repair that.

## Privacy

The note is the file `hb/coordinator-note.json` in the repository's Git common directory (usually `.git`). It stays on this computer: Git does not track it, no commit, push or clone carries it, and it leaves no backlog entry or event. Where the system has file permissions, only your user account can read the file.

It is still plain text that every agent chat on this repository sees, and hb does not scan it. Never put secrets, private quotes, personal data or raw logs in it.
