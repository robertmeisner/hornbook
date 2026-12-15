// hb lane with contained tasks (DH-2199): a task at VERIFY whose reviewed head origin's main already holds through a
// merge made by hand, with no verify receipt, joins the lane as a contained task and is verified when the lane lands.
// A real backlog, a local bare origin and the fixture's one check (it passes where both tasks' files exist).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { laneCheck, laneLand, lanePrep, laneRecheck, laneStatus } from '../src/lane.mjs';
import { COORD, fixture, originMain, receipts, message } from './lane-fixture.mjs';

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';

// Merges the task branch into origin's main by hand, as a person would; `extra` adds a file in the merge commit itself,
// so its patch differs from the reviewed one. Returns the merge commit.
function handMerge(p, id, extra = null) {
  git(p.project, 'fetch', '-q', 'origin');
  git(p.project, 'checkout', '-q', '-B', `hand-${id}`, 'origin/main');
  git(p.project, 'merge', '-q', '--no-ff', '--no-commit', `origin/hb/task/${id}`);
  if (extra) {
    fs.writeFileSync(path.join(p.project, 'hand.txt'), extra);
    git(p.project, 'add', 'hand.txt');
  }
  git(p.project, 'commit', '-qm', `Merge ${id} by hand`);
  git(p.project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const merge = git(p.project, 'rev-parse', 'HEAD');
  git(p.project, 'checkout', '-q', 'main');
  return merge;
}
const parent = (p, sha) => git(p.project, 'rev-parse', `${sha}^1`);

test('prep keeps a contained task', () => {
  const p = fixture();
  const merge = handMerge(p, 'DH-1');
  assert.equal(stageOf(p.project, 'DH-1'), 'VERIFY');
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.deepEqual(prep.missing, []);
  assert.deepEqual(prep.contained.map((c) => [c.task, c.base, c.merge, c.samePatch]), [['DH-1', parent(p, merge), merge, true]]);
  assert.deepEqual(prep.steps.map((s) => s.task), ['DH-2']);
  assert.match(prep.lines.at(-1), /DH-2; contained DH-1; next: hb lane check$/);
  const status = laneStatus(p.project);
  assert.deepEqual([status.contained.map((c) => c.task), status.next], [['DH-1'], 'hb lane check']);
  assert.ok(status.lines.some((l) => l.startsWith('  DH-1: contained') && l.includes(merge.slice(0, 12))), status.lines.join('\n'));
});

test('land verifies a contained task', () => {
  const p = fixture();
  const merge = handMerge(p, 'DH-1');
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  const landed = laneLand(p.project, { actor: COORD });
  assert.equal(landed.ok, true, landed.lines.join('\n'));
  assert.equal(originMain(p), prep.head);
  assert.deepEqual(landed.tasks, ['DH-2', 'DH-1']);
  const verify = receipts(p, 'DH-1', 'verify');
  assert.deepEqual(verify.map((v) => [v.run, v.integrated, v.range]), [[prep.lane, prep.head, { base: parent(p, merge), head: merge }]]);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => stageOf(p.project, id)), ['ACCEPTANCE', 'ACCEPTANCE']);
});

test('a contained-only lane lands', () => {
  const p = fixture();
  handMerge(p, 'DH-1');
  const start = handMerge(p, 'DH-2');
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.deepEqual([prep.steps, prep.contained.map((c) => c.task), prep.head], [[], ['DH-1', 'DH-2'], start]);
  // Origin's main moves on after the lane started.
  git(p.project, 'checkout', '-q', '-B', 'later', 'origin/main');
  fs.writeFileSync(path.join(p.project, 'later.txt'), 'later\n');
  git(p.project, 'add', 'later.txt');
  git(p.project, 'commit', '-qm', 'a later commit');
  git(p.project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const later = git(p.project, 'rev-parse', 'HEAD');
  git(p.project, 'checkout', '-q', 'main');
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  assert.deepEqual(checked.checks.map((c) => c.candidate), [start]);
  const landed = laneLand(p.project, { actor: COORD });
  assert.equal(landed.ok, true, landed.lines.join('\n'));
  assert.equal(landed.lines.some((l) => l.startsWith('pushed')), false);
  assert.equal(originMain(p), later);
  assert.deepEqual(['DH-1', 'DH-2'].map((id) => [stageOf(p.project, id), receipts(p, id, 'verify').map((v) => v.integrated)]), [['ACCEPTANCE', [start]], ['ACCEPTANCE', [start]]]);
  assert.equal(laneStatus(p.project).lane, null);
});

test('a changed hand merge needs a recheck', async () => {
  const p = fixture();
  const merge = handMerge(p, 'DH-1', 'a change the reviewer never saw\n');
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.deepEqual(prep.contained.map((c) => [c.task, c.merge, c.samePatch]), [['DH-1', merge, false]]);
  const started = [];
  const r = await laneRecheck(p.project, { actor: COORD, start: (s) => { started.push(s); return Promise.resolve({ run: 'run-1' }); } });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.deepEqual(started, [{ task: 'DH-1', merge, actor: COORD }]);
  const checked = laneCheck(p.project);
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  const before = originMain(p);
  assert.match(message(() => laneLand(p.project, { actor: COORD })), new RegExp(`DH-1: .*has no recheck.*Its merge commit ${merge} needs an independent recheck`));
  assert.deepEqual([originMain(p), receipts(p, 'DH-1', 'verify')], [before, []]);
  task(p.project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'code', head: merge, findings: [] })], { as: 'claude:reviewer' });
  const landed = laneLand(p.project, { actor: COORD });
  assert.equal(landed.ok, true, landed.lines.join('\n'));
  assert.deepEqual(receipts(p, 'DH-1', 'verify').map((v) => v.range), [{ base: parent(p, merge), head: merge }]);
  assert.equal(stageOf(p.project, 'DH-1'), 'ACCEPTANCE');
});
