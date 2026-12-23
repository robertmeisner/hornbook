// DH-1801: a run's retire reads the task list through the project's own task cache, so after an earlier task read it
// starts no git read of the ledger; its lines stay the same, and the hb clean listing still writes no cache file.
// DH-2786: a retirement examines only its own run's items, and reads the task list only for a run on a task branch.
// DH-1906: the hb clean listing and a whole hb clean read through that cache too, the listing without writing it.
import { test } from 'node:test';
import { registeredPaths } from './clean-paths.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { git, importCommits, makeProject, run, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanPlan, cleanRemove, retireRun } from '../src/clean.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const RUNS = path.join(TEST_TMP, 'runs.json');
const COUNT_GIT = pathToFileURL(path.resolve(import.meta.dirname, 'count-git.mjs')).href;
const RECEIPT = 'receipts/DH-97/20260101T000000000Z-review-aaaaaaaa.json';
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// The fake Archon of test/clean-retire.test.mjs: it prints this test's run list, and `complete <branch>` removes that
// branch's worktree and the branch. Task-script processes also load count-git, which logs their git processes to
// HB_TEST_GIT_LOG when it is set, and each appends its arguments to HB_TEST_TASK_LOG when that is set.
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
}
if (process.env.HB_TEST_TASK_LOG && /[\\\\/]bin[\\\\/]task\\.mjs$/.test(process.argv[1] ?? '')) require('fs').appendFileSync(process.env.HB_TEST_TASK_LOG, process.argv.slice(2).join(' ') + '\\n');\n`);
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}" --import="${COUNT_GIT}"` });
for (const name of ['HB_READONLY', 'HB_TEST_GIT_LOG', 'HB_TEST_TASK_LOG', 'HB_PROJECT']) delete process.env[name];

// A project with a backlog (DH-1 DONE), a review receipt naming hb/hornbook-task-5, and three checked runs: run 1 on
// that receipt-named branch, run 2 on hb/task/DH-1, run 3 on a merged run branch. Each of more adds a checked run on a
// merged branch of that name. No task cache exists afterwards.
function fixture(more = []) {
  const { root, remote, project } = makeProject();
  const md = path.join(root, 'backlog.md');
  fs.writeFileSync(md, [1, 2].map((i) => `## DH-${i}: Task ${i}\n\n- **Outcome:** ${i}.\n`).join('\n'));
  task(project, ['migrate', md, '--stage', 'DH-1=DONE', '--stage', 'DH-2=IDEA', '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: { [RECEIPT]: JSON.stringify({ type: 'review', task: 'DH-97', head: 'hb/hornbook-task-5', base: 'main' }) }, message: 'ledger update' }]);
  fs.mkdirSync(path.join(project, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(project, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
  const dirs = [[1, 'hb/hornbook-task-5'], [2, 'hb/task/DH-1'], [3, 'hb/hornbook-groom-3'], ...more.map((branch, i) => [i + 4, branch])].map(([n, branch]) => {
    git(project, 'worktree', 'add', '-q', '-b', branch, path.join(root, `run-${n}`), 'main');
    return registeredPaths(project).at(-1);
  });
  fs.writeFileSync(RUNS, JSON.stringify({ runs: dirs.map((dir, i) => ({ id: id(i + 1), workflow_name: 'hornbook-task', status: 'completed', working_path: dir })), total: dirs.length, scopeFallback: false }));
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), dirs.map((_, i) => JSON.stringify({ run: id(i + 1), verdict: 'passed', at: '2026-12-10T10:00:00Z' })).join('\n') + '\n');
  const cache = path.join(project, '.git/hb/cache');
  fs.rmSync(cache, { recursive: true, force: true });
  return { root, project, dirs, cache };
}

// The ledger reads (ls-tree, cat-file, log) the task-script processes started while fn ran.
function ledgerReads(root, fn) {
  const log = path.join(root, `git-${fs.readdirSync(root).length}.jsonl`);
  process.env.HB_TEST_GIT_LOG = log;
  try { fn(); } finally { delete process.env.HB_TEST_GIT_LOG; }
  const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).args) : [];
  return lines.filter((args) => ['ls-tree', 'cat-file', 'log'].includes(args[0]));
}

test('retire answers from the warm task cache', () => {
  const { root, project, dirs: [, two] } = fixture();
  const warm = ledgerReads(root, () => {
    const r = run(project, ['list', '--json'], { cli: true, env: { HB_FETCH_WINDOW: '0' } });
    assert.equal(r.status, 0, r.stderr);
  });
  assert.ok(warm.length > 0, 'the cold task read is counted');
  let lines;
  const reads = ledgerReads(root, () => { lines = retireRun(project, id(2), two); });
  assert.deepEqual(lines, [
    `kept worktree ${two}: branch hb/task/DH-1: task DH-1 is DONE`,
    `kept branch hb/task/DH-1: checked out by worktree ${two}`,
  ]);
  assert.deepEqual(reads, []);
});

test("retiring one run examines no other run's worktree and lists no tasks", () => {
  const { root, project, dirs } = fixture(['hb/hornbook-task-6', 'hb/hornbook-task-7']);
  git(project, 'push', '-q', 'origin', 'hb/task/DH-1');
  // What a killed baseline check of run 4 and a killed lane check left behind.
  for (const dir of [`hb-baseline-${id(4)}-aaaaaa/checkout`, 'hb-lane-check-aaaaaa/wt']) {
    git(project, 'worktree', 'add', '-q', '--detach', path.join(root, dir), 'main');
    dirs.push(registeredPaths(project).at(-1));
  }
  fs.writeFileSync(path.join(root, 'hb-lane-check-aaaaaa/owner.json'), JSON.stringify({ pid: 1, host: 'another-host' }));
  const own = dirs[2];
  const [gitLog, taskLog] = ['retire-git.jsonl', 'retire-task.log'].map((f) => path.join(root, f));
  const script = `import { retireRun } from ${JSON.stringify(pathToFileURL(path.resolve('src/clean.mjs')).href)};
    console.log(JSON.stringify(retireRun(...${JSON.stringify([project, id(3), own])})));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_TEST_GIT_LOG: gitLog, HB_TEST_TASK_LOG: taskLog, TMPDIR: root, TMP: root, TEMP: root } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [`retired worktree ${own}`]);
  const same = (p) => { const f = path.resolve(p); return process.platform === 'win32' ? f.toLowerCase() : f; };
  const examined = fs.readFileSync(gitLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((g) => g.args.includes('status')).map((g) => same(g.cwd));
  assert.ok(examined.includes(same(own)), "the run's own worktree is examined");
  assert.deepEqual({ examined: examined.filter((dir) => dir !== same(own)), tasks: fs.existsSync(taskLog) ? fs.readFileSync(taskLog, 'utf8').trim().split('\n') : [] }, { examined: [], tasks: [] });
  assert.deepEqual(dirs.filter((dir) => !fs.existsSync(dir)), [own]);
});

test('retire lines are unchanged', () => {
  const { project, dirs: [one, two, three] } = fixture();
  assert.deepEqual(retireRun(project, id(1), one), [
    `kept worktree ${one}: branch hb/hornbook-task-5: named by receipt ${RECEIPT}`,
    `kept branch hb/hornbook-task-5: checked out by worktree ${one}`,
  ]);
  assert.deepEqual(retireRun(project, id(2), two), [
    `kept worktree ${two}: branch hb/task/DH-1: task DH-1 is DONE`,
    `kept branch hb/task/DH-1: checked out by worktree ${two}`,
  ]);
  assert.deepEqual(retireRun(project, id(3), three), [`retired worktree ${three}`]);
  assert.ok(!fs.existsSync(three));
});

test('clean plan writes no task cache', () => {
  const { project, dirs: [one], cache } = fixture();
  const plan = cleanPlan(project);
  assert.equal(plan.keep.find((i) => i.kind === 'worktree' && i.path === one)?.reason, `branch hb/hornbook-task-5: named by receipt ${RECEIPT}`);
  assert.ok(!fs.existsSync(cache), `${cache} exists`);
});

// Fills the project's task cache with a task read and checks that it read the ledger.
function warm(root, project) {
  const reads = ledgerReads(root, () => {
    const r = run(project, ['list', '--json'], { cli: true, env: { HB_FETCH_WINDOW: '0' } });
    assert.equal(r.status, 0, r.stderr);
  });
  assert.ok(reads.length > 0, 'the cold task read is counted');
}

// Name, size and modification time of every file under dir.
const files = (dir) => fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, f)).filter((f) => fs.statSync(f).isFile()).sort()
  .map((f) => { const s = fs.statSync(f); return [path.relative(dir, f), s.size, s.mtimeMs]; });

test('clean plan answers from the warm task cache', () => {
  const { root, project, dirs: [one] } = fixture();
  warm(root, project);
  let plan;
  assert.deepEqual(ledgerReads(root, () => { plan = cleanPlan(project); }), []);
  assert.equal(plan.keep.find((i) => i.kind === 'worktree' && i.path === one)?.reason, `branch hb/hornbook-task-5: named by receipt ${RECEIPT}`);
});

test('clean plan changes no file of the warm task cache', () => {
  const { root, project, cache } = fixture();
  warm(root, project);
  const before = files(cache);
  assert.ok(before.length > 0, 'the warm read stored files');
  cleanPlan(project);
  assert.deepEqual(files(cache), before);
});

test('clean removal answers from the warm task cache', () => {
  const { root, project, dirs } = fixture();
  warm(root, project);
  let r;
  assert.deepEqual(ledgerReads(root, () => { r = cleanRemove(project); }), []);
  assert.ok(r.removed.some((i) => i.kind === 'worktree' && i.path === dirs[2]), 'the merged run worktree is removed');
  assert.ok(fs.existsSync(dirs[0]) && fs.existsSync(dirs[1]));
});
