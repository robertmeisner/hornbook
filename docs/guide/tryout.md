# Hornbook guide: tryout of a reviewed change

`hb run hornbook-tryout` sends two or three agents to use a reviewed change the way its users will, lets another agent try to refute every fault they report, and gives you a short list of those that held up.

A review reads a change; a user uses it. ([A first look](first-look.md) is smaller: one agent sees the finished result during the build and uses nothing.) Some faults only show when somebody follows the instructions, types the wrong thing or opens the page. The list is advice: no build, acceptance or landing waits for it, and the run records nothing on the ledger.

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

Nothing is applied for you. Read the steps, decide which faults to repair, and test a patch before you use it: it only shows that a small repair exists. `hb` keeps the run's worktree until `hb clean --yes` removes it.

## What it costs

Four tryouts made by hand on 2026-12-29 took 23 to 65 minutes each, beside 19 to 27 minutes for one landing check of the same project. They confirmed six blockers and 43 smaller faults in tasks that had passed their review. The first run of the workflow itself took 65 minutes, cost about 10 dollars at list price, and found nine smaller faults after the tests and the review had passed.

A new project stops a run at 10 dollars, so a tryout like that one can stop just before its list is complete. By default, work on a subscription does not count toward that limit. If yours counts, [raise the limit](models.md#spend-limits) before you start.

A run has four or five agent steps, or one fewer when no searcher reports anything. They use the models and the account of the [provider profile](models.md#provider-profiles) you start the run with. It is worth its time for a change many people will use, and seldom for a small internal one.

See [workflows explained](../workflows.md#hornbook-tryout-use-a-reviewed-change-as-its-users-do) for its steps.
