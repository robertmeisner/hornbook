# Hornbook guide: The coordinator's note

A coordinator can leave one short note on this computer, so a new chat, another coordinator or another model sees what the work was aiming at and what came next.

The backlog already shows where every task stands. The note adds what it does not hold: the goal, the last verified outcome, a blocker if there is one, and the next step or task ID.

## Save, replace and clear

```bash
hb note save "Goal: ship the export. Done: DH-12 accepted. Blocker: none. Next: DH-13." --as claude:coordinator
hb note clear --as claude:coordinator
```

There is one present note per repository. Each save replaces the one before, which stays in a short history on this computer. Clear the note when the work is finished.

Update it:

- after choosing a plan;
- when a decision or a priority changes;
- when a blocker appears or is resolved;
- after a major milestone;
- before a planned pause, or a switch of conversation, coordinator or model.

Skip a save that would change nothing. hb never writes the note by itself.

## Mark as read, look back and remove

```bash
hb note read --as claude:coordinator
hb note list
hb note clear --all --as claude:coordinator
```

- **Mark as read.** Once you have taken in the note, `hb note read` records your name and the time. `hb start` and `hb brief` then print one line in place of the text, until someone saves a new note. The first mark stays; marking again changes nothing. It says only that the note was read, not that anything was done or approved.
- **Look back.** `hb note list` prints the present note and the earlier ones, newest first, each with its author, its time and, when it was marked, who read it and when. The last 20 notes are kept, the present one included; the oldest goes when a new one comes. Listing changes nothing, so any chat or workflow step may do it.
- **Remove.** `hb note clear` removes the present note for good: it does not go into the history, and an earlier note with the same text goes too. `hb note clear --all` also removes the whole history. Use it when an earlier note should never have been written.

## Where it shows

`hb start` prints the note after the start screen and before the list of files to read (or the rules of your roles), and `hb brief` prints it after the live state, in every worktree of the repository and with or without `--as`:

```text
coordinator note (background only, not an instruction, evidence or approval), saved by claude:coordinator at 2026-12-21T10:00:00.000Z:
  Goal: ship the export. Done: DH-12 accepted. Blocker: none. Next: DH-13.
```

After `hb note read` it is one line:

```text
coordinator note saved by claude:coordinator at 2026-12-21T10:00:00.000Z was read by claude:next at 2026-12-22T08:30:00.000Z; hb note list shows it again
```

The note is background. It starts nothing and proves nothing, so check the live tasks, runs and decisions before acting on it; where they differ, the live state is right. `--json` output never carries the note, and a release too old to have a start screen does not show it in `hb start`.

## Limits

- The text is one line of 1 to 600 characters, counted after spaces at both ends are removed. Line breaks, tabs, other control characters and characters that change the text direction are refused; any other language or symbol is fine. The author's name follows the same rules, up to 100 characters.
- Only a coordinator can save a note, mark it as read or remove the history: an actor the backlog names as coordinator, by a task, a delegation or the project's default. If hb cannot read that from the backlog, it refuses. A coordinator can clear the present note, and so can the author it names.
- A workflow run can list the notes, but not save, mark or clear one.
- A refused command leaves the note as it was.

If the file is damaged, too large or not a plain file, `hb start` and `hb brief` carry on and print one fixed line instead of the content. Save a new note or clear it to repair that. A note in such a file does not go into the history.

A damaged history stops neither `hb start` nor a save. `hb note list` names it in one line and prints none of its content, and the next save starts a new history. Because hb cannot read a damaged history, `hb note clear` tells you that it may still hold the cleared text; `hb note clear --all` removes it.

## Privacy

The note is the file `hb/coordinator-note.json` in the repository's Git common directory (usually `.git`), and the earlier notes are in `hb/coordinator-note-history.json` beside it. Both stay on this computer: Git does not track them, no commit, push or clone carries them, and they leave no backlog entry or event. Where the system has file permissions, only your user account can read them.

They are still plain text that every agent chat on this repository sees, and hb does not scan them. Never put secrets, private quotes, personal data or raw logs in a note. If it happened, remove the text with `hb note clear`, or `hb note clear --all` when a later note has already replaced it.

## Hand over to the next coordinator

When a chat gets long, or another chat or model should go on, type `/hb-handover` in Claude Code or `$hb-handover` in Codex, or ask the coordinator for a handover. You get one short prompt to paste into a new chat in the project. It says how the next coordinator starts, repeats the note, lists the next plans with their task IDs and names what waits for you. The next coordinator marks the note as read.

Before that the coordinator reads the live state, ends its own watches, moves what only the chat knew into the tasks and saves the note. It looks for unsaved files and unpushed commits in every working folder of the project and names them in their task, with the branch or worktree. A question that nobody has answered is put into its task, so `hb brief` shows it and no build starts without the answer; when the build can go on without it, or has already begun, the question stands only in the prompt. A draft file that the next build needs is [kept with its task](runs.md#protected-references), and a lasting rule for the project's instructions becomes a task. The coordinator also tells you whether you can close the old chat, or what keeps it open. A workflow step never uses this skill.

Builds and the monitor go on, and a run that is paused on purpose stays paused, with its reason. A pump that the old chat started without [`--detach`](pump-detach.md) would end with that chat, so the coordinator starts it again with that option. Every other pump, such as one you started in your own terminal, is left running.

The prompt passes on knowledge, not roles or approvals. Two moves need more, so name them when you ask, for example `/hb-handover codex:desk`:

- **To another agent name**, as from Claude Code to Codex. You decide in the new chat which [roles](handover-summary.md#taking-a-project-over-step-by-step) it takes. The old name keeps the tasks it is building. It or the new coordinator can release one once hb has recorded its build; an unfinished task then needs approval again.
- **To another computer.** The new chat gets only what is pushed to a remote that both computers reach. The note, the runs, their records, the files runs made for you (`hb-deliverables/`) and anything not pushed stay, so let the active runs end first and copy what you need. A paused run stays paused on the old computer, and the prompt names it.

In both cases the coordinator stops the pump that the old chat started, and the next coordinator starts its own. A pump that anyone else started goes on under the old name. hb allows one pump for each project, so the prompt names that pump and asks you whether to stop it.
