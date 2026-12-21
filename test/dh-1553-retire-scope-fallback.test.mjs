// DH-1553: in a new Archon home Archon cannot limit its run list to the project and lists every project's runs (scope
// fallback). Retirement still gives back a clean, checked worktree of this repository, and keeps any worktree whose run
// is live, dirty or names another repository; an incomplete fallback list still stops it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { retireRun } from '../src/clean.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const RUNS = path.join(TEST_TMP, 'runs.json');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// The fake Archon, as in clean-retire.test.mjs: it prints this test's run list, and `complete <branch>` removes that
// branch's worktree and the branch in the project it runs in.
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const { execFileSync } = require('child_process');
  const [cmd, branch] = [require('path').basename(process.argv[1] ?? ''), process.argv[2]];
  if (cmd === 'complete') {
    const block = execFileSync('git', ['worktree', 'list', '--porcelain'], { encoding: 'utf8', windowsHide: true }).split('\\n\\n').find((b) => b.includes('branch refs/heads/' + branch + '\\n') || b.endsWith('branch refs/heads/' + branch));
    execFileSync('git', ['worktree', 'remove', block.split('\\n')[0].slice(9)], { windowsHide: true });
    execFileSync('git', ['branch', '-D', branch], { windowsHide: true });
  } else process.stdout.write(require('fs').readFileSync(${JSON.stringify(RUNS)}, 'utf8'));
  process.exit(0);
}\n`);
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` });
delete process.env.HB_READONLY;

// A project with the fake Archon active and one run worktree; `passed` lists the runs its runs.jsonl records passed.
function project(name, passed) {
  const { project: dir } = makeProject();
  fs.mkdirSync(path.join(dir, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(dir, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
  fs.writeFileSync(path.join(dir, '.harness/runs.jsonl'), passed.map((run) => JSON.stringify({ run, verdict: 'passed', at: '2026-12-08T10:00:00Z' })).join('\n') + '\n');
  const wt = path.join(path.dirname(dir), `run-${name}`);
  // A run branch is named hb/<workflow>-<number>.
  git(dir, 'worktree', 'add', '-q', '-b', `hb/hornbook-groom-${name.slice(1)}`, wt, 'main');
  const porcelain = git(dir, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).at(-1).slice(9);
  return { dir, wt: path.normalize(porcelain), porcelain };
}
const row = (n, wt, origin, status = 'completed') => ({ id: id(n), workflow_name: 'hornbook-groom', status, working_path: wt, metadata: { workflow_source: { origin } } });
const fallback = (runs, total = runs.length) => fs.writeFileSync(RUNS, JSON.stringify({ runs, total, scopeFallback: true }));
// The lines retirement printed, or the message it stopped with.
const attempt = (p, n) => { try { return retireRun(p.dir, id(n), p.wt); } catch (e) { return [e.message]; } };

test('a scope-fallback list retires a clean checked run of this project', () => {
  const a = project('a1', [id(1)]);
  fallback([row(1, a.wt, a.dir)]);
  assert.deepEqual(retireRun(a.dir, id(1), a.wt), [`retired worktree ${a.wt}`]);
  assert.ok(!fs.existsSync(a.wt));
});

test('a scope-fallback list never touches another project', () => {
  const a = project('a2', [id(2)]);
  const b = project('b2', [id(3)]);
  fallback([row(2, a.wt, a.dir), row(3, b.wt, b.dir)]);
  assert.deepEqual(retireRun(a.dir, id(2), a.wt), [`retired worktree ${a.wt}`]);
  assert.ok(fs.existsSync(b.wt));
  assert.ok(git(b.dir, 'worktree', 'list', '--porcelain').split('\n').includes(`worktree ${b.porcelain}`));
});

test('a run naming another repository keeps the worktree', () => {
  const a = project('a3', [id(4)]);
  const b = project('b3', []);
  fallback([row(4, a.wt, b.dir)]);
  const out = retireRun(a.dir, id(4), a.wt);
  assert.match(out[0], new RegExp(`^kept worktree ${a.wt.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}: .*another repository`));
  assert.ok(fs.existsSync(a.wt));
});

test('live, dirty and incomplete fallback lists keep the worktree', () => {
  const live = project('a4', [id(5)]);
  fallback([row(5, live.wt, live.dir, 'running')]);
  assert.ok(!attempt(live, 5).some((l) => l.startsWith('retired')));
  assert.ok(fs.existsSync(live.wt));

  const dirty = project('a5', [id(6)]);
  fs.writeFileSync(path.join(dirty.wt, 'left.txt'), 'uncommitted\n');
  fallback([row(6, dirty.wt, dirty.dir)]);
  assert.ok(!attempt(dirty, 6).some((l) => l.startsWith('retired')));
  assert.ok(fs.existsSync(path.join(dirty.wt, 'left.txt')));

  const short = project('a6', [id(7)]);
  fallback([row(7, short.wt, short.dir)], 2);
  assert.ok(!attempt(short, 7).some((l) => l.startsWith('retired')));
  assert.ok(fs.existsSync(short.wt));
});
