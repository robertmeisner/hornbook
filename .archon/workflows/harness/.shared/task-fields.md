# Backlog task fields

Drafters and reviewers of a backlog task use these meanings.

- **Description:** always starts with a short summary for a person who knows nothing about the work. It is two to four plain sentences: what the task achieves, for whom and why it matters. It has no jargon, file paths or code. The detailed outcome follows after a blank line.

- **baseline:** the branch or commit the implementation starts from. A branch name is enough. The claim records the exact commit when work starts, so a branch that moves before the claim is not a finding.
- **integration:** the branch the finished work lands in.
- **environment:** where the acceptance checks run.
- **paths:** the files and folders the implementer may change. Two active claims may not overlap.
- **permissions:** what the implementer may do beyond editing `paths` and running the project's checks. Examples are network access, pushes, deployment, spend and external services. "Local remote push only" means the implementer may push the task branch to the project's own origin and nothing else.
- **po, owner, coordinator, implementer:** actor ids. `pool:agents` means any agent may claim the task.
- **Owner questions:** a decision only the PO or owner can make, such as authority, spend or a scope trade-off. These go in Open Questions as `- [ ] material: owner: <question>`. They are not findings: the PO answers them at the decision step.
  - Write each one for a reader with no context. In about three plain sentences, say what the task does at that point, why it needs a decision, and what each answer would change.
  - Then ask the question and give your recommendation.

A finding is material, a blocker or should, only when an implementer would have to guess, or the acceptance criteria could pass while the outcome fails. Wording, style and nice-to-haves are nits.
