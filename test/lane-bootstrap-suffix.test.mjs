// hb lane prep --bootstrap-merge-suffix (DH-1577, src/lane.mjs): a one-task lane whose start commit configures no
// integration.mergeMessageSuffix ends its merge subject with an explicit text, saved in the lane state with its source.
// A real backlog with two tasks at VERIFY and a local bare origin, as test/lane-fixture.mjs builds them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { laneCheck, laneLand, lanePrep, laneRefresh, laneStatus } from '../src/lane.mjs';

import { COORD, fixture, originMain, message } from './lane-fixture.mjs';

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';

const SKIP = '[skip ci]';
const stateFile = (p) => path.join(p.project, '.harness/integration/lane/current.json');
const bootstrapped = (p) => lanePrep(p.project, ['DH-1'], { bootstrapSuffix: SKIP });
// One commit on origin's main; `manifest` changes harness.json with it, otherwise it adds an unrelated file.
const moveOrigin = (p, manifest = null) => {
  if (manifest) fs.writeFileSync(path.join(p.project, 'harness.json'), `${JSON.stringify(manifest(JSON.parse(fs.readFileSync(path.join(p.project, 'harness.json'), 'utf8'))), null, 2)}\n`);
  else fs.writeFileSync(path.join(p.project, 'other.txt'), 'another integration landed\n');
  git(p.project, 'add', manifest ? 'harness.json' : 'other.txt');
  git(p.project, 'commit', '-qm', 'another integration');
  git(p.project, 'push', '-q', 'origin', 'main');
};

test('a bootstrapped one-task lane prints its merge subject and shows the suffix with its source before any check', () => {
  const p = fixture();
  const prep = bootstrapped(p);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  assert.match(prep.lines.join('\n'), /Integrate DH-1 \([0-9a-f]{12}\) \[skip ci\]/);
  const status = laneStatus(p.project);
  assert.deepEqual(status.mergeSuffix, { value: SKIP, source: 'bootstrap' });
  assert.equal(status.checks, 'not run on this head');
});

test('a configured suffix, two tasks or an invalid value refuse the bootstrap and create no lane', () => {
  const configured = fixture();
  moveOrigin(configured, (m) => ({ ...m, integration: { ...m.integration, mergeMessageSuffix: '[ci skip]' } }));
  assert.match(message(() => bootstrapped(configured)), /\[ci skip\]/);
  assert.equal(fs.existsSync(stateFile(configured)), false);

  const p = fixture();
  assert.match(message(() => lanePrep(p.project, ['DH-1', 'DH-2'], { bootstrapSuffix: SKIP })), /exactly one task/);
  assert.equal(fs.existsSync(stateFile(p)), false);
  assert.match(message(() => lanePrep(p.project, ['DH-1'], { bootstrapSuffix: 'skip\nci' })), /control character/);
  assert.equal(fs.existsSync(stateFile(p)), false);
});

test('a bootstrapped lane takes no other task and refuses a refresh, unchanged', () => {
  const p = fixture();
  const prep = bootstrapped(p);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  const before = laneStatus(p.project);
  assert.match(message(() => lanePrep(p.project, ['DH-2'])), /hb lane drop/);
  assert.deepEqual([laneStatus(p.project).head, laneStatus(p.project).steps], [before.head, before.steps]);
  moveOrigin(p);
  assert.match(message(() => laneRefresh(p.project)), /hb lane drop, then run hb lane prep DH-1 --bootstrap-merge-suffix/);
  assert.deepEqual([laneStatus(p.project).head, laneStatus(p.project).steps], [before.head, before.steps]);
});

test('a bootstrapped lane lands its checked head, whose subject ends with the suffix', () => {
  const p = fixture();
  const prep = bootstrapped(p);
  assert.equal(prep.ok, true, prep.lines.join('\n'));
  // The fixture's check passes only with both tasks; FAKE_CHECK_PASS lets it pass on DH-1 alone.
  process.env.FAKE_CHECK_PASS = '1';
  let checked;
  try { checked = laneCheck(p.project); } finally { delete process.env.FAKE_CHECK_PASS; }
  assert.equal(checked.ok, true, checked.lines.join('\n'));
  const landed = laneLand(p.project, { actor: COORD });
  assert.equal(landed.ok, true, landed.lines.join('\n'));
  assert.equal(originMain(p), checked.head);
  assert.ok(git(p.project, 'log', '-1', '--format=%s', checked.head).endsWith(` ${SKIP}`));
});
