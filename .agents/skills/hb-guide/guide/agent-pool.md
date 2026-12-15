# Hornbook guide: The agent pool

The `agentPool` setting caps how many Claude Code and Codex agents of one project work at once, in all, and by role; this page says how places are taken, queued, reclaimed and recorded.

## The setting

Add `agentPool` to the project's `hornbook.json`:

```json
"agentPool": { "total": 5, "roles": { "build": 2, "small-fix": 1, "review": 1, "refine": 1 } }
```

- `total` is a whole number from 1 to 64: at most that many agent steps of this project run at once.
- `roles` is optional. Each of its keys, `build`, `small-fix`, `review` and `refine`, is a whole number from 1 to `total` and caps that role on its own; a role without a key waits only on `total`.
- Any other key, `other` included, a `total` of 0 or a value that is not a whole number is refused with a message that names `agentPool`, and nothing is launched.

Without `agentPool` nothing changes: the launch keeps the environment it had before. The pool is read from the project's own `hornbook.json` when a run is launched, resumed, adopted or answered, so a change takes effect on the next of these.

## Roles

Each agent step takes a place under one role, read from its workflow and step name (a round suffix such as `-r2` is dropped):

| Role | Steps |
|---|---|
| `build` | hornbook-task `implement`, `implement-continue` and `fix`; hornbook-conflict `resolve` and `repair` |
| `small-fix` | the same build steps when the task is on the [fast lane](tasks.md) |
| `review` | hornbook-task `review`, hornbook-recheck `review`, hornbook-adjudicate `propose`, hornbook-judge `judge` |
| `refine` | every agent step of hornbook-groom |
| `other` | every other agent step; it waits only on `total` |

A loop step gives its place back at the end of each iteration and takes one again for the next.

## What is not pooled

- Pi steps: only the Claude Code and Codex executables are wrapped.
- Protected runs started with `--require-step-boundary`.
- Helper calls that start no agent session run at once, without taking a place and without a line in `agent-pool.jsonl`: Claude Code's `plugin`, `mcp`, `config`, `doctor` and `update` commands, Codex's `version`, `help`, `login` and `mcp` commands, and any call with `--version`, `--help` or `-h`. Archon runs `claude plugin list --json` before every Claude step, so this probe never waits behind a full role.
- Windows: turning the pool on prints one warning line naming the platform, and the pool stays off for that run. The pool works on Linux and macOS.

## Where places live

Places and waiters are small files under `<git common dir>/hb/agent-pool/`, so every worktree of one repository shares one pool, and two repositories each have their own. Each file names the agent's process id, its start identity, the run, the step and the role. There is no machine-wide pool, and Archon's own global limit and database are untouched.

Each launch points Archon at a small wrapper in place of the real Claude Code and Codex executables. The wrapper takes a place, runs the real executable with the same arguments, input and output, passes signals on, gives the place back when the agent exits and exits with the agent's own status.

## Waiting and reclaiming

- Waiters are served in arrival order across all roles. A freed place goes to the earliest waiter whose role has room; a waiter held back by its role cap is skipped and never blocks the waiters behind it.
- A waiter waits with no time limit. It writes one line to its standard error when it starts waiting and every 5 minutes after, for example `hb agent pool: waiting for a build place (total 5, build 2), run <run> node implement`.
- A place whose process is gone is reclaimed by the next agent that looks. On Linux a place whose process id now belongs to another process (a different start time) is reclaimed too; elsewhere only a process that is not alive frees its place.
- A waiter whose process is gone is dropped from the queue.
- The pool recovers from an abandoned lock by itself. Each look holds a short-lived lock file, `queue.custody-reclaim`, that is always written whole. If a process dies while holding it, the next agent that looks clears it: on Linux once its process is confirmed gone, and on every platform once it is empty or unreadable and more than 5 seconds old. The machine's check slots use the same lock and recover the same way.
- A live agent keeps its place even when its run has ended; such a place is freed only when that process exits.

## The record of each place

Each agent step that took a place appends one line to `agent-pool.jsonl` in its run's artifacts folder: `role`, `node`, `provider`, `taken` and `given` (times), `waitMs` and `givenBack` (`exit N`, `signal NAME` or `start failed`). A launch whose workspace folder does not exist yet writes no line.

## Seeing the waits and what fresh starts cost

`hb metrics` and `hb metrics --json` read these lines and report, for each model cohort and never across cohorts (DH-2143):

- **Pool wait by role**: the places given out, the median wait and the total wait of each role, each row labelled by its role.
- **First-request cache of fresh steps**: by workflow and step, the tokens the first request of each fresh session read from the prompt cache and wrote to it. A Claude step's figures come from its own transcript; a Codex step's come from the first usage event of the session log its session id names, under `sessions` in `CODEX_HOME` or in `~/.codex/sessions`, and only the day folders of the run are looked at. A Codex log without a cache write figure reads `not reported`, and a log that cannot be found reads `unknown`.
- **Spend per completed task**: the reported USD of the cohort's runs over the tasks of that cohort completed in the window; with no completed task there is no figure.

A run's page shows the same figures for each AI step: its pool wait or `not pooled`, whether it started `fresh`, `continued` or `unknown`, and the first request of each fresh session (see [the Workflows view](ui-workflows.md)). Only numbers are read from the logs; no message text. The measures are listed in [runs](runs.md#time-spent-on-checks-and-workflow-steps).

## Claude Code named only in Archon's files

The wrapper needs to know which Claude Code executable to run. When `CLAUDE_BIN_PATH` is unset in the environment that starts hb and the executable is named only in Archon's own files, a launch with the pool on is refused, nothing is launched, and the message asks you to set `CLAUDE_BIN_PATH` to that executable in the environment that starts hb. When neither names it, the `claude` found on `PATH` is used. Codex is wrapped when `CODEX_BIN_PATH` names it.
