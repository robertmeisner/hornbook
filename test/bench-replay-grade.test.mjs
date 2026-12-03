// DH-1447: hb bench-replay validate says whether a replay instance's held-back tests fail at the baseline and pass at the
// accepted commit with a passing full check; hb bench-replay grade scores an attempt worktree as solved and regressed
// without changing it. The fixture is a local git project whose tests are node scripts; no network and no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git, tmp } from './backlog-helpers.mjs';

Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });

const ROOT = path.resolve(import.meta.dirname, '..');
const TIERS = { checkTiers: { full: { test: 'node run-all.mjs' }, singleTest: ['node', '{test}'] } };
const RUN_ALL = `import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const bad = readdirSync('test').filter((f) => f.endsWith('.test.mjs')).filter((f) => spawnSync(process.execPath, ['test/' + f], { windowsHide: true }).status !== 0);
process.exit(bad.length ? 1 : 0);
`;
const check = (expr) => `import assert from 'node:assert';\n${expr}\n`;
const ADD_BUG = 'export const add = (a, b) => a - b;\n';
const ADD_FIX = 'export const add = (a, b) => a + b;\n';
const MUL_BAD = 'export const mul = (a, b) => a + b;\n';

function write(dir, files) {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
}
function commit(project, files) {
  write(project, files);
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', Object.keys(files).join(' '));
  return git(project, 'rev-parse', 'HEAD');
}

// baseline: add is wrong, mul and its test are right. accepted: add fixed plus test/add.test.mjs (DH-1). DH-2's held-back
// test/again.test.mjs only checks add after the fix, so it already passes at its baseline.
let shared;
const fixture = () => shared ??= (() => {
  const root = tmp();
  const project = path.join(root, 'p');
  git(root, 'init', '-q', '-b', 'main', project);
  git(project, 'config', 'user.email', 't@example.com');
  git(project, 'config', 'user.name', 'T');
  const baseline = commit(project, {
    'hornbook.json': JSON.stringify(TIERS), 'run-all.mjs': RUN_ALL, 'src/add.mjs': ADD_BUG, 'src/mul.mjs': 'export const mul = (a, b) => a * b;\n',
    'test/mul.test.mjs': check("import { mul } from '../src/mul.mjs';\nassert.equal(mul(2, 3), 6);"),
  });
  const accepted = commit(project, { 'src/add.mjs': ADD_FIX, 'test/add.test.mjs': check("import { add } from '../src/add.mjs';\nassert.equal(add(2, 3), 5);") });
  const again = commit(project, { 'test/again.test.mjs': check("import { add } from '../src/add.mjs';\nassert.equal(add(1, 1), 2);") });
  const set = path.join(root, 'set.json');
  fs.writeFileSync(set, JSON.stringify({ tasks: [
    { id: 'DH-1', baseline, accepted, tests: ['test/add.test.mjs'] },
    { id: 'DH-2', baseline: accepted, accepted: again, tests: ['test/again.test.mjs'] },
  ] }));
  return { root, project, baseline, set };
})();

// An attempt worktree at the baseline commit with the given files changed and left uncommitted.
function attempt(files = {}) {
  const { project, baseline } = fixture();
  const dir = path.join(tmp(), 'attempt');
  git(project, 'worktree', 'add', '-q', '--detach', dir, baseline);
  write(dir, files);
  return dir;
}

const hb = (args) => {
  const scratch = tmp();
  const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'bench-replay', ...args, '--project', fixture().project], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, HOME: tmp(), ARCHON_HOME: tmp(), TMPDIR: scratch },
  });
  // Every scratch copy is removed when the command ends.
  assert.deepEqual(fs.readdirSync(scratch), [], 'scratch copies left behind');
  return res;
};
const grade = (worktree, extra = []) => hb(['grade', '--set', fixture().set, '--task', 'DH-1', '--worktree', worktree, ...extra]);

test('validate: a fix with its new test is valid; a held-back test that passes at the baseline is not red at baseline', () => {
  const res = hb(['validate', '--set', fixture().set, '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.deepEqual(JSON.parse(res.stdout).instances, [
    { id: 'DH-1', valid: true, reason: null },
    { id: 'DH-2', valid: false, reason: 'not red at baseline' },
  ]);
});

test('solved: the accepted fix is solved, the unchanged baseline is not', () => {
  const fixed = grade(attempt({ 'src/add.mjs': ADD_FIX }));
  assert.equal(fixed.status, 0, fixed.stderr + fixed.stdout);
  assert.match(fixed.stdout, /^solved: true$/m);
  const unchanged = grade(attempt());
  assert.equal(unchanged.status, 0, unchanged.stderr + unchanged.stdout);
  assert.match(unchanged.stdout, /^solved: false$/m);
});

test('solved: an attempt whose hornbook.json has no checkTiers.singleTest is refused', () => {
  const res = grade(attempt({ 'src/add.mjs': ADD_FIX, 'hornbook.json': JSON.stringify({ checkTiers: { full: TIERS.checkTiers.full } }) }));
  assert.equal(res.status, 1);
  assert.match(res.stderr, /no checkTiers\.singleTest, so solved and regressed cannot be told apart/);
});

test('regressed: breaking another test is solved and regressed; the accepted fix alone is not regressed', () => {
  const broken = grade(attempt({ 'src/add.mjs': ADD_FIX, 'src/mul.mjs': MUL_BAD }), ['--json']);
  assert.equal(broken.status, 0, broken.stderr + broken.stdout);
  assert.deepEqual(JSON.parse(broken.stdout), { task: 'DH-1', solved: true, regressed: true });
  const fixed = grade(attempt({ 'src/add.mjs': ADD_FIX }));
  assert.match(fixed.stdout, /^regressed: false$/m);
});

test('attempt untouched: status and file hash are the same after grade, and no held-back file remains', () => {
  const dir = attempt({ 'src/add.mjs': ADD_FIX, 'src/mul.mjs': MUL_BAD });
  const state = () => {
    const hash = createHash('sha256');
    const visit = (rel) => {
      for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (e.name === '.git') continue;
        const f = path.join(rel, e.name);
        if (e.isDirectory()) visit(f); else hash.update(`${f}\0`).update(fs.readFileSync(path.join(dir, f)));
      }
    };
    visit('');
    return { status: git(dir, 'status', '--porcelain'), hash: hash.digest('hex') };
  };
  const before = state();
  const res = grade(dir);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.match(res.stdout, /^solved: true$/m);
  assert.deepEqual(state(), before);
  assert.equal(fs.existsSync(path.join(dir, 'test/add.test.mjs')), false);
});
