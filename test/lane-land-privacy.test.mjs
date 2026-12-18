// DH-2383: hb lane land checks the lane's commit addresses against integration.commitEmails, read at origin's tip,
// before it pushes. The fixture's commits are made under its test identity; each case sets the settings on origin's main
// before the lane starts. No case reads the clock: the cutoffs lie far before and far after any fixture commit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { laneLand, laneStatus } from '../src/lane.mjs';
import { COORD, fixture, message, originMain, prepared, receipts, untouched } from './lane-fixture.mjs';

// No case here exercises heavy-slot admission, so the check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';

// The address the fixture's commits carry (the test environment's identity), as the lane's own merges will.
const FIXTURE_ADDRESS = git(fixture().project, 'log', '-1', '--format=%ae', 'origin/hb/task/DH-1');
const OTHER = 'dev@example.invalid';

// Commits the settings into harness.json on main and pushes them, so origin's tip holds them when the lane starts.
function settings(p, values) {
  const file = path.join(p.project, 'harness.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  Object.assign(manifest.integration, values);
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  git(p.project, 'commit', '-qm', 'privacy settings', 'harness.json');
  git(p.project, 'push', '-q', 'origin', 'main');
}

test('a lane holding a commit under an unlisted address after the cutoff is refused by short hash with the next step; nothing is pushed or recorded', () => {
  const p = fixture();
  settings(p, { commitEmails: [OTHER], commitEmailsSince: '2001-01-01T00:00:00Z' });
  const prep = prepared(p);
  const before = originMain(p);
  const text = message(() => laneLand(p.project, { actor: COORD }));
  assert.match(text, /the privacy check refused the lane, nothing is pushed or recorded/);
  const task = git(p.project, 'rev-parse', '--short', `${prep.steps[0].merge}^2`);
  assert.match(text, new RegExp(`commit ${task}: its author and committer address is not in integration\\.commitEmails`));
  assert.match(text, /next: the coordinator decides how each named commit is made again .*integration\.commitEmails through a task/);
  assert.ok(!text.toLowerCase().includes(FIXTURE_ADDRESS.toLowerCase()), text);
  untouched(p, before);
});

for (const [name, values] of [
  ['use a listed address (in another case)', { commitEmails: [FIXTURE_ADDRESS.toUpperCase()] }],
  ['were committed before integration.commitEmailsSince', { commitEmails: [OTHER], commitEmailsSince: '2999-01-01T00:00:00Z' }],
]) {
  test(`a lane whose commits ${name} pushes and records, with the pass line`, () => {
    const p = fixture();
    settings(p, values);
    const prep = prepared(p);
    const landed = laneLand(p.project, { actor: COORD });
    assert.equal(originMain(p), prep.head);
    for (const id of ['DH-1', 'DH-2']) assert.equal(receipts(p, id, 'verify').length, 1);
    assert.equal(landed.lines.filter((l) => /^privacy check: \d+ commit\(s\) and \d+ changed file\(s\) checked; no unlisted address or private material$/.test(l)).length, 1, landed.lines.join('\n'));
  });
}

test('a project without integration.commitEmails lands as before, with no privacy line', () => {
  const p = fixture();
  const prep = prepared(p);
  const landed = laneLand(p.project, { actor: COORD });
  assert.equal(originMain(p), prep.head);
  for (const id of ['DH-1', 'DH-2']) assert.equal(receipts(p, id, 'verify').length, 1);
  assert.equal(landed.lines.some((l) => l.startsWith('privacy check')), false);
});

// DH-2388: the check's result stays on the lane, so hb lane status shows it after the landing.
test('after a landing, hb lane status shows the last closed lane\'s privacy check line, also in last.privacy', () => {
  const p = fixture();
  settings(p, { commitEmails: [FIXTURE_ADDRESS] });
  prepared(p);
  const pass = laneLand(p.project, { actor: COORD }).lines.find((l) => l.startsWith('privacy check: '));
  assert.match(pass, /^privacy check: \d+ commit\(s\) and \d+ changed file\(s\) checked; /);
  const status = laneStatus(p.project);
  const at = status.lines.findIndex((l) => l.startsWith('last closed lane '));
  assert.ok(at >= 0 && status.lines.indexOf(pass) > at, status.lines.join('\n'));
  assert.deepEqual(status.last.privacy, [pass]);
});

test('after a refused landing, hb lane status names the refused commit under the heading, with no private address', () => {
  const p = fixture();
  settings(p, { commitEmails: [OTHER] });
  const prep = prepared(p);
  message(() => laneLand(p.project, { actor: COORD }));
  const lines = laneStatus(p.project).lines;
  const at = lines.indexOf(`privacy check refused the lane on ${prep.head.slice(0, 12)}:`);
  const task = git(p.project, 'rev-parse', '--short', `${prep.steps[0].merge}^2`);
  assert.ok(at >= 0, lines.join('\n'));
  assert.match(lines[at + 1], /^ {2}commit [0-9a-f]+: its author and committer address is not in integration\.commitEmails$/);
  assert.ok(lines.includes(`  commit ${task}: its author and committer address is not in integration.commitEmails`), lines.join('\n'));
  assert.ok(at < lines.findIndex((l) => l.startsWith('next: ')), lines.join('\n'));
  assert.ok(!lines.join('\n').toLowerCase().includes(FIXTURE_ADDRESS.toLowerCase()), lines.join('\n'));
});
