// DH-2327: a claim leaves a contained task branch in place while hb's run records show a paused or live build of the
// task, so the build's commits can still fast-forward onto it; once the run's end is recorded the claim restarts it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fixtures, git, run, task } from './backlog-helpers.mjs';
import { statePath } from '../src/names.mjs';

const BRANCH = 'hb/task/DH-1';
const status = (project) => task(project, ['status', 'DH-1', '--json', '--no-fetch']);
const originHead = (project) => git(project, 'rev-parse', `origin/${BRANCH}`);
const notes = (stderr) => stderr.split('\n').filter((l) => l.startsWith('note:') && l.includes(BRANCH));
const record = (project, row) => fs.appendFileSync(statePath(project, 'runs.jsonl'), `${JSON.stringify(row)}\n`);

// A new commit on origin/main, made without a checkout.
function pushMain(project) {
  const parent = git(project, 'ls-remote', 'origin', 'refs/heads/main').split(/\s+/)[0];
  const commit = git(project, 'commit-tree', `${parent}^{tree}`, '-p', parent, '-m', 'main moves');
  git(project, 'push', '-q', 'origin', `${commit}:refs/heads/main`);
  return commit;
}

function releaseAndReady(project) {
  task(project, ['release', 'DH-1', '--reason', 'scope changed'], { as: 'claude:coord' });
  task(project, ['ready', 'DH-1', '--channel', 'chat: "Publish READY again"'], { as: 'human:robert' });
}

function claim(project) {
  const res = run(project, ['claim', 'DH-1'], { as: 'codex:w2' });
  assert.equal(res.status, 0, res.stderr);
  return res;
}

describe('claim keeps the branch of a task with a build in progress', () => {
  test('a paused run holds the branch, its commits still fast-forward, and its recorded end lets the claim restart', () => {
    const { project } = fixtures.claimed();
    const oldHead = originHead(project);
    // The paused run's head: one commit on top of the old branch head, never pushed.
    const runHead = git(project, 'commit-tree', `${oldHead}^{tree}`, '-p', oldHead, '-m', 'paused run work');
    record(project, { run: 'run-paused-1', task: 'DH-1', workflow: 'hornbook-task' });
    record(project, { run: 'run-paused-1', verdict: 'paused' });
    const mainHead = pushMain(project);
    releaseAndReady(project);

    const res = claim(project);
    assert.equal(originHead(project), oldHead);
    assert.equal(status(project).claim.baseline, oldHead);
    assert.equal(git(project, 'merge-base', '--is-ancestor', originHead(project), runHead), '');
    const held = notes(res.stderr);
    assert.equal(held.length, 1, res.stderr);
    assert.match(held[0], /run-paused-1/);
    assert.match(held[0], /\bpaused\b/);

    // The run's end is recorded: the next claim moves the branch to main as before.
    record(project, { run: 'run-paused-1', verdict: 'blocked' });
    releaseAndReady(project);
    const again = claim(project);
    assert.equal(originHead(project), mainHead);
    assert.equal(status(project).claim.baseline, mainHead);
    assert.match(notes(again.stderr).join('\n'), /had no commits of its own; moved it/);
  });

  test('a live run holds the branch and is named as live', () => {
    const { project } = fixtures.claimed();
    const oldHead = originHead(project);
    record(project, { run: 'run-live-1', task: 'DH-1', workflow: 'hornbook-task' });
    pushMain(project);
    releaseAndReady(project);

    const res = claim(project);
    assert.equal(originHead(project), oldHead);
    assert.equal(status(project).claim.baseline, oldHead);
    const held = notes(res.stderr);
    assert.equal(held.length, 1, res.stderr);
    assert.match(held[0], /run-live-1/);
    assert.match(held[0], /\blive\b/);
  });

  test('run records that exist but cannot be read hold the branch', () => {
    const { project } = fixtures.claimed();
    const oldHead = originHead(project);
    fs.mkdirSync(statePath(project, 'runs.jsonl'));   // a directory: present, yet unreadable as a file
    pushMain(project);
    releaseAndReady(project);

    const res = claim(project);
    assert.equal(originHead(project), oldHead);
    assert.equal(status(project).claim.baseline, oldHead);
    const held = notes(res.stderr);
    assert.equal(held.length, 1, res.stderr);
    assert.match(held[0], /could not be read/);
  });
});
