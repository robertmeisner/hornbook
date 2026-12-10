// DH-1675: hornbook-maintain's evidence step on fixture projects, with an injected clock, temp folder and free-disk reading.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { gather, MARK, slug } from '../components/workflows/.shared/maintain-evidence.mjs';

const SCRIPT = path.resolve(import.meta.dirname, '../components/workflows/.shared/maintain-evidence.mjs');
// Far after any real file in the fixture, so only files dated against it count as recent.
const NOW = Date.parse('2031-01-01T00:00:00Z');
const HOUR = 3600000;
const KINDS = ['worktrees', 'checkTemp', 'agentTemp', 'gitTemp', 'releases', 'runRecords', 'topWriters'];
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
const write = (file, text, mtime) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text));
  if (mtime !== undefined) fs.utimesSync(file, mtime / 1000, mtime / 1000);
};

// One project with an origin remote, built once and copied per test: <root>/project, <root>/origin.git, <root>/ws (the
// Archon workspace folder) and <root>/tmp (the system temporary folder).
const BASE = path.join(TEST_TMP, 'base');
fs.mkdirSync(path.join(BASE, 'project'), { recursive: true });
git(path.join(BASE, 'project'), 'init', '-q', '-b', 'main');
write(path.join(BASE, 'project', 'README.md'), 'fixture\n');
git(path.join(BASE, 'project'), 'add', '.');
git(path.join(BASE, 'project'), '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'start');
git(BASE, 'clone', '-q', '--bare', 'project', 'origin.git');
git(path.join(BASE, 'project'), 'remote', 'add', 'origin', '../origin.git');
git(path.join(BASE, 'project'), 'fetch', '-q', 'origin');
fs.mkdirSync(path.join(BASE, 'tmp'));
let n = 0;
function fixture() {
  const root = path.join(TEST_TMP, `f${++n}`);
  fs.cpSync(BASE, root, { recursive: true, preserveTimestamps: true });
  const artifacts = path.join(root, 'ws', 'artifacts', 'runs', 'run-now');
  fs.mkdirSync(artifacts, { recursive: true });
  return { root, project: path.join(root, 'project'), ws: path.join(root, 'ws'), tmp: path.join(root, 'tmp'), artifacts };
}
const run = (f, opts = {}) => gather(f.artifacts, { project: f.project, now: NOW, tmp: f.tmp, free: () => 100e9, uid: 4242, ...opts });

// Every file and folder with its size and change time, so any write shows.
function tree(dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name), st = fs.lstatSync(p);
    out[p] = `${st.size} ${st.mtimeMs}`;
    if (e.isDirectory()) tree(p, out);
  }
  return out;
}
const refs = (dir) => git(dir, 'for-each-ref', '--format=%(refname) %(objectname) %(symref)') + git(dir, 'symbolic-ref', 'HEAD');

test('gather on a fresh project writes every kind and changes no file or ref', () => {
  const f = fixture();
  const before = { project: tree(f.project), origin: tree(path.join(f.root, 'origin.git')), refs: refs(f.project), originRefs: refs(path.join(f.root, 'origin.git')) };
  const r = spawnSync(process.execPath, [SCRIPT, 'gather', f.artifacts, '--project', f.project], { cwd: f.project, encoding: 'utf8', env: { ...process.env, TMPDIR: f.tmp }, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const ev = JSON.parse(fs.readFileSync(path.join(f.artifacts, 'evidence.json'), 'utf8'));
  for (const k of KINDS) assert.ok(Array.isArray(ev[k]), `${k}: ${JSON.stringify(ev[k])}`);
  assert.equal(typeof ev.disk.freeBytes, 'number');
  assert.equal(ev.disk.bytesPerHour, null);
  assert.equal(typeof ev.gitLoose.bytes, 'number');
  assert.equal(ev.evidence, MARK);
  assert.ok(ev.sources.some((s) => s.read === 'git worktree list --porcelain'));
  assert.deepEqual({ project: tree(f.project), origin: tree(path.join(f.root, 'origin.git')), refs: refs(f.project), originRefs: refs(path.join(f.root, 'origin.git')) }, before);
  assert.deepEqual(fs.readdirSync(f.artifacts), ['evidence.json']);
});

test('gitTemp lists a temp pack quiet for over an hour, not a fresh one', () => {
  const f = fixture();
  const pack = path.join(f.project, '.git', 'objects', 'pack');
  write(path.join(pack, 'tmp_pack_old'), 'x'.repeat(10), NOW - 2 * HOUR);
  write(path.join(pack, 'tmp_pack_new'), 'x'.repeat(10), NOW - 60000);
  assert.deepEqual(run(f).gitTemp.map((t) => [path.basename(t.path), t.bytes]), [['tmp_pack_old', 10]]);
});

test('releases lists only one not active, not the rollback target and not held by a run in progress', () => {
  const f = fixture();
  const state = path.join(f.project, '.hornbook');
  for (const r of ['r-old', 'r-active', 'r-prev', 'r-running']) write(path.join(state, 'releases', r, 'release.json'), '{}');
  write(path.join(state, 'active.json'), { release: 'r-active', previous: 'r-prev' });
  write(path.join(f.ws, 'artifacts', 'runs', 'going', 'provenance.json'), { release: 'r-running' });
  write(path.join(f.ws, 'artifacts', 'runs', 'done', 'provenance.json'), { release: 'r-old' });
  write(path.join(state, 'runs.jsonl'), `${JSON.stringify({ run: 'done', verdict: 'passed' })}\n`);
  assert.deepEqual(run(f).releases.map((r) => r.name), ['r-old']);
});

test('disk forecasts from the newest earlier evidence and flags a crisis under 20 GB', () => {
  const f = fixture();
  write(path.join(f.ws, 'artifacts', 'runs', 'older', 'evidence.json'), { evidence: MARK, at: new Date(NOW - 20 * HOUR).toISOString(), disk: { freeBytes: 90e9 } });
  write(path.join(f.ws, 'artifacts', 'runs', 'earlier', 'evidence.json'), { evidence: MARK, at: new Date(NOW - 10 * HOUR).toISOString(), disk: { freeBytes: 36e9 } });
  const { disk } = run(f, { free: () => 30e9 });
  assert.ok(Math.abs(disk.bytesPerHour - 600000000) <= 6000000, String(disk.bytesPerHour));
  assert.ok(Math.abs(disk.hoursUntilFull - 50) <= 0.5, String(disk.hoursUntilFull));
  assert.equal(disk.crisis, false);
  f.artifacts = path.join(f.ws, 'artifacts', 'runs', 'run-low');
  fs.mkdirSync(f.artifacts);
  assert.equal(run(f, { free: () => 19e9 }).disk.crisis, true);
});

test('agentTemp keeps this checkout\'s session folder, and topWriters counts bytes directly in each folder', () => {
  const f = fixture();
  const sessions = path.join(f.tmp, 'claude-4242');
  write(path.join(sessions, slug(f.project), 'out.txt'), 'x');
  write(path.join(sessions, slug(path.join(f.root, 'elsewhere')), 'out.txt'), 'x');
  write(path.join(f.project, 'a', 'small'), 'x'.repeat(100), NOW - HOUR);
  write(path.join(f.project, 'a', 'b', 'big'), 'x'.repeat(5000), NOW - HOUR);
  const ev = run(f);
  assert.deepEqual(ev.agentTemp.map((t) => t.path), [path.join(sessions, slug(f.project))]);
  assert.deepEqual(ev.topWriters.slice(0, 2), [{ path: path.join(f.project, 'a', 'b'), bytes: 5000 }, { path: path.join(f.project, 'a'), bytes: 100 }]);
});
