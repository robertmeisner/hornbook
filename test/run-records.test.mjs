// DH-1650: hb doctor shows the disk the project's run records use, summed over the workspace folders linked to the
// project, without opening archon.db or writing anything. Scratch folders only; no Archon.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { runRecords } from '../src/run-records.mjs';
import { writeJson } from '../src/util.mjs';

const DAY = 24 * 60 * 60 * 1000;
const put = (file, bytes) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x'.repeat(bytes)); };
let n = 0;
// A project and two engine homes, each with one workspace linked to the project and one linked to another folder.
function world() {
  const root = path.join(TEST_TMP, `world-${++n}`);
  const project = path.join(root, 'project');
  const other = path.join(root, 'other');
  fs.mkdirSync(path.join(project, '.hornbook'), { recursive: true });
  fs.mkdirSync(other, { recursive: true });
  const homes = ['base', 'engines/0.17.2'].map((rel) => ({ home: path.join(root, 'archon', rel), version: rel }));
  const workspace = (home, name, source) => {
    const dir = path.join(home, 'workspaces', 'owner', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(source, path.join(dir, 'source'));
    return dir;
  };
  const [a, b] = homes.map(({ home }) => workspace(home, 'mine', project));
  // Other projects' records, which must not be counted.
  for (const { home } of homes) {
    const dir = workspace(home, 'theirs', other);
    put(path.join(dir, 'artifacts/runs/r9/big.txt'), 5000);
    put(path.join(dir, 'logs/r9.jsonl'), 5000);
  }
  put(path.join(a, 'artifacts/runs/r1/one.txt'), 100);
  put(path.join(a, 'artifacts/runs/r1/deep/two.txt'), 20);
  put(path.join(a, 'artifacts/runs/r2/three.txt'), 3);
  put(path.join(a, 'logs/r1.jsonl'), 40);
  put(path.join(a, 'logs/notes.txt'), 999);
  put(path.join(b, 'artifacts/runs/r3/four.txt'), 7);
  put(path.join(b, 'logs/r3.jsonl'), 11);
  put(path.join(b, 'logs/r4.jsonl'), 13);
  return { root, project, homes, a, b };
}

test('run folders and logs are summed over the two workspaces linked to the project only', () => {
  const { project, homes } = world();
  const r = runRecords(project, { homes, now: () => new Date(0) });
  assert.deepEqual(r.runs, { bytes: 130, count: 3 });
  assert.deepEqual(r.logs, { bytes: 64, count: 3 });
});

test('runs.jsonl and launch logs are exact, and the oldest run is whole days old on the injected clock', () => {
  const { project, homes } = world();
  const state = path.join(project, '.hornbook');
  const lines = [
    JSON.stringify({ run: 'r2', at: '2026-12-05T00:00:00.000Z' }),
    JSON.stringify({ run: 'r1', at: '2026-11-28T00:00:00.000Z' }),
    JSON.stringify({ run: 'r0' }),
    'not json',
  ].join('\n') + '\n';
  fs.writeFileSync(path.join(state, 'runs.jsonl'), lines);
  put(path.join(state, 'last-run-123.log'), 50);
  put(path.join(state, 'last-run-1700000000000-456-abcdef.log'), 25);
  put(path.join(state, 'other.log'), 1000);
  const r = runRecords(project, { homes, now: () => new Date(Date.parse('2026-12-08T00:00:00.000Z')) });
  assert.deepEqual(r.runsJsonl, { bytes: Buffer.byteLength(lines) });
  assert.deepEqual(r.launchLogs, { bytes: 75, count: 2 });
  assert.equal(r.oldestDays, 10);
});

test('a missing runs.jsonl and an unreadable artifacts folder are unknown, and nothing throws', () => {
  const { project, homes, b } = world();
  // A file where the runs folder should be: reading it as a folder fails (ENOTDIR) whoever runs the test.
  fs.rmSync(path.join(b, 'artifacts'), { recursive: true });
  put(path.join(b, 'artifacts/runs'), 1);
  const r = runRecords(project, { homes });
  assert.equal(r.runs, 'unknown');
  assert.equal(r.runsJsonl, 'unknown');
  assert.equal(r.oldestDays, 'unknown');
  assert.deepEqual(r.logs, { bytes: 64, count: 3 });
});

test('each engine home with a database is listed with its -wal and -shm files', () => {
  const { project, homes } = world();
  put(path.join(homes[0].home, 'archon.db'), 1000);
  put(path.join(homes[0].home, 'archon.db-wal'), 200);
  put(path.join(homes[0].home, 'archon.db-shm'), 30);
  assert.deepEqual(runRecords(project, { homes }).databases, [{ home: homes[0].home, bytes: 1230 }]);
});

const printed = (r) => {
  const out = [];
  const log = console.log;
  console.log = (...a) => out.push(a.join(' '));
  try { printDoctor(r); } finally { console.log = log; }
  return out;
};
const handBuilt = (records) => ({
  project: '/p', active: null, spend: { unavailable: 'none' }, backlog: { state: 'missing' }, warnings: [], drift: [],
  claimReleases: { guidance: 'guidance', state: 'ok', claims: [] }, components: [], ...(records && { records }),
});

test('printDoctor prints one run records line and one shared archon.db line per home with a database', () => {
  const records = {
    runs: { bytes: 3 * 2 ** 20, count: 911 }, logs: 'unknown', runsJsonl: { bytes: 2048 }, launchLogs: { bytes: 1024, count: 2 }, oldestDays: 10,
    databases: [{ home: '/h/base', bytes: 3 * 2 ** 30 }, { home: '/h/engines/0.17.2', bytes: 5 * 2 ** 20 }],
  };
  const out = printed(handBuilt(records));
  const lines = out.filter((l) => l.startsWith('run records'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /archon runs 911 folders 3\.0 MB; archon logs unknown; runs\.jsonl 2 KB; launch logs 2 files 1 KB; oldest run 10 days old/);
  const dbs = out.filter((l) => l.startsWith('archon.db'));
  assert.deepEqual(dbs, [
    'archon.db /h/base 3.0 GB, shared by every project of this home',
    'archon.db /h/engines/0.17.2 5.0 MB, shared by every project of this home',
  ]);
  assert.equal(printed(handBuilt()).some((l) => /^(run records|archon\.db)/.test(l)), false);
});

test('doctor() sets records from the stub only with records: true, and a failing stub gives records.unavailable', () => {
  const project = path.join(TEST_TMP, 'doctor-project');
  writeJson(path.join(project, '.harness/active.json'), { release: 'fixture-1.0.0' });
  writeJson(path.join(project, '.harness/releases/fixture-1.0.0/release.json'), { id: 'fixture-1.0.0', components: {}, plugins: [], skills: {}, tools: {}, agents: [] });
  const probe = {
    onPath: () => false, cli: () => ({ state: 'same' }), auth: () => ({ claude: false, codex: false }), plugins: () => [], codexTrusted: () => false,
    claudeHook: () => null, local: () => ({ entries: [], skipped: [] }), toolInstalled: () => true, jevLauncher: () => null,
  };
  const stub = { runs: { bytes: 1, count: 1 } };
  const run = (records, opts) => doctor(project, { probe, external: { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [], records }, ...opts });
  assert.equal(run(() => stub, { records: true }).records, stub);
  assert.deepEqual(run(() => { throw new Error('disk gone\nmore'); }, { records: true }).records, { unavailable: 'disk gone' });
  assert.equal('records' in run(() => { throw new Error('read without the option'); }), false);
});

test('records over a real day boundary floor to whole days', () => {
  const { project, homes } = world();
  fs.writeFileSync(path.join(project, '.hornbook/runs.jsonl'), `${JSON.stringify({ at: new Date(DAY).toISOString() })}\n`);
  assert.equal(runRecords(project, { homes, now: () => new Date(3 * DAY - 1) }).oldestDays, 1);
});

test('DH-2910: without the source link, and from a linked worktree, the report counts the runs and names the folder beside them', () => {
  const root = path.join(TEST_TMP, 'beside');
  const project = path.join(root, 'project');
  const worktree = path.join(root, 'worktree');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: project, windowsHide: true });
  fs.mkdirSync(path.join(project, '.hornbook'), { recursive: true });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  git('worktree', 'add', '-q', '-b', 'side', worktree);
  const journal = path.join(project, '.hornbook/runs.jsonl');
  fs.writeFileSync(journal, `${JSON.stringify({ run: 'r1', at: '2026-12-05T00:00:00.000Z' })}\n`);
  const homes = [{ home: path.join(root, 'archon') }];
  const workspace = (name) => path.join(homes[0].home, 'workspaces/owner', name);
  put(path.join(workspace('mine'), 'artifacts/runs/r1/one.txt'), 100);
  put(path.join(workspace('mine'), 'artifacts/runs/r2/two.txt'), 20);
  put(path.join(workspace('mine'), 'artifacts/shared/deep/clip.mp4'), 3000);
  // Another project's folder without a link holds no run of this journal.
  put(path.join(workspace('theirs'), 'artifacts/runs/r9/big.txt'), 5000);
  put(path.join(workspace('theirs'), 'artifacts/other/big.txt'), 5000);
  const foreign = path.join(workspace('mine'), 'artifacts/shared');
  const report = (from) => { const r = runRecords(from, { homes }); return { runs: r.runs, beside: r.beside }; };
  const expected = { runs: { bytes: 120, count: 2 }, beside: [{ folder: foreign, bytes: 3000 }] };
  assert.deepEqual(report(project), expected, 'without the link');
  fs.symlinkSync(project, path.join(workspace('mine'), 'source'), 'junction');
  assert.deepEqual(report(worktree), expected, 'from a linked worktree');
  assert.deepEqual(printed(handBuilt(runRecords(worktree, { homes }))).filter((l) => l.startsWith('beside')), [`beside artifacts/runs: ${foreign} 3 KB`]);
  // Runs started from the linked worktree lie in a workspace whose link leads there.
  fs.rmSync(path.join(workspace('mine'), 'source'));
  fs.symlinkSync(worktree, path.join(workspace('mine'), 'source'), 'junction');
  fs.writeFileSync(journal, '');
  assert.deepEqual(report(worktree), expected, 'a link to the linked worktree, asked from there');
  assert.deepEqual(report(project), expected, 'a link to the linked worktree, asked from the main checkout');
  // With neither a link nor a readable journal nothing says whose folders these are.
  fs.rmSync(path.join(workspace('mine'), 'source'));
  fs.rmSync(journal);
  assert.deepEqual(report(project), { runs: 'unknown', beside: 'unknown' });
  assert.ok(printed(handBuilt(runRecords(project, { homes }))).includes('beside artifacts/runs: unknown'));
});
