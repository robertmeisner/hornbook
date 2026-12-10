# Hornbook guide: Flow in hb brief

`hb brief` has a `flow` section that says how fast work starts and lands, how many tasks wait at VERIFY, roughly how many days the open work will take, and whether landing is the bottleneck.

A coordinator sees at a glance when builds start faster than landing can finish them, without counting receipts by hand. The section only reads: it comes from the backlog ledger's receipts and the tasks' current stages, in the same batch read as the rest of the brief.

**What it counts.** The three 24-hour windows that end at the brief's time (`--now`, else the clock):

- **started**: a task whose first `claim` receipt falls in a window. A task claimed again later does not count again.
- **landed**: a task whose first `verify` or `direct` receipt falls in a window, the moment its work is on the integration branch and it leaves VERIFY. A later verify receipt of the same task does not count again.
- each rate is the 3-day count divided by 3, rounded to a whole number per day.
- **open work**: the tasks now at READY, IMPLEMENTING, REVIEW and VERIFY.

**The line.** For example:

```
flow
  flow (last 3 days): started 50/day, landed 20/day; VERIFY 70, landing behind starts; estimate: about 5 days for 100 open tasks at 20/day
  bottleneck: landing (fewer landed than started 2 days running, VERIFY 70); land bigger batches (pump.lane in hornbook.json) or start fewer builds (hb pump --builds)
```

- `landing behind starts` is added when fewer tasks landed than started in the newest window.
- The estimate is an estimate: open work divided by the slower of the two rates, rounded up to whole days. When that rate is 0 there is none, and the line says which rate, for example `estimate: none (nothing landed in 3 days)`.
- The `bottleneck: landing` line appears only when fewer landed than started in each of the two newest windows and VERIFY holds more tasks than the landed rate per day. It names the two levers: land more tasks per lane (`pump.lane`) or start fewer builds (`hb pump --builds`).

**Under `--json`.** The same facts are the `flow` part: `started` and `landed` each with `perDay`, `total` and `windows` (newest first), `stages` (the open stages' counts), `open`, `verify`, `behind`, `bottleneck` and `estimate` (`days`, `open`, `perDay` and `rate`, or `none` with the reason).

**When it cannot be read.** A ledger history that cannot be read prints `unavailable: <reason>` under `flow`, and the rest of the brief still prints.

**The pump line.** When the brief reads the pump monitor, a `pump:` line follows the `monitor:` line. It gives the same pump state and reason as the monitor line, and for a pump that is working, idle, quota-held or stalled it adds how that pump was started:

```
pump: working (2 runs in flight: 1a2b 3c4d); builds 14, grooms 6, not landing (started without --land)
pump: idle (no run in flight); builds 14, grooms 6, landing
pump: stopped (ended: limit)
```

A stopped or unavailable pump shows only its state. The settings come from the pump's status file, `monitor/pump-status.json` in the state folder, which records `builds`, `grooms` and `land` as the pump was started (builds from the ledger's `parallel.max` when `--builds` was not given), and `hb monitor status --json` carries them as `settings`.

**The pump's warning.** A running pump reads these flow facts at most once an hour, and when they name landing as the bottleneck it prints one line, at most once per 24 hours:

```
NEEDS COORDINATOR: landing is the bottleneck: (fewer landed than started 2 days running, VERIFY 70); land bigger batches (pump.lane in hornbook.json) or start fewer builds (hb pump --builds)
```

The warning is advice: the pump goes on starting and landing as before. The time of the last warning is kept in the status file as `flowWarnedAt`, so a pump started again on the same checkout, for example after a release, stays quiet until the 24 hours have passed.
