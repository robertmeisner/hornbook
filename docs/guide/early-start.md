# Hornbook guide: starting a task on a reviewed one

A task that builds on another one can start as soon as that first task is reviewed, without waiting for it to land.

```
hb task claim APP-4 --on APP-3 --as codex:worker-1
```

APP-4 then starts on the reviewed branch of APP-3. Its branch, and the baseline recorded with the claim, are the last commit of APP-3's branch: the **start commit**. Everything up to that commit is APP-3's work, and everything after it is APP-4's. Without `--on` nothing changes: a claim waits until every dependency has landed (ACCEPTANCE or DONE) or is overridden, and `hb pump`, `hb task next` and `hb deliver` never start a task early by themselves.

## When a task may start early

The first task must be the one dependency that has not landed, and it must:

- be at VERIFY, so its work is reviewed, and not paused;
- have a branch of its own, so it is not a parent task;
- land on the same branch as the second task;
- hold the same harness release as that branch. If a release was activated in between, land the first task first: the refusal names the first task's coordinator, the landing commands hb gives them, and the plain claim that works once it has landed;
- not be started early itself on a task that has not landed.

A refused claim says which of these is missing and that nothing was claimed. A plain `hb task claim` that meets one dependency at VERIFY names the command with `--on`.

The task's branch is created at the start commit. A branch that is already there and has no commits of its own moves to it. A branch with other work of its own is refused. When the claim is renewed, or the task is released, approved again and claimed again, a branch that already holds such work keeps its start (claim it again with `--on` while the first task has not landed).

## While the first task has not landed

- **It can wait again.** When the first task gets a new commit or goes back for repair, the second task returns to READY, and its status names the first task's stage. The claim and the commits stay. Once the first task is reviewed again, the second is back where it was. Its start commit does not move, so a later repair of the first task is not on the second task's branch.
- **Each review covers one task.** The run message gives the range from the start commit and says that it replaces the usual one in every step. The small-change check of the fast lane, the check for a failing-test record and the list of removed tests read the same range.
- **It lands after the first task, never before.** A lane with the second task alone leaves it out and names the first. A lane with both lands both, the first one first.
- **Its branch takes in nothing.** `hb task refresh` is refused until the first task has landed or is closed, because the review would then cover both tasks. A run that needs a refresh stops for the same reason. Land the first task, then start the run again.
- **Resolve clashes afterwards.** Do not run `hb run hornbook-conflict` for the second task before the first has landed: land the first task, then resolve what is left.

When the first task lands, as a merge or as one squashed commit, the second lands without another review as long as its patch is the reviewed one.

## When the first task landed without the start commit

The first task's branch can be rewritten after the second one started, so what landed is not what the second was built on. If the second task's patch would then differ from the reviewed one, the lane leaves it out and names the start commit. Work that is still in build can take in the integration branch with `hb task refresh <id> --drift`, and its review then covers what is left. Reviewed work is built again from the integration branch:

1. The PO sends the task back with `hb task scope-change APP-4 --reason "<why>" --regrill`.
2. A person removes the old task branch, for example with `git push origin --delete hb/task/APP-4`. Agents never push a deletion.
3. The task is groomed and approved again with `hb task ready APP-4`.
4. An agent claims it with a plain `hb task claim APP-4`, which starts at the integration branch.

When no person can remove the branch, close APP-4 and file its text again as a new task, which gets a branch of its own.

## When the first task is closed

The second task goes back to READY and keeps its claim and commits. Its status says how to go on:

- **Not reviewed yet, and the first task's code is still wanted:** the coordinator runs `hb task override APP-4 --dependency APP-3 --reason "<why>"` and then `hb task refresh APP-4 --drift`. After the refresh the review covers the first task's code too.
- **Otherwise:** build the task again with the steps above, and take the closed task out of its dependencies. Reviewed work needs this even after an override, because nobody reviewed the first task's code as part of it.

## In a project on an older release

An older hb ignores the start and shows such a task as waiting for its dependency until the first task has landed.
