---
name: hb-handover
description: Hand the coordination of a project that uses the Hornbook harness (hb) to the next coordinator. Saves the coordinator's note and writes one short prompt with that note, the next plans and what waits for a person. Use when a person types /hb-handover or asks for a handover, and before the work moves to another chat, agent or model. A workflow step never uses it.
---

# Handing over to the next coordinator

Leave a fresh coordinator's note and one short prompt that the person pastes into the next chat. Both pass on knowledge, never a role or approval.

For another agent name or computer, read the last section first.

## Steps

Use no backticks or dollar signs in a double-quoted text for hb: the shell changes them.

1. **Read the live state** with `hb brief --as <you>`. `git -C <folder> status -sb`, for each folder `git worktree list` names, shows unsaved files (skip a running build's folder). `git log --branches --not --remotes --oneline` shows commits on no remote. Write from these, not memory.
2. **End what this chat keeps waiting on**, but let a landing that has begun finish. Stop `hb deliver`, `hb watch` and `hb events wait`, and a listener with `hb events listen stop --as <you>`. Restart a pump this chat started without `--detach` with its options and `--detach`, or it ends with the chat. Runs, the monitor and any other pump go on. Park a run that is paused on purpose: `hb run --park <run-id> --reason "<why>" --as <you>`.
3. **Move what only this chat knows into the backlog:**
   - An approval, acceptance or answer: record it under your own name with its own command, such as `hb task accept`, not as a lesson.
   - Another decision, a finding, a wish, or what an unsaved file or unpushed commit is for, with its branch or folder name: `hb task lesson "<text>" --task <id> --as <you>`. For a decision, add who, when and where, and their words unless the ledger's `hb.json` sets `keepQuotes` to `false`.
   - A question nobody has answered: the line `- [ ] material: owner: <question>` under Open Questions of its task, saved with `hb task save <id> --as <you>`. An approved task gets it only if its build must wait for the answer, and first needs the product owner's `hb task scope-change <id> --reason "<why>"`. Any other question, or one about a task being built, goes only into the prompt.
   - A draft file the next build needs: `hb deliverables protect <file> --task <id> --as <you>`.
   - A plan without a task, or a lasting rule for the project's instructions: `hb task new "<title>" --description "<what and why>" --as <you>`.
4. **Save the note**: `hb note save "Goal: ... Done: ... Blocker: ... Next: ..." --as <you>`. One line, at most 600 characters; Done is the last result you verified. Read it back with `hb brief`.
5. **Give the person the prompt** in one code block, in their language. Say for which program and computer it is, and whether this chat can be closed or why not. Then this chat writes nothing as coordinator. Send a request for work here to the new chat if it has started; if not, hand over again.

## The prompt

Four parts, one screen:

- **Start.** As in the example, with the next coordinator's name: yours, or the one given after `/hb-handover`. The state hb shows wins over the prompt, but a limit set only in this chat, such as no landing today, still holds. Add it with its end date and the commands it rules out: for landing `hb deliver`, a pump with `--land`, `hb run hornbook-integrate`, `hb lane land`, `hb release` and a push by hand.
- **Note.** The saved text, word for word. The next coordinator marks it with `hb note read --as <you>`.
- **Next plans.** At most five, in order, one line each: task ID, what to do and why.
- **Waiting for a person.** Each open question with your recommendation, or "nothing". A permission given only in this chat ends with it: list it too, so the next coordinator asks again. Where this chat and the backlog differ, name both.

Leave out stages, runs and costs: `hb brief` shows them. Keep secrets, account addresses, home folder paths and computer names out of all of this, and private quotes out of the note and the prompt.

## Worked example

```sh
hb note save "Goal: ship the export. Done: APP-12 accepted. Blocker: none. Next: APP-13." --as claude:coordinator
```

```text
You are the next coordinator of Shop and act as claude:coordinator. The earlier chat has stopped, even if hb still lists it as live. Run `hb start --as claude:coordinator`, load the skills it names, then run `hb brief --as claude:coordinator`. The state they show wins over this prompt, which gives no role or approval. Then go on with the first plan that still fits.

Coordinator's note: Goal: ship the export. Done: APP-12 accepted. Blocker: none. Next: APP-13.

Next plans:
1. APP-13: build it first, the release waits for it.
2. APP-15: groom it, now that APP-12 settled the file format.

Waiting for a person:
1. Should old exports be deleted after 30 days (APP-14)? Recommended: yes.
2. May the coordinator publish once APP-13 is accepted? The permission from the earlier chat ended with it. Recommended: yes.
```

## Another name or another computer

In both cases stop only the pump this chat started (`guide/pump-detach.md` of the `hb-guide` skill), do not restart it, and put its options into the prompt. Any other pump goes on under the old name, and hb allows one per project: ask the person whether to stop it, with its `pid` and `actor` from the state folder's `monitor/pump-status.json`.

- **Another agent name**, as between Claude Code and Codex. The prompt tells it to ask the person first which roles it takes; `hb start --as <new name>` prints the commands that record the answer. Claims stay under your name. List them with this rule: release one only after its build is recorded; before VERIFY that also ends the READY approval. The new name can land only if `integration.allow` in `hornbook.json` lists it. If not, land what is ready first and ask the person whether to add it: only someone on that list or the owner can. `guide/handover-summary.md` has the steps.
- **Another computer.** It gets only what is on a remote both computers reach. The note, the runs, `hb-deliverables/`, unpushed commits and unsaved files stay here: tell the person which. Let the active runs end and record each with `hb run --wait <run-id> --as <you>` before step 4. List a parked run, which stays paused here, with its reason. The prompt asks to save the note there.
