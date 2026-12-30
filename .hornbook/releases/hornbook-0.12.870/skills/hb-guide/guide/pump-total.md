# Hornbook guide: A total limit for the pump

`hb pump --total N` sets one limit on all the workflows the pump starts; this page says what takes a place, how answers are held and why `--land` refuses it.

`hb pump --as <coordinator> --total N` keeps the whole project to at most N workflows at once, for example one on a small machine or a tight account. `--builds` and `--grooms` still limit builds and grooms as before; `--total` is one more limit that every start of [`hb pump`](parallel.md#keeping-the-places-full) shares: builds (also the deferred, idle and classified-failure retries), adjudications, grooms, the delivery retrospective, the claim of a READY task and the handoff of a quota-stopped run. `N` is a whole number of at least 1, the pump's start line names it as `total N`, and a pump that re-executes on a release or hb change, finite or `--continuous`, keeps it. Without `--total` the pump behaves as before.

**What takes a place.** Before each start, claim and handoff the pump counts the occupied places afresh from the cycle's run list and hb's pending-launch records, each run or task once:

- every live, paused or stale run of the project, of any workflow, also one started by hand and an integration run;
- every active run that cannot be attributed to a repository, except a run that another project's run records name: the pump names that project and the run takes no place;
- every task hb's records show being launched (a launch proof with no run, or a launch line from the last five minutes whose run the run list does not yet show ended) that no counted run names;
- each pending build or groom the pump started, even before a launch record appears. A matching launch record, child log or live run uses the same place. The pump claims tasks one at a time and starts builds first. With two free places it can start two tasks together, up to four when space allows.
- every other launch Archon has not named yet;
- every start or handoff this cycle whose answer is held (below).

When the run list or the pending-launch records cannot be read, every place counts as taken. When no place is free, the pump starts, claims and hands off nothing more in that cycle and prints one line naming what holds the places (run ids, launching task ids and unnamed launch names), for example `no place is free under --total 1 (held by run 1a2b..., launching APP-7); ...`. It says the line again only when that set changes.

**Held answers.** The pump waits for all starts in the group before attempting recovery. If an ordinary READY build failure remains unresolved, the pump keeps the claim and stops claiming new tasks; a first refusal because the run list could not be read instead stops claiming only for that cycle and starts the build again in the next one (see [when a build start cannot read the run list](pump-inventory-retry.md)). A start that answers without a run and without "nothing to do", and a handoff that does not answer that it started a successor, may still have launched something. Each keeps its place for the rest of the cycle, and only a later cycle's fresh count frees it. The pump refreshes and starts again a build whose branch names an older release only after a fresh run list and launch read show no run or launch of that task and a free place besides the one its first answer holds; otherwise it neither refreshes nor retries in that cycle.

**What does not change.** Recording ended runs, every `NEEDS COORDINATOR:` line, and the pump's mechanical answer of a paused run whose items are all answered (it continues a run already counted) go on whether places are free or not. A paused run takes a place until it ends.

**Not with `--land`.** `hb pump --total N --land` is refused with a usage error, because a lane's rechecks, conflict repairs and repair rechecks start runs the pump does not count. `--total 0`, or a value that is not a whole number, is refused too. The limit is a command option only; there is no setting for it.
