# Hornbook guide: The agent pool

The `agentPool` setting caps how many Claude Code and Codex agents of one project work at once, in all, and by role; this page says how places are taken, queued, reclaimed and recorded.

## The setting

Add `agentPool` to the project's `hornbook.json`:

```json
"agentPool": { "total": 5, "roles": { "build": 2, "small-fix": 1, "review": 1, "refine": 1 } }
```

- `total` is a whole number from 1 to 64: at most that many agent steps of this project run at once.
- `roles` is optional. Each of its keys, `build`, `small-fix`, `review` and `refine`, is a whole number from 1 to `total` and caps that role on its own; a role without a key waits only on `total`.
- `continue` is optional and lets a Codex agent continue another run's idle conversation of the same step; see [continuing an idle Codex conversation](agent-pool-continue.md).
- `lessThinking` is optional and says for which tasks [Economy mode](pump-economy.md#what-it-saves) starts a build one thinking level lower: `"S"` (size S, the default), `"M"` (sizes S and M) or `"off"`. Any other value is refused with these three named. It changes nothing without Economy mode. Set it only when every hb that serves the project knows the key, because an older hb refuses the whole setting.
- Any other key, `other` included, a `total` of 0 or a value that is not a whole number is refused with a message that names `agentPool`, and nothing is launched.

Without `agentPool` no agent waits, and the launch keeps the environment it had before except for the Codex wrapper that [keeps workflow sessions out of the chat list](codex-chat-list.md). The pool is read from the project's own `hornbook.json` when a run is launched, resumed, adopted or answered, so a change takes effect on the next of these (`lessThinking` on the next launch).

## Choosing the numbers

No numbers are best for every project: they depend on the computer, the plan with the provider and the tests. When agents wait, change one number at a time:

- **Which number to raise.** A waiting agent's [line](#waiting-and-reclaiming) names its role, and the files in the [pool's folder](#where-places-live) show which roles hold places now. When one role waits while other places stand free, its own cap holds it back: raise that role's number in `roles`. When all places are taken, raise `total`; a higher role cap would not help then.
- **What keeps a place taken.** An agent holds its place from the moment it gets it, before it begins its work, to its end, also while the tests it runs itself are running or waiting for a check slot. A Claude step that waits already has its program running ([why](#where-places-live)), but it holds no place and does no work. The project's configured checks that run after the agent has ended hold no place. A pump in [Economy mode](pump-economy.md) counts differently: a build, small fix or groom it counts takes its place from the start of the run to its end, those checks included.
- **Whether it helped.** Compare the periods before and after the change in `hb metrics` ([how to](measuring.md#comparing-before-and-after-a-recorded-change)): the [pool wait by role](#seeing-the-waits-and-what-fresh-starts-cost) and `timing.wait.ms`, the [wait for a check slot](measuring.md#time-spent-on-checks-and-workflow-steps). Read both, because more agents start more tests, and the wait can move from the pool to the [check slots](checks.md#check-tiers). If it only moved, the higher number gained little.
- **What the comparison cannot tell.** The two periods also differ in their tasks and in the load on the computer, so a few runs show a direction, not a size.

## Roles

Each agent step takes a place under one role, read from its workflow and step name (a round suffix such as `-r2` is dropped):

| Role | Steps |
|---|---|
| `build` | hornbook-task `implement`, `implement-continue` and `fix`; hornbook-conflict `resolve` and `repair` |
| `small-fix` | the same build steps when the task is on the [fast lane](tasks.md) |
| `review` | hornbook-task `review`, hornbook-recheck `review`, hornbook-adjudicate `propose`, hornbook-judge `judge`, hornbook-tryout `choose`, `search-1` to `search-3` and `refute` |
| `refine` | every agent step of hornbook-groom |
| `other` | every other agent step, and the one agent of a [first look](first-look.md); it waits only on `total` |

A loop step gives its place back at the end of each iteration and takes one again for the next.

## What is not pooled

- Pi steps: only the Claude Code and Codex executables are wrapped.
- Protected runs started with `--require-step-boundary`.
- Helper calls that start no agent session run at once, without taking a place and without a line in `agent-pool.jsonl`: Claude Code's `plugin`, `mcp`, `config`, `doctor` and `update` commands, Codex's `version`, `help`, `login`, `mcp` and `features` commands, and any call with `--version`, `--help` or `-h`. Archon runs `claude plugin list --json` before every Claude step, so this probe never waits behind a full role.
- Windows: turning the pool on prints one warning line naming the platform, and the pool stays off for that run. The pool works on Linux and macOS. Codex steps on Windows still get the wrapper that [keeps their sessions out of the chat list](codex-chat-list.md).

## Where places live

Places and waiters are small files under `<git common dir>/hb/agent-pool/`, so every worktree of one repository shares one pool, and two repositories each have their own. Each file names the agent's process id, its start identity, the run, the step and the role. There is no machine-wide pool, and Archon's own global limit and database are untouched.

Each launch points Archon at a small wrapper in place of the real Claude Code and Codex executables. The wrapper takes a place, runs the real executable with the same arguments, input and output, passes signals on, gives the place back when the agent exits and exits with the agent's own status. A Claude step that has to wait starts its program before it has a place, because Archon gives up on a step whose first request, which carries its settings, gets no answer within 11 minutes. The program answers that request and then waits without a prompt: the wrapper holds the prompt back until the step has its place. Such a waiting program uses almost no processor time and about 120 MB of memory (one measurement), so ten waiting Claude steps take about 1.2 GB. The hooks and tool servers a Claude Code session starts with then start during the wait too. A Claude call that sends its prompt first, as a [first look](first-look.md) does, starts its program only with the place. For Codex it also [keeps the step's session out of the chat list](codex-chat-list.md), which it does without the pool too.

With the pool on, hb gives Archon the largest first-output limit a timer takes and hands the real one (your `ARCHON_CLAUDE_FIRST_EVENT_TIMEOUT_MS`, else 180000 ms) to the wrapper, so Archon never counts the time a Claude step spends waiting for a place. The wrapper counts that limit from the moment it starts the real Claude Code program, which for a step that waits lies inside the wait, until the program's first output; the answer to Archon's first request is such an output, so the rest of the wait is not counted. It passes the agent's standard output on unchanged; an agent that writes nothing on it within the limit is stopped, the wrapper writes one `hb agent pool:` line naming the limit to its standard error, and the step fails, also when it was still waiting for a place. The agent and the processes it starts see the limit you set, not Archon's. Codex steps are not timed this way.

## Waiting and reclaiming

- Waiters are served in arrival order across all roles. A freed place goes to the earliest waiter whose role has room; a waiter held back by its role cap is skipped and never blocks the waiters behind it.
- The pool sets no time limit on a wait. A long wait does not fail a Claude step: its program answers Archon's first request while it waits, and the wrapper gives Archon a sign of activity every 5 minutes, because Archon ends a step that shows none for 30 minutes. A Codex step gets no such sign, so Archon still ends one that has waited 30 minutes for a place. A pool that never frees a place therefore holds its Claude waiters until it does, and their waiting lines show it. A waiter writes one line to its standard error when it starts waiting and every 5 minutes after, for example `hb agent pool: waiting for a build place (total 5, build 2), run <run> node implement`.
- A place whose process is gone is reclaimed by the next agent that looks. On Linux a place whose process id now belongs to another process (a different start time) is reclaimed too; elsewhere only a process that is not alive frees its place.
- A waiter whose process is gone is dropped from the queue. A Claude step that is cancelled while it waits, or whose program ends by itself, leaves the queue at once, and its program does not stay behind.
- The pool recovers from an abandoned lock by itself. Each look holds a short-lived lock file, `queue.custody-reclaim`, that is always written whole. If a process dies while holding it, the next agent that looks clears it: on Linux once its process is confirmed gone, and on every platform once it is empty or unreadable and more than 5 seconds old. The machine's check slots use the same lock and recover the same way.
- A live agent keeps its place even when its run has ended; such a place is freed only when that process exits.

## The record of each place

Each agent step that took a place appends one line to `agent-pool.jsonl` in its run's artifacts folder: `role`, `node`, `provider`, `taken` and `given` (times), `waitMs`, `givenBack` (`exit N`, `signal NAME`, `no output in time` or `start failed`) and `start` (`fresh`, `resumed` or `carried`, see [continuing an idle Codex conversation](agent-pool-continue.md#the-record-of-each-place)). A step that ended while it still waited took no place and writes no line. A launch whose workspace folder does not exist yet writes none, and neither does a [first look](first-look.md), whose agent is told nothing about the run.

## Seeing the waits and what fresh starts cost

`hb metrics` and `hb metrics --json` read these lines and report, for each model cohort and never across cohorts (DH-2143):

- **Pool wait by role**: the places given out, the median wait and the total wait of each role, each row labelled by its role.
- **Starts**: a step whose pool line reads `start: carried` was carried from another run's conversation. It counts as `carried`, never as fresh, even though Archon's run record calls it fresh, and Archon's own `resumed` steps are never counted as carried (DH-2266).
- **First-request cache of fresh steps**: by workflow and step, the tokens the first request of each fresh session read from the prompt cache and wrote to it. A Claude step's figures come from its own transcript; a Codex step's come from the first usage event of the session log its session id names, under `sessions` in `CODEX_HOME` or in `~/.codex/sessions`, and only the day folders of the run are looked at. A Codex log without a cache write figure reads `not reported`, and a log that cannot be found reads `unknown`.
- **Spend per completed task**: the reported USD of the cohort's runs over the tasks of that cohort completed in the window; with no completed task there is no figure.
- **Carried beside fresh starts**: by workflow and step, how many steps were carried and how many started fresh (`pool.start.count`), and the input tokens they read from the cache (`pool.start.cached_input`) and did not (`pool.start.uncached_input`) over the whole step, labelled `Start carried` or `Start fresh`. A step only Archon resumed is in neither.
- **Tasks with a carried step beside those without**: the cohort's tasks completed in the window, split into those with at least one carried step and the rest (a resumed step does not move a task into the first group). Each group shows its completed tasks, the reported USD of its runs in this cohort per completed task (`not reported` when none of them reported USD, as on a ChatGPT login), the median review rounds of its builds and how many of its builds passed first time. This is the figure that shows whether continuing conversations lowers the cost of a delivered task.

A run's page shows the same figures for each AI step: its pool wait or `not pooled`, whether it started `fresh`, `continued` (Archon resumed it), `carried from another run` or `unknown`, and the first request of each fresh session (see [the Workflows view](ui-workflows.md)). Only numbers are read from the logs; no message text. The measures are listed in [runs](measuring.md#time-spent-on-checks-and-workflow-steps).

## Claude Code named only in Archon's files

The wrapper needs to know which Claude Code executable to run. When `CLAUDE_BIN_PATH` is unset in the environment that starts hb and the executable is named only in Archon's own files, a launch with the pool on is refused, nothing is launched, and the message asks you to set `CLAUDE_BIN_PATH` to that executable in the environment that starts hb. When neither names it, the `claude` found on `PATH` is used. Codex is wrapped when `CODEX_BIN_PATH` names it.
