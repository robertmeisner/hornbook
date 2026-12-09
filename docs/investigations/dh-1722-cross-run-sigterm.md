# DH-1722: a running build stopped when another run in the same Archon home ended

Issue #179: on 8 Dec 2026 run b97e7866 ended `failed` with "Process terminated (SIGTERM)" about 2 s after run 62062f7f
completed in the same engine home (Archon 0.17.2, both launched by `hb pump`). `hb run --check` recorded it as
`interrupted`.

## Result

**The sender is not proven.** Six bounded tries on 2026-12-09 did not reproduce the signal (see Reproduction). In each
try, a long bash-only run waited in a SIGTERM probe while a short run in the same engine home completed. Each probe
recorded `no signal`, and every long run ended `completed`. A code review of hb and of Archon 0.17.2 also found no route
that sends SIGTERM to another run's Archon CLI when a run ends (see Candidates). Following the groom note and incident
lesson 2, no fix was guessed. The task went back to the coordinator with a `coordinator:` item.

**Sender: unknown.** The coordinator chose option (a), item 1 under Recommendation, under the 80/20 rule (DH-1185). This record therefore states
that no sender was reproduced in 6 bounded tries, gives each reproduction command and its output, and leaves the sender
unknown; naming a sender is not required. A green-only regression test keeps the shared-home route as it is (see
Regression test).

Nothing visible changed. No source, guide or behaviour was edited, so `docs/guide/runs.md` stays as it is.

## Where the record comes from

The "Process terminated (SIGTERM)" failure text comes from the Archon CLI's own `process.once("SIGTERM")` handler. That
is function `Lre`, near byte offset 113319522 of the compiled `archon-linux-x64` 0.17.2. It marks the run failed and
exits. So the CLI process of b97e7866, which is its own session and group leader as hb launches it, received SIGTERM,
either to its pid or to its group. The signal did not come from a node timeout inside that run: that sends SIGTERM to the
node's own group, and the run records a node timeout, not a process termination.

## Candidates

Each candidate has one line of evidence. "Own child" means that the target is a `ChildProcess` handle the sending
process started itself, or that process's own group.

### hb

| Candidate | Site | Evidence it is not the sender |
|---|---|---|
| Supervisor stop (spend limit) | `src/detach.mjs:673` → `:597` `endTree(child)` | It targets the supervisor's own Archon child only. It writes `hb: stopped:` first, which would make `hb run --check` record `stopped`, but the issue's run was recorded `interrupted`. |
| Supervisor stop (cancel client) | `src/detach.mjs:575-579` → `:597` | It needs a request with this run's `runId` and a 48-hex challenge, and it targets its own child. A cancel would leave the run `cancelled`, not `failed` with "Process terminated". |
| Supervisor read timeouts | `src/detach.mjs:503`, `:690` | `endTree(c, { graceMs: 0 })` sends SIGKILL, not SIGTERM (`components/backlog/lib/process-tree.mjs:44`), to its own `workflow get` reader. |
| `endTree` itself | `components/backlog/lib/process-tree.mjs:39-41` | It signals `-pid` and `pid` of the handle it is given, and only while that group or child is alive. No caller passes a pid read from a record. |
| Foreground launch stop | `src/archon.mjs:3204`, `:3227` | Its own child only, on that command's own SIGINT/SIGTERM or naming timeout. The pump launches detached, not foreground. |
| `hb` wrapper signal forward | `bin/hb.mjs:910` | It forwards only to its own child, on its own signal. |
| `hb ui` console / hub `archon serve` | `src/archon.mjs:5638-5672`, `src/ui.mjs:246` (`endImpl = endTree`) | It ends only the `archon serve` child it started. `archon serve` in turn signals only its own server child. Neither knows a run CLI's pid. |
| `hb ui` readers and own-run reads | `src/ui-reads.mjs:63-106`, `src/ui-own-runs.mjs:49` | They end their own worker or reader children (SIGTERM via `child.kill()` or SIGKILL via `endTree` with grace 0). |
| Setup supervisor | `src/setup-supervisor.mjs:30` | `endTree(child, { graceMs: 0 })` sends SIGKILL to its own setup child. |
| jev reads | `components/backlog/lib/jev.mjs:93`, `:99` | SIGKILL with grace 0, to its own reader. |
| Workflow gate | `components/workflows/.shared/gate.mjs:178`, `:222-223` | It sends SIGTERM to its own check child, or to `-process.pid`, which is the gate's own group inside its own node. It runs inside a node of the run, not in another run. |
| Heavy check runner | `components/backlog/lib/heavy-check-run.mjs:127-134` | It signals its own group and its recorded children, inside its own node. |
| Probe | `src/probe.mjs:431` | SIGKILL to its own child. |
| Liveness checks by recorded pid | `src/task-launch.mjs:18`, `src/archon.mjs:517`, `components/backlog/lib/jev.mjs:580`, pump and quota handoff | These are `kill(pid, 0)` probes only and send no signal. No hb code kills a pid read from a record. |
| Post-run recording of the short run | `src/archon.mjs:4024` `checkRun` → `:3897` `recordPieces`; `src/limits.mjs:193` | These read `workflow get` and write ledger lines. Spend is checked against the launch-time `dayBefore` snapshot, so the end of another run cannot push this run over a limit. This route was exercised live in tries 2-6. |

### Archon 0.17.2 (compiled bundle; read only)

| Candidate | Evidence it is not the sender |
|---|---|
| Node command cleanup (detached posix, class `hEe`) | It records the node's own process group and ends it with SIGKILL. |
| Lifeline `IFS= read -r line \|\| kill -s KILL -- "-$1"` and setup `kill -KILL 0` | Both send SIGKILL, not SIGTERM, and only to the node's own group. |
| Node timeout (`vEe`) | SIGTERM to the node's own group, and the run would record a timeout. |
| Cancel/abandon via the live-owner socket (`_B(runId)`) | It addresses one run by id. With a lease it sends SIGKILL to `-pid` (`Yor`), and the SIGTERM path `Xor` runs only without a lease ack. The run would end `cancelled`/`abandoned`. |
| `archon serve` / home server record | It signals only its own server child. The server record seen (pid 1589225) is stale: no live process holds it. |
| Provider plugins (`{detached: true}`) | They are spawned in their own groups and ended by their owning run. This was not exercised: bash-only runs have no provider (see "Not checked"). |
| Dispatch | Runs are foreground and CLI-owned (`defaultWorkflowDispatch: "foreground"`). No home daemon owns or ends run CLIs. |

### Outside both

The reporter's host process supervisor, any renice or cleanup helper, and an OOM or session teardown on the host
cannot be seen from this repository or from a scratch home. Of these, only an outside `kill` or a session teardown would
deliver SIGTERM. The OOM killer sends SIGKILL.

## Reproduction

All runs used a scratch folder `/tmp/hb-dh1722-*` (removed afterwards), with `ARCHON_HOME` set to a scratch base. The
engine home is `<scratch>/<base>/hornbook-engines/<version>`. Every node was bash only. No model ran.

The probe is the long run's only node. It blocks SIGTERM with `pthread_sigmask` before it waits, so a SIGTERM to its
group is captured and not lost. It records the sender's pid and command line from `si_pid`. It ends when a release file
appears:

```python
import os, signal, sys
out, release = sys.argv[1], sys.argv[2]
signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM})
open(out + '.ready', 'w').write(str(os.getpid()))
while True:
    info = signal.sigtimedwait({signal.SIGTERM}, 0.2)
    if info:
        try: cmd = open(f'/proc/{info.si_pid}/cmdline', 'rb').read().replace(b'\0', b' ').decode()
        except Exception as e: cmd = repr(e)
        open(out, 'w').write(f'SIGTERM from pid {info.si_pid}: {cmd}\n'); sys.exit(143)
    if os.path.exists(release):
        open(out, 'w').write('no signal\n'); sys.exit(0)
```

The probe's mask covers the node's own process only. A SIGTERM sent to the Archon CLI itself would not reach the probe,
but it would end the CLI and fail the long run with "Process terminated (SIGTERM)". So the long run's final status
covers that case: a `completed` long run means the CLI received no SIGTERM.

**Try 1: plain Archon.** Two detached `archon workflow run` launches in one scratch home, long (probe) first, then short
(`echo`). The short run completed. The probe wrote `no signal` after release, and the long run completed.

**Tries 2-6: the hb route.** `repro2.mjs` builds a fixture project with the real Archon 0.17.2 binary, installed as a
release the way `test/release-fixture.mjs` does. It launches both runs with `launchDetached` (the route that `hb run
--detach` and the pump use): `hornbook-selftest` is the long probe, and `hornbook-groom` is `sleep <s>; echo short done`.
It waits for the probe to be ready, then waits for the short run's supervisor to exit, so the short run's post-run
`checkRun` recording has finished. It watches for 10 s, releases the probe, waits for the long supervisor, and reads both
statuses:

```
cd $S; HB_TEST_TMP=$S/test-tmp ARCHON_HOME=$S/hbbase node repro2.mjs <worktree> worktree <long-first|short-first> <shortSecs>
```

Try 2 (worktree, long first; long run 6f191b94) and an additional `--no-worktree` launch (long run 404b5d7c) both wrote
`no signal`, and the long run completed. The `--no-worktree` short launch was refused ("This worktree is in use"), as
hb refuses a second run in one checkout, so that launch is not counted as a try. Tries 3-6 printed:

```
{"tag":"worktree-long-first-3209356","long":"1f8e0c08-…","short":"f14f5222-…","shortStatus":"completed","shortEnded":"2026-12-09T20:46:46.415Z","probeBeforeRelease":null,"probe":"no signal","longStatus":"completed"}
{"tag":"worktree-short-first-3235529","long":"09f2f9c5-…","short":"13444318-…","shortStatus":"completed","shortEnded":"2026-12-09T20:47:29.616Z","probeBeforeRelease":null,"probe":"no signal","longStatus":"completed"}
{"tag":"worktree-long-first-3262973","long":"f657578d-…","short":"219ef4f3-…","shortStatus":"completed","shortEnded":"2026-12-09T20:48:04.277Z","probeBeforeRelease":null,"probe":"no signal","longStatus":"completed"}
{"tag":"worktree-short-first-3286832","long":"6754f21f-…","short":"541ceef1-…","shortStatus":"completed","shortEnded":"2026-12-09T20:48:43.477Z","probeBeforeRelease":null,"probe":"no signal","longStatus":"completed"}
```

The bound was six tries: two launch routes, both orders, and short runs of 0 s and 8 s. All seven probe outputs read
`no signal`. Every started process (19 recorded PIDs: launchers, Archon CLIs and supervisors) was checked ended with `ps
-p` before the scratch folder was removed.

## Not checked

- **Claude provider steps.** This task allows no model or paid runs. A provider plugin's spawn, or its exit, is the main
  Archon path these bash-only runs could not reach.
- **The reporter's host.** Its process supervisor, any renice or cleanup helper, and its session around
  01:52:55-01:52:58Z on 8 Dec 2026.
- **The supervisor log of b97e7866.** It would show any `hb: stopped:` line and the last heartbeat before the signal.
- **A real hornbook-task run's `recordPieces`.** These tries recorded the short run's end through `checkRun` with
  fixture workflows, not with a full task's artifacts.

## Regression test

`test/dh-1722-cross-run-signal.test.mjs` runs the tries 2-6 route as one test. It launches the long probe run and then
the short run with `launchDetached` in the test's own ARCHON_HOME (from `test/temp-root.mjs`, removed at exit). It links
the pinned Archon instead of copying it. It waits on the probe's ready file and then on the short supervisor's exit,
releases the probe, and waits for the long supervisor's exit. It then asserts that the probe saw no SIGTERM and that
`archon workflow get <run> --json` reports `completed` for both runs. Finally it checks that every supervisor it started
has ended. It skips when the pinned Archon is not cached or python3 is missing.

- `node --test test/dh-1722-cross-run-signal.test.mjs`: pass, 1 test, about 19 s.
- Check that the test can fail: a throwaway copy whose short run sends `kill -TERM` to the long probe's pid (a process
  the test started) failed with `the long run received a SIGTERM while the short run ended`, `actual: 'SIGTERM from pid
  739034: '`. The copy was deleted.
- The test cannot be red on unchanged source, because no defect was reproduced. That is the coordinator's option (a).

## Recommendation for the coordinator (decided: option 1)


Acceptance criteria 1, 3 (the red half) and 4 need a reproduced sender, and none was found in the bounded tries.
Options:

1. Narrow AC 1, 3 and 4 to this record and its `no signal` evidence. If wanted, add a green-only regression test that
   runs two bash-only hb launches in one scratch home and asserts that the long run completes.
2. Obtain the reporter's evidence first: the supervisor log and `runs.jsonl` lines for b97e7866, and the host's process
   and session events at 01:52:55-58Z. That would place the sender at Claude-provider or host level.
3. As a structural guard regardless of the sender, give each concurrent run its own engine home. That is a design
   change for a new task, not this one.
