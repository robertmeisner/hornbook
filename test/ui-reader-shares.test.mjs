// DH-2799: the report and the two lists of one dashboard refresh share one reading of the backlog and one working-out of
// its tasks in the reader process, which stores what it learned from Git. The reads go through runScript, as the page
// sends them; the reader's own GIT_TRACE file shows the git commands each read ran.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { advance, git, makeReady, setup, snapshot, task } from './backlog-helpers.mjs';
import { runScript, spawnScript } from '../src/ui-reads.mjs';

const LEDGER = 'refs/remotes/origin/hb/backlog';
const BRANCH = 'refs/remotes/origin/hb/task/DH-1';
const READING = ['ls-tree -r', 'cat-file --batch', 'log --reverse'];

// DH-1 is in review and DH-2 untouched; `began` is where DH-1's branch started.
const fixture = () => snapshot('ui-reader-shares', () => {
  const p = setup(2);
  makeReady(p.project, 'DH-1');
  task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });
  const began = git(p.project, 'rev-parse', BRANCH);
  advance(p.project, 'DH-1', 'REVIEW');
  return { ...p, began };
});

// The fixture with a reader that traces its git commands; `ran()` names the reading commands traced since the last call.
function open(t) {
  const { root, project: dir, began } = fixture();
  const project = { dir };
  const trace = path.join(root, 'trace.log');
  let child;
  const traced = (file, args, options) => (child = fork(file, args, { ...options, env: { ...options.env, GIT_TRACE: trace }, windowsHide: true }));
  t.after(async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  });
  const ledger = git(dir, 'rev-parse', LEDGER);
  const common = path.join(dir, '.git/hb');
  const pin = ['--ref', ledger, '--no-fetch'];
  return {
    dir, began, ledger, common, list: ['list', ...pin], all: ['list', '--all', ...pin], show: ['show', 'DH-1', ...pin],
    read: (args) => runScript(project, args, { fork: traced }),
    alone: (args) => spawnScript(project, args),
    ran() {
      const text = fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8') : '';
      fs.rmSync(trace, { force: true });
      return { any: /git /.test(text), reading: READING.filter((c) => new RegExp(`git.* ${c}(\\s|$)`, 'm').test(text)) };
    },
    // The files of every script version's cache folder whose name matches.
    cached: (name) => fs.globSync('cache/*/*', { cwd: common }).filter((f) => name.test(path.basename(f))).map((f) => path.join(common, f)),
  };
}

const stage = (answer) => answer.tasks.find((r) => r.id === 'DH-1').stage;

test('report, list and list --all of one revision read the backlog once', async (t) => {
  const { read, alone, ran, cached, list, all } = open(t);
  const reads = [['report', '--now', new Date().toISOString()], list, all];
  const expected = [];
  for (const args of reads) expected.push(await alone(args));
  // The texts stay stored; the printed lists go, so the reader works its lists out.
  for (const file of cached(/^result-/)) fs.rmSync(file);
  const answers = [];
  for (const args of reads) {
    answers.push(await read(args));
    const { any, reading } = ran();
    if (args[0] === 'report') assert.ok(any, 'the trace shows the reader\'s git commands');
    assert.deepEqual(reading, [], `${args[0]} read the backlog from git again`);
  }
  assert.deepEqual(answers, expected);
});

test('what a refresh learned from Git is stored', async (t) => {
  const { read, common, cached, list, all } = open(t);
  fs.rmSync(path.join(common, 'cache'), { recursive: true, force: true });
  for (const args of [['report'], list, all]) await read(args);
  const [file] = cached(/^answers\.json$/);
  assert.ok(file, 'the refresh wrote its answers');
  assert.ok(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).some((k) => k.includes(':')), 'they hold entries');
});

test('the lists of one refresh show one moment', async (t) => {
  const { dir, began, read, alone, list, all } = open(t);
  await read(['report']);
  assert.equal(stage(await read(list)), 'REVIEW');
  git(dir, 'update-ref', BRANCH, began);
  assert.equal(stage(await read(all)), 'REVIEW', 'the second list shows the moment of the first');
  assert.equal(stage(await alone(all)), 'IMPLEMENTING', 'the same list asked for alone shows the branch as it is now');
});

test('a report about a newer backlog keeps the reader\'s kept one', async (t) => {
  const { dir, ledger, common, read, ran, list, show } = open(t);
  await read(list);
  task(dir, ['new', 'Newer task'], { as: 'claude:coord' });
  const report = await read(['report', '--ref', ledger, '--no-fetch']);
  assert.notEqual(report.ledger, ledger, 'the report is about the newer backlog');
  for (const stored of ['cache', 'blobs']) fs.rmSync(path.join(common, stored), { recursive: true, force: true });
  ran();
  assert.equal((await read(show)).id, 'DH-1');
  assert.deepEqual(ran().reading.filter((c) => c !== 'log --reverse'), [], 'the shown revision was read from git again');
});
