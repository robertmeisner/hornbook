# DH-1525: how much of a cold task read goes to the `versions/` text of the ledger snapshot

A cold `hb task status` of one task reads the whole ledger snapshot file before it answers. This report measures how much of that read goes to the `versions/` entries of the snapshot, the one kind of text the model build does not need on every read. The task's rule was: move that text to a sidecar file only if reading and parsing it is at least 15% of the cold read. It is about 7%, so **the rule is not met and no change was made**. The task closes with this measurement.

**Answer in short.** On ledger commit `dca2266948bd` (1,526 task files, 20,548 receipts, 3,966 versions), a cold `status DH-1525 --no-fetch` took a median of 3.22 s at load 26. Node start-up was 96 ms (3.0%), git 7 ms in one process (0.2%), building the model about 1.3 s (42%), and reading and parsing the 114.7 MB snapshot file about 1.0 s (32%). Of the snapshot, the `versions/` text is about 7% of the read (about 0.22 s) and the rest about 25%. A direct check agrees: the same reads from a snapshot with the `versions/` entries removed were 0.23 s (7.5%) faster.

## Setup

- **Machine.** This WSL machine: 20 cores, Node v24.22.2. Load average (1 min) 25.8 to 26.8 during the measurements, recorded, not controlled.
- **Code.** The claim baseline `fa3fe2e6dc14` (`Activate hornbook-0.12.367`), the script `components/backlog/task.mjs` of this task's worktree, script hash `531c3eb2773d…`.
- **Ledger, pinned.** An isolated clone, `git clone --shared /home/user/dev-harness /tmp/hb-dh1525/clone`, with `maintenance.auto false` and `gc.auto 0`, and `refs/remotes/origin/hb/backlog` set by `git update-ref` to ledger commit `dca2266948bda7622d33245bf1451efbb3e0c63b`, the shared ledger tip at 14:47 local time. The script ran there with `HB_PROJECT=<clone>` and `--no-fetch`, so every read saw that commit. The clone has its own cache folder, so no read touched the shared cache other sessions use.
- **Cold.** The clone's cache folder held the snapshot of `dca2266948bd`, `parsed.json` and `answers.json`, copied from the shared cache folder of the same script hash. Before each read the driver deleted every `result-*.json` in it (all written by these reads). Every read was a result miss and none built a snapshot.
- **Profiler.** `scripts/profile-backlog.mjs` (DH-994) for wall time, load and git; `node --cpu-prof` for the split of the script's own work, as in [DH-1505](dh-1505-task-read-time.md).
- **Date.** 2026-12-04. Row times are UTC; `uptime` prints local time (CET, UTC+1).

### The snapshot file

Counted from the stored `snapshot-dca2266948bd….json`:

| Part | Entries | Text bytes | Share of text |
|---|---|---|---|
| All files | 26,056 | 101,454,499 | 100% |
| `versions/` | 3,966 | 23,428,376 | 23.1% |

Written as two files, the snapshot without `versions/` entries is 90,237,333 bytes and the `versions/` entries alone 24,501,901 bytes, against 114,739,233 bytes for the whole file (21.4% of the file).

## Cold reads

Command, run three times by the driver below:

```
HB_PROJECT=/tmp/hb-dh1525/clone node scripts/profile-backlog.mjs /tmp/hb-dh1525/clone -- node components/backlog/task.mjs status DH-1525 --no-fetch
```

Node start-up ms is the wall time of `node -e ""` through the same profiler just before each read. Rest ms is wall minus git minus node start-up. `uptime` before: `14:48:25 up 15 days, 10:51,  1 user,  load average: 25.97, 22.97, 19.74`. After: `14:48:36 up 15 days, 10:51,  1 user,  load average: 26.20, 23.12, 19.83`.

| Repeat | Time (UTC) | Wall s | Load (1 min) | Git processes | Git ms | Node start-up ms | Rest ms | Result store |
|---|---|---|---|---|---|---|---|---|
| 1 | 13:48:25 | 3.14 | 25.97 | 1 | 6 | 101 | 3035 | miss |
| 2 | 13:48:28 | 3.22 | 26.13 | 1 | 7 | 95 | 3115 | miss |
| 3 | 13:48:32 | 3.30 | 26.20 | 1 | 9 | 96 | 3192 | miss |
| **median** | | **3.22** | 26.13 | 1 | 7 | 96 | 3115 | |

All three printed the same output (SHA-256 prefix `9db7537962a7`).

## CPU profile of a cold read

```
HB_PROJECT=/tmp/hb-dh1525/clone node --cpu-prof --cpu-prof-dir /tmp/hb-dh1525/prof components/backlog/task.mjs status DH-1525 --no-fetch
```

Run right after the table, with the result entries deleted first, load 25.83 before (`14:48:48`) and 25.76 after (`14:48:52`). The profile holds 3,025 ms of samples. Time per function, including the functions it calls:

| Function | Profiled ms | Share |
|---|---|---|
| `load` → `built` (task.mjs:103, :117) | 2,315 | 76.5% |
| `cachedModel` → `buildModel` (lib/state.mjs:152): build the model | 1,274 | 42.1% |
| `readLedger` → cache `snapshot` → `readJson`: read and parse the snapshot file | 961 | 31.8% |
| of which `readFileSync` | 578 | 19.1% |
| garbage collector (spread over the rows above) | 423 | 14.0% |
| module loading (ESM loader) | 126 | 4.2% |

The profile cannot tell `versions/` text from other text inside one `JSON.parse`, so that split was timed apart, on copies of the same snapshot (`/tmp/hb-dh1525/split.mjs`, one node process per read, three rounds):

| File | Read + parse, ms (three rounds) | Median ms |
|---|---|---|
| whole snapshot | 1,222 / 1,366 / 1,143 | 1,222 |
| without `versions/` | 1,270 / 919 / 897 | 919 |
| `versions/` only | 270 / 212 / 267 | 267 |

The `versions/` part is 21.8% of the snapshot's read and parse (267 of 1,222 ms), matching its 21.4% of the file's bytes.

## Shares of the cold read

Shares of the median cold read (3.22 s). Node start-up and git are from the table; the script's own work is split by the profile's shares, and the snapshot row by the `versions/` part's 21.8%.

| Part | ms (median read) | Share |
|---|---|---|
| Node start-up | 96 | 3.0% |
| Git (1 `rev-parse`) | 7 | 0.2% |
| Building the model (`buildModel`) | about 1,355 | 42.1% |
| Reading and parsing the snapshot file | about 1,023 | 31.8% |
| of which `versions/` text | about 223 | **6.9%** |
| of which the rest (task and receipt text, order) | about 800 | 24.9% |
| Other (module loading, deriving and printing the task, garbage collection not inside the rows above) | about 740 | 23% |

**Direct check.** A copy of the script with one extra file (so it has its own cache folder) was given the same snapshot without its `versions/` entries. Cold reads of both were interleaved on the same pinned commit. `uptime` before: `14:49:09 up 15 days, 10:52,  1 user,  load average: 25.88, 23.33, 20.00`; after: `14:49:28 up 15 days, 10:52,  1 user,  load average: 26.84, 23.71, 20.20`.

| Snapshot | Repeat 1 s | Repeat 2 s | Repeat 3 s | Median s | Load (1 min) |
|---|---|---|---|---|---|
| whole | 2.88 | 3.09 | 3.08 | 3.08 | 26.21 to 26.47 |
| without `versions/` | 2.85 | 2.30 | 2.93 | 2.85 | 26.21 to 26.84 |

The outputs were byte-identical (empty `diff`, SHA-256 prefix `9db7537962a7` for all six). The difference, 0.23 s or 7.5% of the whole-snapshot median, is the most a sidecar could save, since it would still have to name every version in the main file and read the sidecar whenever a path-change receipt is looked up.

## Result

**The 15% rule is not met.** Reading and parsing the `versions/` text is about 7% of a cold `status` read (6.9% by the profile and the timed split, 7.5% by the direct check), below the 15% the task set. As the task's Excluded section requires, **no change was made**: cache.mjs, state.mjs, ledger.mjs, task.mjs and the tests are as at the claim baseline, and docs/designs/DH-2-backlog.md is unchanged. The task closes with this measurement.

The larger shares remain building the model (42%) and the other snapshot text (25%), which `buildModel` reads for every task and receipt. DH-1513's parsed store already serves the build; this report proposes no follow-up.

## Caveats

- Load was 26 throughout, higher than the 4.9 to 9 at which DH-1513 measured 1.4 to 2.1 s. The cold read is slower at this load, but the shares are ratios within one block and changed little across the three blocks.
- The profiled run's `buildModel` and snapshot rows include their own garbage collection only where the profiler attributed it; the 14% shown as garbage collector is not split between them.
- The timed split (`split.mjs`) reads each file in a fresh process with nothing else in its heap; inside the read the parse may cost a little more. The direct check, which includes that, gave 7.5%.

## Repeating the measurement

The scripts lived in `/tmp/hb-dh1525` and are not part of the repository.

<details>
<summary>measure.mjs (the cold-read driver)</summary>

```js
// DH-1525 driver: cold `status <id> --no-fetch` reads through scripts/profile-backlog.mjs, one JSON line per read.
// usage: node measure.mjs <out.jsonl> <reps> <id> <clone> <repo> <label>=<script>=<cache dir> [...]; labels run interleaved.
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const [outFile, reps, id, clone, repo, ...runs] = process.argv.slice(2);
const PROFILE = path.join(repo, 'scripts/profile-backlog.mjs');
const env = { ...process.env, HB_PROJECT: clone };
const results = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => /^result-[0-9a-f]{64}\.json$/.test(f));
const snaps = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => f.startsWith('snapshot-'));
function profile(argv) {
  const r = spawnSync(process.execPath, [PROFILE, clone, '--', ...argv], { cwd: repo, env, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${r.stderr.slice(-2000)}`);
  return { p: JSON.parse(r.stdout), output: r.stderr };
}
const out = (row) => fs.appendFileSync(outFile, `${JSON.stringify(row)}\n`);
const ledger = execFileSync('git', ['rev-parse', 'refs/remotes/origin/hb/backlog'], { cwd: clone, encoding: 'utf8' }).trim();
out({ kind: 'uptime-before', ledger, uptime: execFileSync('uptime', { encoding: 'utf8' }).trim() });
for (let rep = 1; rep <= Number(reps); rep++) {
  for (const run of runs) {
    const [label, script, cacheDir] = run.split('=');
    for (const f of results(cacheDir)) fs.rmSync(path.join(cacheDir, f));
    const node = profile([process.execPath, '-e', '']).p;
    const s0 = snaps(cacheDir).join(',');
    const at = new Date().toISOString();
    const { p, output } = profile([process.execPath, script, 'status', id, '--no-fetch']);
    const wrote = results(cacheDir).length;
    fs.writeFileSync(path.join(path.dirname(outFile), `out-${label}-${rep}.txt`), output);
    out({ label, rep, at, state: wrote ? 'miss' : 'hit', snapshotsChanged: snaps(cacheDir).join(',') !== s0, nodeMs: node.wallMs,
      output: createHash('sha256').update(output).digest('hex').slice(0, 12), wallMs: p.wallMs, loadAverage: p.loadAverage, git: { count: p.git.count, ms: p.git.ms } });
  }
}
out({ kind: 'uptime-after', uptime: execFileSync('uptime', { encoding: 'utf8' }).trim() });
```

</details>

<details>
<summary>split.mjs (the timed split of the snapshot file)</summary>

```js
// Times read+parse of a full snapshot file against the same snapshot without versions/ entries and the versions/ sidecar.
import fs from 'node:fs';
const [src, which] = process.argv.slice(2);
if (which === 'prepare') {
  const s = JSON.parse(fs.readFileSync(src, 'utf8'));
  const v = s.files.filter(([p]) => p.startsWith('versions/'));
  const main = { ...s, files: s.files.filter(([p]) => !p.startsWith('versions/')) };
  fs.writeFileSync('/tmp/hb-dh1525/main.json', JSON.stringify(main));
  fs.writeFileSync('/tmp/hb-dh1525/side.json', JSON.stringify(v));
  const bytes = (a) => a.reduce((t, f) => t + Buffer.byteLength(f[2]), 0);
  console.log(JSON.stringify({ files: s.files.length, versions: v.length, versionTextBytes: bytes(v), allTextBytes: bytes(s.files), fullSize: fs.statSync(src).size, mainSize: fs.statSync('/tmp/hb-dh1525/main.json').size, sideSize: fs.statSync('/tmp/hb-dh1525/side.json').size }));
} else {
  const f = which === 'full' ? src : `/tmp/hb-dh1525/${which}.json`;
  const t0 = performance.now(); const text = fs.readFileSync(f, 'utf8'); const t1 = performance.now(); JSON.parse(text); const t2 = performance.now();
  console.log(JSON.stringify({ which, readMs: Math.round(t1 - t0), parseMs: Math.round(t2 - t1), totalMs: Math.round(t2 - t0) }));
}
```

Run as `node split.mjs full.json prepare`, then three rounds of `node split.mjs full.json full|main|side`.

</details>

The direct check copied `components/backlog` to `/tmp/hb-dh1525/stripped/backlog`, added one text file so its script hash (`$(node hash.mjs <folder>)`, the same hash as task.mjs `scriptHash`) differs, placed `main.json` as its `snapshot-dca2266948bd….json` with the same `parsed.json` and `answers.json`, and ran `measure.mjs m2/rows.jsonl 3 DH-1525 <clone> <worktree> full=<task.mjs>=<cache> noversions=<copy>=<copy cache>`.
