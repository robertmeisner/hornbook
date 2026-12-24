# Hornbook guide: A repair recheck that finds a blocker

When the recheck of a repaired task finds a new blocking defect, `hb pump` takes that defect to its repair build without waiting for you. This page says what the pump does, the setting and role it needs, and what still waits for the coordinator.

After a conflict repair (`hornbook-conflict`), the pump rechecks the repaired head of a task at REVIEW (see [Keeping the places full](parallel.md#keeping-the-places-full)). Before this change a recheck that found a new blocker stopped there: the coordinator confirmed the recheck, started the adjudication of its findings, confirmed that adjudication, and only then did the repair build start. Accepting a finding only adds work, so none of those steps weakens a gate, and the pump now takes them itself.

**The three steps.** Each needs the ledger setting `pumpConfirm` on (it is on when unset) and the pump's `--as` actor to be the task's coordinator or a coordinator delegate, the role that confirms a recheck and whose code adjudication the ledger counts. A task's PO alone is not enough.

1. **The recheck is confirmed.** A completed code recheck of the repaired head that selects no earlier finding is confirmed by its digest, also when its new findings include blockers. The `confirmed recheck <run> of <task> ...` line names how many new blockers it recorded; each new `should`, `nit` or `advice` finding still gets its own `follow-up:` line.
2. **Its findings are weighed.** For a task at REVIEW whose newest run among builds, code rechecks and code adjudications is a completed code recheck, and whose open code findings all name one recheck receipt that no review or adjudication receipt of the task follows, the pump starts one `hb run hornbook-adjudicate --task <id> --subject code`. It is one start like any other: it needs a free place under `--total`, an account the quota does not pace, and no provider-route hold.
3. **A weighing that accepts every finding is confirmed.** When that adjudication has completed and its passed proposal accepts every finding and names only that recheck's receipt, the pump confirms it by its digest and prints one `confirmed adjudication <run> of <task> ...` line. The task's next action is then `repair:`, and the pump starts the repair build as for any accepted finding, when its actor holds the task's claim.

**What still waits for the coordinator.** Each of these keeps one `NEEDS COORDINATOR:` line that says why:

- a recheck that selects an earlier finding, since it can close that finding;
- a code adjudication that rejects or defers any finding, or that weighs a finding of another receipt; its line names the run and `hb run --check <run> --as <coordinator>`;
- open code findings that the newest recorded recheck did not raise, such as findings of a build's own review, or findings of more than one receipt;
- a recheck inside a landing lane under `--land`: one with a new blocker or a selected finding still leaves the lane for the coordinator.

With `pumpConfirm` off, or an actor that is not the task's coordinator or a coordinator delegate, the pump takes none of the three steps.
