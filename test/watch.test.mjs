// DH-1306: hb watch waits until something new needs the coordinator, prints it and exits. The in-process cases feed
// watch() a fixture sequence of reads with a sleep that returns at once; one spawned case runs the command in a project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { watch } from '../src/waiting.mjs';
import { setup, snapshot, tmp } from './backlog-helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = '2026-12-01T10:30:00.000Z';
const run = { kind: 'run', id: 'aaaa1111', stage: 'completed hornbook-task DH-1', since: '2026-12-01T10:00:00.000Z', action: 'record: hb run --check aaaa1111 --as <you>' };
const lane = (stage) => ({ kind: 'lane', id: 'L1', stage, since: '2026-12-01T10:20:00.000Z', action: 'hb lane land --as <coordinator>' });
const landing = { kind: 'landing', id: 'DH-7', stage: '[moved-origin] refusal', since: '2026-12-01T10:25:00.000Z', action: 'journal x.json' };

// Runs watch over the reads in order (the last one repeats) and returns its exit code, its lines and how many reads it made.
async function watching(reads, opts = {}) {
  const lines = [];
  let n = 0;
  const read = () => reads[Math.min(n++, reads.length - 1)];
  const code = await watch('/nowhere', { actor: 'claude:coord', maxMinutes: 5, everySeconds: 60, read, say: (l) => lines.push(l), sleep: async () => {}, now: () => NOW, ...opts });
  return { code, lines, reads: n };
}

test('a new ended run after the baseline wakes it with one NEEDS COORDINATOR: run line carrying its wait', async () => {
  const { code, lines } = await watching([{ items: [] }, { items: [] }, { items: [run] }]);
  assert.equal(code, 0);
  assert.deepEqual(lines, ['NEEDS COORDINATOR: run aaaa1111 completed hornbook-task DH-1, waiting 30m: record: hb run --check aaaa1111 --as claude:coord']);
});

test('an item already in the baseline does not wake it', async () => {
  const { code, lines, reads } = await watching([{ items: [run] }]);
  assert.equal(code, 0);
  assert.deepEqual(lines, ['hb watch: nothing new in 5 minutes']);
  assert.equal(reads, 6);
});

test('a lane stage change and a new refused landing each wake it with the stage or code in the line', async () => {
  const staged = await watching([{ items: [lane('checks failed')] }, { items: [lane('checks passed')] }]);
  assert.equal(staged.code, 0);
  assert.deepEqual(staged.lines, ['NEEDS COORDINATOR: lane L1 checks passed, waiting 10m: hb lane land --as <coordinator>']);
  const refused = await watching([{ items: [lane('checks failed')] }, { items: [lane('checks failed'), landing] }]);
  assert.deepEqual(refused.lines, ['NEEDS COORDINATOR: landing DH-7 [moved-origin] refusal, waiting 5m: journal x.json']);
});

test('nothing new ends at maxMinutes; a part read again after being unavailable joins the baseline, and its reason is said once', async () => {
  const down = { items: [], unavailable: { run: 'Archon runs: down' } };
  const { code, lines } = await watching([{ items: [] }, down, down, { items: [run] }], { maxMinutes: 0.5, everySeconds: 6 });
  assert.equal(code, 0);
  assert.deepEqual(lines, ['unavailable: Archon runs: down', 'hb watch: nothing new in 0.5 minutes']);
});

test('the baseline read fetches, and later reads fetch once every 5 minutes', async () => {
  const fetches = [];
  await watch('/nowhere', { maxMinutes: 10, everySeconds: 60, read: (_, o) => { fetches.push(o.fetch); return { items: [] }; }, say: () => {}, sleep: async () => {} });
  assert.deepEqual(fetches.map((f, i) => (f ? i : null)).filter((i) => i !== null), [0, 5, 10]);
});

// Every file under dir, with its bytes' hash, .git included.
function tree(dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) tree(p, out);
    else out[p] = e.isSymbolicLink() ? fs.readlinkSync(p) : createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  }
  return out;
}

test('hb watch in a project exits 0 with nothing new and leaves the project folder byte-identical', () => {
  const { project } = snapshot('watch project', () => setup(1));
  const hb = (args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args], {
    cwd: project, encoding: 'utf8', env: { ...process.env, HOME: tmp(), ARCHON_HOME: tmp(), HB_ACTOR: '' }, windowsHide: true,
  });
  const before = tree(project);
  const res = hb(['watch', '--as', 'claude:test', '--max', '0.02', '--every', '0.01']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /hb watch: nothing new in 0\.02 minutes/);
  assert.deepEqual(tree(project), before);
  assert.equal(fs.existsSync(path.join(project, '.git/hb/brief.json')), false);
  const bad = hb(['watch', '--as', 'claude:test', '--every', '0']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /--every needs a positive number/);
});
