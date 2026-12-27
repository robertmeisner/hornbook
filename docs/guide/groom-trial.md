# Hornbook guide: trying the change while a task is refined

When hb refines a task, the agent that writes the text tries a small change once in a throwaway copy of the project, so a check that cannot work is found before the reviewers read the task.

The writer corrects the text from what it saw: a check that already passes without the change or cannot pass with it, an existing test or limit that the change breaks, or a file the change also needs. One line in the task's Implementation Notes then says what the trial showed.

## When hb tries a change

The writer (the `draft` step of `hornbook-groom`) tries the change before it writes the proposal when a command can judge at least one acceptance criterion and the change is small enough for the step's budget of 60 tool calls. This holds for any kind of project: in a text project, a link or length check is such a command. A later round tries again only what its repair changed.

There is no trial when:

- only reading can judge the criteria;
- the writer proposes to split the task;
- the change is too big for the budget;
- the copy cannot be made, for example because the project was cloned without its file contents, its large files need a download or it does not fit in the temporary folder;
- the copy would run other files than its own, for example because an installed package leads back to the main checkout;
- the trial needs an installation, the network, a paid or model call, another platform or data the agent may not touch.

## Where it happens

The copy is a new folder `hb-trial-...` directly under the system's temporary folder. It holds the commit the task is built from and has no remote, so nothing pushed from it reaches the project. The worktree, the project's branches and its list of worktrees stay as they were. The writer deletes the copy when the trial is over.

In the copy the writer runs a criterion's command only where that settles whether the check can fail without the change and pass with it, or gives the one starting count a target is set from. It runs the existing test files that name what it changed once, with the change in place. It never runs a whole test suite or an hb command that writes, and it leaves the times, repeats and fault tables that a criterion asks for to the build (see [proving a change in less time](change-proofs.md)).

### Installed dependencies

A fresh copy has no installed dependencies. When the commands need them, the writer links the folder that the project's main checkout already has, such as `node_modules`, into the copy. It installs nothing, and it removes the link before it deletes the copy, so the main checkout keeps its folder.

## Where the results are kept

- The `Trial:` line in the task's Implementation Notes says what was tried, each result before and after, and what changed in the text. Without a trial it reads `Trial: none (<why>)`.
- The diff and the outputs are in the run's artifacts, under `step-evidence/draft-r<round>/`.

## What a trial does not decide

- It tests the text, not the solution. None of its code goes into the plan, and the builder does not get the diff as a starting point: nobody reviewed it, and the project may have moved on before the build starts.
- The reviewers, the approval, the baseline checks and the code review stay as they are.
- No gate reads the `Trial:` line, and a missing line refuses nothing.
- Tasks written outside a refinement, such as cards for the fast lane, get no trial. A refinement that started on an earlier release keeps that release's prompt.
