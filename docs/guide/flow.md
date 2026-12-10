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
