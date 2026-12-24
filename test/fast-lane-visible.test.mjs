// The fast lane is visible where a coordinator starts: hb brief, the start screen of the coordinator and PO, and the
// hb-coordinator skill's duty to consider it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { git, importCommits, run, setup, task } from './backlog-helpers.mjs';
// Cases here change the ledger on the remote outside the project and read it at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ON = 'fast lane: enabled';
const SMALL = "task size: small (hb's default); criteria 5 (split above 6, fast lane 3), checks 10, planSteps 6, sourceFiles 3, sourceLines 300, supportFiles 6, supportLines 600, characters 40000 (advice above 20000)";
const lane = (text) => text.split('\n').filter((l) => l.includes('fast lane:'));
const size = (text) => text.split('\n').filter((l) => l.includes('task size:'));

test('hb brief shows the fast lane off, then enabled with its default and its set caps', () => {
  const { project } = setup(1);
  assert.deepEqual(lane(task(project, ['brief'])), ['  fast lane: off (fast lane is not configured)']);
  // The size and its numbers show while the lane is off.
  assert.deepEqual(size(task(project, ['brief'])), [`  ${SMALL}`]);
  for (const as of ['claude:coord', 'human:robert']) assert.deepEqual(size(task(project, ['start'], { as })), [SMALL], as);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  assert.deepEqual(lane(task(project, ['brief'])), [`  ${ON}`]);
  task(project, ['set', 'fastLane', '{"enabled":true,"maxFiles":1,"maxSupportLines":100}'], { as: 'human:robert' });
  assert.deepEqual(size(task(project, ['brief'])), [`  ${SMALL.replace('sourceFiles 3', 'sourceFiles 1 (fastLane)').replace('supportLines 600', 'supportLines 100 (fastLane)')}`]);

  // hb start shows it to the coordinator and the PO, and not to a builder.
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  const coord = task(project, ['start'], { as: 'claude:coord' }).trimEnd().split('\n');
  assert.ok(coord.length <= 40, `${coord.length} lines`);
  assert.deepEqual(lane(coord.join('\n')), [ON]);
  assert.deepEqual(lane(task(project, ['start'], { as: 'human:robert' })), [ON]);
  assert.deepEqual([lane, size].map((of) => of(task(project, ['start'], { as: 'codex:w1' }))), [[], []]);
});

test('without checks the short route is not offered', () => {
  const { project } = setup(1);
  const write = (rel, value) => { const file = path.join(project, '.harness', rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
  write('active.json', { release: 'graded-1.0.0' });
  write('releases/graded-1.0.0/release.json', { id: 'graded-1.0.0', checks: 'none' });
  write('releases/graded-1.0.0/archon/hornbook/.shared/checks-declaration.json', { checks: 'none', file: 'hornbook.json', line: 'checks: none' });
  const closed = () => {
    for (const lines of [lane(task(project, ['brief'])), lane(task(project, ['start'], { as: 'claude:coord' })), lane(task(project, ['start'], { as: 'human:robert' }))]) {
      assert.equal(lines.length, 1);
      assert.match(lines[0], /^ {0,2}fast lane: closed while the project has no check: add a check .*for texts a link check is enough/);
    }
  };
  closed();
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  closed();
  // A linked worktree holds no release of its own and reads the main checkout's.
  const linked = `${project}-linked`;
  git(project, 'worktree', 'add', '-q', '--detach', linked);
  assert.match(lane(task(linked, ['brief'])).join('\n'), /^ {0,2}fast lane: closed while the project has no check/);
  const refusal = task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord', fail: true });
  assert.match(refusal, /checks: none.*add a check .*for texts a link check is enough/s);
  // The first check opens it again.
  write('releases/graded-1.0.0/release.json', { id: 'graded-1.0.0' });
  assert.deepEqual(lane(task(project, ['brief'])), [`  ${ON}`]);
});

test('the size line marks the project\'s own numbers and says the size came from the setting', () => {
  const { project } = setup(1);
  task(project, ['set', 'taskSize', 'large'], { as: 'human:robert' });
  task(project, ['set', 'taskLimits', '{"large":{"supportFiles":60}}'], { as: 'human:robert' });
  const line = 'task size: large (the setting taskSize); criteria 8, checks 40, planSteps 12, sourceFiles 20, sourceLines 900, supportFiles 60 (own), supportLines 1800, characters 80000 (advice above 40000)';
  assert.deepEqual(size(task(project, ['brief'])), [`  ${line}`]);
  assert.deepEqual(size(task(project, ['start'], { as: 'claude:coord' })), [line]);
});

test('the refusal of a switched-off fast lane names the command that turns it on and who may run it', () => {
  const { project } = setup(1);
  const select = () => task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord', fail: true });
  const enable = (text) => text.match(/hb task set fastLane '(\{[^']*\})' --as human:<name>/)?.[1];
  const unset = select();
  assert.match(unset, /fast lane is not configured/);
  assert.equal(enable(unset), '{"enabled":true}', unset);
  assert.match(unset, /a person/);
  // A switched-off lane keeps the limits the project chose.
  task(project, ['set', 'fastLane', '{"enabled":false,"maxFiles":2}'], { as: 'human:robert' });
  const off = select();
  assert.match(off, /fast lane is disabled/);
  assert.deepEqual(JSON.parse(enable(off) ?? '{}'), { enabled: true, maxFiles: 2 }, off);
  task(project, ['set', 'fastLane', enable(off)], { as: 'human:robert' });
  // The next call gets past this point: the fixture's bare task is refused for its own reasons, or selected.
  const next = run(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
  assert.doesNotMatch(next.stderr, /fast lane is (disabled|not configured)|set fastLane/);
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
