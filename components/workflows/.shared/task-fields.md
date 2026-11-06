# Backlog task fields

Drafters and reviewers of a backlog task use these meanings.

- **Description:** always starts with a short summary for a person who knows nothing about the work. It is two to four plain sentences: what the task achieves, for whom and why it matters. It has no jargon, file paths or code. The detailed outcome follows after a blank line.

- **baseline:** the branch or commit the implementation starts from. A branch name is enough. The claim records the exact commit when work starts, so a branch that moves before the claim is not a finding.
- **integration:** the branch the finished work lands in.
- **environment:** where the acceptance checks run.
- **paths:** the exact files the task changes and the new files it adds, one per entry. Name a folder only when the task creates it, and write it with a trailing `/`. Prefer adding a new test file to editing a shared one. Two claims may share an exact file, which integration merges one task at a time. A folder, the root, an entry with `*`, or a file on the backlog's exclusive list (`package.json` by default) blocks every claim that touches it. Reviewers flag entries that cover the whole repository or a whole top-level folder (`test`, `src/`, `*.md`); `groom` reports them as `coarse-paths`.
- **permissions:** what the implementer may do beyond editing `paths`, committing on the task branch and running the project's checks. Examples are network access, deployment, spend and external services. A task never asks the implementer to push the task branch: for a claimed task, hb run tries to publish the branch when its run passes, and a refused publish is retried with `hb run --check <run-id>` once its cause is fixed. A push to any other remote or branch is a permission that names it.
- **po, owner, coordinator, implementer:** actor ids. `pool:agents` means any agent may claim the task.
- **Owner questions:** a decision only the PO or owner can make, such as authority, spend or a scope trade-off. These go in Open Questions as `- [ ] material: owner: <question>`. They are not findings: the PO answers them at the decision step.
  - Write each one for a reader with no context. In about three plain sentences, say what the task does at that point, why it needs a decision, and what each answer would change.
  - Then ask the question and give your recommendation.

A finding is material, a blocker or should, only when an implementer would have to guess, or the acceptance criteria could pass while the outcome fails. Wording, style and nice-to-haves are nits.
