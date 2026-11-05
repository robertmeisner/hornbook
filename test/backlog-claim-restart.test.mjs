// DH-102: a new claim restarts a stale task branch from the integration head, and never overwrites a concurrent move.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { commitOnTaskBranch, fixtures, git, run, task } from './backlog-helpers.mjs';

const BRANCH = 'hb/task/DH-1';
// The claim just wrote the ledger and pushed it, so the clone is current without a fetch.
const status = (project) => task(project, ['status', 'DH-1', '--json', '--no-fetch']);
const short = (sha) => sha.slice(0, 12);
const restartNote = (stderr) => stderr.split('\n').filter((l) => l.startsWith('note:') && l.includes(BRANCH));

// A new commit on origin/main, made without a checkout: the tests only need origin to move.
function pushMain(project) {
  const parent = git(project, 'ls-remote', 'origin', 'refs/heads/main').split(/\s+/)[0];
  const commit = git(project, 'commit-tree', `${parent}^{tree}`, '-p', parent, '-m', 'main moves');
  git(project, 'push', '-q', 'origin', `${commit}:refs/heads/main`);
  return commit;
}

// Release the old claim and let the PO approve the task again, as after an unfinished release.
function releaseAndReady(project) {
  task(project, ['release', 'DH-1', '--reason', 'stale harness branch'], { as: 'claude:coord' });
  task(project, ['ready', 'DH-1', '--channel', 'chat: "Publish READY again"'], { as: 'human:robert' });
}

const originHead = (project) => git(project, 'rev-parse', `origin/${BRANCH}`);

describe('claim restart', () => {
  test('a claim moves a stale branch, says so on an equal head, and next moves it too', () => {
    const { project } = fixtures.claimed();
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
    const notes = restartNote(res.stderr);
    assert.equal(notes.length, 1, res.stderr);
    assert.match(notes[0], new RegExp(`^note: ${BRANCH} had no commits of its own; moved it from ${short(oldHead)} to the head of main, ${short(newHead)}; this claim's baseline is ${short(newHead)}$`));

    // The branch is at the integration head now: the next claim must say so and leave the ref alone.
    releaseAndReady(project);
    const again = run(project, ['claim', 'DH-1'], { as: 'codex:w2' });
    assert.equal(again.status, 0, again.stderr);
    assert.equal(originHead(project), newHead);
    assert.equal(status(project).claim.baseline, newHead);
    const equalNotes = restartNote(again.stderr);
    assert.equal(equalNotes.length, 1, again.stderr);
    assert.match(equalNotes[0], new RegExp(`^note: ${BRANCH} is already at the head of main, ${short(newHead)}; this claim's baseline is ${short(newHead)}$`));

    // `next` takes the same stale branch and makes the same move.
    const laterHead = pushMain(project);
    releaseAndReady(project);
    const nextRes = run(project, ['next'], { as: 'codex:w2' });
    assert.equal(nextRes.status, 0, nextRes.stderr);
    assert.equal(originHead(project), laterHead);
    const after = status(project);
    assert.equal(after.claim.actor.id, 'codex:w2');
    assert.equal(after.claim.baseline, laterHead);
    const nextNotes = restartNote(nextRes.stderr);
    assert.equal(nextNotes.length, 1, nextRes.stderr);
    assert.match(nextNotes[0], new RegExp(`moved it from ${short(newHead)} to the head of main, ${short(laterHead)}`));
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

  test('a concurrent move makes the leased push fail, and the retry keeps the moved branch', () => {
    const { root, project } = fixtures.claimed();
    const first = status(project).claim.baseline;
    pushMain(project);
    releaseAndReady(project);
    const marker = path.join(root, 'race-hook-ran');
    const movedFile = path.join(root, 'race-moved-head');
    const refsFile = path.join(root, 'race-push-refs');
    const hook = path.join(project, '.git/hooks/pre-push');
    const sh = (p) => p.replaceAll('\\', '/');
    fs.writeFileSync(hook, ['#!/bin/sh',
      `[ -f "${sh(marker)}" ] && exit 0`,
      `cat > "${sh(refsFile)}"`,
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
    // The claim's first push carried the branch move and the ledger receipt together, so the hook saw both.
    const pushed = fs.readFileSync(refsFile, 'utf8').trim().split('\n').map((l) => l.split(/\s+/));
    assert.ok(pushed.some((f) => f[2] === `refs/heads/${BRANCH}`), `first push lacked ${BRANCH}: ${JSON.stringify(pushed)}`);
    assert.ok(pushed.some((f) => f[2] === 'refs/heads/hb/backlog'), `first push lacked the ledger: ${JSON.stringify(pushed)}`);
    // The move the hook made was not overwritten; the retry saw the branch's own commit and kept its head.
    const moved = fs.readFileSync(movedFile, 'utf8').trim();
    assert.equal(originHead(project), moved);
    assert.equal(status(project).claim.baseline, first);
    assert.deepEqual(restartNote(res.stderr), []);
  });
});
