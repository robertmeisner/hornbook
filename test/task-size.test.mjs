// The task size budget: the run message hb builds, its size, and the checks in ready, show, groom and hb run.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { preflightRun } from '../src/archon.mjs';
import { runMessage, taskSize } from '../components/backlog/lib/format.mjs';
import { fixtures, git, makeProject, run, task } from './backlog-helpers.mjs';

const ACTOR = 'claude:tester';
const sections = {
  description: 'Why.\n\nMore about it.', scope: 's', excluded: 'nothing else',
  acceptance: [{ text: 'first' }, { text: 'second' }, { text: 'third' }], dod: [{ text: 'done' }], plan: '1. one\n2. two',
};
const STUB = { id: 'T-1', version: 'f'.repeat(64), meta: { title: 'Stub task' }, sections };

// The removed taskMessage of src/archon.mjs, kept as the expected value.
function oldTaskMessage(show, status, extra, integration = 'main') {
  const s = show.sections;
  const list = (items) => items.map((i, n) => `${n + 1}. ${i.text}`).join('\n');
  return [`Backlog task ${show.id} (version ${show.version.slice(0, 12)}): ${show.meta.title}`,
    `Batch baseline: ${status.batchBaseline}\nReview range: origin/${integration}...HEAD`, `Outcome:\n${s.description}`, `Scope:\n${s.scope}`, `Excluded:\n${s.excluded}`,
    `Acceptance criteria:\n${list(s.acceptance)}`, `Definition of done:\n${list(s.dod)}`, `Plan:\n${s.plan}`, extra ? `Coordinator notes: ${extra}` : ''].filter(Boolean).join('\n\n');
}

// A git repository whose stub task script answers status and show for a task claimed by ACTOR.
function stubProject() {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'hb-size-'));
  execFileSync('git', ['init', '-q', '-b', 'main', project], { windowsHide: true });
  fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `import fs from 'node:fs';
const stub = JSON.parse(fs.readFileSync(new URL('../stub.json', import.meta.url), 'utf8'));
process.stdout.write(JSON.stringify(stub[process.argv[2]]));
`);
  const status = { id: STUB.id, claim: { actor: { id: ACTOR }, baseline: 'a'.repeat(40) }, batchBaseline: 'b'.repeat(40) };
  fs.writeFileSync(path.join(project, '.harness/stub.json'), JSON.stringify({ status, show: STUB }));
  return { project, status };
}

test('the harness-task run message is the removed taskMessage, byte for byte, with and without notes', () => {
  const { project, status } = stubProject();
  for (const notes of ['coordinator says hi', '', undefined]) {
    const { message } = preflightRun(project, 'harness-task', notes, { task: STUB.id, actor: ACTOR, noWorktree: true });
    assert.equal(message, oldTaskMessage(STUB, status, notes), String(notes));
  }

  // Over 24000 characters is refused for any workflow before Archon runs; runWorkflow has no check of its own.
  assert.throws(() => preflightRun(project, 'harness-groom', 'x'.repeat(24001), {}), { message: 'the run message is 24001 characters, over the 24000-character command-line limit; keep the task within its size budget (maxRunChars in the ledger\'s hb.json, 20000 by default) by tightening or splitting it' });
  assert.equal(preflightRun(project, 'harness-groom', 'x'.repeat(24000), {}).message.length, 24000);
  const source = fs.readFileSync(path.join(import.meta.dirname, '../src/archon.mjs'), 'utf8');
  const runWorkflow = source.slice(source.indexOf('export async function runWorkflow'), source.indexOf('\n}\n', source.indexOf('export async function runWorkflow')));
  assert.doesNotMatch(runWorkflow, /24000|message\.length/);
});

test('taskSize measures the run message with a 40-character baseline and names the three largest sections', () => {
  const size = taskSize(STUB, {});
  assert.equal(size.chars, runMessage(STUB, { batchBaseline: 'z'.repeat(40), integration: 'main' }).length);
  assert.equal(size.budget, 20000);
  assert.equal(size.over, false);
  assert.deepEqual(size.largest, [
    { section: 'Acceptance Criteria', chars: 'Acceptance criteria:\n1. first\n2. second\n3. third'.length },
    { section: 'Description', chars: 'Outcome:\nWhy.\n\nMore about it.'.length },
    { section: 'Definition of Done', chars: 'Definition of done:\n1. done'.length },
  ]);
  assert.equal(taskSize(STUB, { maxRunChars: size.chars }).over, false);
  assert.deepEqual(taskSize(STUB, { maxRunChars: size.chars - 1 }), { ...size, budget: size.chars - 1, over: true });
  for (const bad of [0, -1, 1.5, '20000', null]) assert.throws(() => taskSize(STUB, { maxRunChars: bad }), { message: 'hb.json maxRunChars must be a positive integer' }, String(bad));
});

test('taskSize measures the integration branch the message names: the flat field, then meta, and main when empty', () => {
  const chars = (task) => taskSize(task, {}).chars;
  const main = chars(STUB);
  const branch = chars({ ...STUB, integration: 'hb/task/DH-2' });
  // The range line names the branch, so a longer branch name adds exactly its extra characters.
  assert.equal(branch - main, 'hb/task/DH-2'.length - 'main'.length);
  assert.equal(branch, runMessage(STUB, { batchBaseline: '0'.repeat(40), integration: 'hb/task/DH-2' }).length);
  assert.equal(chars({ ...STUB, meta: { title: 'Stub task', integration: 'hb/task/DH-2' } }), branch);
  // New tasks are written with an empty integration; that is sized as main, which preflightRun sends.
  assert.equal(chars({ ...STUB, integration: '' }), main);
  assert.equal(chars({ ...STUB, meta: { title: 'Stub task', integration: '' } }), main);
  // A flat field that is present wins over meta, as ?? reads it, and an empty one still sizes as main.
  assert.equal(chars({ ...STUB, integration: 'main', meta: { title: 'Stub task', integration: 'hb/task/DH-2' } }), main);
  assert.equal(chars({ ...STUB, integration: '', meta: { title: 'Stub task', integration: 'hb/task/DH-2' } }), main);
});

// Sets maxRunChars on the ledger with a plain commit, as a person editing hb.json would.
let pushes = 0;
function setBudget({ root, remote }, value) {
  const dir = path.join(root, `hb-json-${++pushes}`);
  git(root, 'clone', '-q', '-c', 'core.autocrlf=false', '-b', 'hb/backlog', remote, dir);
  const file = path.join(dir, 'hb.json');
  fs.writeFileSync(file, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), maxRunChars: value }, null, 2)}\n`);
  git(dir, '-c', 'user.name=tester', '-c', 'user.email=tester@example.com', 'commit', '-qam', 'budget');
  git(dir, 'push', '-q', 'origin', 'hb/backlog');
}
const decisions = (project) => task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'po-decision').map((r) => r.outcome);
const sizeOf = (project) => task(project, ['show', 'DH-1', '--json']).size;
const CHANNEL = ['--channel', 'chat: "Publish READY"'];

test('init writes the budget and show reports the task size', () => {
  const { project } = fixtures.tasks(1);
  assert.equal(JSON.parse(git(project, 'show', 'origin/hb/backlog:hb.json')).maxRunChars, 20000);
  const show = task(project, ['show', 'DH-1', '--json']);
  assert.deepEqual(show.size, taskSize({ ...show, title: show.meta.title }, {}));
});

test('an invalid maxRunChars stops show, groom and ready, even on a ledger with no tasks', () => {
  const p = fixtures.tasks(1);
  const err = 'task: hb.json maxRunChars must be a positive integer\n';
  for (const bad of [0, '20000']) {
    setBudget(p, bad);
    for (const args of [['show', 'DH-1'], ['groom'], ['ready', 'DH-1', ...CHANNEL]]) {
      const res = run(p.project, args, { as: args[0] === 'ready' ? 'human:robert' : undefined });
      assert.equal(res.status, 1, `${bad} ${args[0]}`);
      assert.equal(res.stderr, err, `${bad} ${args[0]}`);
    }
  }
  const empty = makeProject();
  task(empty.project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  setBudget(empty, 0);
  const res = run(empty.project, ['groom']);
  assert.equal(res.status, 1);
  assert.equal(res.stderr, err);
});

test('ready refuses an approval over the budget, dry run too, but records a decline and approves at the budget', () => {
  const p = fixtures.tasks(1);
  const { chars, largest } = sizeOf(p.project);
  setBudget(p, chars - 1);
  const err = `task: DH-1 run text is ${chars} characters, over the budget of ${chars - 1}; largest sections: ${largest.map((s) => `${s.section} ${s.chars}`).join(', ')}; tighten it or split it\n`;
  for (const extra of [[], ['--dry-run']]) {
    const res = run(p.project, ['ready', 'DH-1', ...CHANNEL, ...extra], { as: 'human:robert' });
    assert.equal(res.status, 1, extra.join());
    assert.equal(res.stderr, err, extra.join());
  }
  assert.deepEqual(decisions(p.project), []);
  task(p.project, ['ready', 'DH-1', ...CHANNEL, '--decline'], { as: 'human:robert' });
  assert.deepEqual(decisions(p.project), ['decline']);
  setBudget(p, chars);
  task(p.project, ['ready', 'DH-1', ...CHANNEL], { as: 'human:robert' });
  assert.deepEqual(decisions(p.project), ['decline', 'approve']);
});

test('groom reports over-budget for an unfinished task over the budget, not at it and not when DONE', () => {
  const overBudget = (project) => task(project, ['groom', '--json']).findings.filter((f) => f.rule === 'over-budget');
  const p = fixtures.tasks(1);
  const { chars } = sizeOf(p.project);
  setBudget(p, chars);
  assert.deepEqual(overBudget(p.project), []);
  setBudget(p, chars - 1);
  assert.deepEqual(overBudget(p.project), [{ task: 'DH-1', rule: 'over-budget', message: `run text is ${chars} characters, over the budget of ${chars - 1}; split or tighten it before its next run` }]);

  const done = fixtures.at('DONE');
  setBudget(done, 1);
  assert.deepEqual(overBudget(done.project), []);
});
