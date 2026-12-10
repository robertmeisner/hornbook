// DH-1655: hb bench-replay select --source tests|landed. `landed` keeps a DONE landed task whose accepted change holds no
// test file, `tests` (the default) keeps today's rule, and the set records the source. The fixture is a local project with
// a bare remote and two landed M tasks: DH-1 adds test/dh-1/DH-1.txt, DH-2 adds only src/dh-2/DH-2.txt. No network, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { advance, git, makeProject, makeReady, refine, sharedSnapshot, task, tmp } from './backlog-helpers.mjs';

// Throwaway repositories need no automatic gc or maintenance.
Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });

const ROOT = path.resolve(import.meta.dirname, '..');
const COORD = 'claude:coord';

const built = () => sharedSnapshot('bench-replay-source', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: COORD });
  for (const [id, dir] of [['DH-1', 'test/dh-1'], ['DH-2', 'src/dh-2']]) {
    task(p.project, ['new', `Task ${id}`], { as: COORD });
    // About 7,000 characters of description makes the task M (taskSize).
    refine(p.project, id, COORD, { path: dir, description: 'Do it. '.repeat(1000) });
    makeReady(p.project, id);
    task(p.project, ['claim', id], { as: 'codex:w1' });
    advance(p.project, id, 'DONE');
  }
  git(p.project, 'checkout', '-q', 'main');
  git(p.project, 'pull', '-q', 'origin', 'main');
  const merged = git(p.project, 'rev-parse', 'HEAD');
  task(p.project, ['landed', 'DH-1', 'DH-2', '--on', 'main', '--commit', merged, '--channel', 'chat: "merged to main"'], { as: COORD });
  return p;
}, [fileURLToPath(import.meta.url)]);

let shared;
const fixture = () => (shared ??= built());

const hb = (project, args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'bench-replay', 'select', '--project', project, '--classes', 'M', ...args], {
  encoding: 'utf8', windowsHide: true, env: { ...process.env, HOME: tmp(), ARCHON_HOME: tmp() },
});
const select = (project, args = []) => {
  const out = path.join(tmp(), 'set.json');
  const res = hb(project, ['--out', out, '--json', ...args]);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const set = JSON.parse(res.stdout);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), set);
  return set;
};

test('--source landed lists the landed task whose accepted change has no test file, with tests: []', () => {
  const set = select(fixture().project, ['--source', 'landed']);
  assert.equal(set.source, 'landed');
  assert.deepEqual(set.tasks.map((t) => t.id).sort(), ['DH-1', 'DH-2']);
  const byId = Object.fromEntries(set.tasks.map((t) => [t.id, t]));
  assert.deepEqual(byId['DH-2'].tests, []);
  assert.deepEqual(byId['DH-1'].tests, ['test/dh-1/DH-1.txt']);
});

test('--source other is refused naming tests and landed, and no --out file is written', () => {
  const out = path.join(tmp(), 'set.json');
  const res = hb(fixture().project, ['--source', 'other', '--out', out, '--json']);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /--source/);
  assert.match(res.stderr, /\btests\b/);
  assert.match(res.stderr, /\blanded\b/);
  assert.ok(!fs.existsSync(out));
});

test('without --source the set has source: "tests" and leaves out the task without test files', () => {
  const set = select(fixture().project);
  assert.equal(set.source, 'tests');
  assert.deepEqual(set.tasks.map((t) => t.id), ['DH-1']);
});
