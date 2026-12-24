// The fast lane is visible where a coordinator starts: hb brief, the start screen of the coordinator and PO, and the
// hb-coordinator skill's duty to consider it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { importCommits, setup, task } from './backlog-helpers.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ON = 'fast lane: enabled; task size small, up to 3 criteria; source maxFiles 3, maxLines 300; support (tests and docs) maxSupportFiles 6, maxSupportLines 600';
const lane = (text) => text.split('\n').filter((l) => l.includes('fast lane:'));

test('hb brief shows the fast lane off, then enabled with its default and its set caps', () => {
  const { project } = setup(1);
  assert.deepEqual(lane(task(project, ['brief'])), ['  fast lane: off (fast lane is not configured)']);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  assert.deepEqual(lane(task(project, ['brief'])), [`  ${ON}`]);
  task(project, ['set', 'fastLane', '{"enabled":true,"maxFiles":1,"maxSupportLines":100}'], { as: 'human:robert' });
  assert.deepEqual(lane(task(project, ['brief'])), ['  fast lane: enabled; task size small, up to 3 criteria; source maxFiles 1, maxLines 300; support (tests and docs) maxSupportFiles 6, maxSupportLines 100']);

  // hb start shows it to the coordinator and the PO, and not to a builder.
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  const coord = task(project, ['start'], { as: 'claude:coord' }).trimEnd().split('\n');
  assert.ok(coord.length <= 40, `${coord.length} lines`);
  assert.deepEqual(lane(coord.join('\n')), [ON]);
  assert.deepEqual(lane(task(project, ['start'], { as: 'human:robert' })), [ON]);
  assert.deepEqual(lane(task(project, ['start'], { as: 'codex:w1' })), []);
});

test('the coordinator skill names the duty to consider the fast lane, with its commands and reason', () => {
  const skill = fs.readFileSync(path.join(REPO, 'components/delivery/skills/hb-coordinator/SKILL.md'), 'utf8');
  const duty = skill.split('\n').filter((l) => l.startsWith('- **Consider the fast lane before you groom a small fix.**'));
  assert.equal(duty.length, 1);
  for (const phrase of ['hb task fast-lane <id> --attest observable', 'hb task fast-lane <id> --full', ' Reason: ']) assert.ok(duty[0].includes(phrase), phrase);
});

test('hb brief and hb start show when auto selection is on', () => {
  const { project, remote } = setup(1);
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: { 'hb.json': '{"fastLane":{"enabled":true,"auto":true}}' } }]);
  assert.deepEqual(lane(task(project, ['brief'])), [`  ${ON}; auto selection on`]);
  assert.deepEqual(lane(task(project, ['start'], { as: 'claude:coord' })), [`${ON}; auto selection on`]);
  assert.deepEqual(lane(task(project, ['start'], { as: 'human:robert' })), [`${ON}; auto selection on`]);
});
