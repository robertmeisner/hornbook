# Hornbook guide: Project events

Several chats can work on one project. Each one needs to learn what happened while it was closed, without taking those updates away from the other chats. The project event feed keeps what happened, and every chat reads it from a bookmark of its own.

## Event feed

The feed is `monitor/events.jsonl` in the state folder (`.hornbook/`) of the project's primary checkout, so every linked checkout of the project (`git worktree`) shares one feed and no other project sees it. hb finds the primary checkout as it does for a private workflow route, including a repository made with `--separate-git-dir` (see [Private workflow remote](tasks.md#private-workflow-remote)), and checks that it owns the repository's Git directory; when it cannot, the command is refused rather than guessing. Each line is one event: its `seq` number, its time `at` and only the fields `kind`, `state`, `previous`, `run`, `workflow`, `task`, `verdict`, `route`, `reset`, `cycle` and `detail`, each a short string (at most 200 characters), a number, `true`, `false` or `null`. Any other field, and any nested value, is dropped when the event is written, so the feed never carries a prompt, an environment value or a command line. The project's monitor writes the feed; there is no command that appends to it.

Each chat names itself as a consumer, `<host>:<name>` of letters, digits, `_` and `-` (for example `claude:chat-2`), and hb keeps its bookmark in `monitor/cursors/<host>%3A<name>.json`: the last event it saw and the byte offset after it. The bookmark can also store the unread count and how far hb counted, so later pages only need to count new arrivals. If two deliveries overlap, the slower one cannot move the bookmark back. A read takes only the feed's bytes after that offset, and moves only that consumer's own bookmark, so one chat reading never hides an event from another. The bookmark moves only after the page has been written out, so a chat closed or a command stopped before the output arrives sees the same page again on its next read. `monitor/.gitignore` holds `*`, so the feed and the bookmarks never show in `git status` and never stop `hb release`.

```bash
hb events read --consumer claude:chat-2
hb events wait --consumer claude:chat-2
```

- `hb events read --consumer <host>:<name> [--json]` prints the events this consumer has not seen, oldest first and at most 50, one line each (`<seq> <at> <kind> <field>=<value> ...`), then `MORE: <n> unread` when more wait; read again for the next page. A consumer with no bookmark gets the last 20 events, so a new chat starts with recent context and never pages through old history. `--json` prints the events, the count still unread and the new bookmark.
- `hb events wait --consumer <host>:<name> [--max <minutes>] [--every <seconds>]` waits for new output. With a bookmark and unread events it prints them at once, as read does. A consumer with no bookmark first sets its bookmark at the feed's end and prints nothing older, so it wakes only on new output. It then checks the feed's size every `--every` seconds (10) until events arrive or `--max` minutes (30) pass, never sleeping past `--max`; an event that arrives once `--max` has passed stays unread for the next read or wait, and always ends with one `RESULT: <n> new` or `RESULT: none` line and exit 0. Run it in the background on a host that wakes you when a command ends; when it ends, act on what it printed and start it again.

A malformed consumer name, or a project whose Git common directory cannot be found (for example a folder outside Git), is refused with exit 1 and nothing written. A missing feed reads as empty, and a bookmark past the feed's end counts as none.

## Pump monitor

`hb pump` stops at its cycle limit, on an error or when its terminal closes, and no chat may be open to notice; `hb pump --continuous` has no cycle limit but still stops on an error or a closed terminal ([A pump with no cycle limit](pump-continuous.md)). `hb monitor` is one detached process per project that watches the pump without acting on it: it names the pump's state, writes each change to the event feed above, and goes on after the terminal or chat that started it closes, until `hb monitor stop` or the machine stops. Start the monitor manually after a machine or WSL restart, even if [login startup](startup.md) resumes the pump.

```bash
hb monitor start --as claude:coordinator
hb monitor status
hb monitor stop --as claude:coordinator
```

- `hb monitor start --as <host>:<name> [--every <seconds>] [--wait <seconds>]` first asks the project's monitor socket; when a monitor answers it prints `monitor already running (process <pid>)` and exits 0, from the primary checkout or any linked `git worktree`, so a project has one monitor. Otherwise it starts the monitor in its own session, outside the starting command's process tree, with its output in `monitor/monitor.log`, and waits up to `--wait` seconds (15) for the monitor to say it holds its socket: then it prints `monitor started (process <pid>)` and exits 0, even while the monitor's first reads still run; when a monitor started at the same moment took the socket first it prints `monitor already running (process <pid>)`, else `monitor did not start: <last log line>` and exits 1. `--every` sets the poll interval (60 seconds), for tests.
- `hb monitor status [--json]` says `monitor: running (process <pid>), last poll <time>` (the `lastPollAt` of `monitor/monitor.json`) or `monitor: not running`, then classifies the pump itself, whether or not a monitor runs: `pump: <state>: <reason>`, one `hold unknown: <workflow>` line per hold the pump could not read, the last completed cycle and the last delivery output. `--json` gives the same as one object. It is a read: an agent session not yet oriented on the active release runs it after the read-only notice, as it runs `hb events read`, while `hb monitor start` and `hb monitor stop` still need `hb start` first.
- `hb monitor stop --as <host>:<name>` asks the monitor over its socket to end and waits until it no longer answers: `monitor stopped (process <pid>)`, or `monitor not running`. The request carries a key only the monitor's own `monitor/monitor.key` (readable by its owner alone) holds; it never signals a process id, and the key never reaches the feed or the log.

The pump's state is the first of these that applies:

| State | When |
| --- | --- |
| `unavailable` | The lock probe fails, the status file is present but unreadable or of an unknown schema, a pump holds the lock but has no status file, or the holder is not the pump the status file names (a new pump that has not written its status yet). |
| `stopped` | No pump holds the lock. The reason is `ended: limit`, `ended: error`, `handoff not taken up`, `gone without ending in phase <phase>` (killed, terminal closed, WSL stopped) or `no pump has run`; a `handoff` under 5 minutes old is `working` instead, while the next pump starts. A continuous pump, or one whose hb state read, wait or `parallel.max` read failed, never reads `ended: limit`: it ends with `ended: error`. |
| `stalled` | A holder whose cycle is older than the larger of 3 intervals and 10 minutes, unless its landing is younger than the release's check limit plus 10 minutes. |
| `working` | A holder with a run in flight (Archon says `running` or `pending`; a paused or finished run is not) or a landing. |
| `quota-held` | A holder with a held route, named with its reset. |
| `idle` | A holder with none of the above. |

A cycle's age runs from the status file's `lastCycleAt`, or from `startedAt` before the first cycle ends; the interval is `intervalMs`, or 60 seconds while it is null; a handoff's age runs from `phaseAt`. Each `held` entry with a route is one hold, keyed by workflow and route, its reset the entry's `until` (none for a credits hold); an entry the pump could not read is no hold and status lists it as `hold unknown: <workflow>`. For `hold` events the monitor keeps the last holds a pump verified: a new pump's status before its first completed cycle (after a release handoff, say) and an unreadable status leave them as they were, and a hold is released only by a status written after a completed cycle that no longer holds it and whose `holdsRead` (stamped with that cycle's `lastCycleAt`) shows the cycle read that workflow's holds over that route. A cycle that skipped the hold read (its runs were unreadable, say), failed it (an unknown entry), or comes from a pump that writes no `holdsRead` keeps the hold, and so does the monitor's own `quota-held` state.

The pump probe only connects to the pump lock and reads the holder's process id; it never listens. No listener means no holder; a connection accepted with no process id within 2 seconds is a holder whose process id is unknown (a busy pump); any other error makes the state `unavailable`.

Every 60 seconds the monitor reads only the status file and probes the lock. It reads the project's runs and the lane (each known Archon home's run list, without saving a listing or reading any run's detail) only when the status's `phase`, `lastOutput`, `landingSince` or `held` changed, and otherwise at most every 5 minutes. Its first read is a baseline: one `monitor` event with state `started` and the pump's state as its detail, and no run, lane or hold event. Later it appends a `pump` event for a state change (state, previous state, reason, cycle), a `run` event for a run not in the previous read or whose Archon status changed, a `lane` event for a lane stage change, and a `hold` event (`held` or `released`, workflow, route, reset) for each hold added or released, whatever the pump's state, so a held route beside running work is said on its own while the pump stays `working`. Each poll writes `monitor/monitor.json` (pid, startedAt, lastPollAt, release). A read that fails is said once in the log and as one `unavailable` event with state `failing`, and its recovery once with state `recovered`; a failing runs or lane read is retried at most every 5 minutes. An event the feed cannot take waits and is appended, once and in order, at the next poll the feed takes it. `hb monitor stop` adds a `monitor` event with state `stopped`.

The monitor only reads Archon, Git and the state folder; it writes only under `monitor/`. It never starts, stops or changes the pump, a workflow, a route or a run, and it keeps running on the release it started on: after a release, stop it and start it again to take the new one.

## Waiting from a chat

A chat learns of new output while it is open by keeping a wait running in the background, and catches up after it was closed by reading from its bookmark. A wait's end can arrive after the chat closed, and then nobody sees what it printed, so each chat uses two consumer names of its own:

- the read name `<host>:<name>` (for example `claude:chat-2`), which delivers: the chat reads its events with `hb events read --consumer <host>:<name>`;
- the wake name `<host>:<name>-wake` (for example `claude:chat-2-wake`), which only signals: the chat waits on it with `hb events wait --consumer <host>:<name>-wake --max 60`.

A name ending in `-wake` is a wake name and nothing else: no chat uses one as its read name, so no wait ever moves a bookmark that some chat reads with.

```bash
hb events read --consumer claude:chat-2-wake      # chat start: sets the wake bookmark; its output is only a signal
hb events read --consumer claude:chat-2           # chat start: reads, and the first read sets the read bookmark; again while it ends in MORE
hb events wait --consumer claude:chat-2-wake --max 60   # in the background while the chat is open
```

At chat start, first read once with the wake name and ignore what it prints: that sets the wake bookmark before anything else, so an event that arrives after the read below and before the first wait still ends that wait at once. Then read with the read name and act on it. A read prints at most 50 events and ends with `MORE: <n> unread` when more wait, so read again with the read name, acting on each page, until a read prints no `MORE:` line; only then start the wait. While the chat is open, keep `hb events wait --consumer <host>:<name>-wake --max 60` running as the host's background command (Claude Code's background command; Codex's background or yielded command). The end of a wait is only a signal, whether it printed events or `RESULT: none`: read with `hb events read --consumer <host>:<name>` page by page until no `MORE:` line, act on what it prints, and start the wait again. The wake name never stands in for the read name: what a wait printed is never taken as read, because only the read name's bookmark says what the chat has seen, and the wake bookmark may be ahead of it.

A wait that ends after the chat closed is lost harmlessly: its events are still unread under the read name. Nothing is pushed into a closed chat, and no host is assumed to wake one. On reopening, the chat does as at chat start: one read with the wake name, then reads with its read name until no `MORE:` line, which prints everything it has not seen, then starts the wait again.

`hb brief` names the monitor in one line, so a new chat sees at once whether one runs: `monitor: running (process <pid>), pump <state> (<reason>), last cycle <time>, last output <kind> <ref> at <time>` (`none` where there is none yet), `monitor: not running; start it with hb monitor start --as <you>`, or `monitor: unavailable (<reason>)` when the read fails or the socket does not answer with a process id. It is the read `hb monitor status` makes, using the brief's own run list, and `hb brief --json` carries it as `monitor`. The brief never starts the monitor; start it with `hb monitor start --as <host>:<name>` when the line says it is not running.
