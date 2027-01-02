// hb lane refresh (DH-1303, src/lane.mjs): a lane none of whose commits origin holds is rebuilt on origin's new tip when
// the commits origin gained change no file of the lane's tasks; otherwise it is refused and the lane stays as it was.
// A real backlog with two tasks at VERIFY and a local bare origin, as test/lane-fixture.mjs builds them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import * as lane from '../src/lane.mjs';

import { COORD, fixture, originMain, checksRun, receipts, message, reusedLane } from './lane-fixture.mjs';

const { prepared } = reusedLane(); // one lane for the file, put back for each case (DH-3005)

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';

const { laneCheck, laneLand, laneStatus } = lane;
// Read at the call, so a build without laneRefresh fails the test at its assertion, not at the import.
const refresh = (project) => {
  assert.equal(typeof lane.laneRefresh, 'function', 'src/lane.mjs exports laneRefresh');
  return lane.laneRefresh(project);
};
// Another integration lands on origin's main: one commit that writes `file`.
const moveOrigin = (p, file) => {
  fs.mkdirSync(path.dirname(path.join(p.project, file)), { recursive: true });
  fs.writeFileSync(path.join(p.project, file), 'another integration landed\n');
  git(p.project, 'add', file);
  git(p.project, 'commit', '-qm', `another integration changes ${file}`);
  git(p.project, 'push', '-q', 'origin', 'main');
  return originMain(p);
};
const stateFile = (p) => path.join(p.project, '.harness/integration/lane/current.json');

test('a lane is refreshed onto an unrelated origin move', () => {
  const p = fixture();
  const prep = prepared(p);
  const moved = moveOrigin(p, 'other.txt');
  const refused = message(() => laneLand(p.project, { actor: COORD }));
  assert.match(refused, /origin's main is at [0-9a-f]{12}, the lane starts at [0-9a-f]{12}; nothing is pushed or recorded/);
  assert.match(refused, /hb lane refresh/);
  assert.match(refused, lane.MOVED_ORIGIN);
  const refreshed = refresh(p.project);
  assert.equal(refreshed.ok, true, refreshed.lines.join('\n'));
  assert.deepEqual(refreshed.steps.map((s) => s.task), ['DH-1', 'DH-2']);
  assert.match(refreshed.lines.join('\n'), /next: hb lane check/);
  const status = laneStatus(p.project);
  assert.deepEqual([status.base, status.checks], [moved, 'not run on this head']);
  assert.notEqual(status.head, prep.head);
  // The pass of the old head is never carried over: the rebuilt head lands only after its own check.
  assert.match(message(() => laneLand(p.project, { actor: COORD })), /the checks have not run on the lane head/);
  assert.equal(laneCheck(p.project).ok, true);
  assert.equal(checksRun(p), 2);
  const landed = laneLand(p.project, { actor: COORD });
  assert.equal(landed.ok, true, landed.lines.join('\n'));
  assert.equal(originMain(p), status.head);
  for (const id of ['DH-1', 'DH-2']) {
    const verify = receipts(p, id, 'verify');
    assert.equal(verify.length, 1, id);
    assert.equal(verify[0].integrated, status.head, id);
  }
  assert.equal(receipts(p, 'DH-1', 'verify')[0].range.base, moved);
});

test('a commit touching a lane file refuses the refresh', () => {
  const p = fixture();
  const prep = prepared(p);
  const moved = moveOrigin(p, 'src/dh-1/DH-1.txt');
  const before = fs.readFileSync(stateFile(p));
  const refused = message(() => refresh(p.project));
  assert.match(refused, new RegExp(`${moved.slice(0, 12)}[^\\n]*src/dh-1/DH-1\\.txt`));
  assert.match(refused, /nothing is changed/);
  assert.deepEqual(fs.readFileSync(stateFile(p)), before);
  assert.equal(laneStatus(p.project).head, prep.head);
  // origin's tip no longer descends from the lane's start: refused, the lane unchanged.
  const side = git(p.project, 'commit-tree', `${prep.steps[0].base}^{tree}`, '-p', `${prep.steps[0].base}~1`, '-m', 'rewritten');
  git(p.project, 'push', '-q', '-f', 'origin', `${side}:refs/heads/main`);
  assert.match(message(() => refresh(p.project)), /does not descend from the lane's start/);
  assert.deepEqual(fs.readFileSync(stateFile(p)), before);
  // origin holds a lane commit: refused, the lane unchanged.
  git(p.project, 'push', '-q', '-f', 'origin', `${prep.steps[0].merge}:refs/heads/main`);
  assert.match(message(() => refresh(p.project)), /holds commits of the lane; nothing is refreshed/);
  assert.deepEqual(fs.readFileSync(stateFile(p)), before);
});

test('refresh preserves the tasks an ordinary pump lane left out', () => {
  const p = fixture({ file: 'app.mjs' });
  const prep = lane.lanePrep(p.project, ['DH-1', 'DH-2'], { byPump: true });
  assert.deepEqual(prep.conflicts.map((c) => c.task), ['DH-2']);
  moveOrigin(p, 'other.txt');
  assert.ok(refresh(p.project).ok);
  assert.deepEqual(laneStatus(p.project).conflicts, prep.conflicts);
});
