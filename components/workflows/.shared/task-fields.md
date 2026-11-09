# Backlog task fields

Drafters and reviewers of a backlog task use these meanings.

- **Description:** always starts with a short summary for a person who knows nothing about the work. It is two to four plain sentences: what the task achieves, for whom and why it matters. It has no jargon, file paths or code. The detailed outcome follows after a blank line.

- **baseline:** the branch or commit the implementation starts from. A branch name is enough. The claim records the exact commit when work starts, so a branch that moves before the claim is not a finding.
- **integration:** the branch the finished work lands in.
- **environment:** where the acceptance checks run.
- **paths:** known files for planning and claim overlap, not an exhaustive write restriction. Ordinary local implementation may choose related files, helpers and methods needed for the approved outcome; Scope, Excluded, explicit restrictions and role boundaries bind. Batch newly identified paths in `hb task path-ownership <task> <path...> --json` before editing: stop on blocked or unknown ownership. A clear or shared snapshot is not a reservation or permission.
- **permissions:** additional authority beyond ordinary local implementation, committing on the task branch and running the project's checks. Examples are network access, deployment and spend. Notes alone grant no authority; secrets, outside-repository access, new external recipients, publication and spend remain subject to actual owner authorization. A task never asks the implementer to push the task branch: for a claimed task, hb run tries to publish the branch when its run ends completed, failed or cancelled, and a refused publish is retried with `hb run --check <run-id>` once its cause is fixed. A run without `--task` is never published; explicit `--branch` and `--no-worktree` runs are refused. A push to any other remote or branch is a permission that names it.
- **po, owner, coordinator, implementer:** actor ids. `pool:agents` means any agent may claim the task.
- **Owner questions:** a decision only the PO or owner can make, such as authority, spend or a scope trade-off. These go in Open Questions as `- [ ] material: owner: <question>`. They are not findings: the PO answers them at the decision step.
  - Write each one for a reader with no context. In about three plain sentences, say what the task does at that point, why it needs a decision, and what each answer would change.
  - Then ask the question and give your recommendation.

- **Size class:** a task's class follows from four measures of its text: its run-text characters (`size.chars` in task.json), its acceptance criteria, its Implementation Plan steps (lines that start with a number and a dot, or a dash) and its paths. A task is **S** with at most 6000 characters, 5 criteria, 5 plan steps and 4 paths; **M** with at most 12000, 10, 10 and 8; **L** with at most 20000, 15, 20 and 15; **XL** above L. The class is computed from the text, never stored. An XL task warrants consideration of a split: the soft target is 20000 characters, and the hard run budget is `size.budget`.
- **Split decision:** before the drafter writes the full task, it decides whether the work is one task or a split into outcomes, each its own task. It records the decision in Implementation Notes as a line that starts `Split decision: one task` or `Split decision: split into <m>`, followed by each outcome, its paths and its expected size class. The drafter splits when the work has more than 6 acceptance criteria or more than 6 plan steps, unless the task's notes record a coordinator decision to keep it whole. Reviewers check that decision as part of their review. A finding that a task should or should not be split is a nit.

A finding is material, a blocker or should, only when an implementer would have to guess, or the acceptance criteria could pass while the outcome fails. Wording, style and nice-to-haves are nits.

A split parent has acceptance criteria naming its children, a definition of done, and an ordered plan to deliver those children.
