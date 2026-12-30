# Hornbook guide: tryout of a reviewed change

`hb run hornbook-tryout` sends two or three agents to use a reviewed change the way its users will, lets another agent try to refute every fault they report, and gives you a short list of those that held up.

A review reads a change; a user uses it. ([A first look](first-look.md) is smaller: one agent sees the finished result during the build and uses nothing.) Some faults only show when somebody follows the instructions, types the wrong thing or opens the page. The list is advice: no build, acceptance or landing waits for it. The run itself records nothing on the ledger; one command of the coordinator hands the faults and the tried repairs to the task's next build.

## When it is worth it

hb tells you. After a build that passed, `hb deliver` and `hb run --check` print one line that names the command when

- the task is large: size class L or XL, which `hb task show <id> --json` gives as `size.class`; or
- the change touches, moves or removes a file or folder your project names in `hornbook.json`: `"tryout": { "paths": ["src/payments/", "bin/shop.mjs"] }`. Name the places where a fault costs most, such as commands, checks and setup.

A small ordinary change gets no such line, and neither does a change that was already tried out from this checkout. The line starts with `note:` and is on stderr; the exit code and the `--json` answer are the same without it.

Start the tryout beside the landing. A landing check takes about as long, and a fault confirmed before the task is accepted goes back to repair in the same task.

## Start one

```
hb run hornbook-tryout --task <id> --as <you>
```

The task needs a change that passed its review and is not finished: it is at VERIFY or ACCEPTANCE (`hb task status <id>` shows the stage). hb refuses anything else before a model step starts, and says what to do:

| Refusal | What to do |
|---|---|
| the release of your project does not have this workflow yet | run the `hb upgrade` command it prints, then start the tryout again |
| no task given | add `--task <id>` |
| the task has no reviewed change yet | wait until its build passed the review, then start the tryout again |
| the task is finished | put a fault you see now into a new task with `hb task new` |

## What the run does

1. It reads the task and its reviewed change and picks two or three points of view that suit it, such as a newcomer who has only the instructions, what must not get through, or everybody who reads the changed output.
2. One searcher works from each. It gets the change, the state before it and what the change is for, and it uses the result instead of only reading it.
3. One refuter takes every finding. It writes its own steps, corrects the severity, looks whether the fault was there before the change, and tries the smallest repair.
4. A script keeps the confirmed faults. A finding the refuter refuted, did not answer, or confirmed without all its parts is counted with the reason instead.

It works the same in a project that is not code. The users of a document, a picture or a recording are its readers, viewers and listeners, so the agents read, view or listen to it as they would. No test command is needed.

The agents are told to work only in throwaway copies in the system's temporary folder, with a home folder of their own, to start no model and sign in nowhere, and to delete their copies before they answer. The last check refuses the run when a file of its checkout or `backlog/` changed.

## Read the list

`hb run --check <run-id> --as <you>` prints it in plain words after the run's summary. Each fault has:

- its severity: `blocker` when a user cannot do what the change is for, loses data or lets something through that must not get through, otherwise `smaller fault`;
- the steps to see it, what was expected and what happened;
- whether the refuter saw it while using the result or only read it;
- whether the state before the change has it too;
- the repair that was tried, with its patch file and SHA-256, or why there is none.

After the faults come the findings that were left out, each with its reason, and what each searcher did. A searcher that did not finish is named there: nothing is known from its point of view, and the run then does not count as passed although its list is complete. With `--json` the same lines are in `tryout`. The run's artifacts folder holds the list as `proposal.json` and each patch in `repairs/`.

Nothing is applied for you: a patch only shows that a small repair exists. `hb` keeps the run's worktree until `hb clean --yes` removes it.

## Hand the faults to the next repair

Read the steps and decide which faults you want repaired. The list ends with the command that confirms it; the task's coordinator gives it once:

```
hb run --check <run-id> --digest <sha256> --as <coordinator> --set-aside "2-1: the page wants it so"
```

- Every fault is recorded on the task as found by the run and accepted by you. Leave out `--set-aside`, or give it once for each fault you do not want repaired, with the fault's number and your reason. The reason is kept with the decision, and the fault does not reach the build.
- The task goes back to repair (REVIEW), from VERIFY and from ACCEPTANCE. The agent that holds its claim starts the next build with `hb run hornbook-task --task <id> --as <you>`, or with `hb deliver <id> --as <you>` when that is also its coordinator or PO. When nobody holds the claim, an agent who may build claims the task first with `hb task claim <id> --as <you>` and then starts the same build. The confirmation, `hb task next-step <id>`, `hb start` and `hb brief` name that step, and `hb task next` offers a task nobody holds. The build gets each fault with its steps and each tried repair as a [protected reference](runs.md#protected-references), and decides itself how much of a repair to use.
- When you set every fault aside, or the list is empty, the task stays where it is, and the ledger keeps that somebody tried it out.

Once the confirmation is recorded, `hb run --check <run-id>` names the receipt that holds it, under `adjudicated` with `--json`, and no longer prints the command, also after `hb clean` gave the run's worktree back. Giving the command again adds nothing, and finishes one that stopped halfway. When you set a fault aside only in the repeat, its tried repair, which the stopped try had already kept, does not reach the build either; it stays only when somebody protected the same file by hand. hb records nothing, and says why, in these cases:

| Refusal | What to do |
|---|---|
| the list no longer has this sha256 | look at the list again and use the command it prints |
| the run did not pass, for example because a searcher did not finish | start the tryout again with `hb run hornbook-tryout --task <id> --as <you>`. Or let the task's owner send it back with `hb task reject <id> --to REVIEW`, and then a reviewer who did not build the change records the fault with `hb task record <id> review`; the list prints both commands in full |
| you are not the task's coordinator | let the coordinator confirm it, or a delegate |
| a tried repair is gone or was changed | set its fault aside, or start a new tryout |
| `--set-aside` has no reason, names a fault the list does not have or names one twice | correct it and give the whole command again |
| the task is paused | only a person resumes it; the message names who may and the command that records their decision. Then confirm the list again |
| the task is finished | when the list is empty, nothing: there is nothing to hand on. Otherwise put the faults that matter into a new task with `hb task new`; the message names the file that holds the list |
| the task was reviewed again since | when the change as it is now passed its review, try that one out; the message names the file that holds the old list |
| the task has no reviewed change now, because it was sent back or its scope changed | when its next build passed its review, try that one out; the message names the file that holds the old list |

## What it costs

Four tryouts made by hand on 2026-12-29 took 23 to 65 minutes each, beside 19 to 27 minutes for one landing check of the same project. They confirmed six blockers and 43 smaller faults in tasks that had passed their review. The first run of the workflow itself took 65 minutes, cost about 10 dollars at list price, and found nine smaller faults after the tests and the review had passed.

A new project stops a run at 10 dollars, so a tryout like that one can stop just before its list is complete. By default, work on a subscription does not count toward that limit. If yours counts, [raise the limit](models.md#spend-limits) before you start.

A run has four or five agent steps, or one fewer when no searcher reports anything. They use the models and the account of the [provider profile](models.md#provider-profiles) you start the run with. It is worth its time for a large change, for one many people will use and for one that touches a place where a fault costs much, and seldom for a small internal one. Before the one confirmation existed, handing nine faults to the next build by hand took nine commands and three small scripts.

See [workflows explained](../workflows.md#hornbook-tryout-use-a-reviewed-change-as-its-users-do) for its steps.
