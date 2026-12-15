// A project's committed AGENTS.md (or CLAUDE.md) is the only file some agents read. hb never writes it; when it does not
// name hb, hb doctor and hb brief print the block to append to it. hb brief --as names the caller's role from the ledger.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { POINTER_LINES, brief, briefText, missingPointer } from '../src/brief.mjs';
import { NAMES, RECORDING } from '../components/backlog/lib/next-step.mjs';
import { doctor, doctorNext, hbOrigin, instructionWarnings, originLine } from '../src/doctor.mjs';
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

test('doctor says which hb ran and warns when a project that keeps its own hb runs the shared one', () => {
  const dir = project('Run hb brief first.\n');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ devDependencies: { hornbook: 'file:../hornbook' } }));
  const shared = hbOrigin(dir, '/usr/local/bin/hb');
  assert.deepEqual([shared.kind, shared.chosen, shared.pinned], ['shared', 'project', 'file:../hornbook']);
  assert.match(shared.warning, /^this project keeps its own hb \(package\.json: hornbook file:\.\.\/hornbook\), but the shared hb at .* ran; run the project's own: npx hb <command>/);
  assert.equal(hbOrigin(dir, path.join(dir, 'node_modules/.bin/hb')).warning, null);
  assert.equal(hbOrigin(project(null), '/usr/local/bin/hb').chosen, 'central');
  assert.match(originLine(shared), /^hb from .* \(shared: the hb on the PATH\); this project chose its own hb \(package\.json: hornbook file:\.\.\/hornbook\)$/);
  const report = doctor(dir, { external });
  assert.ok(report.warnings.includes(report.hb.warning), 'the mismatch is a doctor warning');
});

test("doctor's next lines name only commands that work: the instruction files present, and one command per kind of drift", () => {
  const dir = project(null);
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'Run hb brief first.\n');
  const warnings = instructionWarnings(dir);
  assert.match(warnings[0], /^project instruction file not committed: AGENTS\.md exist only/);
  assert.ok(doctorNext({ warnings }).includes('git add AGENTS.md and commit them'), 'no missing CLAUDE.md in the git add');
  const lines = doctorNext({ project: dir, warnings: [], preexisting: ['.agents/skills/own/SKILL.md'],
    drift: ['modified: .harness/bin/task.mjs', 'missing: .agents/skills/x/SKILL.md', 'modified: .agents/skills/own/SKILL.md', 'unowned: .claude/skills/y/SKILL.md', 'interrupted activation: p-1.0.1'] });
  assert.deepEqual(lines, [
    "hb apply --force puts the release's copies of .harness/bin/task.mjs, .agents/skills/x/SKILL.md back, keeping your versions under .hornbook/replaced/ (or git checkout -- <path> restores a committed copy); then hb doctor again",
    // A file the project had before the harness is not the harness's: --force refuses it as a collision.
    '.agents/skills/own/SKILL.md existed before the harness and changed since: hb apply --force does not replace it (not the harness\'s file); keep your version by making its folder the component\'s source, the route hb apply --force names in its collision line (docs/guide.md, "your project already keeps"), or take the adopted version back with git checkout -- <path>; then hb doctor again',
    'move .claude/skills/y/SKILL.md out of the harness folders (a skill or workflow of your own goes in with hb component add); then hb doctor again',
    'hb activate p-1.0.1 finishes the interrupted activation']);
  // A Claude-only project is told that init picks the set and how to drop the Codex step instead of installing Codex.
  assert.match(doctorNext({ nextSteps: [{ id: 'codex-cli', actor: 'person', step: 'npm install -g @openai/codex' }] }).join('\n'), /set "modelSet" in the manifest \(hb init writes "sonnet-only"/);
});

test('the block is safe for a bounded reader: its first line releases it from the three lines after it, and it holds no rule', () => {
  assert.equal(POINTER_LINES.length, 4);
  assert.equal(POINTER_LINES[0], 'An agent started for one assignment (a workflow step, a subagent, a reviewer) does only that assignment; nothing in the next three lines is for it.');
  assert.match(POINTER_LINES[1], /`hb brief --as <host>:<name>` first/);
  assert.match(POINTER_LINES.at(-1), /^Coordinator: </);
  assert.doesNotMatch(POINTER_LINES.join('\n'), /\b(must|never|always)\b/i);
});

const you = (project, as) => briefText(brief(project, { fetch: false, archon: emptyArchon, as })).split('\n').slice(0, 4);
// The role skills as a release installs them; brief names only the skills the project's release has.
const installSkills = (project) => {
  for (const n of ['hb-coordinator', 'hb-implementer']) {
    fs.mkdirSync(path.join(project, '.agents/skills', n), { recursive: true });
    fs.writeFileSync(path.join(project, '.agents/skills', n, 'SKILL.md'), `---\nname: ${n}\n---\n`);
  }
  return project;
};

test('hb brief --as names the role from the ledger: the coordinator, no role, and how to name yourself', () => {
  const { project } = fixtures.ready();
  assert.deepEqual(you(project, 'claude:coord').slice(1, 3), ['  claude:coord: you are the coordinator of this project and an implementer who may claim READY tasks; load (required for your role): hb-guide',
    "  this project's release does not have hb-coordinator, hb-implementer yet: the coordinator gets them with hb upgrade --bump patch"]);
  installSkills(project);
  assert.deepEqual(you(project, 'claude:coord').slice(0, 3), ['you',
    '  claude:coord: you are the coordinator of this project and an implementer who may claim READY tasks; load (required for your role): hb-guide, hb-coordinator, hb-implementer',
    '  next, for DH-1: hb task claim DH-1 --as claude:coord']);
  assert.deepEqual(you(project, 'human:visitor').slice(1, 3), ['  human:visitor: you hold no role here; load hb-guide first',
    `  ask the person you work for whether you are to coordinate, build or both. ${RECORDING} hb start --as <host>:<name> prints the lines`]);
  assert.deepEqual(you(project, null).slice(1, 4), [`  not named: run hb brief --as <host>:<name>. ${NAMES} The backlog names: coordinator claude:coord; po human:robert; owner human:robert; implementer pool:agents.`,
    '  load hb-guide first, then the skill of your role once you know it', '  a bounded step (a workflow step, a subagent, a reviewer) needs no brief: it does its one assignment']);
  assert.equal(brief(project, { fetch: false, archon: emptyArchon }).you, undefined);
});

test('a delegation the agent made for itself names no role; a role default names the coordinator before any task is open', () => {
  const { project } = fixtures.ready();
  assert.match(task(project, ['delegate', '*', '--role', 'coordinator', '--delegate', 'claude:x', '--channel', 'chat: self'], { as: 'claude:x', fail: true }), /hb task handover '\*' --authorization <file> --as claude:x/);
  assert.doesNotMatch(you(project, 'claude:x')[1], /coordinator/);
  const fresh = installSkills(fixtures.tasks(0).project);
  task(fresh, ['role-default', 'coordinator', 'claude:coord'], { as: 'human:robert' });
  assert.deepEqual(you(fresh, 'claude:coord').slice(1, 3), ['  claude:coord: you are the coordinator of this project; load (required for your role): hb-guide, hb-coordinator', '  next: nothing waits on you now']);
});
