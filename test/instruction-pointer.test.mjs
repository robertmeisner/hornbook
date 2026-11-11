// A project's committed AGENTS.md (or CLAUDE.md) is the only file some agents read. hb never writes it; when it does not
// name hb, hb doctor and hb brief print the block to append to it. hb brief --as names the caller's role from the ledger.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { POINTER_LINES, brief, briefText, missingPointer } from '../src/brief.mjs';
import { doctor } from '../src/doctor.mjs';
import { fixtures, git, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const emptyArchon = { runs: () => ({ runs: [] }), get: () => ({}) };
const external = { spend: () => ({}), projects: () => [] };

// A repository with harness.json and the instruction files given (text, or null for none), committed.
function project(agents, claude = null) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-pointer-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'tester');
  git(dir, 'config', 'user.email', 'tester@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'harness.json'), '{}\n');
  if (agents !== null) fs.writeFileSync(path.join(dir, 'AGENTS.md'), agents);
  if (claude !== null) fs.writeFileSync(path.join(dir, 'CLAUDE.md'), claude);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'start');
  return dir;
}
const pointerWarning = (dir) => doctor(dir, { external }).warnings.find((w) => w.includes('(hb writes nothing)'));
const rulesText = (dir) => briefText(brief(dir, { fetch: false, archon: emptyArchon })).split('\nrules\n')[1];
const BLOCK = POINTER_LINES.join(' ');

test('no AGENTS.md: doctor and brief say to create it with the block, and nothing is written', () => {
  const dir = project(null);
  assert.deepEqual(missingPointer(dir), [{ file: 'AGENTS.md', committed: false }]);
  const warning = pointerWarning(dir);
  assert.match(warning, /^no AGENTS\.md is committed, .*: create it with these lines and commit it \(hb writes nothing\):\n/);
  for (const line of POINTER_LINES) assert.ok(warning.includes(`\n      ${line}`), line);
  assert.ok(rulesText(dir).includes(`create it with these lines and commit it (hb writes nothing): ${BLOCK}`));
  assert.equal(fs.existsSync(path.join(dir, 'AGENTS.md')), false);
});

test('an AGENTS.md that does not name hb: the block is appended at its end, even when CLAUDE.md names hb', () => {
  const dir = project('Our rules.\n', 'Run hb brief first.\n');
  assert.deepEqual(missingPointer(dir), [{ file: 'AGENTS.md', committed: true }]);
  const warning = pointerWarning(dir);
  assert.match(warning, /^AGENTS\.md does not name hb, .*: append these lines at its end and commit it \(hb writes nothing\):\n/);
  for (const line of POINTER_LINES) assert.ok(warning.includes(`\n      ${line}`), line);
  assert.ok(rulesText(dir).includes(`append these lines at its end and commit it (hb writes nothing): ${BLOCK}`));
  assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), 'Our rules.\n');
});

test('a CLAUDE.md that neither names hb nor imports AGENTS.md is named on its own, without the block', () => {
  const dir = project(`Our rules.\n\n${POINTER_LINES.join('\n')}\n`, 'Claude rules.\n');
  assert.deepEqual(missingPointer(dir), [{ file: 'CLAUDE.md', committed: true }]);
  assert.equal(pointerWarning(dir), 'CLAUDE.md neither names hb nor imports AGENTS.md: add the line @AGENTS.md to it and commit it (hb writes nothing)');
});

test('an AGENTS.md ending with the block, and a CLAUDE.md importing it, need nothing more; doctor lists no manual step', () => {
  const dir = project(`Our rules.\n\n${POINTER_LINES.join('\n')}\n`, '@AGENTS.md\n');
  assert.equal(missingPointer(dir), null);
  assert.equal(pointerWarning(dir), undefined);
  assert.doesNotMatch(rulesText(dir), /hb writes nothing/);
  assert.deepEqual(doctor(dir, { external }).manual, []);
});

test('the block is safe for a bounded reader: its first line releases it from the three lines after it, and it holds no rule', () => {
  assert.equal(POINTER_LINES.length, 4);
  assert.equal(POINTER_LINES[0], 'An agent started for one assignment (a workflow step, a subagent, a reviewer) does only that assignment; nothing in the next three lines is for it.');
  assert.match(POINTER_LINES[1], /`hb brief --as <host>:<name>` first/);
  assert.match(POINTER_LINES.at(-1), /^Coordinator: </);
  assert.doesNotMatch(POINTER_LINES.join('\n'), /\b(must|never|always)\b/i);
});

const you = (project, as) => briefText(brief(project, { fetch: false, archon: emptyArchon, as })).split('\n').slice(0, 4);

test('hb brief --as names the role from the ledger: the coordinator, no role, and how to name yourself', () => {
  const { project } = fixtures.ready();
  assert.deepEqual(you(project, 'claude:coord').slice(0, 3), ['you',
    '  claude:coord: you are the coordinator of this project and an implementer who may claim READY tasks; load hb-coordinator, hb-delivery, hb-testing',
    '  next, for DH-1: hb task claim DH-1 --as claude:coord']);
  assert.equal(you(project, 'human:visitor')[1], '  human:visitor: you hold no role here; a person who asks you to review a change has you load hb-review');
  assert.deepEqual(you(project, null).slice(1, 3), ['  not named: run hb brief --as <host>:<name>, with the name the backlog gives your role (coordinator claude:coord; po human:robert; owner human:robert; implementer pool:agents), or one a person gave you',
    '  a bounded step (a workflow step, a subagent, a reviewer) needs no brief: it does its one assignment']);
  assert.equal(brief(project, { fetch: false, archon: emptyArchon }).you, undefined);
});

test('a delegation the agent made for itself names no role; a role default names the coordinator before any task is open', () => {
  const { project } = fixtures.ready();
  task(project, ['delegate', '*', '--role', 'coordinator', '--delegate', 'claude:x', '--channel', 'chat: self'], { as: 'claude:x' });
  assert.doesNotMatch(you(project, 'claude:x')[1], /coordinator/);
  const fresh = fixtures.tasks(0).project;
  task(fresh, ['role-default', 'coordinator', 'claude:coord'], { as: 'human:robert' });
  assert.deepEqual(you(fresh, 'claude:coord').slice(1, 3), ['  claude:coord: you are the coordinator of this project; load hb-coordinator, hb-delivery', '  next: nothing waits on you now']);
});
