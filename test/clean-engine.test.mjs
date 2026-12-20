// DH-1934: hb clean --yes completes a finished run's worktree through the Archon engine whose home holds it, and removes
// it with git, never forced, when that engine has no record of it or is not installed here; a refusal stays visible.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { setEnv } from './archon-homes-fixture.mjs';
import { cleanRemove } from '../src/clean.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const ACTIVE = '0.18.0';
const CURRENT = '0.20.2';
const OLD = '0.17.2';
// An engine home that exists on disk but whose binary hb's tool store does not hold.
const MISSING = '0.17.1';
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// One stand-in Archon per installed engine: a link to node under tools/archon/<version>. Each call reads the
// ARCHON_HOME it runs under: `workflow runs` prints that home's runs.json; `completion` logs its binary, home and
// arguments to CLEAN_ENGINE_LOG, then exits 1 when the home holds `complete-refuses`, removes the worktree and branch
// when the home's records.json names the branch, and otherwise prints `Not found: <branch>` and exits 0, as Archon does.
for (const v of [ACTIVE, CURRENT, OLD]) placeStandIn(path.join(HOME, '.dev-harness/tools/archon', v, EXE));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
  const home = process.env.ARCHON_HOME;
  const read = (f, d) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : d);
  // Node reads the first argument as a script path, so the command is that path's last part.
  const [cmd, sub] = [path.basename(process.argv[1] ?? ''), process.argv[2]];
  if (cmd === 'complete' || cmd === 'isolation') {
    const args = [cmd, ...process.argv.slice(2)];
    const current = path.basename(path.dirname(process.execPath)) === '${CURRENT}';
    fs.appendFileSync(process.env.CLEAN_ENGINE_LOG, JSON.stringify({ bin: process.execPath, home, args }) + '\\n');
    if (current ? args.length !== 4 || args.slice(0, 3).join(' ') !== 'isolation complete --branch' : args.length !== 2 || cmd !== 'complete') {
      process.stderr.write('Unknown command: ' + cmd);
      process.exit(1);
    }
    const branch = args.at(-1);
    if (fs.existsSync(path.join(home, 'complete-refuses'))) { process.stderr.write('complete refused by the ' + (current ? 'current' : 'old') + ' engine\\n'); process.exit(1); }
    if (!JSON.parse(read(path.join(home, 'records.json'), '[]')).includes(branch)) { process.stdout.write('Not found: ' + branch + '\\n'); process.exit(0); }
    const block = execFileSync('git', ['worktree', 'list', '--porcelain'], { encoding: 'utf8', windowsHide: true }).split('\\n\\n').find((b) => b.includes('branch refs/heads/' + branch));
    execFileSync('git', ['worktree', 'remove', block.split('\\n')[0].slice(9)], { windowsHide: true });
    execFileSync('git', ['update-ref', '-d', 'refs/heads/' + branch], { windowsHide: true });
  } else if (cmd === 'workflow' && sub === 'runs') process.stdout.write(read(path.join(home, 'runs.json'), '{"runs":[],"total":0}'));
  else process.stdout.write('{"runs":[]}');
  process.exit(0);
}\n`);

let n = 0;
// A project on the active engine and an Archon base under the test folder with four engine homes. One finished,
// checked run made its worktree under `engine`'s home; `listedIn` is the home whose run list names that run.
function fixture(t, { active = ACTIVE, engine = OLD, listedIn = engine ?? active } = {}) {
  n += 1;
  const base = path.join(TEST_TMP, `base-${n}`);
  const home = (v) => path.join(base, 'hornbook-engines', v);
  for (const v of [ACTIVE, CURRENT, OLD, MISSING]) fs.mkdirSync(home(v), { recursive: true });
  const log = path.join(base, 'calls.jsonl');
  setEnv(t, 'ARCHON_HOME', base);
  setEnv(t, 'HB_HOME', HOME);
  setEnv(t, 'NODE_OPTIONS', `--require="${SHIM.replaceAll('\\', '/')}"`);
  setEnv(t, 'CLEAN_ENGINE_LOG', log);
  delete process.env.HB_READONLY;
  const { project } = makeProject();
  fs.mkdirSync(path.join(project, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(project, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: active, bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
  const branch = `hb/hornbook-task-${n}`;
  git(project, 'worktree', 'add', '-q', '-b', branch, path.join(engine ? home(engine) : base + '-outside', 'workspaces/o/r/worktrees', `task-${n}`), 'main');
  const wt = git(project, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).at(-1).slice(9);
  fs.writeFileSync(path.join(home(listedIn), 'runs.json'), JSON.stringify({ runs: [{ id: id(n), workflow_name: 'hornbook-task', status: 'completed', working_path: wt }], total: 1 }));
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), `${JSON.stringify({ run: id(n), verdict: 'passed', at: '2026-12-11T10:00:00Z' })}\n`);
  const lines = [];
  return {
    project, wt, branch, home, lines,
    clean: () => cleanRemove(project, { print: (text) => lines.push(...text.split('\n')) }),
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
    hasBranch: () => git(project, 'branch', '--list', branch) !== '',
    registered: () => git(project, 'worktree', 'list', '--porcelain').split('\n').includes(`worktree ${wt}`),
  };
}

test('AC1: a worktree of an earlier engine whose records hold it is completed by that engine in its own home', (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.home(OLD), 'records.json'), JSON.stringify([f.branch]));
  const r = f.clean();
  assert.deepEqual(r.failed.map((i) => i.reason), []);
  assert.ok(f.lines.includes(`removed worktree ${f.wt} (branch ${f.branch})`), f.lines.join('\n'));
  assert.ok(!fs.existsSync(f.wt) && !f.registered() && !f.hasBranch());
  assert.deepEqual(f.calls(), [{ bin: path.join(HOME, '.dev-harness/tools/archon', OLD, EXE), home: f.home(OLD), args: ['complete', f.branch] }]);
});

test('AC2: an earlier engine that has no record of the worktree leaves it, and git removes it with its branch', (t) => {
  const f = fixture(t);
  const r = f.clean();
  assert.deepEqual(r.failed.map((i) => i.reason), []);
  assert.ok(f.lines.includes(`removed worktree ${f.wt} (branch ${f.branch})`), f.lines.join('\n'));
  assert.ok(!fs.existsSync(f.wt) && !f.registered() && !f.hasBranch());
  assert.deepEqual(f.calls().map((c) => [c.home, ...c.args]), [[f.home(OLD), 'complete', f.branch]]);
});

test('AC3: with no binary of the owning engine installed, git removes the worktree and its branch', (t) => {
  // An engine with no binary here lists no runs, so the run's row comes from the active engine's list.
  const f = fixture(t, { engine: MISSING, listedIn: ACTIVE });
  const r = f.clean();
  assert.deepEqual(r.failed.map((i) => i.reason), []);
  assert.deepEqual(r.removed.filter((i) => i.kind === 'worktree').map((i) => i.path), [f.wt]);
  assert.ok(f.lines.includes(`removed worktree ${f.wt} (branch ${f.branch})`), f.lines.join('\n'));
  assert.ok(!fs.existsSync(f.wt) && !f.registered() && !f.hasBranch());
  assert.deepEqual(f.calls(), []);
});

test('AC4: an earlier engine that refuses keeps the worktree and branch, reports its reason and forces nothing', (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.home(OLD), 'complete-refuses'), '');
  const r = f.clean();
  assert.deepEqual(r.removed, []);
  assert.ok(f.lines.includes(`failed worktree ${f.wt}: complete refused by the old engine`), f.lines.join('\n'));
  // A clean worktree that git worktree remove had been asked to remove would be gone.
  assert.ok(fs.existsSync(f.wt) && f.registered() && f.hasBranch());
  assert.deepEqual(f.calls().map((c) => [c.home, ...c.args]), [[f.home(OLD), 'complete', f.branch]]);
});

for (const [label, options] of [
  ['owning engine', { engine: CURRENT }],
  ['active engine outside known homes', { active: CURRENT, engine: null }],
]) {
  test(`0.20.2 completes a finished checkout through the ${label}`, (t) => {
    const f = fixture(t, options);
    fs.writeFileSync(path.join(f.home(CURRENT), 'records.json'), JSON.stringify([f.branch]));
    assert.deepEqual(f.clean().failed.map(i => i.reason), []);
    assert.deepEqual(f.calls(), [{
      bin: path.join(HOME, '.dev-harness/tools/archon', CURRENT, EXE),
      home: f.home(CURRENT), args: ['isolation', 'complete', '--branch', f.branch],
    }]);
    assert.ok(!fs.existsSync(f.wt) && !f.registered() && !f.hasBranch());
  });
}

test('0.20.2 refusal is reported and preserves the checkout and branch', (t) => {
  const f = fixture(t, { engine: CURRENT });
  fs.writeFileSync(path.join(f.home(CURRENT), 'complete-refuses'), '');
  assert.deepEqual(f.clean().removed, []);
  assert.ok(f.lines.includes(`failed worktree ${f.wt}: complete refused by the current engine`), f.lines.join('\n'));
  assert.ok(fs.existsSync(f.wt) && f.registered() && f.hasBranch());
});
