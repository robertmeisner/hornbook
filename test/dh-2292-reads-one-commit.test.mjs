// DH-2292: the reads of one `reads` batch answer from the ledger commit its first read resolved, even when a ledger write
// moves the tracking ref in the middle of the batch. The move is made from the git spawn seam right after the first read's
// `cat-file --batch` (cold model cache), when that read has already resolved its commit and listed its refs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runSync } from '../components/backlog/task.mjs';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { clone, git, setup, task } from './backlog-helpers.mjs';

const TRACKING = 'refs/remotes/origin/hb/backlog';

// The project at C1 and a commit C2 (one more task) fetched into a side ref by the second clone's folder path, so the
// project's tracking ref stays at C1.
function prepared() {
  const { root, remote, project } = setup(1);
  const c1 = git(project, 'rev-parse', TRACKING);
  const other = clone(root, remote, 'other');
  const added = task(other, ['new', 'Moved task', '--json'], { as: 'claude:coord' }).id;
  const c2 = task(other, ['list', '--json', '--no-fetch']).ledger;
  git(project, 'fetch', '-q', other, `${TRACKING}:refs/test/c2`);
  assert.equal(git(project, 'rev-parse', 'refs/test/c2'), c2);
  assert.notEqual(c2, c1);
  assert.equal(git(project, 'rev-parse', TRACKING), c1, 'the side fetch left the tracking ref alone');
  fs.rmSync(path.join(project, '.git/hb/cache'), { recursive: true, force: true });
  return { project, c1, c2, added };
}

// One batch run in this process; the first `cat-file --batch` spawn is followed by a move of the tracking ref to `to`.
function batch(project, reads, to) {
  let moves = 0;
  if (to) {
    setGitSpawn({
      spawn: (cmd, args, options) => {
        const res = spawnSync(cmd, args, { ...options, windowsHide: true });
        if (!moves && args[0] === 'cat-file' && args[1] === '--batch') {
          moves++;
          execFileSync('git', ['update-ref', TRACKING, to], { cwd: project, windowsHide: true });
        }
        return res;
      },
    });
  }
  try {
    const env = { ...process.env, HB_ACTOR: '', HB_SESSION: '' };
    const res = runSync(['reads', '--json', '--no-fetch', ...reads.flatMap((r) => ['--', ...r])], { project, env, cwd: project });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    return { moves, results: JSON.parse(res.stdout).results };
  } finally { setGitSpawn(); }
}

const answer = (r) => { assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
const ids = (r) => r.tasks.map((t) => t.id);

function movedDuring(project, second, c1, c2) {
  const { moves, results } = batch(project, [['list', '--json'], second], c2);
  assert.equal(moves, 1, 'the ref moved exactly once');
  assert.equal(git(project, 'rev-parse', TRACKING), c2, 'the tracking ref names C2 after the batch');
  const first = answer(results[0]);
  assert.equal(first.ledger, c1, 'the first read names C1');
  return [first, answer(results[1])];
}

test('moved tip', () => {
  const { project, c1, c2, added } = prepared();
  const [first, later] = movedDuring(project, ['list', '--json'], c1, c2);
  assert.equal(later.ledger, c1, 'the later read answers from the commit the batch started on');
  assert.ok(!ids(later).includes(added), 'the task added at C2 is absent');
  assert.deepEqual(ids(later), ids(first));
});

test('next batch', () => {
  const { project, c1, c2, added } = prepared();
  movedDuring(project, ['list', '--json'], c1, c2);
  const { results } = batch(project, [['list', '--json']]);
  const next = answer(results[0]);
  assert.equal(next.ledger, c2, 'the next batch reads the ledger as it is now');
  assert.ok(ids(next).includes(added));
});

test('ref read', () => {
  const { project, c1, c2, added } = prepared();
  const [, later] = movedDuring(project, ['list', '--json', '--ref', 'origin/hb/backlog'], c1, c2);
  assert.equal(later.ledger, c2, 'a read with --ref keeps its own commit');
  assert.ok(ids(later).includes(added));
});
