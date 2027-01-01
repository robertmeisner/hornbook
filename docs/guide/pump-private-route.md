# Hornbook guide: The pump on a private workflow remote

On [a private workflow remote](getting-started.md#a-private-workflow-remote), `hb pump` can start and watch your builds and grooms for a limited time. This page says how to start it, what stops it, how to recover and how to land by hand.

**Start it.** `hb brief` prints both commands with your own name:

```sh
hb pump --as claude:coordinator --detach   # keeps builds and grooms going up to its cycle limit
hb pump --as claude:coordinator --once     # tries one cycle
```

`--cycles N`, `--builds`, `--grooms`, `--total`, `--economy`, `--profile` and `--detach` work as they do on `origin`, and a profile the active release does not allow is refused as there. The cycle limit counts as on `origin` too: a change of the backlog can wake the pump early, and that extra cycle is not counted. When the limit is reached the pump ends; start it again for more. After an update of the release or of hb, the pump hands over to a new one with the cycles left, without an `hb start`. Commit the change of the release here first: the pump waits for that commit, up to 60 minutes. If that fails, its log says why and gives the command that starts it again ([Hand-over](pump-continuous.md#hand-over)).

**One fixed route.** The pump looks up the private remote once, when it starts, and works on that repository only. Before everything it writes or starts, it checks that the primary checkout, the remote's name and the place a push would go are still the same. The commands it starts check this once more themselves, just before they push, and so does each run when it records its result. Messages and records name the remote by its alias, never by its address. The steps inside a run do not get the route's key.

**What is refused.** These stop before anything is written, and the refusal names the command to use instead:

- `--land` and `--lane`: land by hand, as below.
- `--continuous`, also from login startup: the pump on this route always has a cycle limit.
- An active release, or the hb version that built it, that cannot hold a pump to one route: build and activate a release with a current hb (`hb upgrade --bump patch`), commit it to the private remote and start the pump again.

A run that an older hb version started is left alone. The pump names it once, with the `hb run --check <run-id>` command to run by hand, and goes on with other work.

**What stops it.** When the remote leads somewhere else, has a second push address, is no longer named by `workflowRemote`, or cannot be checked, the pump starts nothing new. It waits for the answers of starts already under way, exits with an error and prints one `NEEDS COORDINATOR:` line with the affected tasks, the cause and what to do. `hb brief` and `hb monitor status` show the same reason as the pump's end. Nothing is sent to the public repository or to the new address. Runs already going finish, but their results are recorded only once the route is back. The line, `hb brief` and `hb monitor status` name the tasks of these runs apart from the claimed builds that never started: `Runs of APP-1, APP-2 are still open: their results are held back until the route is back`. That includes a run that ended before its result was recorded.

A pump that waits to hand over after an update of the release or of hb does not end at once. It waits for the remote as well, up to 60 minutes from the change, and hands over when the remote can be verified again and the other conditions hold. If that does not happen in time, it ends with the `NEEDS COORDINATOR:` line of the hand-over, which names the cause and gives the command that starts the pump again ([Hand-over](pump-continuous.md#hand-over)).

**Recover.**

1. Put the remote and `workflowRemote` back as they were. `git remote get-url --all hb-private` and `git remote get-url --push --all hb-private` show where it leads; keep credentials out of shared logs.
2. Start the same pump again, as the same coordinator and from the same checkout. A build that was claimed but not started waits there, and the pump starts it once, at once. It also records the results that were held back; once a result is recorded, its task is no longer named. If you ran `hb run --check <run-id>` while the route was away, it was refused: run it again now, because the pump does not repeat it.
3. Do not start the named tasks by hand before that: a run started by hand is not held to the route.

Until the route is back, a new pump refuses and names every unfinished task and, apart, every task whose run is still open, also when `workflowRemote` was removed and `origin` would be used.

**When the change is meant.** The pump keeps the route, its unfinished tasks and its open runs in `monitor/pump-route.json`, in the state folder (`.hornbook/`) of the primary checkout, also after it ended normally. The same repository under another written form of its address, or a local repository folder that was moved or made again, counts as another route. After you moved the backlog to another remote on purpose, which is a separate migration, and no build from the old route is left, remove that file; the refusal prints its path. hb has no command that accepts a new route for the pump.

**Land by hand.** Take the finished tasks at VERIFY through one lane, as in [Landing on a private workflow remote](landing.md#landing-on-a-private-workflow-remote):

```sh
hb lane prep APP-1 APP-2
hb lane check
hb lane land --as claude:coordinator
```

This lands on the private integration branch. Only the owner publishes to `origin`, by hand.
