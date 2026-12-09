# DH-1567: where opening Tasks and selecting a task spend their time

Selecting a task on the Tasks view of `hb ui` sometimes took many seconds: one sample showed 11.56 s, and an unselected List 4.5 s. This report traces the Tasks route in-process with the real installed task script, read through the page's worker (`runScript`), on this repository's own ledger. It covers cold and repeat selections, Board and List, quiet and during a ledger refresh. It times each phase: queue wait, `show`, `findings`, `history`, the runs scan, the render and the run counter. It names the cause and what DH-1567 changed.

**Answer in short.** A selection made while the page refreshed its ledger waited behind the refresh's `report` read in the project's one serial reader worker: 10.2 to 16.7 s of queue wait before `show` started, against 0.1 to 0.2 s for each of the pane's own reads. That matches the 11.56 s sample. DH-1567 runs a refresh's reads in a second worker, so the same selection took 0.54 to 0.64 s during a refresh. The pane also no longer waits for its `findings` and `history` reads beyond `paneWaitMs` (default 1 s) after `show` answers: it shows a loading note and reloads itself in 5 s. What remains is the cold worker's first model build, 7.6 to 14.6 s at this load, which is the task script's own cost (DH-1505) and outside this task. The runs scan (0 to 34 ms), the render (2 to 211 ms, most of it the Board's date scan) and the run counter (bounded at 3 s and run beside the route) are not causes.

## Setup

- **Machine.** This WSL machine: 20 cores, Node v24.22.2. The 1-minute load was 16.7 to 28.2 during the traces below (an earlier quiet trace ran at load 3.6). It was recorded, never controlled.
- **Code.** Before: the source of commit `6fb03590a` (the claim baseline `fbae847` plus the red test only), exported to a scratch folder. After: commit `989a3e121` of this task's branch.
- **Ledger.** This repository's `refs/remotes/origin/hb/backlog`. The before trace read `d258cbe91611` and refreshed to `82a49c70995e`; the after trace read `6caee0c9972f` and refreshed to `9fcfa1f9e2fd` (the ledger moved between the two traces). The selected task is DH-1562.
- **Date.** 2026-12-05.
- **Not run.** The shared dashboard stayed stopped, and no persistent UI was started. Metrics workers (issue 158) were not running; they add CPU load to a real page but no queue wait in the task reader worker, so they are a separate cause.

## Method

The trace drives `TASKS_VIEW.route` from `src/ui-tasks.mjs` with `pageReader` over `runScript` from `src/ui-reads.mjs`, one worker per project, as `openUi` does. It records when each read was sent and answered. The worker answers one read at a time, so a read starts when the read before it on the same worker answered: its queue wait is that start less its send time, and its own time is its answer less its start.

Each selection starts from a worker warmed on the pinned revision with a `list` read, as after the page's start reads. A cold selection ends that worker first. A selection during a refresh first sends the refresh's reads in the order `src/ui-project.mjs` sends them, a `report` read and then the warm views' reads of the new revision, through the refresh's worker (the project's one worker before DH-1567, its second worker after). Each case times the first route call and an immediate repeat (every read answered from the page's memory, so the repeat is the render), then the runs scan (`taskRuns`) and the Board's date scan (`readCreated`) on their own.

Command, from this worktree, with `<src>` the `src` folder of the code under test:

```
node /tmp/hb-dh1567-trace/trace.mjs <src> <this worktree> DH-1562 'refs/remotes/origin/hb/backlog~1'
```

The trace script:

```js
// DH-1567 phase trace: the Tasks route of hb ui driven in-process with the real installed task script (runScript, one
// worker per project) against a checkout's own ledger. Usage: node trace.mjs <src dir> <checkout> <task id> <refresh ref>
import { performance } from 'node:perf_hooks';
import { execFileSync } from 'node:child_process';
const [src, dir, id, older] = process.argv.slice(2);
const reads = await import(`${src}/ui-reads.mjs`);
const { runScript, pageReader, endReaders } = reads;
// After DH-1567 a refresh reads through the project's second worker, as src/ui-project.mjs refreshProject does.
const aside = reads.aside ?? ((project, over = {}) => Object.defineProperty({ ...project, ...over }, 'worker', { get: () => project.worker, set: (w) => { project.worker = w; } }));
const { TASKS_VIEW } = await import(`${src}/ui-tasks.mjs`);
const { taskRuns } = await import(`${src}/ui-workflows.mjs`);
const { readCreated } = await import(`${src}/ui-board.mjs`);
const rev = (ref) => execFileSync('git', ['rev-parse', ref], { cwd: dir, encoding: 'utf8' }).trim();
const ledger = rev('refs/remotes/origin/hb/backlog');
const refreshLedger = rev(older);
const ms = (n) => Math.round(n);
const log = [];
// Records when each read was sent and answered; the worker answers one read at a time, so a read starts when the one
// before it was answered: its queue wait is that start less its send, and its own time is its answer less its start.
function timed() {
  const reads = [];
  const run = (project, args, opts) => {
    const r = { args: args.filter((a) => a !== '--no-fetch' && a !== '--ref' && a !== ledger && a !== refreshLedger).join(' ') + (args.includes(refreshLedger) ? ' @refresh' : ''), sent: performance.now() };
    reads.push(r);
    const p = runScript(project, args, opts);
    r.worker = project.worker;
    return p.then((v) => { r.done = performance.now(); return v; });
  };
  const table = () => {
    const rows = [...reads].sort((a, b) => a.done - b.done);
    const prev = new Map();
    const ids = new Map();
    return rows.map((r) => {
      const start = Math.max(r.sent, prev.get(r.worker) ?? -Infinity);
      prev.set(r.worker, r.done);
      if (!ids.has(r.worker)) ids.set(r.worker, ids.size + 1);
      return { read: r.args, worker: ids.get(r.worker), queue: ms(start - r.sent), own: ms(r.done - start) };
    });
  };
  return { run, table, reads };
}
const projectAt = () => ({ key: 'hornbook', name: 'hornbook', dir, ledger, needsYou: [], agentQueue: [] });
async function route(project, read, query) {
  const t = performance.now();
  const body = await TASKS_VIEW.route({ project, parts: ['p', 'hornbook', 'tasks'], query: new URLSearchParams(query), ctx: { now: Date.now() }, read });
  return { ms: ms(performance.now() - t), bytes: body.length, loading: body.includes('pane-loading') };
}
async function selection(label, query, { refresh = false } = {}) {
  const project = projectAt();
  const tr = timed();
  const read = pageReader(tr.run);
  // A warm worker on the pinned revision, as after the page's start reads.
  await read(project, ['list', '--ref', ledger, '--no-fetch']);
  if (label.startsWith('cold')) { await endReaders([project]); project.worker = null; project.reads = new Map(); tr.reads.length = 0; }
  let refreshing = null;
  if (refresh) {
    // The refresh's reads, in the order src/ui.mjs sends them: report, then the warm views' reads of the new revision.
    const next = aside(project, { ledger: refreshLedger });
    refreshing = (async () => { await tr.run(aside(project), ['report', '--now', new Date().toISOString()]); await Promise.all([['list'], ['list', '--all'], ['optimise', 'list'], ['decision', 'list']].map((a) => read(next, [...a, '--ref', refreshLedger, '--no-fetch']))); })();
    await new Promise((r) => setTimeout(r, 5));
  }
  const first = await route(project, read, query);
  const repeat = await route(project, read, query);
  await refreshing;
  const runsT = performance.now(); taskRuns(project, id, { now: Date.now() }); const runsMs = ms(performance.now() - runsT);
  const datesT = performance.now(); readCreated(project); const datesMs = ms(performance.now() - datesT);
  log.push({ label, query, first, repeat, reads: tr.table(), runsMs, datesMs });
  await endReaders([project]);
}
const board = `task=${id}`;
const list = `layout=list&task=${id}`;
await selection('cold Board', board);
await selection('cold List', list);
await selection('warm Board', board);
await selection('warm List', list);
await selection('warm Board during refresh', board, { refresh: true });
await selection('warm List during refresh', list, { refresh: true });
console.log(JSON.stringify({ ledger, refreshLedger, id, log }, null, 1));
```

## Phase trace before DH-1567

Times in milliseconds. Queue and own times are for the selection's own reads; "Route" is the first request, "Render" the repeat request with every read in memory. Load 19.5 for the quiet cases, 17.4 during refresh.

| Case | Route | Model build | Queue before `show` | `show` | `findings` | `history` | Render | Date scan | Runs scan |
|---|---|---|---|---|---|---|---|---|---|
| Cold Board | 10,331 | 10,095 (`list`) | 10,056 | 0 | 0 | 0 | 208 | 171 | 0 |
| Cold List | 10,504 | 10,465 (`list`) | 10,432 | 1 | 0 | 0 | 8 | 221 | 0 |
| Repeat Board | 664 | — | 0 | 139 | 190 (queue 117) | 117 (queue 291) | 178 | 152 | 0 |
| Repeat List | 442 | — | 0 | 159 | 140 (queue 133) | 113 (queue 242) | 4 | 197 | 0 |
| Board during refresh | 10,704 | 10,239 (`report`) | 10,213 | 120 | 112 | 97 | 142 | 131 | 0 |
| List during refresh | 17,116 | 16,723 (`report`) | 16,697 | 141 | 138 | 114 | 2 | 90 | 0 |

In the cold cases the pane's reads answer in about 1 ms once the worker holds the model; the whole wait is the worker's first model build. During a refresh the selection's `show` waits the whole `report` read, which builds the newer revision's model, and the refresh's own `list` reads of the new revision then wait behind the selection.

An earlier trace at load 3.6 gave the same shape: cold Board 7,637, cold List 9,425, Board during refresh 12,652 (behind a 12,245 `report`), List during refresh 11,600 (behind 11,241).

## Phase trace after DH-1567

Load 16.7 to 28.2.

| Case | Route | Model build | Queue before `show` | `show` | `findings` | `history` | Render | Date scan | Runs scan |
|---|---|---|---|---|---|---|---|---|---|
| Cold Board | 14,558 (full pane) | 14,167 (`list`) | 14,079 | 1 | 0 | 0 | 211 | 203 | 0 |
| Cold List | 11,978 (full pane) | 11,915 (`list`) | 11,858 | 0 | 0 | 0 | 7 | 124 | 0 |
| Repeat Board | 600 | — | 0 | 156 | 144 (queue 124) | 104 (queue 244) | 170 | 144 | 0 |
| Repeat List | 450 | — | 0 | 193 | 126 (queue 168) | 92 (queue 270) | 3 | 135 | 0 |
| Board during refresh | 644 | 14,270 (`report`, second worker) | 0 | 175 | 155 | 119 | 178 | 141 | 0 |
| List during refresh | 538 | 18,121 (`report`, second worker) | 0 | 199 | 187 | 119 | 3 | 151 | 0 |

During a refresh the selection now reads on the page's worker while the `report` read and the new revision's reads run in the second worker. The cold cases still pay the first model build; their panes are full, because the wait for `findings` and `history` is counted from the `show` answer and both answer within 1 ms of it.

### The other phases

- **Runs scan.** `taskRuns` read 0 ms here, since this worktree has no `runs.jsonl`. On a synthetic journal of 2,000 rows with 50 KB records it took 34 ms, then 32 ms, because it reads at most `LIMITS.taskRuns` (100) verdict rows.
- **Render.** The repeat request, every read in memory: 2 to 8 ms on List, 142 to 211 ms on Board, of which the Board's date scan (`readCreated`) is 90 to 221 ms.
- **Run counter.** Not run live: a live count starts Archon against the person's own home folder and writes saved listings. It is bounded by `countMs` (3,000 ms) and runs beside the route in `src/ui.mjs`, so it never adds to the route's time.

## Cause

1. **Supported: a selection queued behind a refresh.** The page had one serial reader worker per project, and a ledger refresh sent its `report` read, a full model build of the newer revision, into that same worker. A selection during the refresh waited 10.2 to 16.7 s before its `show` read started. The 11.56 s sample and the 4.5 s unselected List are consistent with a request arriving part-way through such a read.
2. **Remaining, outside this task: the cold model build.** The first read in a new worker builds the ledger model, 7.6 to 14.6 s at this load. That is the task script's read cost DH-1505 measured; changing `hb task` read commands is excluded here.
3. **Not causes.** The pane's own reads (0.1 to 0.2 s each, warm), the runs scan, the render, the Board's date scan and the run counter.

## What changed

- `src/ui-reads.mjs`: a project can have a second worker (`aside`), used by a refresh. After the swap to the new revision the page adopts it (`adoptAside`), and the old worker ends once its pending reads answer. `fromMemory` takes optional reads with a wait bound counted from the needed reads' answer; a read still pending then reads as missing.
- `src/ui-project.mjs`: the refresh reads `report` and the new revision's reads through the second worker and adopts it at the swap.
- `src/ui-tasks.mjs`: the pane renders from `show` and waits for `findings` and `history` at most `ctx.limits?.paneWaitMs ?? 1000` ms. A pending `findings` read leaves out the Code-review advice section and its entry in the empty line; a pending `history` read keeps the History heading with one loading line; either adds `<meta http-equiv="refresh" content="5">`. The reads keep the page's `--ref` revision.
- `test/ui-task-pane-wait.test.mjs`: Board and List with held reads, the full pane after release, the guard test, and the queue test with an injected `fork`.

## Caveats

- The trace's refresh reads used `origin/hb/backlog~1` as the new revision, not the revision its `report` read names, so the refresh's `list` read built a second model. In a real refresh the two are the same and that `list` read is quicker. It does not change the selection's queue wait, which ends with `report`.
- Load was high and uncontrolled, and both traces ran once per case.
- Timings on the integrated revision and a look at the pane in a browser are for the coordinator after integration.

## Timings on the integrated revision

- **Measured by.** The coordinator, on 2026-12-05, on this WSL machine.
- **Code.** Integration commit `d985b7ddf`, served by release hornbook-0.12.381, which activated at `897ed381`.
- **Ledger.** Pinned at `553c521a04ce`.
- **Load and repeats.** Machine load was not recorded. Each case ran once.
- **Raw files.** The raw trace and browser summary are not in the repository.

Times in milliseconds.

| Layout | In-process first worker | In-process repeat | First-worker model build (`list`) | Live first TTFB | Live repeat TTFB |
|---|---|---|---|---|---|
| Board | 13,364 | 638 | 12,434 | 5,579 | 4,973 |
| List | 16,161 | 67 | 16,025 | 4,782 | 2,725 |

The table holds three kinds of sample, kept apart:

- **In-process first worker.** These figures include the cold model build.
- **In-process repeat.** Repeats are answered by a warm worker.
- **Live time to first byte (TTFB).** These samples came from a running page serving four projects, with its model already warmed at startup. They show no cold-worker time.

**Browser check.** Board and List at 1440 and 390 pixels wide, in Light and Dark: eight views in all. Each showed DH-1562 with its title, description, stage, six criteria and History, with no new clipping or horizontal overflow. The title clamp is unchanged: the pane heading is clamped to two lines (`.pane-title`, src/ui-tasks.mjs:53), and its `title` attribute carries the full title (src/ui-tasks.mjs:184).

**Remaining work.** The cold first model build is DH-1578, and mixed-release project switching is DH-1579.
