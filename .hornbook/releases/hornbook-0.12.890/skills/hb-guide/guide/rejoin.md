# Hornbook guide: bring completed work back from a separate checkout

Use `hb task rejoin` from the shared checkout after integrating code from an isolated copy. The coordinator can return accepted work in one ledger commit while keeping shared decisions. The command leaves the isolated copy alone.

## Before preview

Use two trusted private copies of the same project with a common, linear ledger history. Each remote must point to a single absolute local path. The destination must be the configured workflow remote, with the same fetch and push location. If the project uses a separate workflow remote, keep public origin out of this procedure. Naming the remotes explicitly confirms that you trust their provenance and privacy. Git cannot establish that trust for you.

Run `hb task verify` in each checkout. Check that the shared integration branch contains each returning verified commit and that the reviewed commits remain reachable on that branch or the corresponding shared task branches. Rejoin publishes no code or branches. Use your own recorded shared coordinator identity for every affected task. The operation grants no roles.

## Preview and decide

In this example the isolated remote is named `isolated`, the shared private remote is `origin`, and the target is `main`. Set `HB_ACTOR` to your own coordinator ID in your shell.

```sh
hb task rejoin --trusted-source isolated --trusted-destination origin --integration main --as "$HB_ACTOR" --json
```

Check the remote names, common ancestor, both ledger tips and both integration heads. The preview also binds the task branch heads and local repository identities by digest. Neither ledger moves.

- **transfer** lists common leaf tasks still READY on the shared queue with the same version throughout. Check the proposed files under **records**. The original delivery receipts, independent review, passing verification and owner acceptance must count together under shared authority. Shared notes stay on the card.
- **retained** lists shared acceptances for the same version and identical changes across the two accepted ranges. The comparison includes file paths, modes and exact old and new contents. Different integration commit IDs are fine. A common review alone cannot establish equivalence.
- **omitted** explains what stays behind, including unfinished work and live claims. If an already completed task has only new role grants, the preview lists it here without comparing the old acceptance again. A parent that the isolated copy finished through its children is listed here too, also when it received role grants there: nothing of the parent itself is transferred, its children are judged one by one, and on the shared side its stage follows them. Whether a task was completed before the split is read from its recorded evidence, for a parent from its children, not from the stage written in its task file, which an older hb may have set back. Shared settings, grants, task text, notes and optimisation history win. No isolated settings, grants or optimisation entries are imported, even when entry numbers collide.
- **blocked** names conflicts. A single blocker stops the whole batch. A task file set to DONE without that recorded evidence is one; a task or parent that was already finished before the split is not, even when its shared task file showed an earlier stage. Nor is a parent on both sides that its children's evidence in the isolated copy proves finished; a parent set to DONE while a child is not proved finished there still blocks. A failed ledger check may stop the preview before it lists tasks.

If the plan is correct, set `DIGEST` to the full `digest` from that preview and confirm with the same arguments.

```sh
hb task rejoin --trusted-source isolated --trusted-destination origin --integration main --as "$HB_ACTOR" --json --confirm "$DIGEST"
hb task verify
hb task next --parallel 1 --as "$HB_ACTOR" --json
```

Inspect each returned task with `hb task show` and its ID. It should show DONE with the original acceptance and be absent from eligible work. The single new commit names the coordinator, source tip and plan digest. A fresh preview followed by confirmation of an empty transfer adds no commit.

## After a refusal or interrupted connection

Read the named problem. Check remote selection and authority. Complete missing integration or restore access to the original review history through normal delivery. For contradictory decisions, changed versions, missing checks or unprovable ranges, have the responsible roles reconcile the evidence through the usual gates. Never edit published receipts, merge ledger histories or force an update.

Run verification and preview again after any change. Compare the new plan before confirming. The writer checks for a landed commit after a lost reply and rechecks the pinned heads immediately before each send, including retries. The destination ledger update compares its expected tip at push. Separate remotes cannot lock all heads together, so source and code branches can still move after that final read. If the result is uncertain, check the shared history and a fresh preview before attempting another confirmation.
