// hb lane prep --by-pump (DH-1973, src/lane.mjs): a lane the pump prepares carries preparedBy: 'pump' in its record and
// in hb lane status --json, so a pump can tell its own lane from one a person made. A real backlog with two tasks at
// VERIFY and a local bare origin, as test/lane-fixture.mjs builds them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { laneDrop, lanePrep, laneRefresh, laneStatus } from '../src/lane.mjs';
import { git } from './backlog-helpers.mjs';
import fs from 'node:fs';
import path from 'node:path';

import { fixture } from './lane-fixture.mjs';

test('a lane prepped by the pump shows its mark', () => {
  const p = fixture();
  const prep = lanePrep(p.project, ['DH-1'], { byPump: true });
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.equal(laneStatus(p.project).preparedBy, 'pump');
  // A refresh rebuilds the pump's own lane with its mark.
  fs.writeFileSync(path.join(p.project, 'other.txt'), 'another integration landed\n');
  git(p.project, 'add', 'other.txt');
  git(p.project, 'commit', '-qm', 'another integration');
  git(p.project, 'push', '-q', 'origin', 'main');
  assert.equal(laneRefresh(p.project).ok, true);
  assert.equal(laneStatus(p.project).preparedBy, 'pump');
  laneDrop(p.project);
  // A lane prepared without the flag has no mark.
  assert.equal(lanePrep(p.project, ['DH-1']).ok, true);
  assert.equal(laneStatus(p.project).preparedBy, null);
});
