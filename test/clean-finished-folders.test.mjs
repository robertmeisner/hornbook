// DH-2910: after a check or a background run's supervisor has recorded a verdict, the folders other finished runs left go
// by themselves, as hb clean --yes removes them. What may still be needed stays, and what goes wrong changes no verdict.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { importCommits, receiptFile, taskFile } from './backlog-helpers.mjs';
import { calls, archon, exe, git, HB, ROOT, RUN, stage } from './run-retrospective-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanFinished } from '../src/clean-finished.mjs';
import { cleanRemove } from '../src/clean.mjs';
import { HARNESS_GITIGNORE } from '../src/util.mjs';

const href = (file) => pathToFileURL(path.join(ROOT, file)).href;
const slash = (p) => p.replaceAll('\\', '/');
const { HB_HOME } = archon();
const bin = path.join(HB_HOME, '.dev-harness/tools/archon/test', exe);
// The stand-in engine: it answers the checked run and the run list of a fixture, and complete and abandon give back a
// worktree as Archon's do. complete refuses the branch HB_TEST_REFUSE names.
const SHIM = path.join(TEST_TMP, 'engine.cjs');
fs.writeFileSync(SHIM, `if (process.execPath === ${JSON.stringify(bin)}) {
  const fs = require('node:fs');
  const { execFileSync } = require('node:child_process');
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true });
  const [sub, id] = process.argv.slice(2);
  const cmd = require('node:path').basename(process.argv[1]);
  const { runs } = JSON.parse(fs.readFileSync(process.env.HB_TEST_RUNS, 'utf8'));
  const run = runs.find((r) => r.id === id);
  const say = (value) => { fs.writeSync(1, JSON.stringify(value)); process.exit(0); };
  if (cmd === 'complete') {
    if (sub === process.env.HB_TEST_REFUSE) { process.stderr.write('refused by the stand-in\\n'); process.exit(1); }
    const block = git('worktree', 'list', '--porcelain').split('\\n\\n').find((b) => b.split('\\n').includes('branch refs/heads/' + sub));
    git('worktree', 'remove', block.split('\\n')[0].slice(9));
    git('branch', '-D', sub);
    process.exit(0);
  }
  if (cmd === 'project') say({ projects: [] });
  if (cmd !== 'workflow') process.exit(2);
  if (sub === 'run') process.exit(0);
  if (sub === 'get' && run) say(run);
  if (sub === 'runs') say({ runs: runs.map(({ nodes, ...row }) => row), total: runs.length, scopeFallback: false });
  if (sub === 'abandon' && run) {
    git('worktree', 'remove', run.working_path);
    say({ ok: true, runId: id, action: 'abandon', status: 'cancelled', releasedWorktrees: [{ path: run.working_path, branch: null }] });
  }
  process.exit(2);
}\n`);
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AT = '2026-11-05T09:00:00.000Z';
const json = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };

// A project whose ledger has DH-1 DONE and DH-2 READY and confirms run 50, the run under check in a worktree of its own,
// and one worktree for each other run of `others`: [name, { workflow, status, verdict, task, ended, record, lines, share }].
// A record of null leaves none, share puts the run on the folder of an earlier one.
function fixture(others = [], { gate = 'completed' } = {}) {
  const { p, detail, artifacts } = stage({ workflow: 'hornbook-selftest', gate, improvement: { retrospective: 'off' }, seed: false });
  const root = path.dirname(p);
  const checked = { ...JSON.parse(fs.readFileSync(detail, 'utf8')), id: RUN, user_message: 'selftest' };
  const own = checked.working_path;
  const origin = path.join(root, 'origin.git');
  git(p, 'clone', '-q', '--bare', '.', origin);
  const tip = importCommits(origin, 'refs/heads/hb/backlog', [{ files: Object.fromEntries([taskFile('DH-1'), taskFile('DH-2'),
    receiptFile('DH-1', 'groom', 'claude:coord', 1, { run: id(50) })]) }]).at(-1);
  json(path.join(p, '.harness/stub.json'), { list: { ledger: tip, tasks: [{ id: 'DH-1', stage: 'DONE' }, { id: 'DH-2', stage: 'READY' }] } });
  fs.writeFileSync(path.join(p, '.harness/.gitignore'), HARNESS_GITIGNORE);
  git(p, 'remote', 'add', 'origin', origin);
  fs.renameSync(own, `${own}-files`);
  git(p, 'worktree', 'add', '-q', '-b', 'hb/hornbook-selftest-1', own, 'main');
  fs.cpSync(`${own}-files`, own, { recursive: true });
  fs.appendFileSync(path.join(p, '.git/info/exclude'), '\n.archon/\n');
  const runs = [checked];
  const lines = [];
  const folders = {};
  others.forEach(([name, o], i) => {
    const n = o.n ?? i + 10;
    const { workflow = 'hornbook-task', status = 'completed', verdict = 'passed', task = 'DH-2', ended = AT, record = {} } = o;
    const wt = folders[name] = o.share ? folders[o.share] : path.join(root, 'runs', name);
    if (!o.share) git(p, 'worktree', 'add', '-q', '-b', `hb/${workflow}-${n}`, wt, 'main');
    runs.push({ id: id(n), workflow_name: workflow, status, working_path: wt, completed_at: ended, ...(task && { user_message: `Backlog task ${task} v` }) });
    const kept = path.join(root, 'artifacts/runs', id(n));
    if (record) json(path.join(kept, 'run-record.json'), { run: id(n), verdict, ...record });
    if (verdict) lines.push({ run: id(n), workflow, verdict, at: ended, artifacts: kept });
    lines.push(...(o.lines ?? []).map((line) => ({ run: id(n), ...line })));
  });
  fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
  json(path.join(root, 'runs.json'), { runs });
  return { p, root, own, folders, artifacts, looks: path.join(p, '.harness/clean-looked.json') };
}
const here = (f) => Object.keys(f.folders).filter((name) => fs.existsSync(f.folders[name])).sort();
function env(f, extra = {}) {
  const all = { ...process.env, HB_HOME, HB_ACTOR: '', HB_TEST_RUNS: path.join(f.root, 'runs.json'), NODE_OPTIONS: `--require="${slash(SHIM)}"`, ...extra };
  delete all.HB_READONLY;
  return all;
}
const verdictOf = (f) => JSON.parse(fs.readFileSync(path.join(f.artifacts, 'run-record.json'), 'utf8')).verdict;

// hb run --check of the run, as a person starts it.
function check(f, extra) {
  const r = spawnSync(process.execPath, [HB, 'run', '--check', RUN, '--as', 'claude:tester', '--project', f.p], { cwd: f.p, encoding: 'utf8', windowsHide: true, env: env(f, extra) });
  return { status: r.status, output: r.stdout + r.stderr };
}
// The supervisor of the same run started in the background.
function background(f) {
  const log = path.join(f.root, 'supervisor.log');
  const fd = fs.openSync(log, 'w');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await (await import(${JSON.stringify(href('src/detach.mjs'))})).supervise()`], {
    cwd: f.p, stdio: ['pipe', fd, 'pipe'], encoding: 'utf8', windowsHide: true, env: env(f),
    input: JSON.stringify({ project: f.p, bin, workflow: 'hornbook-selftest', expectedRun: RUN, args: [], log, token: randomBytes(12).toString('hex'),
      actor: 'claude:tester', timing: { heartbeatMs: 60000, spendMs: 60000, readMs: 30000 } }),
  });
  fs.closeSync(fd);
  return { status: r.status, output: fs.readFileSync(log, 'utf8') + r.stderr };
}
// The step alone in this process, with the environment the command gives it.
function step(f, opts = {}, extra = {}) {
  const saved = { ...process.env };
  const set = { ...env(f), ...extra };
  for (const name of Object.keys(process.env)) if (!(name in set)) delete process.env[name];
  Object.assign(process.env, set);
  const printed = [];
  try { cleanFinished(f.p, RUN, { print: (line) => printed.push(line), ...opts }); } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  }
  return printed;
}

const failed = { status: 'failed', verdict: 'blocked' };
const GOES = [
  ['passed', {}],
  ['failed-done', { ...failed, task: 'DH-1' }],
  ['blocked-done', { verdict: 'blocked', task: 'DH-1' }],
  ['groom-applied', { n: 50, workflow: 'hornbook-groom' }],
];
const STAYS = [
  ['failed-open', failed],
  ['blocked-open', { verdict: 'blocked' }],
  ['failed-unknown-task', { ...failed, task: 'DH-99' }],
  ['failed-no-task', { ...failed, task: null }],
  ['running', { status: 'running', verdict: null, record: null }],
  ['paused', { status: 'paused', verdict: null, record: null }],
  ['unchecked', { verdict: null }],
  ['proposal-waits', { workflow: 'hornbook-groom' }],
  ['unsettled', { record: { unfinished: 'the delivery was refused' } }],
  ['no-record', { record: null }],
  ['resumed-unchecked', { verdict: 'blocked', task: 'DH-1', lines: [{ recovery: 'resume' }] }],
  ['operator-stop', { ...failed, task: 'DH-1', lines: [{ operatorStop: { reason: 'outcome_unknown', occurrence: 'one' } }] }],
  ['adoption-source', { ...failed, n: 60 }],
  ['adopted', { n: 61, share: 'adoption-source', lines: [{ recovery: 'adopt', sourceRun: id(60) }] }],
  ['adopted-from-unlisted-run', { lines: [{ recovery: 'adopt', sourceRun: id(70) }] }],
];

for (const [name, go, gate] of [['a checked run', check, 'completed'], ['a background run that did not pass', background, 'failed']]) {
  test(`after ${name}, the folders other finished runs left go and every folder that may still be needed stays`, () => {
    const f = fixture([...GOES, ...STAYS], { gate });
    const { status, output } = go(f);
    assert.equal(verdictOf(f), gate === 'completed' ? 'passed' : 'blocked', output);
    assert.equal(status, 0, output);
    assert.deepEqual(here(f), STAYS.map(([n]) => n).sort(), output);
    for (const [n] of GOES) assert.equal(output.split('\n').filter((line) => line.includes(`removed the folder of a finished run: `) && line.endsWith(path.join('runs', n))).length, 1, output);
    assert.equal(git(f.p, 'branch', '--list', 'hb/hornbook-task-10'), '', 'the run branch goes with its folder');
    // The run's own folder follows its own rules: a background run that did not pass keeps it.
    assert.equal(fs.existsSync(f.own), gate !== 'completed', output);
  });
}

test('with no other folder that could go, a check asks no other folder for its Git status and reads no task list', () => {
  const cost = (others) => {
    const f = fixture(others);
    const log = path.join(f.root, 'git.jsonl');
    const { status, output } = check(f, { HB_TEST_GIT_LOG: log, NODE_OPTIONS: `--require="${slash(SHIM)}" --import="${href('test/count-git.mjs')}"` });
    assert.equal(status, 0, output);
    const inRuns = (p) => typeof p === 'string' && slash(p).includes('/runs/');
    const asked = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter(({ args, cwd }) => args.includes('status') && (inRuns(cwd) || args.some(inRuns)));
    return { asked: asked.length, lists: calls(f.p).filter(([name]) => name === 'list').length };
  };
  assert.deepEqual(cost([['running', { status: 'running', verdict: null }], ['unchecked', { verdict: null }], ['failed-no-task', { ...failed, task: null }]]), { asked: 0, lists: 0 });
  // The counters see both reads when a folder does come into question.
  const spent = cost([['blocked-done', { verdict: 'blocked', task: 'DH-1' }]]);
  assert.ok(spent.asked > 0 && spent.lists > 0, JSON.stringify(spent));
});

test('a removal that fails changes neither the verdict nor the exit code', () => {
  const alone = fixture();
  const f = fixture([['passed', {}], ['second', { ended: '2026-11-05T08:00:00.000Z' }]]);
  const before = check(alone);
  const { status, output } = check(f, { HB_TEST_REFUSE: 'hb/hornbook-task-10' });
  assert.deepEqual([status, verdictOf(f)], [before.status, verdictOf(alone)], output);
  assert.deepEqual(here(f), ['passed'], 'the next folder still goes');
  assert.match(output, /folders of other finished runs may be left: .*; hb clean lists them/);
});

test('an error in the step is one line, and inside a workflow run it does nothing', () => {
  const f = fixture([['passed', {}], ['second', {}]]);
  const printed = step(f, { remove() { throw new Error('the folder is gone\nsecond line'); } });
  assert.deepEqual(printed, ['folders of other finished runs may be left: the folder is gone; hb clean lists them']);
  assert.deepEqual(step(f, {}, { HB_READONLY: '1' }), []);
  assert.deepEqual(here(f), ['passed', 'second']);
});

test('after the time limit no further folder is started, and a later check goes on with the folders not looked at', () => {
  const f = fixture([['oldest', { ended: '2026-11-01T09:00:00.000Z' }], ['newer', { ended: '2026-11-02T09:00:00.000Z' }], ['newest', { ended: '2026-11-03T09:00:00.000Z' }]]);
  // The two newer folders hold work that is not committed, so they stay at every look.
  for (const name of ['newer', 'newest']) fs.writeFileSync(path.join(f.folders[name], 'left.txt'), 'mine\n');
  let clock = Date.parse('2026-11-06T09:00:00.000Z');
  const later = () => {
    const looked = [];
    const printed = step(f, { now: () => clock, remove(project, opts) {
      looked.push(Object.keys(f.folders).find((name) => opts.only({ kind: 'worktree', name: f.folders[name], path: f.folders[name] })));
      clock += 40_000;
      return cleanRemove(project, opts);
    } });
    return { looked, printed: printed.length };
  };
  assert.deepEqual(later(), { looked: ['newest', 'newer'], printed: 0 });
  assert.deepEqual(here(f), ['newer', 'newest', 'oldest']);
  assert.deepEqual(later(), { looked: ['oldest', 'newest'], printed: 1 });
  assert.deepEqual(here(f), ['newer', 'newest']);
  // Looked at longest ago comes first, and a damaged file only means that nothing was looked at yet.
  assert.deepEqual(later().looked, ['newer', 'newest']);
  fs.writeFileSync(f.looks, '{ damaged');
  assert.deepEqual(later().looked, ['newest', 'newer']);
});
