// DH-32: hb task improvement and hb task lesson, and the Jev request that classifies an improvement idea.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, makeProject, run, snapshot, task, tmp } from './backlog-helpers.mjs';
import { improvementAnswers, improvementRequest } from '../components/backlog/lib/jev.mjs';
import { STATUSES, renderTask, taskFileName } from '../components/backlog/lib/format.mjs';

const STUB = path.join(import.meta.dirname, 'fixtures/jev/stub.mjs');
const AS = 'hb:retrospective';

// A ledger with 41 open IDEA tasks, DH-1 to DH-41, pushed as one commit holding the files hb task init writes; init
// then only checks it out. Ledger writes are the slow part of these tests, so the fixture makes none. Every idea filed
// later sits beyond the first 40, where Jev's choices end but the duplicate check does not. DH-1 already has a note.
const base = () => snapshot('improvement 41 tasks', () => {
  const p = makeProject();
  const dir = fs.mkdtempSync(path.join(p.root, 'ledger-'));
  fs.mkdirSync(path.join(dir, 'tasks'));
  fs.writeFileSync(path.join(dir, 'config.yml'), `task_prefix: DH\nstatuses: [${STATUSES.join(', ')}]\ndefault_status: IDEA\nremote_operations: false\ncheck_active_branches: false\n`);
  fs.writeFileSync(path.join(dir, 'hb.json'), `${JSON.stringify({ leaseHours: 24, staleDays: 14, maxCriteria: 15, maxPlanSteps: 20, maxRunChars: 20000 }, null, 2)}\n`);
  for (let n = 1; n <= 41; n++) {
    const meta = { id: `DH-${n}`, title: `Task ${n}`, status: 'IDEA', created_date: '2026-11-05 00:00', labels: [], dependencies: [], ordinal: n,
      po: '', owner: '', coordinator: '', implementer: '', baseline: '', integration: '', environment: '', paths: [], permissions: '' };
    const sections = { description: `Do ${meta.id}.`, acceptance: [], dod: [], ...(n === 1 && { notes: '- 2026-11-04: An earlier note' }) };
    fs.writeFileSync(path.join(dir, 'tasks', taskFileName(meta.id, meta.title)), renderTask(meta, sections));
  }
  git(dir, 'init', '-q');
  git(dir, '-c', 'core.autocrlf=false', 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Forty-one tasks');
  git(dir, 'push', '-q', p.remote, 'HEAD:refs/heads/hb/backlog');
  // snapshot() re-points every clone under the root at its copied origin; this one has none and is no longer needed.
  fs.rmSync(dir, { recursive: true, force: true });
  task(p.project, ['init']);
  return p;
});

// Reads use the ledger tip the last write left; only writes fetch.
const read = (project, args) => task(project, [...args, '--no-fetch', '--json']);
function body(text = 'The final gate failed twice. It is filed for triage.\n\nEvidence:\n- r1 2026-11-05 checks failed') {
  const file = path.join(tmp(), 'body.md');
  fs.writeFileSync(file, text);
  return file;
}
const answer = (decisions) => {
  const file = path.join(tmp(), 'answer.json');
  fs.writeFileSync(file, JSON.stringify({ model: 'jev-stub-1.0.0', decisions }));
  return file;
};
const pick = (value) => ({ status: 'selected', value, probability: 0.9, margin: 0.5 });
const jev = (mode, keep) => ({ HB_JEV_LAUNCHER: STUB, ...(mode && { HB_JEV_STUB_ANSWER: mode }), ...(keep && { HB_JEV_STUB_KEEP: keep }) });
// One improvement call. Only the first call in a test writes; the others read the ledger tip it left (--no-fetch), and
// dryRun shows whether a call would file, as one added task file, without the cost of a ledger write.
const improvement = (project, { cause = 'final-gate-failed', title = 'The final gate of a run failed', env, judge = true, as = AS, fail = false, noFetch = false, dryRun = false } = {}) =>
  task(project, ['improvement', '--title', title, '--body', body(), '--cause', cause, '--run', 'r1,r2', '--json', ...(judge ? ['--judge'] : []),
    ...(noFetch || dryRun ? ['--no-fetch'] : []), ...(dryRun ? ['--dry-run'] : [])], { as, env, fail });
const wouldFile = (out) => out.dryRun === true && out.files.filter((f) => f.action === 'add' && f.path.startsWith('tasks/')).length === 1;
const taskFiles = (project) => fs.readdirSync(path.join(project, 'backlog/tasks')).length;

test('lesson --task appends one dated line to the notes and keeps version and stage; without --task it creates an improvement idea', () => {
  const { project, remote } = base();
  const before = read(project, ['show', 'DH-1']);
  const out = task(project, ['lesson', 'Record friction', 'instead of', 'working around it', '--task', 'DH-1', '--now', '2026-11-05T09:00:00.000Z', '--json'], { as: 'claude:coord' });
  assert.equal(out.version, before.version);
  const after = read(project, ['show', 'DH-1']);
  assert.equal(after.version, before.version);
  assert.equal(after.meta.status, before.meta.status);
  // The lesson is appended after the note already there, never in its place.
  assert.equal(after.sections.notes, '- 2026-11-04: An earlier note\n- 2026-11-05: Record friction instead of working around it');
  assert.match(git(remote, 'log', '-1', '--format=%B', 'hb/backlog'), /Hb-Actor: claude:coord/);
  const idea = task(project, ['lesson', 'Claims go stale after a release', '--json'], { as: 'claude:coord' });
  const t = read(project, ['show', idea.id]);
  assert.equal(t.meta.status, 'IDEA');
  assert.deepEqual(t.meta.labels, ['improvement']);
  assert.equal(t.sections.description, 'Claims go stale after a release');
});

test('improvement files one IDEA, unclassified when Jev fails, refuses duplicates, and offers Jev only the first 40 open tasks', () => {
  const { project } = base();
  // A failed Jev call files the idea unclassified.
  const filed = improvement(project, { env: jev('exit1') });
  assert.equal(filed.filed, true);
  assert.equal(filed.jevFallback, 'jev-fallback');
  assert.deepEqual(filed.runs, ['r1', 'r2']);
  const t = read(project, ['show', filed.task]);
  assert.equal(t.meta.status, 'IDEA');
  assert.deepEqual(t.meta.labels, ['improvement']);
  assert.equal(t.meta.po, '');
  assert.ok(t.sections.description.startsWith('The final gate failed twice.'));
  assert.equal(t.sections.description.split('\n').at(-1), 'Cause: final-gate-failed');
  // The idea is the 42nd open task, beyond Jev's 40 choices, and still found as a duplicate by cause or title.
  const files = taskFiles(project);
  assert.deepEqual(improvement(project, { noFetch: true }), { filed: false, reason: 'duplicate', task: filed.task });
  assert.deepEqual(improvement(project, { cause: 'other', judge: false, noFetch: true }), { filed: false, reason: 'duplicate', task: filed.task });
  // Harness and none would file, and the request offers none and the first 40 open tasks.
  const keep = path.join(tmp(), 'request.json');
  assert.ok(wouldFile(improvement(project, { cause: 'c1', title: 'T1', dryRun: true, env: jev(null, keep) })));
  const request = JSON.parse(fs.readFileSync(keep, 'utf8'));
  assert.deepEqual(Object.keys(request.questions.task.criteria), ['none', ...Array.from({ length: 40 }, (_, i) => `DH-${i + 1}`)]);
  // An incomplete answer would file unclassified rather than count as a task judgement.
  assert.ok(wouldFile(improvement(project, { cause: 'c6', title: 'T6', dryRun: true, env: jev(answer({})) })));
  // A task answer files nothing, with or without a named open task.
  assert.deepEqual(improvement(project, { cause: 'c2', title: 'T2', noFetch: true, env: jev(answer({ kind: pick('task'), task: pick('none') })) }),
    { filed: false, reason: 'judged-task', task: null });
  assert.deepEqual(improvement(project, { cause: 'c3', title: 'T3', noFetch: true, env: jev(answer({ kind: pick('harness'), task: pick('DH-1') })) }),
    { filed: false, reason: 'judged-task', task: 'DH-1' });
  assert.equal(taskFiles(project), files);
  assert.match(improvement(project, { cause: 'c4', title: 'T4', as: null, fail: true }), /--as/);
});

test('the request asks the task question only with open tasks; an answer counts only when every asked question settled among its choices', () => {
  const idea = { title: 't', cause: 'c', text: 'x' };
  const { request: lone } = improvementRequest({ idea, open: [] });
  assert.deepEqual(Object.keys(lone.questions), ['kind']);
  assert.deepEqual(Object.keys(lone.questions.kind.criteria), ['harness', 'task']);
  assert.equal(lone.model, 'jev-latest');
  assert.deepEqual(improvementAnswers({ kind: pick('harness') }, lone.questions), { verdict: 'harness', task: null, status: 'selected', probability: 0.9 });
  const { request } = improvementRequest({ idea, open: Array.from({ length: 45 }, (_, i) => ({ id: `DH-${i}`, title: `T${i}` })) });
  assert.equal(Object.keys(request.questions.task.criteria).length, 41);
  assert.equal(improvementAnswers({ kind: pick('harness'), task: pick('none') }, request.questions).task, null);
  assert.equal(improvementAnswers({ kind: pick('task'), task: pick('DH-3') }, request.questions).task, 'DH-3');
  for (const bad of [{}, { kind: pick('harness') }, { kind: pick('maybe'), task: pick('none') }, { kind: pick('harness'), task: pick('DH-44') },
    { kind: { ...pick('harness'), status: 'needs_review' }, task: pick('none') }]) {
    assert.equal(improvementAnswers(bad, request.questions), null, JSON.stringify(bad));
  }
});

test('the help lists both commands', () => {
  const help = run(tmp(), []).stdout;
  assert.match(help, /lesson <text> \[--task ID\]/);
  assert.match(help, /improvement --title T --body FILE --cause C/);
});
