import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runSync } from '../components/backlog/task.mjs';
import { resumeDecision, buildBatch } from '../src/archon.mjs';
import { fixtures, git, run, task, tmp, writeJsonFile, commitOnTaskBranch, refine } from './backlog-helpers.mjs';

const version = 'a'.repeat(64);
const question = 'coordinator: Which interpretation?';
const second = 'coordinator: Which other interpretation?';

test('PO interpretations are authorized, version bound and do not change READY', () => {
  const { project } = fixtures.ready();
  const call = (args) => runSync(args, { project, cwd: project, env: { ...process.env, HB_ACTOR: '', HB_FETCH_WINDOW: '0' } });
  const show = () => JSON.parse(call(['show', 'DH-1', '--json']).stdout);
  const before = show();
  const artifacts = path.join(project, 'stop-artifacts');
  fs.mkdirSync(artifacts);
  fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), JSON.stringify({ run: 'r1', workflow: 'hornbook-task', artifacts }) + '\n');
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: 'r1', status: 'failed', completedAt: '2026-01-01T00:00:00Z', provenance: { criteriaSnapshot: { id: 'DH-1', version: before.version.slice(0, 12) } } }));
  fs.writeFileSync(path.join(artifacts, 'task-context.json'), JSON.stringify({ id: 'DH-1', version: before.version }));
  fs.writeFileSync(path.join(artifacts, 'implement-diagnostic.json'), JSON.stringify({ blocked: true, message: `coordinator-owned work stops retries; ${question}; ${second}` }));
  const action = 'coordinator: Complete the action';
  fs.writeFileSync(path.join(artifacts, 'implement-diagnostic.json'), JSON.stringify({ blocked: true, coordinatorItems: [question, second, action] }));
  const args = ['interpret', 'DH-1', '--run', 'r1', '--question', question, '--criterion', '1', '--answer', 'Use the existing criterion.', '--widen-scope', 'no'];
  assert.match(call([...args, '--as', 'codex:other']).stderr, /only the PO/);
  assert.match(call([...args.slice(0, -1), 'yes', '--as', 'human:robert']).stderr, /scope-change/);
  const base = ['interpret', 'DH-1', '--run', 'r1', '--question', action];
  for (const extra of [[], ['--done', 'Done', '--criterion', '1'], ['--done', 'Done', '--widen-scope', 'yes'], ['--done', 'Done', '--answer', 'mixed']]) {
    assert.notEqual(call([...base, ...extra, '--as', 'human:robert']).status, 0);
    assert.equal(show().interpretations, undefined);
  }
  const done = call([...base, '--done', 'Completed', '--as', 'human:robert']);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(show().interpretations[0].done, 'Completed');
  const result = call([...args, '--as', 'human:robert']);
  assert.equal(result.status, 0, result.stderr);
  const after = show();
  assert.equal(after.version, before.version);
  assert.equal(after.derived.stage, 'READY');
  assert.equal(after.interpretations.find((d) => d.question === question).question, question);
  assert.equal(after.interpretations.find((d) => d.question === question).taskVersion, before.version);
  assert.match(call([...args, '--as', 'human:robert']).stderr, /already has a decision/);
  // An interpretation committed to the ledger by hand under another actor is not listed by show --json, the output the
  // implement gate reads its answers from, so it can never answer a coordinator stop.
  // The same receipt by the PO is listed, so the other one is left out for its actor alone.
  const control = 'coordinator: A control question?';
  const hand = (id, q, kind) => ({ task: 'DH-1', type: 'interpretation', at: '2026-11-07T09:00:00.000Z', actor: { id, kind, host: id.split(':')[0], session: 's', model: 'm' }, role: 'po', harness: { release: 'test', scriptHash: 'test' }, taskVersion: before.version, run: 'r1', question: q, criterion: 1, answer: 'By hand.' });
  const ledger = path.join(project, 'backlog');
  fs.mkdirSync(path.join(ledger, 'receipts/DH-1'), { recursive: true });
  fs.writeFileSync(path.join(ledger, 'receipts/DH-1/hand-interpretation-1.json'), `${JSON.stringify(hand('codex:other', second, 'agent'), null, 2)}\n`);
  fs.writeFileSync(path.join(ledger, 'receipts/DH-1/hand-interpretation-2.json'), `${JSON.stringify(hand('human:robert', control, 'human'), null, 2)}\n`);
  git(ledger, 'add', '-A');
  git(ledger, 'commit', '-qm', 'hand interpretations');
  git(ledger, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
  assert.deepEqual(show().interpretations.map((d) => [d.question, d.actor.id]).sort(), [[control, 'human:robert'], [question, 'human:robert'], [action, 'human:robert']].sort());
  const delegate = call(['delegate', '*', '--role', 'po', '--delegate', 'claude:deputy', '--channel', 'chat: delegated', '--as', 'human:robert']);
  assert.equal(delegate.status, 0, delegate.stderr);
  const delegated = call(['interpret', 'DH-1', '--run', 'r1', '--question', second, '--criterion', '1', '--answer', 'Also use the criterion.', '--widen-scope', 'no', '--as', 'claude:deputy']);
  assert.equal(delegated.status, 0, delegated.stderr);
  assert.equal(show().interpretations.length, 4);
});

test('retry requires every exact decision for the latest stopped version', () => {
  const record = { run: 'r1', status: 'failed', artifacts: '/r1', completedAt: '2026-01-01T00:00:00Z', provenance: { criteriaSnapshot: { id: 'DH-1', version: version.slice(0, 12) } } };
  const options = { task: 'DH-1', version, branch: 'hb/task/DH-1', lines: [{ run: 'r1', workflow: 'hornbook-task', at: '2026-01-01T00:00:00Z', artifacts: '/r1' }], readRecord: () => record, readDiagnostic: () => ({ blocked: true, message: `coordinator-owned work stops retries; ${question}; ${second}` }) };
  const decision = (q) => ({ run: 'r1', taskVersion: version, question: q, criterion: 1, answer: 'A', at: '2026-01-02T00:00:00Z' });
  assert.equal(resumeDecision({ ...options, decisions: [decision(question)] }).action, 'blocked');
  let selected;
  const result = resumeDecision({ ...options, decisions: [decision(question), decision(second)], onDecisions: (d) => { selected = d; } });
  assert.notEqual(result.action, 'blocked');
  assert.deepEqual(selected.map((d) => d.question), [question, second]);
  assert.equal(resumeDecision({ ...options, decisions: [decision(question), { ...decision(second), taskVersion: 'b'.repeat(64) }] }).action, 'blocked');
  const punctuated = 'coordinator: Explain this; coordinator: is part of the same question';
  const structured = { ...options, readDiagnostic: () => ({ blocked: true, message: `coordinator-owned work stops retries; ${punctuated}`, coordinatorItems: [punctuated] }) };
  assert.notEqual(resumeDecision({ ...structured, decisions: [decision(punctuated)] }).action, 'blocked');
  assert.equal(resumeDecision({ ...structured, decisions: [decision('coordinator: Explain this'), decision('coordinator: is part of the same question')] }).action, 'blocked');
});

test('run evidence keeps the interpretations pinned in its task context', () => {
  const { project } = fixtures.tasks(1);
  const pinned = [{ run: 'old', question, criterion: 1, answer: 'A' }];
  fs.writeFileSync(path.join(project, 'task-context.json'), JSON.stringify({ interpretations: pinned }));
  const record = { workflow: 'hornbook-task', run: 'r2', provenance: { task: 'Backlog task DH-1 x' }, nodes: {} };
  const { batch } = buildBatch(record, { actor: 'claude:coord', artifacts: project, status: {}, head: 'x', tree: 'y' });
  assert.deepEqual(batch.receipts[0].interpretations, pinned);
});

test('a later stop adds its answers to earlier pinned interpretations without reviving stale decisions', () => {
  const earlier = { file: 'old.json', run: 'old', taskVersion: version, question, criterion: 1, answer: 'A', at: '2026-01-01T00:00:00Z' };
  const answer = { file: 'new.json', run: 'r1', taskVersion: version, question: second, criterion: 1, answer: 'B', at: '2026-01-03T00:00:00Z' };
  const record = { run: 'r1', status: 'failed', artifacts: '/r1', completedAt: '2026-01-02T00:00:00Z', provenance: { criteriaSnapshot: { id: 'DH-1', version: version.slice(0, 12) } } };
  const options = { task: 'DH-1', version, branch: 'hb/task/DH-1', decisions: [earlier, answer], lines: [{ run: 'r1', workflow: 'hornbook-task', at: '2026-01-02T00:00:00Z', artifacts: '/r1' }], readRecord: () => record, readDiagnostic: () => ({ blocked: true, coordinatorItems: [second] }), readPinnedContext: () => ({ id: 'DH-1', version, interpretations: [earlier] }) };
  let pinned;
  assert.notEqual(resumeDecision({ ...options, onDecisions: (d) => { pinned = d; } }).action, 'blocked');
  assert.deepEqual(pinned, [earlier, answer]);
  resumeDecision({ ...options, readPinnedContext: () => ({ id: 'DH-1', version: 'b'.repeat(64), interpretations: [earlier] }), onDecisions: (d) => { pinned = d; } });
  assert.deepEqual(pinned, [answer]);
});


test('owner-backed coordinator appointment preserves a task and refuses unauthorized recordings', () => {
  const { project } = fixtures.ready();
  const call = (args, actor) => run(project, [...args, '--as', actor], { cli: true });
  const show = () => JSON.parse(call(['show', 'DH-1', '--json'], 'human:robert').stdout);
  const before = show();
  const appoint = (scope, recipient, actor, channel = 'chat: appointed') => call(['appoint-coordinator', scope, '--delegate', recipient, '--channel', channel], actor);
  const ledger = () => git(project, 'rev-parse', 'origin/hb/backlog');
  let head = ledger();
  assert.notEqual(appoint('DH-1', 'codex:deputy', 'codex:deputy').status, 0);
  assert.equal(ledger(), head);
  assert.equal(call(['delegate', 'DH-1', '--role', 'owner', '--delegate', 'codex:deputy', '--channel', 'chat: delegated'], 'human:robert').status, 0);
  head = ledger();
  assert.notEqual(appoint('*', 'codex:deputy', 'codex:deputy').status, 0);
  assert.notEqual(appoint('DH-1', 'codex:other', 'codex:deputy').status, 0);
  assert.notEqual(appoint('DH-1', 'codex:deputy', 'codex:deputy', '').status, 0);
  assert.equal(ledger(), head);
  const ledgerDir = path.join(project, 'backlog');
  const old = { task: 'DH-1', type: 'goal-fit', at: '2026-01-01T00:00:00.000Z', actor: { id: 'codex:deputy', kind: 'agent', host: 'codex', session: 's', model: 'm' }, role: 'coordinator', harness: { release: 'test', scriptHash: 'test' }, verdict: 'yes', reason: 'old unauthorized decision' };
  fs.writeFileSync(path.join(ledgerDir, 'receipts/DH-1/unauthorized-goal-fit.json'), JSON.stringify(old));
  git(ledgerDir, 'add', '-A');
  git(ledgerDir, 'commit', '-qm', 'unauthorized old decision');
  git(ledgerDir, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
  const result = appoint('DH-1', 'codex:deputy', 'codex:deputy');
  assert.equal(result.status, 0, result.stderr);
  const after = show();
  assert.equal(after.version, before.version);
  assert.deepEqual(after.meta, before.meta);
  assert.deepEqual(after.derived.claim, before.derived.claim);
  assert.deepEqual(after.coordinators, ['codex:deputy']);
  assert.match(call(['start', '--as', 'codex:deputy'], 'codex:deputy').stdout, /coordinator by owner-backed appointment of human:robert/);
  assert.ok(after.derived.ignored.some((r) => r.receipt.endsWith('unauthorized-goal-fit.json')));
  assert.equal(call(['goal-fit', 'DH-1', 'yes', 'G1: delivery'], 'codex:deputy').status, 0);
  assert.equal(appoint('DH-1', 'codex:direct', 'human:robert').status, 0);
  assert.ok(show().coordinators.includes('codex:direct'));
});


test('malformed owner proof cannot record or confer an appointment', () => {
  for (const scope of ['*', 'DH-1']) for (const channel of [undefined, null, '', '  ', 42]) {
    const { project } = fixtures.ready();
    const ledger = path.join(project, 'backlog');
    const dir = path.join(ledger, scope === '*' ? 'receipts/_global' : 'receipts/DH-1');
    fs.mkdirSync(dir, { recursive: true });
    const proof = { task: scope, type: 'delegation', at: '2026-01-01T00:00:00.000Z', actor: { id: 'human:robert', kind: 'human', host: 'human', session: 's', model: 'm' }, role: 'owner', harness: { release: 'test', scriptHash: 'test' }, scope, delegate: 'codex:deputy' };
    if (channel !== undefined) proof.channel = channel;
    fs.writeFileSync(path.join(dir, 'bad-proof.json'), JSON.stringify(proof));
    git(ledger, 'add', '-A');
    git(ledger, 'commit', '-qm', 'malformed proof');
    git(ledger, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
    const head = git(project, 'rev-parse', 'origin/hb/backlog');
    const result = run(project, ['appoint-coordinator', scope, '--delegate', 'codex:deputy', '--channel', 'chat: appointment', '--as', 'codex:deputy'], { cli: true });
    assert.notEqual(result.status, 0);
    assert.equal(git(project, 'rev-parse', 'origin/hb/backlog'), head);
    const global = path.join(ledger, 'receipts/_global');
    fs.mkdirSync(global, { recursive: true });
    const appointment = { task: '*', type: 'appointment', at: '2026-01-02T00:00:00.000Z', actor: { id: 'codex:deputy', kind: 'agent', host: 'codex', session: 's', model: 'm' }, role: 'owner', harness: proof.harness, scope, delegate: 'codex:deputy', owner: 'human:robert', channel: 'chat: appointed', proof: `receipts/${scope === '*' ? '_global' : scope}/bad-proof.json` };
    fs.writeFileSync(path.join(global, 'bad-appointment.json'), JSON.stringify(appointment));
    git(ledger, 'add', '-A');
    git(ledger, 'commit', '-qm', 'appointment with malformed proof');
    git(ledger, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
    assert.deepEqual(task(project, ['show', 'DH-1', '--json']).coordinators, []);
  }
});

test('appointment counts later code adjudications but not earlier unauthorized decisions', () => {
  const { project } = fixtures.claimed();
  const actor = 'codex:appointed';
  const before = task(project, ['status', 'DH-1', '--json']);
  const head = commitOnTaskBranch(project, 'DH-1');
  const dir = tmp();
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(dir, 'review.json', { base: before.batchBaseline, head, findings: [{ id: 'F1', severity: 'blocker', text: 'fails here' }] })], { as: 'claude:reviewer' });
  const review = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
  const file = writeJsonFile(dir, 'adjudication.json', { subject: 'code', dispositions: [{ receipt: review, finding: 'F1', disposition: 'accepted' }] });
  task(project, ['record', 'DH-1', 'adjudication', '--file', file], { as: actor });
  assert.equal(task(project, ['status', 'DH-1', '--json']).open.code.length, 1);
  task(project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', actor, '--channel', 'chat: delegated'], { as: 'human:robert' });
  task(project, ['appoint-coordinator', 'DH-1', '--delegate', actor, '--channel', 'chat: appointed'], { as: actor });
  assert.equal(task(project, ['status', 'DH-1', '--json']).open.code.length, 1);
  task(project, ['record', 'DH-1', 'adjudication', '--file', file], { as: actor });
  assert.equal(task(project, ['status', 'DH-1', '--json']).open.code.length, 0);
  assert.deepEqual(task(project, ['status', 'DH-1', '--json']).claim, before.claim);
});


test('an invalid appointment adds no coordinator beside the valid delegation of the task coordinator', () => {
  const { project } = fixtures.tasks(1);
  refine(project, 'DH-1', 'claude:coord', { coordinator: 'human:lead' });
  task(project, ['delegate', 'DH-1', '--role', 'coordinator', '--delegate', 'codex:deputy', '--channel', 'chat: delegate'], { as: 'human:lead' });
  const ledger = path.join(project, 'backlog');
  const invalid = { task: '*', type: 'appointment', at: '2026-01-01T00:00:00.000Z', actor: { id: 'codex:deputy', kind: 'agent', host: 'codex', session: 's', model: 'm' }, role: 'owner', harness: { release: 'test', scriptHash: 'test' }, scope: 'DH-1', delegate: 'codex:deputy', owner: 'human:robert', channel: 'chat: alleged', proof: 'missing' };
  fs.mkdirSync(path.join(ledger, 'receipts/_global'), { recursive: true });
  fs.writeFileSync(path.join(ledger, 'receipts/_global/invalid-appointment.json'), JSON.stringify(invalid));
  git(ledger, 'add', '-A');
  git(ledger, 'commit', '-qm', 'invalid appointment');
  git(ledger, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
  assert.deepEqual(task(project, ['show', 'DH-1', '--json']).coordinators, ['codex:deputy']);
  invalid.delegate = 'codex:other';
  fs.writeFileSync(path.join(ledger, 'receipts/_global/invalid-appointment.json'), JSON.stringify(invalid));
  git(ledger, 'add', '-A');
  git(ledger, 'commit', '-qm', 'invalid appointment for another actor');
  git(ledger, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
  assert.deepEqual(task(project, ['show', 'DH-1', '--json']).coordinators, ['codex:deputy'], 'the invalid appointment names codex:other and adds nothing');
});

test('coordinator decisions retain the owner in force when each was recorded', () => {
  const { project } = fixtures.tasks(1);
  const actor = 'codex:appointed';
  refine(project, 'DH-1', 'human:robert', { owner: '' });
  task(project, ['role-default', 'owner=human:ann'], { as: 'human:ann' });
  task(project, ['delegate', '*', '--role', 'owner', '--delegate', actor, '--channel', 'chat: delegated'], { as: 'human:ann' });
  task(project, ['appoint-coordinator', '*', '--delegate', actor, '--channel', 'chat: appointed'], { as: actor });
  const dir = tmp();
  const finding = (id) => {
    task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, `${id}.json`, { findings: [{ id, severity: 'blocker', text: id }] })], { as: 'claude:reviewer' });
    return task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'grill').at(-1).receipt;
  };
  const decide = (id, receipt) => task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(dir, `decision-${id}.json`, { subject: 'task', dispositions: [{ receipt, finding: id, disposition: 'accepted' }] })], { as: actor });
  decide('F1', finding('F1'));
  assert.equal(task(project, ['status', 'DH-1', '--json']).open.task.length, 0);
  task(project, ['role-default', 'owner=human:bob', '--channel', 'chat: new owner'], { as: 'human:ann' });
  assert.equal(task(project, ['status', 'DH-1', '--json']).open.task.length, 0);
  assert.deepEqual(task(project, ['show', 'DH-1', '--json']).coordinators, []);
  decide('F2', finding('F2'));
  assert.deepEqual(task(project, ['status', 'DH-1', '--json']).open.task.map((f) => f.finding), ['F2']);
  task(project, ['role-default', 'owner=human:ann', '--channel', 'chat: returning owner'], { as: 'human:bob' });
  assert.deepEqual(task(project, ['status', 'DH-1', '--json']).open.task.map((f) => f.finding), ['F2']);
});

test('start suggests an appointment within the owner delegation scope', () => {
  const { project } = fixtures.tasks(1);
  const actor = 'codex:deputy';
  task(project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', actor, '--channel', 'chat: delegated'], { as: 'human:robert' });
  const text = task(project, ['start'], { as: actor });
  assert.match(text, /appoint-coordinator DH-1 --delegate codex:deputy/);
  assert.doesNotMatch(text, /appoint-coordinator '\*'/);
  task(project, ['delegate', '*', '--role', 'owner', '--delegate', actor, '--channel', 'chat: delegated broadly'], { as: 'human:robert' });
  assert.match(task(project, ['start'], { as: actor }), /appoint-coordinator '\*' --delegate codex:deputy/);
  task(project, ['appoint-coordinator', 'DH-1', '--delegate', actor, '--channel', 'chat: appointed'], { as: actor });
  assert.doesNotMatch(task(project, ['start'], { as: actor }), /appoint-coordinator DH-1/);
});
