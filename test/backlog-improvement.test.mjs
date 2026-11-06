// DH-32: hb task improvement and hb task lesson, and the request that classifies an improvement idea.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, run, task, tmp } from './backlog-helpers.mjs';
import { answer, base, body, improvement, jev, pick, read, taskFiles } from './backlog-improvement-helpers.mjs';
import { improvementAnswers, improvementRequest } from '../components/backlog/lib/jev.mjs';

test('lesson --task appends one dated line to the notes and keeps version and stage; without --task it creates an improvement idea', () => {
  const { project, remote } = base();
  const out = task(project, ['lesson', 'Record friction', 'instead', 'of', 'working', 'around', 'it', 'at', 'C:\\Users\\rober\\repo', '--task', 'DH-1', '--now', '2026-11-05T09:00:00.000Z', '--json'], { as: 'claude:coord' });
  const after = read(project, ['show', 'DH-1']);
  // The lesson keeps the version and stage the task had, and the path in it is scrubbed before it is written.
  assert.equal(after.version, out.version);
  assert.equal(after.meta.status, 'IDEA');
  // The lesson is appended after the note already there, never in its place.
  assert.equal(after.sections.notes, '- 2026-11-04: An earlier note\n- 2026-11-05: Record friction instead of working around it at <path>');
  assert.match(git(remote, 'log', '-1', '--format=%B', 'hb/backlog'), /Hb-Actor: claude:coord/);
  // Without --task the lesson writes a new improvement idea: one task file more, labelled, with the lesson as its Description.
  const files = taskFiles(project);
  const made = task(project, ['lesson', 'Claims go stale after a release', '--json'], { as: 'claude:coord' });
  assert.equal(made.created, true);
  assert.equal(taskFiles(project), files + 1);
  const idea = read(project, ['show', made.id]);
  assert.equal(idea.meta.status, 'IDEA');
  assert.deepEqual(idea.meta.labels, ['improvement']);
  assert.equal(idea.meta.title, 'Claims go stale after a release');
  assert.equal(idea.sections.description, 'Claims go stale after a release');
});

test('improvement and lesson without --as fail like other ledger writes and write nothing', () => {
  const { project } = base();
  const notes = read(project, ['show', 'DH-1']).sections.notes;
  const files = taskFiles(project);
  const file = body();
  // makeActor names the missing actor; neither command gets as far as a write, or a Jev call, without one.
  assert.match(task(project, ['improvement', '--title', 'T', '--body', file, '--cause', 'c-noactor', '--json'], { fail: true }), /name the actor/);
  assert.match(task(project, ['lesson', 'Record friction', '--json'], { fail: true }), /name the actor/);
  assert.match(task(project, ['lesson', 'Record friction', '--task', 'DH-1', '--json'], { fail: true }), /name the actor/);
  assert.equal(taskFiles(project), files);
  assert.equal(read(project, ['show', 'DH-1']).sections.notes, notes);
});

test('improvement files one IDEA with its evidence scrubbed, files unclassified when Jev fails or answers incompletely, and refuses duplicates', () => {
  const { project } = base();
  const secret = 'ghp_0123456789abcdefghijklmnop';
  // The default stub judges a harness problem with no open task covering it: a real filing, checked in full.
  const keep = path.join(tmp(), 'request.json');
  const text = `The final gate failed twice at C:\\Users\\rober\\repo with ${secret}. It is filed for triage.\n\nEvidence:\n- r1 2026-11-05 checks failed`;
  const filed = improvement(project, { cause: 'c1', title: 'T1', text, env: jev(null, keep) });
  assert.equal(filed.filed, true);
  assert.equal(filed.jevFallback, undefined);
  assert.deepEqual(filed.runs, ['r1', 'r2']);
  const t = read(project, ['show', filed.task]);
  assert.equal(t.meta.status, 'IDEA');
  assert.deepEqual(t.meta.labels, ['improvement']);
  assert.equal(t.meta.po, '');
  assert.ok(t.sections.description.startsWith('The final gate failed twice at <path> with <secret>. It is filed for triage.'));
  assert.equal(t.sections.description.split('\n').at(-1), 'Cause: c1');
  // The request the stub accepted holds the scrubbed text, the first 40 open tasks as choices, and no secret or path.
  const sent = fs.readFileSync(keep, 'utf8');
  assert.ok(!sent.includes(secret) && !sent.includes('rober'));
  const request = JSON.parse(sent);
  assert.equal(request.state.idea.cause, 'c1');
  assert.deepEqual(Object.keys(request.questions.task.criteria), ['none', ...Array.from({ length: 40 }, (_, i) => `DH-${i + 1}`)]);
  // Another filing with the same cause is a duplicate and adds no task.
  const before = taskFiles(project);
  assert.deepEqual(improvement(project, { cause: 'c1', title: 'Another title', noFetch: true }), { filed: false, reason: 'duplicate', task: filed.task });
  assert.equal(taskFiles(project), before, 'a duplicate creates no task file');
  // A failed Jev call files the idea unclassified, with the fallback marker.
  const unclassified = improvement(project, { cause: 'c5', title: 'T5', env: jev('exit1') });
  assert.equal(unclassified.filed, true);
  assert.equal(unclassified.jevFallback, 'jev-fallback');
  // An incomplete answer is no judgement either: it files unclassified with the same marker.
  const incomplete = improvement(project, { cause: 'c6', title: 'T6', env: jev(answer({})) });
  assert.equal(incomplete.filed, true);
  assert.equal(incomplete.jevFallback, 'jev-fallback');
  assert.equal(taskFiles(project), before + 2);
  // A task answer files nothing: Jev names an open task that already covers the idea.
  assert.deepEqual(improvement(project, { cause: 'c3', title: 'T3', noFetch: true, env: jev(answer({ kind: pick('harness'), task: pick('DH-1') })) }),
    { filed: false, reason: 'judged-task', task: 'DH-1' });
  assert.equal(taskFiles(project), before + 2);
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

