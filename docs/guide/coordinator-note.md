# Hornbook guide: The coordinator's note

A coordinator can leave one short note on this computer, so a new chat, another coordinator or another model sees what the work was aiming at and what came next.

The backlog already shows where every task stands. The note adds what it does not hold: the goal, the last verified outcome, a blocker if there is one, and the next step or task ID.

A question for the coordinator of another project on the same computer has a form of its own: see [notes to another project](#notes-to-another-project).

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

## Notes to another project

You work with two projects on one computer, each with a coordinator of its own, perhaps one in Claude Code and one in Codex. A coordinator can leave the other one a question or a decision. Whoever coordinates there finds it at the next start and answers it, so you carry nothing from chat to chat.

In project `web`:

```bash
hb note send shop "Which export format do you read, CSV or JSON?" --as claude:coordinator
```

Name the other project by its folder, or by its name, the last part of its folder in `hb projects`. If two projects have that name, hb sends nothing and lists their folders to choose from. When hb does not find one of them in its folder any more, it says so and prints the command that removes that agreement. It also refuses a project from which hb was removed, because nobody would see the note there, and one whose folder is in no Git repository.

**The first time, the other side agrees.** `hb start` and `hb brief` in `shop` say which folder wants to send notes and print the command to agree. Every line about these notes begins with `for the coordinator:`, because only a coordinator may run the command in it. The text stays hidden until then:

```text
for the coordinator: the project in the folder "/work/web" wants to send notes here (1 waiting); to agree: hb note connect n1a2b3c4d --as codex:coordinator
```

This is needed once for each pair of projects, and sending counts as the sender's yes. To agree before a first note comes, use `hb note connect <project>`.

**Then the coordinator of `shop` reads the note and answers it:**

```bash
hb note read n1a2b3c4d --as codex:coordinator
hb note answer n1a2b3c4d "JSON, one object per line." --as codex:coordinator
```

**`web` sees what became of it.** Its next starts say that the note is not read yet, then who read it, then that it was answered. If `shop` is no longer in its folder before it answered, because it was deleted, moved or cloned anew, they say that hb does not find that project there any more and that, if it was not moved and has no other worktree, the note has to be sent again. Several open notes to such a project are one line with their number, after the notes and answers you can read. `hb note read n1a2b3c4d` there prints the answer, and with that the note is finished and leaves both start screens.

Good to know:

- **A note is a report.** It gives no right and starts no work, and nothing accepts it as a decision or an approval. The coordinator checks its source and tells you what it asks. Work it asks for becomes an idea in that project's own backlog.
- **The text shows in one place only.** `hb note read <id>` prints it, to a coordinator. A start screen, a brief and `hb note list` name the other project, the id and the state.
- **Sending twice is safe.** The same text to the same project is the same note while hb keeps it: you get its id and its state.
- **One answer for each note**, after it was read. For anything more, send a new note.
- **A project may move.** The first time a project sends or agrees, hb puts a random id into that project's own Git folder, and from then on only this id says which project it is. It moves with the folder, a new `origin` changes nothing, and a linked worktree is its project. hb then shows the project's folder in the main checkout, also when hb is set up only in the worktree. The next `hb note send`, `connect`, `read` or `answer` in the moved project tells the other side its new folder. Until then the other side reads that hb does not find the project in its folder. Name a moved project by its name or by its new folder, not by its old folder; with the new folder, or a name that `hb projects` lists for it, hb saves the new folder too. The answer to a command that saves another folder for a project says so; `hb note clear` saves none. What stands in the old folder now, or that hb cannot read it, does not stop the moved project. Only the other side is refused while hb cannot look there, because it cannot tell the project from a copy. In a bare repository with worktrees, each worktree at the same place is the same project. A project that you use from Windows and from WSL, or with two stores, keeps one id, and each store keeps its own notes.
- **What makes a project new.** These start without the earlier notes, and both sides agree again: a new clone, also one with the same `origin`; a Git folder made anew; a copied folder; another project in the folder that a moved one left; and a project in a sub folder that was renamed inside its repository. hb tells a copy from the original by the saved folder, so it can take the copy for the original as long as it does not know where the original is. This goes for both orders, a copy and then a move, and a move and then a copy: right after the move, run one of those commands in the original, or name its new folder in a note command of the other side, before you make or use the copy. Inside one repository the sub folder is the project: another project made in the same sub folder takes over the notes of the one before, unless you clear the pair first.
- **Before the other project agrees, the note waits for its folder and its `origin` as they were.** Every worktree of a bare repository shows it. If the folder or the `origin` changes first, nobody sees the note. Your start screen says so, and you send it again: the new note takes the place of the old one when it goes to the same folder, or to the same `origin` and the same place in the repository, and hb says how many it removed. A request to another project of the same repository stays. When both changed, the old one stays until you run `hb note clear` with its id.
- **Nobody is woken.** A closed chat stays closed, and an open one sees the note at its next `hb start` or `hb brief`. Notes do not reach another computer, nor from Windows into WSL.
- **The other project needs an hb that knows these notes.** With an older one it cannot agree, and your start screen goes on saying so.

**End it.** `hb note clear <project> --as <you>` removes the agreement and every note between the two projects, also when the other folder is gone. In place of the project you can give the id of one of the notes, or, for an agreement without a note, the word that starts with `p` in the command that `hb note list` prints beside it. You need one of them when a folder or a name fits two pairs, because a project moved away and another took its place, or two changed places. hb then removes nothing and prints the command for each pair, and it says which project it does not find in its folder any more. Of a project that had agreed, hb keeps the folder and the id, so that a copy of it still counts as new.

**If hb cannot save.** The command ends with an error that gives the reason, and nothing was delivered. The error names the folder that hb could not write to: hb's store, where the notes are, or the project's own Git folder, where its id is. A Codex chat often may write to neither, because the store lies outside the project and Codex protects `.git` inside it. Allow the command when Codex asks to run it outside its sandbox. For the store you can instead add the folder that the error names to `writable_roots` under `[sandbox_workspace_write]` in your Codex settings (`config.toml`). Reading a note needs the store too, because hb records who read it.

**If a file is damaged**, or a folder stands in place of `project-notes.json`, `hb start` and `hb brief` go on and print one line that names the file. hb never repairs or overwrites it, and you decide whether to move or delete it. Without `project-notes.json`, all agreements and notes of every project on this computer are gone, and both sides agree again. A damaged `project-ids.json` in a Git folder stops only the notes of the projects in that repository. The other side can still remove a pair with them with `hb note clear`, by the saved folder, the name or an id. Without the file they count as new.

## Limits

These points are about the coordinator's own note; the last one is about notes to another project.

- The text is one line of 1 to 600 characters, counted after spaces at both ends are removed. Line breaks, tabs, other control characters and characters that change the text direction are refused; any other language or symbol is fine. The author's name follows the same rules, up to 100 characters.
- Only a coordinator can save a note, mark it as read or remove the history: an actor the backlog names as coordinator, by a task, a delegation or the project's default. If hb cannot read that from the backlog, it refuses. A coordinator can clear the present note, and so can the author it names.
- A workflow run can list the notes, but not save, mark or clear one.
- A refused command leaves the note as it was.
- [Notes to another project](#notes-to-another-project) and their answers follow the same rules for the text. Only a coordinator of the project it runs in can send, agree, read, answer or remove them. Each direction holds up to 20 open notes, and hb refuses one more; a note is open until its sender has read the answer. The last 20 finished ones are kept. `hb start` and `hb brief` print at most five lines about open notes, then how many more there are. A project whose folder name holds a line break or another control character cannot take part.

If the file of the coordinator's note is damaged, too large or not a plain file, `hb start` and `hb brief` carry on and print one fixed line instead of the content. Save a new note or clear it to repair that. A note in such a file does not go into the history.

A damaged history stops neither `hb start` nor a save. `hb note list` names it in one line and prints none of its content, and the next save starts a new history. Because hb cannot read a damaged history, `hb note clear` tells you that it may still hold the cleared text; `hb note clear --all` removes it.

## Privacy

The coordinator's note is the file `hb/coordinator-note.json` in the repository's Git common directory (usually `.git`), and the earlier notes are in `hb/coordinator-note-history.json` beside it. Both stay on this computer: Git does not track them, no commit, push or clone carries them, and they leave no backlog entry or event. Where the system has file permissions, only your user account can read them.

Notes to another project are in `project-notes.json` in hb's store, the folder `.hornbook` in your home folder that all your projects share (`.dev-harness` in an older installation), because both projects need them. The file holds the texts, the folders of the projects and, while a request waits, the address of its `origin` and its place in the repository. The random id of a project is in `hb/project-ids.json` in its Git common directory. Nothing of this goes into a commit, the backlog or the event feed of either project, and a third project sees none of it. Any program of your computer account can read and write that file, and hb signs nothing: such a note proves nothing, not even who wrote it. In the lines about notes, quotes, back ticks and control characters in the name of a folder or an actor stand as a code such as `\u0022`, so a name cannot pass for words of hb; an apostrophe stays as it is. `hb note clear` removes the texts and the agreement, and the file keeps the folder and the id of each project that had agreed. [`hb uninstall --all --yes`](uninstall.md) removes the notes of its project, requests that wait for it and its folder and id in that file, before it removes `origin`, and leaves the id in the Git folder; a plain `hb uninstall` keeps the notes.

The coordinator's notes are still plain text that every agent chat on this repository sees, and hb does not scan them. Never put secrets, private quotes, personal data or raw logs in any of these notes. If it happened, remove the notes with another project with `hb note clear <project>`, or with the id of one of them; for the coordinator's note, remove the text with `hb note clear`, or `hb note clear --all` when a later note has already replaced it.

## Hand over to the next coordinator

When a chat gets long, or another chat or model should go on, type `/hb-handover` in Claude Code or `$hb-handover` in Codex, or ask the coordinator for a handover. You get one short prompt to paste into a new chat in the project. It says how the next coordinator starts, repeats the note, lists the next plans with their task IDs and names what waits for you. The next coordinator marks the note as read.

Before that the coordinator reads the live state, ends its own watches, moves what only the chat knew into the tasks and saves the note. It looks for unsaved files and unpushed commits in every working folder of the project and names them in their task, with the branch or worktree. A question that nobody has answered is put into its task, so `hb brief` shows it and no build starts without the answer; when the build can go on without it, or has already begun, the question stands only in the prompt. A draft file that the next build needs is [kept with its task](runs.md#protected-references), and a lasting rule for the project's instructions becomes a task. The coordinator also tells you whether you can close the old chat, or what keeps it open. A workflow step never uses this skill.

Builds and the monitor go on, and a run that is paused on purpose stays paused, with its reason. A pump that the old chat started without [`--detach`](pump-detach.md) would end with that chat, so the coordinator starts it again with that option. Every other pump, such as one you started in your own terminal, is left running.

The prompt passes on knowledge, not roles or approvals. Two moves need more, so name them when you ask, for example `/hb-handover codex:desk`:

- **To another agent name**, as from Claude Code to Codex. You decide in the new chat which [roles](handover-summary.md#taking-a-project-over-step-by-step) it takes. The old name keeps the tasks it is building. It or the new coordinator can release one once hb has recorded its build; an unfinished task then needs approval again.
- **To another computer.** The new chat gets only what is pushed to a remote that both computers reach. The note, the runs, their records, the files runs made for you (`hb-deliverables/`) and anything not pushed stay, so let the active runs end first and copy what you need. A paused run stays paused on the old computer, and the prompt names it.

In both cases the coordinator stops the pump that the old chat started, and the next coordinator starts its own. A pump that anyone else started goes on under the old name. hb allows one pump for each project, so the prompt names that pump and asks you whether to stop it.
