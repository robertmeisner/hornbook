// DH-32: hb task improvement and hb task lesson, and the Jev request that classifies an improvement idea.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, run, setup, snapshot, task, tmp } from './backlog-helpers.mjs';
import { improvementAnswers, improvementRequest } from '../components/backlog/lib/jev.mjs';
import { renderTask, taskFileName } from '../components/backlog/lib/format.mjs';

const STUB = path.join(import.meta.dirname, 'fixtures/jev/stub.mjs');
const AS = 'hb:retrospective';
const base = () => snapshot('improvement one task', () => setup(1));

function body(text = 'The final gate failed twice. It is filed for triage.\n\nEvidence:\n- r1 2026-11-05 checks failed') {
  const file = path.join(tmp(), 'body.md');
  fs.writeFileSync(file, text);
  return file;
}
const improvement = (project, { cause = 'final-gate-failed', title = 'The final gate of a run failed', env = {}, judge = false, as = AS, fail = false } = {}) =>
  task(project, ['improvement', '--title', title, '--body', body(), '--cause', cause, '--run', 'r1,r2', '--json', ...(judge ? ['--judge'] : [])], { as, env, fail });
const show = (project, id) => task(project, ['show', id, '--json']);
const answer = (decisions) => {
  const file = path.join(tmp(), 'answer.json');
  fs.writeFileSync(file, JSON.stringify({ model: 'jev-stub-1.0.0', decisions }));
  return file;
};
const pick = (value) => ({ status: 'selected', value, probability: 0.9, margin: 0.5 });
const jevEnv = (mode, keep) => ({ HB_JEV_LAUNCHER: STUB, ...(mode && { HB_JEV_STUB_ANSWER: mode }), ...(keep && { HB_JEV_STUB_KEEP: keep }) });

test('lesson --task appends one dated line to the notes and keeps version and stage', () => {
  const { project, remote } = base();
  const before = show(project, 'DH-1');
  const stage = task(project, ['status', 'DH-1', '--json']).stage;
  task(project, ['lesson', 'Record friction', 'instead of', 'working around it', '--task', 'DH-1', '--now', '2026-11-05T09:00:00.000Z', '--json'], { as: 'claude:coord' });
  task(project, ['lesson', 'A second lesson', '--task', 'DH-1', '--now', '2026-11-06T09:00:00.000Z'], { as: 'claude:coord' });
  const after = show(project, 'DH-1');
  assert.equal(after.version, before.version);
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, stage);
  assert.equal(after.sections.notes, '- 2026-11-05: Record friction instead of working around it\n- 2026-11-06: A second lesson');
  assert.match(git(remote, 'log', '-1', '--format=%B', 'hb/backlog'), /Hb-Actor: claude:coord/);
});

test('lesson without --task creates an IDEA labelled improvement holding the text', () => {
  const { project } = base();
  const out = task(project, ['lesson', 'Claims go stale after a release', '--json'], { as: 'claude:coord' });
  const t = show(project, out.id);
  assert.equal(t.meta.status, 'IDEA');
  assert.deepEqual(t.meta.labels, ['improvement']);
  assert.equal(t.sections.description, 'Claims go stale after a release');
});

test('improvement files one IDEA per cause or title and needs an actor', () => {
  const { project } = base();
  const first = improvement(project);
  assert.equal(first.filed, true);
  assert.deepEqual(first.runs, ['r1', 'r2']);
  const t = show(project, first.task);
  assert.equal(t.meta.status, 'IDEA');
  assert.deepEqual(t.meta.labels, ['improvement']);
  assert.equal(t.meta.po, '');
  assert.ok(t.sections.description.startsWith('The final gate failed twice.'));
  assert.equal(t.sections.description.split('\n').at(-1), 'Cause: final-gate-failed');
  const files = fs.readdirSync(path.join(project, 'backlog/tasks')).length;
  assert.deepEqual(improvement(project), { filed: false, reason: 'duplicate', task: first.task });
  assert.deepEqual(improvement(project, { cause: 'other', title: 'The final gate of a run failed' }), { filed: false, reason: 'duplicate', task: first.task });
  assert.equal(fs.readdirSync(path.join(project, 'backlog/tasks')).length, files);
  assert.match(improvement(project, { cause: 'new-cause', title: 'New', as: null, fail: true }), /--as/);
});

test('the duplicate check covers every open task; Jev chooses among the first 40', () => {
  const { project } = base();
  // Forty open tasks in one ledger commit, ordered before anything filed later; forty writes would take minutes.
  const dir = path.join(project, 'backlog');
  for (let i = 0; i < 40; i++) {
    const id = `DH-${i + 2}`;
    const meta = { id, title: `Filler ${i}`, status: 'IDEA', created_date: '2026-11-05 00:00', labels: [], dependencies: [], ordinal: i + 2, po: '', owner: '', coordinator: '', implementer: '', baseline: '', integration: '', environment: '', paths: [], permissions: '' };
    fs.writeFileSync(path.join(dir, 'tasks', taskFileName(id, meta.title)), renderTask(meta, { description: 'Filler.', acceptance: [], dod: [] }));
  }
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'Forty fillers');
  git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
  const filed = improvement(project);
  assert.equal(filed.filed, true);
  assert.deepEqual(improvement(project, { judge: true, env: jevEnv() }), { filed: false, reason: 'duplicate', task: filed.task });
  const keep = path.join(tmp(), 'request.json');
  const other = improvement(project, { cause: 'review-cycle-limit', title: 'A review cycle hit its round limit', judge: true, env: jevEnv(null, keep) });
  assert.equal(other.filed, true);
  const request = JSON.parse(fs.readFileSync(keep, 'utf8'));
  assert.equal(Object.keys(request.questions.task.criteria).length, 41);
  assert.equal(Object.keys(request.questions.task.criteria)[0], 'none');
  assert.ok(!(filed.task in request.questions.task.criteria));
});

test('with --judge, harness and none files; a task answer files nothing; a Jev failure files with jevFallback', () => {
  const { project } = base();
  const clean = improvement(project, { judge: true, env: jevEnv() });
  assert.equal(clean.filed, true);
  assert.equal(clean.jevFallback, undefined);
  const count = fs.readdirSync(path.join(project, 'backlog/tasks')).length;
  const asTask = improvement(project, { cause: 'c2', title: 'T2', judge: true, env: jevEnv(answer({ kind: pick('task'), task: pick('none') })) });
  assert.deepEqual(asTask, { filed: false, reason: 'judged-task', task: null });
  const named = improvement(project, { cause: 'c3', title: 'T3', judge: true, env: jevEnv(answer({ kind: pick('harness'), task: pick('DH-1') })) });
  assert.deepEqual(named, { filed: false, reason: 'judged-task', task: 'DH-1' });
  assert.equal(fs.readdirSync(path.join(project, 'backlog/tasks')).length, count);
  const failed = improvement(project, { cause: 'c4', title: 'T4', judge: true, env: jevEnv('exit1') });
  assert.equal(failed.filed, true);
  assert.equal(failed.jevFallback, 'jev-fallback');
  assert.ok(show(project, failed.task).meta.labels.includes('improvement'));
});

test('with no open task the request asks one question and the answer has no task', () => {
  const { request } = improvementRequest({ idea: { title: 't', cause: 'c', text: 'x' }, open: [] });
  assert.deepEqual(Object.keys(request.questions), ['kind']);
  assert.deepEqual(Object.keys(request.questions.kind.criteria), ['harness', 'task']);
  assert.equal(request.model, 'jev-latest');
  assert.deepEqual(improvementAnswers({ kind: pick('harness') }), { verdict: 'harness', task: null, status: 'selected', probability: 0.9 });
  const many = improvementRequest({ idea: { title: 't', cause: 'c', text: 'x' }, open: Array.from({ length: 45 }, (_, i) => ({ id: `DH-${i}`, title: `T${i}` })) });
  assert.equal(Object.keys(many.request.questions.task.criteria).length, 41);
  assert.equal(improvementAnswers({ kind: pick('harness'), task: pick('none') }).task, null);
});

test('the help lists both commands', () => {
  const help = run(tmp(), []).stdout;
  assert.match(help, /lesson <text> \[--task ID\]/);
  assert.match(help, /improvement --title T --body FILE --cause C/);
});
