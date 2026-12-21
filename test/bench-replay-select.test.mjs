// DH-1446: hb bench-replay select lists the DONE tasks with a landing whose accepted change (claim baseline to the
// landing's integrated commit) holds test files, from the ledger and git history, and writes only --out. The fixture is a
// local project with a bare remote and four DONE tasks; no network, no model and no claude on PATH.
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
// Description length sets the size class (taskSize): about 7,000 characters is M, 14,000 is L, the default is S.
const SIZES = { 'DH-1': 1000, 'DH-2': 2000, 'DH-3': 0, 'DH-4': 1000 };

function commitOnMain(project, file) {
  git(project, 'checkout', '-q', 'main');
  git(project, 'pull', '-q', 'origin', 'main');
  fs.mkdirSync(path.join(project, path.dirname(file)), { recursive: true });
  fs.writeFileSync(path.join(project, file), `${file}\n`);
  git(project, 'add', file);
  git(project, 'commit', '-qm', file);
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'fetch', '-q', 'origin');
  return git(project, 'rev-parse', 'HEAD');
}

// DH-1 (M), DH-2 (L) and DH-3 (S) are DONE and landed; DH-4 (M) is DONE without a landing. Each task's change adds
// test/dh-<n>/DH-<n>.txt. After the landing main gains test/late.test.mjs, which no task's accepted change holds.
const built = () => sharedSnapshot('bench-replay-select', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: COORD });
  for (const [id, n] of Object.entries(SIZES)) {
    task(p.project, ['new', `Task ${id}`], { as: COORD });
    refine(p.project, id, COORD, { path: `test/${id.toLowerCase()}`, ...(n && { description: 'Do it. '.repeat(n) }) });
    makeReady(p.project, id);
    task(p.project, ['claim', id], { as: 'codex:w1' });
    advance(p.project, id, 'DONE');
  }
  const merged = commitOnMain(p.project, 'merged.txt');
  task(p.project, ['landed', 'DH-1', 'DH-2', 'DH-3', '--on', 'main', '--commit', merged, '--channel', 'chat: "merged to main"'], { as: COORD });
  commitOnMain(p.project, 'test/late.test.mjs');
  return p;
}, [fileURLToPath(import.meta.url)]);

let shared;
const fixture = () => (shared ??= built());

// Git for Windows needs its installation directory to locate its runtime.
const windows = process.platform === 'win32';
const gitName = windows ? 'git.exe' : 'git';
const gitDir = process.env.PATH.split(path.delimiter).find(dir =>
  path.isAbsolute(dir) && fs.existsSync(path.join(dir, gitName)));
assert.ok(gitDir, 'Git is installed on PATH');
const bin = windows ? gitDir : tmp();
if (!windows) fs.symlinkSync(path.join(gitDir, gitName), path.join(bin, gitName));
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
env.PATH = bin;
// Inspect the only search directory without trying to start an installed agent.
assert.deepEqual(fs.readdirSync(bin).filter(name => /^(claude|codex|pi|gh)(\.|$)/i.test(name)), []);

const hb = (project, args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'bench-replay', 'select', '--project', project, ...args], {
  encoding: 'utf8', windowsHide: true, env: { ...env, HOME: tmp(), ARCHON_HOME: tmp() },
});
const select = (project, args = []) => {
  const out = path.join(tmp(), 'set.json');
  const res = hb(project, ['--out', out, '--json', ...args]);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const set = JSON.parse(res.stdout);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), set);
  return set;
};

test('eligible: lists exactly the landed M and L tasks with baseline, accepted commit, test files, size and kind', () => {
  const p = fixture();
  const set = select(p.project);
  assert.deepEqual(set.tasks.map((t) => t.id).sort(), ['DH-1', 'DH-2']);
  for (const t of set.tasks) {
    const shown = task(p.project, ['show', t.id, '--json']);
    const landing = JSON.parse(git(p.project, 'show', `${shown.ledger}:${shown.landings[0].receipt}`));
    assert.equal(t.title, `Task ${t.id}`);
    assert.equal(t.baseline, shown.derived.claim.baseline);
    assert.equal(t.accepted, landing.integrated);
    assert.equal(t.size, t.id === 'DH-1' ? 'M' : 'L');
    assert.equal(t.size, shown.size.class);
    assert.equal(t.kind, 'code');
    assert.ok(t.tests.includes(`test/${t.id.toLowerCase()}/${t.id}.txt`), t.tests.join(', '));
    assert.ok(!t.tests.includes('test/late.test.mjs'), t.tests.join(', '));
  }
});

test('classes and seed: --classes S,M,L adds the S task; --limit 1 --seed a picks the same task twice', () => {
  const p = fixture();
  assert.deepEqual(select(p.project, ['--classes', 'S,M,L']).tasks.map((t) => t.id).sort(), ['DH-1', 'DH-2', 'DH-3']);
  const first = select(p.project, ['--classes', 'S,M,L', '--limit', '1', '--seed', 'a']).tasks;
  const second = select(p.project, ['--classes', 'S,M,L', '--limit', '1', '--seed', 'a']).tasks;
  assert.equal(first.length, 1);
  assert.deepEqual(second, first);
  // Without a seed the newest accepted task comes first.
  assert.deepEqual(select(p.project, ['--classes', 'S,M,L', '--limit', '1']).tasks.map((t) => t.id), ['DH-3']);
});

test('test files are under test/, tests/ or __tests__/ or named *.test.*, *_test.* or test_*; docs work is markdown or docs/ only', async () => {
  const { isTestFile, kindOf } = await import('../src/bench-replay-select.mjs');
  const yes = ['test/a.mjs', 'pkg/tests/b.py', 'src/__tests__/c.js', 'src/d.test.ts', 'pkg/e_test.go', 'pkg/test_f.py'];
  const no = ['src/testing.mjs', 'latest/x.js', 'src/contest_x.py', 'docs/test.md'];
  assert.deepEqual([...yes, ...no].filter(isTestFile), yes);
  assert.equal(kindOf(['docs/guide.md', 'docs/img.png', 'README.md']), 'docs');
  assert.equal(kindOf(['docs/guide.md', 'test/a.test.mjs']), 'code');
});

const listing = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && !path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).includes('.git'))
  .map((e) => { const f = path.join(e.parentPath, e.name); return `${path.relative(dir, f)} ${fs.readFileSync(f, 'utf8').length}`; }).sort();
const state = (project) => ({ files: listing(project), status: git(project, 'status', '--porcelain', '--ignored'), refs: git(project, 'for-each-ref') });

test('read only: files, git status and refs stay as they were, and an --out inside the project is refused', () => {
  const p = fixture();
  const version = spawnSync('git', ['--version'], { cwd: p.project, encoding: 'utf8', windowsHide: true, env });
  assert.equal(version.status, 0, version.error?.message ?? version.stderr);
  assert.match(version.stdout, /^git version /);
  const before = state(p.project);
  select(p.project, ['--classes', 'S,M,L']);
  const inside = hb(p.project, ['--out', path.join(p.project, 'set.json')]);
  assert.notEqual(inside.status, 0);
  assert.match(inside.stderr, /--out must be outside every git work tree/);
  assert.ok(!fs.existsSync(path.join(p.project, 'set.json')));
  assert.deepEqual(state(p.project), before);
});
