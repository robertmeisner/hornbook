// DH-102: a new claim restarts a stale task branch from the integration head, and never overwrites a concurrent move.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { commitOnTaskBranch, fixtures, git, run, task } from './backlog-helpers.mjs';

const BRANCH = 'hb/task/DH-1';
const status = (project) => task(project, ['status', 'DH-1', '--json']);
const short = (sha) => sha.slice(0, 12);
const restartNote = (stderr) => stderr.split('\n').filter((l) => l.startsWith('note:') && l.includes(BRANCH));

// A commit on main after the task's first claim, so the stale branch can be restarted onto it.
function pushMain(project) {
  git(project, 'checkout', '-q', 'main');
  fs.appendFileSync(path.join(project, 'app.txt'), `main ${Date.now()}\n`);
  git(project, 'add', 'app.txt');
  git(project, 'commit', '-qm', 'main moves');
  git(project, 'push', '-q', 'origin', 'main');
  return git(project, 'rev-parse', 'HEAD');
}

// Release the old claim and let the PO approve the task again, as after an unfinished release.
function releaseAndReady(project) {
  task(project, ['release', 'DH-1', '--reason', 'stale harness branch'], { as: 'claude:coord' });
  task(project, ['ready', 'DH-1', '--channel', 'chat: "Publish READY again"'], { as: 'human:robert' });
}

const originHead = (project) => git(project, 'rev-parse', `origin/${BRANCH}`);

describe('claim restart', () => {
  test('a claim moves a branch with no commits of its own to origin/main and starts its baseline there', () => {
    const { project } = fixtures.claimed();
    const first = status(project).claim.baseline;
    const oldHead = originHead(project);
    const newHead = pushMain(project);
    assert.notEqual(newHead, oldHead);
    releaseAndReady(project);

    const res = run(project, ['claim', 'DH-1'], { as: 'codex:w2' });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(originHead(project), newHead);
    const s = status(project);
    assert.equal(s.claim.baseline, newHead);
    assert.equal(s.batchBaseline, newHead);
    assert.notEqual(s.claim.baseline, first);
    const notes = restartNote(res.stderr);
    assert.equal(notes.length, 1, res.stderr);
    assert.match(notes[0], new RegExp(`^note: ${BRANCH} had no commits of its own; moved it from ${short(oldHead)} to the head of main, ${short(newHead)}; this claim's baseline is ${short(newHead)}$`));
  });

  test('a branch with a commit of its own stays where it is and keeps the first claim baseline', () => {
    const { project } = fixtures.claimed();
    const first = status(project).claim.baseline;
    const ownHead = commitOnTaskBranch(project, 'DH-1');
    pushMain(project);
    releaseAndReady(project);

    const res = run(project, ['claim', 'DH-1'], { as: 'codex:w2' });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(originHead(project), ownHead);
    assert.equal(status(project).claim.baseline, first);
    assert.deepEqual(restartNote(res.stderr), []);
  });

  test('a branch already at the integration head is not moved and the note says so', () => {
    const { project } = fixtures.claimed();
    const newHead = pushMain(project);
    releaseAndReady(project);
    task(project, ['claim', 'DH-1'], { as: 'codex:w2' });
    releaseAndReady(project);

    const res = run(project, ['claim', 'DH-1'], { as: 'codex:w2' });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(originHead(project), newHead);
    assert.equal(status(project).claim.baseline, newHead);
    const notes = restartNote(res.stderr);
    assert.equal(notes.length, 1, res.stderr);
    assert.match(notes[0], new RegExp(`^note: ${BRANCH} is already at the head of main, ${short(newHead)}; this claim's baseline is ${short(newHead)}$`));
  });

  test('next takes the task, moves the same stale branch and prints the same note', () => {
    const { project } = fixtures.claimed();
    const oldHead = originHead(project);
    const newHead = pushMain(project);
    releaseAndReady(project);

    const res = run(project, ['next'], { as: 'codex:w2' });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(originHead(project), newHead);
    assert.equal(status(project).claim.actor.id, 'codex:w2');
    assert.equal(status(project).claim.baseline, newHead);
    const notes = restartNote(res.stderr);
    assert.equal(notes.length, 1, res.stderr);
    assert.match(notes[0], new RegExp(`moved it from ${short(oldHead)} to the head of main, ${short(newHead)}`));
  });

  test('a concurrent move makes the leased push fail, and the retry keeps the moved branch', () => {
    const { root, project } = fixtures.claimed();
    const first = status(project).claim.baseline;
    pushMain(project);
    releaseAndReady(project);
    const marker = path.join(root, 'race-hook-ran');
    const movedFile = path.join(root, 'race-moved-head');
    const hook = path.join(project, '.git/hooks/pre-push');
    const sh = (p) => p.replaceAll('\\', '/');
    fs.writeFileSync(hook, ['#!/bin/sh',
      `[ -f "${sh(marker)}" ] && exit 0`,
      `: > "${sh(marker)}"`,
      `parent=$(git ls-remote origin refs/heads/${BRANCH} | cut -f1)`,
      'tree=$(git rev-parse "$parent^{tree}")',
      'new=$(git commit-tree "$tree" -p "$parent" -m "concurrent move")',
      `git push --no-verify -q origin "$new:refs/heads/${BRANCH}"`,
      `printf '%s\\n' "$new" > "${sh(movedFile)}"`,
      'exit 0'].join('\n') + '\n');
    fs.chmodSync(hook, 0o755);

    const res = run(project, ['claim', 'DH-1'], { as: 'codex:w2' });
    assert.equal(res.status, 0, res.stderr);
    const moved = fs.readFileSync(movedFile, 'utf8').trim();
    assert.equal(originHead(project), moved);
    assert.equal(status(project).claim.baseline, first);
    assert.deepEqual(restartNote(res.stderr), []);
  });
});
