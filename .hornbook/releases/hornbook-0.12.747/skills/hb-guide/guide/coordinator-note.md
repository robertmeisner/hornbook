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

## Hand over to the next coordinator

When a chat gets long, or another chat or model should go on, type `/hb-handover` in Claude Code or `$hb-handover` in Codex, or ask the coordinator for a handover. You get one short prompt to paste into a new chat in the project. It says how the next coordinator starts, repeats the note, lists the next plans with their task IDs and names what waits for you.

Before that the coordinator reads the live state, ends its own watches, moves what only the chat knew into the tasks and saves the note. It looks for unsaved files and unpushed commits in every working folder of the project and names them in their task, with the branch or worktree. A question that nobody has answered is put into its task, so `hb brief` shows it and no build starts without the answer; when the build can go on without it, or has already begun, the question stands only in the prompt. A draft file that the next build needs is [kept with its task](runs.md#protected-references), and a lasting rule for the project's instructions becomes a task. The coordinator also tells you whether you can close the old chat, or what keeps it open. A workflow step never uses this skill.

Builds and the monitor go on, and a run that is paused on purpose stays paused, with its reason. A pump that the old chat started without [`--detach`](pump-detach.md) would end with that chat, so the coordinator starts it again with that option. Every other pump, such as one you started in your own terminal, is left running.

The prompt passes on knowledge, not roles or approvals. Two moves need more, so name them when you ask, for example `/hb-handover codex:desk`:

- **To another agent name**, as from Claude Code to Codex. You decide in the new chat which [roles](handover-summary.md#taking-a-project-over-step-by-step) it takes. The old name keeps the tasks it is building. It or the new coordinator can release one once hb has recorded its build; an unfinished task then needs approval again.
- **To another computer.** The new chat gets only what is pushed to a remote that both computers reach. The note, the runs, their records, the files runs made for you (`hb-deliverables/`) and anything not pushed stay, so let the active runs end first and copy what you need. A paused run stays paused on the old computer, and the prompt names it.

In both cases the coordinator stops the pump that the old chat started, and the next coordinator starts its own. A pump that anyone else started goes on under the old name. hb allows one pump for each project, so the prompt names that pump and asks you whether to stop it.
