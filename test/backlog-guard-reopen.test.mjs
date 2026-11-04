// DH-40: writes never silently move a task back, --dry-run previews every write, and backlog/ follows the ledger.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { syncCheckout } from '../components/backlog/lib/ledger.mjs';
import { advance, clone, fixtures, git, ledgerTip, makeProject, makeReady, run, sameInClone, setup, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const status = (p, id = 'DH-1') => task(p, ['status', id, '--json']);
const taskFile = (p, id) => path.join(p, 'backlog/tasks', fs.readdirSync(path.join(p, 'backlog/tasks')).find((f) => f.startsWith(`${id.toLowerCase()} - `)));
const branches = (p) => git(p, 'ls-remote', 'origin', 'refs/heads/hb/task/*');
const checkoutHead = (p) => git(path.join(p, 'backlog'), 'rev-parse', 'HEAD');
const verifyFields = (p, id = 'DH-1') => task(p, ['history', '--task', id, '--json']).history.filter((r) => r.type === 'verify').at(-1).receipt;

// The state a dry run must leave as it found it.
const snapshot = (p, remote) => ({ tip: ledgerTip(remote), branches: branches(p), head: checkoutHead(p),
  files: fs.readdirSync(path.join(p, 'backlog/tasks')).map((f) => fs.readFileSync(path.join(p, 'backlog/tasks', f), 'utf8')) });

function expectRefused(p, remote, args, as, pattern) {
  const tip = ledgerTip(remote);
  const res = run(p, args, { as });
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, pattern);
  assert.match(res.stderr, /reopen it with reject or scope-change, or change the task/);
  assert.equal(ledgerTip(remote), tip);
  // A dry run of the same write is refused with the same message and prints nothing.
  const dry = run(p, [...args, '--dry-run', '--json'], { as });
  assert.equal(dry.status, 1);
  assert.equal(dry.stdout, '');
  assert.equal(dry.stderr, res.stderr);
  return res.stderr;
}

describe('regression guard', () => {
  test('explicit reopens are written, with a note on stderr and unchanged --json output', () => {
    const { project } = fixtures.tasks(3);
    for (const id of ['DH-1', 'DH-2', 'DH-3']) {
      makeReady(project, id);
      task(project, ['claim', id], { as: 'codex:w1' });
      advance(project, id, 'DONE');
    }
    const check = (res, note) => { assert.equal(res.status, 0, res.stderr); JSON.parse(res.stdout); assert.match(res.stderr, note); };
    check(run(project, ['reject', 'DH-1', '--to', 'IMPLEMENTING', '--reason', 'no', '--channel', 'c', '--json'], { as: 'human:robert' }), /note: DH-1 moved from DONE to READY \(owner reject\)/);
    check(run(project, ['scope-change', 'DH-2', '--reason', 'wider', '--channel', 'c', '--json'], { as: 'human:robert' }), /note: DH-2 moved from DONE to REFINING \(scope-change\)/);
    const file = taskFile(project, 'DH-3');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Do DH-3.', 'Do DH-3 and more.'));
    check(run(project, ['save', 'DH-3', '--json'], { as: 'claude:coord' }), /note: DH-3 moved from DONE to REFINING \(new task version\)/);
    // DH-1 again: claimed after the reject, it is at REVIEW, so its release is unfinished.
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    assert.equal(stageOf(project, 'DH-1'), 'REVIEW');
    const res = run(project, ['release', 'DH-1', '--reason', 'x', '--json'], { as: 'claude:coord' });
    check(res, /note: DH-1 moved from REVIEW to REFINING \(unfinished release\)/);
    assert.deepEqual(JSON.parse(res.stdout).finished, false);
  });
});
