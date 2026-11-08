# DH-176: final gate investigation

The shared label does not establish a shared root cause. The retained evidence identifies both as grooming work, and gives a plausible upstream explanation for one; neither run's actual final-gate output or earliest failed node is available. No gate defect or common fix is established.

## Runs

- **ad9a4b28-e791-48c1-a41c-484f29032849**: DH-160's coordinator note on the backlog says its second groom reached the three-round limit with four blockers in proposed children. Draft and grill receipts for rounds 1–3 corroborate that grooming activity occurred. This is evidence of unsettled review, not a node failure trace: the earliest failed node and exact final-gate reason cannot be determined. The release is unavailable. Next, recover this run's `run-record.json`, provenance, round artifacts and Archon JSONL log; compare the first failed node and gate output with the round-3 synthesis. If the note is confirmed, resolve the four findings before another groom, following the coordinator's recorded decision to resume when a leak recurs.
- **6a6fe440-0ce4-48c5-b8d5-b91f6e046748**: DH-172 has draft and grill receipts for this run, consistent with grooming. Its task notes describe successive review rounds, but do not attribute a particular failure to this run. Workflow release, earliest failed node and exact final-gate reason are unavailable. Recover its run record, provenance, round artifacts and JSONL log and inspect the first failure and final-gate output before selecting a remedy.

The original DH-176 ledger version records both IDs on 2026-11-07 with the generic detail `final-gate failed`. It does not say which command failed. The current [retrospective detector](../../src/retrospect.mjs) (also present at commit `22a40c58b5351ed3b9d79bac77b129a1e9e9d22b`) assigns this label when the final-gate node is failed, using its output or the generic fallback. It is a symptom category, not a diagnosis.

The checkout's [groom workflow](../../components/workflows/harness-groom/harness-groom.yaml) runs the final gate after `refine-cycle`, even when dependencies fail; it checks release integrity, untouched files, settled review and clean status. Its [gate implementation](../../components/workflows/.shared/gate.mjs) defines `settled`. This illustrates possible failure paths, but the releases for these runs are unknown, so current source cannot establish their historical behavior. The DH-160 note supports a review-limit hypothesis, not proof of the exact gate command. The second run's cause and any relationship remain unproven.

## Reproduction and evidence availability

From the checkout, the following read-only checks were made:

- `find /home/user/.archon -iname '*ad9a4b28*' -o -iname '*6a6fe440*'` returned no matching filenames. In particular, neither `artifacts/runs/<id>/` nor `logs/<id>.jsonl` exists under `/home/user/.archon/workspaces/robertmeisner/hornbook/`; `state/` is empty. Thus run records, provenance, node logs and release identifiers could not be inspected. This is a local availability finding, not proof that no backup exists.
- `rg -l 'ad9a4b28-e791-48c1-a41c-484f29032849|6a6fe440-0ce4-48c5-b8d5-b91f6e046748' /home/user/.archon/workspaces/robertmeisner/hornbook/state /home/user/.archon/workspaces/robertmeisner/hornbook/logs` found only logs of later work referring to the IDs, not the original logs.
- `git grep -n -e ad9a4b28 -e 6a6fe440 hb/backlog -- ':!receipts'` found the DH-160 note, DH-176 and its original version `c1915836daeed3c62201fd9b1642c28a97e89163864d6360965d3ffb0a6ad12c.json`. `git grep -n -e ad9a4b28 -e 6a6fe440 hb/backlog -- receipts` found DH-160 and DH-172 draft/grill receipts. Read these with `git show 'hb/backlog:<path>'`; receipts establish participation, not final status.
- `git show 22a40c58:src/retrospect.mjs` confirmed the same detector condition in historical source. `rg -n 'settled|refine-cycle' components/workflows/harness-groom/harness-groom.yaml components/workflows/.shared/gate.mjs` located the current workflow and implementation.

Verification: both IDs were checked against the original ledger version and receipts; the three relative source references above resolve in this checkout. No provider run or full suite was needed for this documentation-only investigation.

