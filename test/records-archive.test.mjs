// hb clean --records (DH-1651) lists the old runs of finished tasks and, with --yes, packs each into one tar.gz with an
// index line before it removes the originals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { extractArchive } from './archive-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { archiveRecords, recordsPlan, tarArchive } from '../src/records-archive.mjs';
import { HARNESS_GITIGNORE } from '../src/util.mjs';

const HB = path.resolve(import.meta.dirname, '..', 'bin', 'hb.mjs');
const NOW = new Date('2026-12-10T00:00:00Z');
const ago = (days) => new Date(NOW.getTime() - days * 86400000).toISOString();
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const R = { delivery: id(1), older: id(2), implementing: id(3), paused: id(4), unrecorded: id(5), recent: id(6), stopped: id(7) };
const stages = () => new Map([['DH-1', 'DONE'], ['DH-2', 'IMPLEMENTING']]);
const listing = (runs) => () => [{ listing: { runs, total: runs.length } }];
const archonList = listing([{ id: R.paused, status: 'paused' }, { id: R.delivery, status: 'completed' }]);
let count = 0;

// A project with a state folder and one Archon workspace folder linked to it, holding every run's artifacts and log.
function fixture({ gitRepo = false } = {}) {
  const root = path.join(TEST_TMP, `f${++count}`);
  const project = path.join(root, 'project');
  const home = path.join(root, 'archon');
  const ws = path.join(home, 'workspaces', 'o', 'r');
  const state = path.join(project, '.hornbook');
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(ws, { recursive: true });
  fs.symlinkSync(project, path.join(ws, 'source'));
  const launchLog = path.join(state, 'last-run-L1.log');
  fs.writeFileSync(launchLog, 'launch output\n');
  for (const run of Object.values(R)) {
    fs.mkdirSync(path.join(ws, 'artifacts', 'runs', run, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'artifacts', 'runs', run, 'a.json'), JSON.stringify({ run }));
    fs.writeFileSync(path.join(ws, 'artifacts', 'runs', run, 'sub', 'b.txt'), `${run} body\n`);
    fs.mkdirSync(path.join(ws, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'logs', `${run}.jsonl`), `{"run":"${run}"}\n`);
  }
  const rows = [
    { launch: 'L1', run: R.delivery, workflow: 'hornbook-task', log: launchLog, deliveryLaunch: { task: 'DH-1', branch: 'hb/x' }, at: ago(41) },
    { run: R.delivery, workflow: 'hornbook-task', verdict: 'passed', at: ago(40) },
    { run: R.older, workflow: 'hornbook-groom', task: 'DH-1' },
    { run: R.older, workflow: 'hornbook-groom', verdict: 'paused', at: ago(45) },
    { run: R.older, workflow: 'hornbook-groom', verdict: 'blocked', at: ago(40) },
    { launch: 'L3', run: R.implementing, workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-2' } },
    { run: R.implementing, verdict: 'passed', at: ago(40) },
    { launch: 'L4', run: R.paused, workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1' } },
    { run: R.paused, verdict: 'interrupted', at: ago(40) },
    { launch: 'L5', run: R.unrecorded, workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1' } },
    { launch: 'L6', run: R.recent, workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1' } },
    { run: R.recent, verdict: 'passed', at: ago(5) },
    { launch: 'L7', run: R.stopped, workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1' } },
    { run: R.stopped, verdict: 'blocked', at: ago(40) },
    { run: R.stopped, operatorStop: { reason: 'outcome_unknown', occurrence: 1 } },
  ];
  fs.writeFileSync(path.join(state, 'runs.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  if (gitRepo) {
    fs.writeFileSync(path.join(state, '.gitignore'), HARNESS_GITIGNORE);
    fs.writeFileSync(path.join(project, 'README.md'), 'x\n');
    const git = (...a) => execFileSync('git', a, { cwd: project, encoding: 'utf8', windowsHide: true });
    git('init', '-q');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  }
  return { project, ws, state, launchLog, homes: [{ home }] };
}

// Every file under the given folders, path -> sha256.
function snapshot(...dirs) {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) out[p] = createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } };
  for (const d of dirs) walk(d);
  return out;
}
const opts = (f, more = {}) => ({ olderThan: 30, now: () => NOW, listings: archonList, stages, homes: f.homes, ...more });

test('lists exactly the old runs of finished tasks and writes nothing', () => {
  const f = fixture();
  const before = snapshot(f.project, f.ws);
  const plan = recordsPlan(f.project, opts(f));
  assert.deepEqual(plan.runs.map((r) => [r.run, r.task, r.workflow, r.verdict, r.days]),
    [[R.delivery, 'DH-1', 'hornbook-task', 'passed', 40], [R.older, 'DH-1', 'hornbook-groom', 'blocked', 40]]);
  assert.ok(plan.runs.every((r) => r.bytes > 0));
  assert.equal(plan.bytes, plan.runs[0].bytes + plan.runs[1].bytes);
  assert.deepEqual(snapshot(f.project, f.ws), before);
});

test('--yes archives each eligible run, indexes it and removes only its originals', () => {
  const f = fixture();
  const before = snapshot(f.project, f.ws);
  const r = archiveRecords(f.project, opts(f));
  assert.deepEqual(r.failed, []);
  const dir = path.join(f.state, 'records-archive');
  const index = fs.readFileSync(path.join(dir, 'index.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(index.map((x) => x.run), [R.delivery, R.older]);
  for (const x of index) {
    const data = fs.readFileSync(x.archive);
    assert.equal(x.archive, path.join(dir, `${x.run}.tar.gz`));
    assert.equal(x.sha256, createHash('sha256').update(data).digest('hex'));
    assert.equal(x.bytes, data.length);
    assert.equal(x.task, 'DH-1');
  }
  const gone = (run) => Object.keys(before).filter((p) => p.includes(run)).concat(run === R.delivery ? [f.launchLog] : []);
  const after = snapshot(f.project, f.ws);
  for (const run of [R.delivery, R.older]) {
    assert.ok(!fs.existsSync(path.join(f.ws, 'artifacts', 'runs', run)));
    assert.ok(!fs.existsSync(path.join(f.ws, 'logs', `${run}.jsonl`)));
    // Restoring gives the removed files back byte for byte.
    const out = path.join(TEST_TMP, `restore-${run}`);
    fs.mkdirSync(out);
    extractArchive(out, fs.readFileSync(path.join(dir, `${run}.tar.gz`)), '-xzf');
    const restored = snapshot(out);
    const expected = Object.fromEntries(gone(run).map((p) => [p.startsWith(f.ws) ? path.join(out, path.relative(f.ws, p)) : path.join(out, path.basename(p)), before[p]]));
    assert.deepEqual(restored, expected);
  }
  const damaged = fs.readFileSync(index[0].archive).subarray(0, 10);
  assert.throws(() => extractArchive(f.project, damaged, '-xzf'), (error) => error.status > 0);
  assert.ok(!fs.existsSync(f.launchLog));
  const removed = [...gone(R.delivery), ...gone(R.older)];
  const kept = Object.fromEntries(Object.entries(before).filter(([p]) => !removed.includes(p) && !p.endsWith('runs.jsonl')));
  assert.deepEqual(Object.fromEntries(Object.entries(after).filter(([p]) => !p.startsWith(dir) && !p.endsWith('runs.jsonl'))), kept);
});

// DH-3180: tar on macOS stops at the end mark, so the padding behind it can meet a closed pipe.
test('a test archive is unpacked whole although tar ends before its input does', { skip: process.platform === 'win32' && 'a script cannot stand in for tar on Windows' }, (t) => {
  const [from, to, bin] = ['from', 'to', 'bin'].map((name) => { const dir = path.join(TEST_TMP, 'early-end', name); fs.mkdirSync(dir, { recursive: true }); return dir; });
  fs.writeFileSync(path.join(from, 'a.txt'), 'whole\n');
  const archive = execFileSync('tar', ['-cf', '-', 'a.txt'], { cwd: from, windowsHide: true });
  const real = execFileSync('/bin/sh', ['-c', 'command -v tar'], { encoding: 'utf8', windowsHide: true }).trim();
  fs.writeFileSync(path.join(bin, 'tar'), `#!/bin/sh\nhead -c ${archive.length} | '${real}' "$@"\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  t.after(() => { process.env.PATH = PATH; });
  process.env.PATH = bin + path.delimiter + PATH;
  extractArchive(to, Buffer.concat([archive, Buffer.alloc(4 * 1024 * 1024)]));
  assert.deepEqual(fs.readdirSync(to), ['a.txt']);
  assert.equal(fs.readFileSync(path.join(to, 'a.txt'), 'utf8'), 'whole\n');
});

test('the archive stays out of git status in a project with the generated ignore file', () => {
  const f = fixture({ gitRepo: true });
  const status = () => execFileSync('git', ['status', '--porcelain'], { cwd: f.project, encoding: 'utf8', windowsHide: true });
  assert.equal(status(), '');
  const r = archiveRecords(f.project, opts(f));
  assert.equal(r.archived.length, 2);
  assert.equal(status(), '');
});

test('a failed archive write keeps the run and names it; an unreadable run list or ledger writes nothing', () => {
  const f = fixture();
  const r = archiveRecords(f.project, opts(f, { archiver: (file, parts) => { if (file.includes(R.delivery)) throw new Error('disk full'); return tarArchive(file, parts); } }));
  assert.deepEqual(r.failed, [{ run: R.delivery, error: 'disk full' }]);
  assert.deepEqual(r.archived.map((a) => a.run), [R.older]);
  assert.ok(fs.existsSync(path.join(f.ws, 'artifacts', 'runs', R.delivery, 'a.json')));
  assert.ok(fs.existsSync(path.join(f.ws, 'logs', `${R.delivery}.jsonl`)));
  assert.ok(fs.existsSync(f.launchLog));
  assert.ok(!fs.existsSync(path.join(f.state, 'records-archive', `${R.delivery}.tar.gz`)));

  for (const bad of [{ listings: () => [{ listing: null }] }, { listings: () => [{ listing: { runs: [], total: 3 } }] }, { stages: () => { throw new Error('task list failed'); } }]) {
    const g = fixture();
    const before = snapshot(g.project, g.ws);
    assert.throws(() => archiveRecords(g.project, opts(g, bad)));
    assert.deepEqual(snapshot(g.project, g.ws), before);
  }
});

test('hb clean --records refuses without a positive whole number of days', () => {
  for (const args of [['--records'], ['--records', '--older-than', '0'], ['--records', '--older-than', '2.5'], ['--older-than', '3']]) {
    const r = spawnSync(process.execPath, [HB, 'clean', ...args], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });
    assert.notEqual(r.status, 0, args.join(' '));
    assert.match(r.stderr, /older-than/, args.join(' '));
  }
});

test('a rerun never overwrites or removes an earlier archive of the same run', () => {
  const f = fixture();
  archiveRecords(f.project, opts(f));
  const dir = path.join(f.state, 'records-archive');
  const before = snapshot(dir);
  // A removal that failed partway leaves part of the run behind, so the run is still eligible.
  fs.writeFileSync(path.join(f.ws, 'logs', `${R.delivery}.jsonl`), 'left behind\n');
  const r = archiveRecords(f.project, opts(f));
  assert.deepEqual(r.failed.map((x) => x.run), [R.delivery]);
  assert.match(r.failed[0].error, /already exists/);
  assert.deepEqual(snapshot(dir), before);
  assert.ok(fs.existsSync(path.join(f.ws, 'logs', `${R.delivery}.jsonl`)));
});
