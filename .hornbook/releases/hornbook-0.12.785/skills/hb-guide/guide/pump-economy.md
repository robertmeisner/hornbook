# Hornbook guide: Economy mode for the pump

`hb pump --economy` starts builds, small fixes and grooms by the free places of the project's agent pool and builds small tasks with less thinking; this page says when to use it, what it saves with each provider, how it counts places and what it refuses.

Economy mode alone does not enable conversation reuse. With [`agentPool.continue.codex`](agent-pool-continue.md), an economy launch tries recent short conversations from the same project, account, workflow step, role, model and effort. Independent reviews and grills stay fresh. A fork copies history and adds a brief notice to the first turn without changing the assignment. The notice costs tokens and cache hits are uncertain. Compare [tokens and retries per completed task](agent-pool-continue.md#seeing-whether-carrying-pays) before widening either limit. A conversation is not shared between builds of different thinking levels, so a build started one level lower continues only a conversation of that lower level.

**When to use it.** Use Economy mode when the project sets [`agentPool`](agent-pool.md) in `hornbook.json` and you want the pump to keep exactly the pool's places busy: when a place for building, small fixes or refinement is free and nobody is waiting for it, the pump starts the next eligible task of that kind; while those places are taken it starts nothing more of that kind. Without `--economy` the pump behaves as before.

```bash
hb pump --as claude:coordinator --economy --land --continuous
```

The pump reads `agentPool` when it starts, and again before each later cycle. When the total or a `build`, `small-fix` or `refine` cap changes, the pump re-executes within one cycle with the new caps and says why, for example `the agent pool setting changed from total 4, build 2, refine 1 to total 4, build 2, refine 2`; a finite pump keeps its cycles left, and a pump waits for a landing or review in flight first, as on a release change. A rewrite that leaves the caps the same changes nothing. When the setting cannot be used (no `hornbook.json`, invalid JSON, no `agentPool`, or a value the start would refuse), the running pump keeps its caps and goes on, saying so once per problem: `the agent pool setting in hornbook.json cannot be used (<problem>); the pump keeps total 4, build 2, refine 1`. Its start line says `economy` with the pool's total and role caps, and its status file (`monitor/pump-status.json`) records `economy: true` with the pool's caps. While it runs, `hb brief` names the pool on its `pump:` line in the start line's words (for example `economy: agent pool total 5, build 2, small-fix 1, refine 1, landing`) in place of builds and grooms, and its build move counts the build role's places. A pump that re-executes on a release or hb change, finite or `--continuous`, keeps `--economy`.

## What it saves

After its start line the pump prints one line for each of three savings. Each line says that the saving is in force, or why it is not:

```text
economy saving, less thinking: in force: a build of a task of size S starts at medium instead of high, unless its card or its files ask for more; reviews keep their level
economy saving, carried conversations: not in force: builds run on Claude, whose conversation would load its instructions and whole history again and cost more than a fresh start
economy saving, short prompts: not in force: hornbook.json names no step in leanPrompts
```

| Saving | Claude | Codex | Pi | What turns it on |
|---|---|---|---|---|
| Less thinking for small tasks | yes | yes, when the build does not already run at `low` | yes | on in Economy mode; [`agentPool.lessThinking`](agent-pool.md#the-setting) widens it or turns it off |
| Carried conversations | no | yes, not on Windows | no | [`agentPool.continue.codex`](agent-pool-continue.md) |
| Short prompts | yes | yes | yes | [`leanPrompts`](models.md#lean-prompts-for-the-strongest-class), for steps on a frontier model |

**Less thinking for small tasks.** A task build this pump starts runs one thinking level below the level it would otherwise have, and never below `low`. By default this covers tasks of size S. Every build of the task follows the same rule, repairs included. Reviews keep their level. The launch line and the run's record name the source: `effort: medium (economy); review at high`.

The pump's log repeats the launch's words in the line of each task build it starts, with or without Economy mode, so you see there whether a build thinks less:

```text
build of APP-12 started: run 1a2b3c4d with effort: medium (economy); review at high
build of APP-13 started: run 5e6f7a8b with effort: high (manifest); economy: this build keeps its level: the task is of size M, and agentPool.lessThinking covers size S
```

A build keeps its level, and the launch says why on a line that begins `economy: this build keeps its level:`, when one of these holds:

- the task's card names an [`effort`](tasks.md) or says `taskSize: large`;
- a planned path belongs to the harness or to a sensitive area, or has "gate" in its file name;
- the task has the label `gate`, `security` or `design`;
- the task is larger than the setting covers, or its size cannot be read;
- the build is already at `low`, or the model mapping gives the build step a level of its own;
- the installed release is too old to record Economy mode as the source of a level. Build and apply a release of this hb, and the next launch uses the lower level.

To give one task its level back, set `effort` on its card. To change the rule for the project, set `agentPool.lessThinking` to `"M"` (sizes S and M) or `"off"`. The setting is read at each launch, so it needs no restart of the pump. Set the key only when every hb that serves the project has this feature, because an older hb refuses a key it does not know. On Windows the agent pool stays off, but builds still start one level lower. A resumed run keeps the level it started with. An adopted run takes the level the task's card names or, without one, the level of its profile or of the project, so it does not start one level lower.

**Small repairs that could be one task.** Every task pays for its own start, checks, review and landing. When the pump starts, it names at most three groups of small open tasks that plan a change to the same file, with one groom command for each group. It lists only tasks of size S at IDEA or REFINING that nobody has claimed, that are not paused or held and that have no child tasks. The oldest task of a group stays and takes in the others. A task is named in one group only, and the largest group comes first. The pump joins nothing and writes nothing: you decide, run the command, and close the other tasks once their work is in the criteria of the one that stays.

**See whether it pays.** One command puts the levels side by side, for small tasks only:

```bash
hb metrics --view provider --step hornbook-task.implement --class frontier --size S --since 2026-12-01
```

Each column is one model at one level. Compare `Tokens per finished task` and `Active minutes per finished task`, which count failed and repeated builds too, and read the first-pass rate and the review rounds beside them: a cheaper build that needs a second try can cost more. A task built at two levels is in neither column; the `Left out` line counts it under `mixed tasks`. See [comparing setups on purpose](measuring.md#model-cohorts-and-cross-cohort-views).

## Places and limits

**How it counts places.** An agent holds a pool place only while one of its steps runs, so the pump counts runs, not pool records. Before each start, claim and handoff of a build or groom it counts afresh, as [`--total`](pump-total.md) does, each run or launch once:

- a `hornbook-task` run of a full-route task takes a `build` place, one of a fast-lane task a `small-fix` place (the fast lane is read from the task's status; a task whose status cannot be read takes both), and a `hornbook-groom` run takes a `refine` place, from its start until it ends: live, paused and stale runs, and the pump's own starts in flight, so a started run holds its place before it reaches its first agent step;
- a launch of hb's run records takes the place of the workflow its launch row names, for at most five minutes and only until the run list shows the launched run ended; a launch whose workflow cannot be read (one Archon has not named yet, or a build launch proof with no run row yet) and an active run that cannot be attributed to a repository take one place in every capped role until they are named; a run that another project's run records name takes none;
- conflict repairs, rechecks, adjudications, the delivery retrospective and the maintenance review are not counted: their agent steps wait for their places in the pool, and the pump starts them by its present rules.

A role with a cap in `agentPool.roles` starts work while its count is below the cap and no live waiting record of that role is in the pool folder. A role without a cap starts work only while the counted runs of the three roles together are below `agentPool.total`. A pool folder or launch record that cannot be read counts as full. When a role is full the pump prints one line naming the role and what holds its places, for example `no build place is free in the agent pool (build 2, held by run 1a2b..., starting APP-7); this pump starts no build now`, and says it again only when that changes.

The pump scans READY tasks once in priority order. It skips a role that is full or has a waiting worker before reserving a proposal slot or paths. Even if the first five tasks are small fixes and the only small-fix place is busy, a free builder can start the next eligible regular task in the same cycle. The same applies to a free small-fix worker when builders are busy. The ledger proposes at most `agentPool.total` tasks and never more than the free claim slots under `parallel.max`.

The pump checks capacity before claiming and again just before launch. If the role fills or a worker queues during the claim, the task keeps its claim and waits for a later cycle. These role limits replace `--builds`, `--grooms` and the rule of no more grooms than builds. Claims, held answers, quota handoffs, recording ended runs and every `NEEDS COORDINATOR:` line stay as they are.

**`parallel.max` must cover the build and small-fix caps.** The ledger's `parallel.max` still applies, because `hb run` refuses a build beyond it. Set it to at least the `build` and `small-fix` caps together; when it is lower, the start line names it once.

**What it refuses.** `--economy` is refused with a usage error naming `agentPool` when `hornbook.json` has no valid `agentPool` or caps none of `build`, `small-fix` and `refine`, and refused together with `--builds`, `--grooms` or `--total`, so one limit governs.

**With `--land`.** `--economy` goes with `--land`. A lane's rechecks and conflict repairs start runs the pump does not count; their agent steps wait for their places in the pool, like any other agent, so the pool's limits hold for them too.
