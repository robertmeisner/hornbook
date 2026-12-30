# Hornbook guide: When a build start cannot read the run list

When a build the pump claimed from READY is refused once because Archon's run list could not be read, the pump keeps the claim and starts that build again in its next cycle; only a second such refusal of the same start stops its claiming.

On a busy machine, reading Archon's list of runs can fail or come back incomplete at the moment a build starts. The launch then refuses with `cannot establish complete Archon run inventory; nothing launched`, although the same start a few minutes later goes through.

**One more read before a refusal.** Every task launch (`hb run`, `hb deliver`'s builds, the pump's starts and run count, quota handoffs) reads the whole run list once more after a failed or incomplete read before it refuses, so a single slow read often no longer refuses at all. The refusal text is unchanged. A read that ends on a timeout waits that time again before the refusal.

**What the pump does on the first refusal.** For a build of a task it claimed from READY, refused with exactly that text, the pump:

- keeps the claim and does not refresh the branch, since a refresh cannot help a run-list read;
- prints one plain line, `the build of <id> did not start because Archon's run list could not be read; <id> stays claimed by <actor> and this pump starts its build again in its next cycle`, and no `NEEDS COORDINATOR` line;
- claims no further READY task in that cycle once the refusal is read. Starts already in flight in the same group (up to four) finish as before, and each one refused the same way is handled the same way;
- records no `deferred` row in `runs.jsonl`, so a restarted pump finds the claim through its idle-claim retry, as before.

**The next cycle.** The pump starts that build again under the same claim receipt, with the usual place, pacing and hold checks, and claims READY tasks again as usual. If that start is refused again with the same text, the pump prints the usual `NEEDS COORDINATOR: <id> stays claimed by <actor> without a build, and this pump claims no further task; ...` line and claims nothing more, without a refresh.

**What is unchanged.** Every other refusal keeps its handling: the inventory refusal that names the run that registers an unregistered project, the `invalid run row` refusal, the [workflow plugins refusal](pump-plugin-refusal.md) and every ordinary build failure. A build retried from an older claim (not claimed from READY in this pump) keeps its own retry handling. The one retry is not remembered across a pump restart.
