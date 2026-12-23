---
name: hb-handover
description: Hand the coordination of a project that uses the Hornbook harness (hb) to the next coordinator. Saves the coordinator's note and writes one short prompt with that note, the next plans and what waits for a person. Use when a person types /hb-handover or asks for a handover, and before the work moves to another chat, agent or model. A workflow step never uses it.
---

# Handing over to the next coordinator

Leave the next chat a fresh coordinator's note and one short prompt that the person pastes into it. Both pass on knowledge, never a role or an approval.

For another agent name or computer, read the last section first.

## Steps

Use no backticks or dollar signs in a text you pass to hb in double quotes: the shell changes them.

1. **Read the live state** with `hb brief --as <you>` and `git status -sb`. Write from it, not from memory.
2. **End what this chat keeps waiting on**, but let a landing that has begun finish. Stop `hb deliver`, `hb watch` and `hb events wait`, and a registered listener with `hb events listen stop --as <you>`. Runs, the monitor and a pump with `--detach` go on without the chat. A pump this chat started without `--detach` ends with it: restart it with its options and `--detach`. Leave any other pump running. Park a run that is paused on purpose, so it stays a pause: `hb run --park <run-id> --reason "<why>" --as <you>`. A question it waits on goes into the prompt.
3. **Move what only this chat knows into the backlog:**
   - An approval, an acceptance or an answer: record it under your own name with its own command, such as `hb task accept` (see the `hb-coordinator` skill). A lesson does not count.
   - Another decision, a finding, a wish, or what an uncommitted file or unpushed commit is for, with its branch or the folder name of its worktree: `hb task lesson "<text>" --task <id> --as <you>`. For a decision, add who, when and where, and their words unless the ledger's `hb.json` sets `keepQuotes` to `false`.
   - A plan without a task, or a lasting rule for the project's instructions, such as `AGENTS.md`: `hb task new "<title>" --description "<what and why>" --as <you>`.
4. **Save the note**: `hb note save "Goal: ... Done: ... Blocker: ... Next: ..." --as <you>`. One line of at most 600 characters; Done is the last result you verified. Read it back with `hb brief --as <you>`.
5. **Give the person the prompt** in one code block, in the language you use with them, and say for which program and computer it is. Say in one sentence whether this chat can be closed, or what keeps it open. After that this chat writes nothing as coordinator. If the person answers or asks for work here, ask whether the new chat has started: if so, send them there; if not, hand over again.

## The prompt

Four parts, on one screen:

- **Start.** As in the example, with the next coordinator's name: yours, or the one given after `/hb-handover`. The state hb shows wins over the prompt, but a limit the person set only in this chat, such as no landing today, still holds. Add it here with its end date and the commands it rules out: `hb deliver` and a pump with `--land` land by themselves.
- **Note.** The saved text, word for word.
- **Next plans.** At most five, in order, one line each: the task ID, what to do and why it comes there.
- **Waiting for a person.** Each open question with your recommendation, or "nothing". A permission the person gave only in this chat ends with it: list it too, so the next coordinator asks again. Where this chat and the backlog say different things, name both.

Leave out stages, runs and costs: `hb brief` shows them. Keep secrets, account addresses, home folder paths and computer names out of all you write here, and private quotes out of the note and the prompt.

## Worked example

```sh
hb note save "Goal: ship the export. Done: APP-12 accepted. Blocker: none. Next: APP-13." --as claude:coordinator
```

```text
You are the next coordinator of Shop and act as claude:coordinator. The earlier chat has stopped, even if hb still lists it as live, so this one goes on. Run `hb start --as claude:coordinator`, load the skills it names, then run `hb brief --as claude:coordinator`. The state they show wins over this prompt, which gives no role or approval. Then go on with the first plan that still fits.

Coordinator's note: Goal: ship the export. Done: APP-12 accepted. Blocker: none. Next: APP-13.

Next plans:
1. APP-13: build it first, the release waits for it.
2. APP-15: groom it, now that APP-12 settled the file format.
3. APP-9 and APP-11: land them together, both change the menu.

Waiting for a person:
1. Should old exports be deleted after 30 days (APP-14)? The earlier coordinator recommends yes.
2. May the coordinator publish the release once APP-13 is accepted? The earlier coordinator recommends yes. The permission from that chat ended with it.
```

## Another name or another computer

In both cases stop only the pump this chat started, do not start it again, and put its options into the prompt. `guide/pump-detach.md` of the `hb-guide` skill says how to stop a detached one. hb allows one pump per project, so any other goes on under the old name. List it under what waits for the person, with its process and the name it acts as (`pid` and `actor` in the state folder's `monitor/pump-status.json`), and ask whether to stop it.

- **Another agent name**, as between Claude Code and Codex. The prompt tells it to ask the person first which roles it takes; `hb start --as <new name>` prints the commands that record the answer. Claims stay under your name. List them in the prompt with this rule: release one only after its build is recorded, and before VERIFY that also ends the READY approval. The new name can land only if `integration.allow` in `hornbook.json` lists it. If not, land what is ready first, and ask the person before you hand over whether to add it: only someone on that list or the project's owner can. `guide/handover-summary.md` has the steps.
- **Another computer.** It gets only what is pushed to a remote that both computers reach. The note, the runs, `hb-deliverables/`, unpushed commits and uncommitted files stay here: tell the person which. Let the active runs end and record each with `hb run --wait <run-id> --as <you>` before step 4. A parked run stays paused here: list it with its reason for the person. The prompt then asks to save the note there.
