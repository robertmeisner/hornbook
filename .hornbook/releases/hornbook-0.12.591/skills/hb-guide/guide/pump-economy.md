# Hornbook guide: Economy mode for the pump

`hb pump --economy` starts builds, small fixes and grooms by the free places of the project's agent pool instead of fixed build and groom limits; this page says when to use it, how it counts places, what it refuses and how it works with `--land`.

**When to use it.** Use Economy mode when the project sets [`agentPool`](agent-pool.md) in `hornbook.json` and you want the pump to keep exactly the pool's places busy: when a place for building, small fixes or refinement is free and nobody is waiting for it, the pump starts the next eligible task of that kind; while those places are taken it starts nothing more of that kind. Without `--economy` the pump behaves as before.

```bash
hb pump --as claude:coordinator --economy --land --continuous
```

The pump reads `agentPool` when it starts, and again before each later cycle. When the total or a `build`, `small-fix` or `refine` cap changes, the pump re-executes within one cycle with the new caps and says why, for example `the agent pool setting changed from total 4, build 2, refine 1 to total 4, build 2, refine 2`; a finite pump keeps its cycles left, and a pump waits for a landing or review in flight first, as on a release change. A rewrite that leaves the caps the same changes nothing. When the setting cannot be used (no `hornbook.json`, invalid JSON, no `agentPool`, or a value the start would refuse), the running pump keeps its caps and goes on, saying so once per problem: `the agent pool setting in hornbook.json cannot be used (<problem>); the pump keeps total 4, build 2, refine 1`. Its start line says `economy` with the pool's total and role caps, and its status file (`monitor/pump-status.json`) records `economy: true` with the pool's caps. While it runs, `hb brief` names the pool on its `pump:` line in the start line's words (for example `economy: agent pool total 5, build 2, small-fix 1, refine 1, landing`) in place of builds and grooms, and its build move counts the build role's places. A pump that re-executes on a release or hb change, finite or `--continuous`, keeps `--economy`.

**How it counts places.** An agent holds a pool place only while one of its steps runs, so the pump counts runs, not pool records. Before each start, claim and handoff of a build or groom it counts afresh, as [`--total`](pump-total.md) does, each run or launch once:

- a `hornbook-task` run of a full-route task takes a `build` place, one of a fast-lane task a `small-fix` place (the fast lane is read from the task's status; a task whose status cannot be read takes both), and a `hornbook-groom` run takes a `refine` place, from its start until it ends: live, paused and stale runs, and the pump's own starts in flight, so a started run holds its place before it reaches its first agent step;
- a launch of hb's run records takes the place of the workflow its launch row names, for at most five minutes and only until the run list shows the launched run ended; a launch whose workflow cannot be read (one Archon has not named yet, or a build launch proof with no run row yet) and an active run that cannot be attributed to a repository take one place in every capped role until they are named; a run that another project's run records name takes none;
- conflict repairs, rechecks, adjudications, the delivery retrospective and the maintenance review are not counted: their agent steps wait for their places in the pool, and the pump starts them by its present rules.

A role with a cap in `agentPool.roles` starts work while its count is below the cap and no live waiting record of that role is in the pool folder. A role without a cap starts work only while the counted runs of the three roles together are below `agentPool.total`. A pool folder or launch record that cannot be read counts as full. When a role is full the pump prints one line naming the role and what holds its places, for example `no build place is free in the agent pool (build 2, held by run 1a2b..., starting APP-7); this pump starts no build now`, and says it again only when that changes.

In the READY list the pump asks the ledger for up to `agentPool.total` tasks, reads each task's fast lane before claiming it and skips a task whose role is full, so a small fix starts on its own place while every build place is taken. These role limits replace `--builds`, `--grooms` and the rule of no more grooms than builds. Claims, held answers, quota handoffs, recording ended runs and every `NEEDS COORDINATOR:` line stay as they are.

**`parallel.max` must cover the build and small-fix caps.** The ledger's `parallel.max` still applies, because `hb run` refuses a build beyond it. Set it to at least the `build` and `small-fix` caps together; when it is lower, the start line names it once.

**What it refuses.** `--economy` is refused with a usage error naming `agentPool` when `hornbook.json` has no valid `agentPool` or caps none of `build`, `small-fix` and `refine`, and refused together with `--builds`, `--grooms` or `--total`, so one limit governs.

**With `--land`.** `--economy` goes with `--land`. A lane's rechecks and conflict repairs start runs the pump does not count; their agent steps wait for their places in the pool, like any other agent, so the pool's limits hold for them too.
