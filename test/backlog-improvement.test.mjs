// DH-32: hb task improvement and hb task lesson, and the Jev request that classifies an improvement idea.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, makeProject, run, snapshot, task, tmp } from './backlog-helpers.mjs';
import { LEASE_MARGIN_MS, improvementAnswers, improvementRequest, judgeCause, judgementPath, leasePath } from '../components/backlog/lib/jev.mjs';
import { STATUSES, renderTask, taskFileName } from '../components/backlog/lib/format.mjs';

const STUB = path.join(import.meta.dirname, 'fixtures/jev/stub.mjs');
const AS = 'hb:retrospective';

// Ends one call's whole process tree, then waits a bounded time for the call to close. On Windows taskkill /T takes the
// descendants (the Jev launcher, Git) down with the call; elsewhere the call is its own process group, which is signalled.
// The wait is bounded so a stuck call cannot hang the test, and it returns at once when the call has already exited.
const CLEANUP_MS = 20_000;
function endTree(call) {
  const { child } = call;
  if (child.exitCode === null && child.signalCode === null) {
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
      else process.kill(-child.pid, 'SIGKILL');
    } catch { /* the call or its group has already gone */ }
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, CLEANUP_MS);
    call.exited.then(() => { clearTimeout(timer); resolve(); });
  });
}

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
// One improvement call. A call with noFetch reads the ledger tip the last write left and writes nothing.
const improvement = (project, { cause = 'final-gate-failed', title = 'The final gate of a run failed', text, env, judge = true, as = AS, fail = false, noFetch = false } = {}) =>
  task(project, ['improvement', '--title', title, '--body', body(text), '--cause', cause, '--run', 'r1,r2', '--json', ...(judge ? ['--judge'] : []),
    ...(noFetch ? ['--no-fetch'] : [])], { as, env, fail });
const taskFiles = (project) => fs.readdirSync(path.join(project, 'backlog/tasks')).length;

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

test('a judgement is saved before the ledger write: a later attempt for the same cause answers from it and asks Jev nothing', () => {
  const { project } = base();
  // The stub writes the request it accepts to keep, so a file that is absent after a call means Jev was not asked.
  const keep = path.join(tmp(), 'asked.json');
  // Jev names an open task: nothing files, and the judgement is kept.
  assert.deepEqual(improvement(project, { cause: 'j1', title: 'J1', noFetch: true, env: jev(answer({ kind: pick('harness'), task: pick('DH-1') }), keep) }),
    { filed: false, reason: 'judged-task', task: 'DH-1' });
  assert.equal(fs.existsSync(keep), true);
  assert.equal(fs.existsSync(judgementPath(project, 'j1')), true);
  // The next attempt would get a failing Jev, and it would then file unclassified: it files nothing, and asks nothing.
  fs.rmSync(keep, { force: true });
  assert.deepEqual(improvement(project, { cause: 'j1', title: 'J1', noFetch: true, env: jev('exit1', keep) }), { filed: false, reason: 'judged-task', task: 'DH-1' });
  assert.equal(fs.existsSync(keep), false);
  // A saved harness judgement files without asking Jev, and a saved fallback files unclassified without asking Jev.
  fs.mkdirSync(path.dirname(judgementPath(project, 'j2')), { recursive: true });
  fs.writeFileSync(judgementPath(project, 'j2'), JSON.stringify({ verdict: 'harness', task: null }));
  const harness = improvement(project, { cause: 'j2', title: 'J2', env: jev('exit1', keep) });
  assert.equal(harness.filed, true);
  assert.equal(harness.jevFallback, undefined);
  assert.equal(fs.existsSync(keep), false);
  fs.writeFileSync(judgementPath(project, 'j3'), JSON.stringify({ fallback: true }));
  const fallback = improvement(project, { cause: 'j3', title: 'J3', env: jev('clean', keep) });
  assert.equal(fallback.filed, true);
  assert.equal(fallback.jevFallback, 'jev-fallback');
  assert.equal(fs.existsSync(keep), false);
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

test('a pending attempt whose process is still running is in flight: the call reports judging, asks nothing and writes nothing', () => {
  const { project } = base();
  // The lease names this test process's parent, which is alive; a dead pid would read as an interrupted attempt. Its deadline is
  // a fixed instant far in the future, so the test never depends on the wall clock to stay in flight.
  const at = '2099-01-01T00:00:00.000Z';
  const until = '2099-01-01T00:10:00.000Z';
  fs.mkdirSync(path.dirname(leasePath(project, 'live1')), { recursive: true });
  fs.writeFileSync(leasePath(project, 'live1'), JSON.stringify({ pending: true, pid: process.ppid, at, until }));
  const before = taskFiles(project);
  const asked = path.join(tmp(), 'asked.json');
  assert.deepEqual(improvement(project, { cause: 'live1', title: 'Live1', noFetch: true, env: jev('clean', asked) }), { filed: false, reason: 'judging' });
  assert.equal(fs.existsSync(asked), false);
  assert.equal(taskFiles(project), before);
  assert.deepEqual(JSON.parse(fs.readFileSync(leasePath(project, 'live1'), 'utf8')), { pending: true, pid: process.ppid, at, until });
});

test('an attempt interrupted during the Jev call is not asked again: the next attempt files unclassified with the fallback marker', () => {
  const { project } = base();
  const asked = path.join(tmp(), 'asked.json');
  // A launcher that stands in for Jev: it records the call and then kills the task script that asked it and itself, so the
  // attempt is saved as pending and no answer is recorded. It is a separate process, so the kill ends only the task script.
  const killer = path.join(tmp(), 'killer.cjs');
  fs.writeFileSync(killer, `require('fs').writeFileSync(process.env.KILLER_ASKED, 'asked\\n');\nprocess.kill(process.ppid, 'SIGKILL');\nprocess.kill(process.pid, 'SIGKILL');\n`);
  const stderr = task(project, ['improvement', '--title', 'K1', '--body', body('Interrupted.'), '--cause', 'k1', '--run', 'r1,r2', '--json', '--judge'],
    { as: AS, env: { HB_JEV_LAUNCHER: killer, KILLER_ASKED: asked }, fail: true, cli: true });
  assert.equal(typeof stderr, 'string');
  assert.equal(fs.existsSync(asked), true);
  assert.equal(JSON.parse(fs.readFileSync(leasePath(project, 'k1'), 'utf8')).pending, true);
  // The retry asks Jev nothing: the pending attempt counts as a fallback, so the idea files unclassified.
  fs.rmSync(asked, { force: true });
  const retry = improvement(project, { cause: 'k1', title: 'K1', env: jev('clean', asked) });
  assert.equal(retry.filed, true);
  assert.equal(retry.jevFallback, 'jev-fallback');
  assert.equal(fs.existsSync(asked), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(judgementPath(project, 'k1'), 'utf8')), { fallback: true });
});

// The in-process tests below call judgeCause directly: `now` and `beforePublish` place an attempt at an exact point.
test('a lease is in flight until the deadline its owner set, whatever timeout the reader has, then settles as a fallback without a call', () => {
  const project = tmp();
  const t0 = Date.parse('2026-11-06T10:00:00.000Z');
  // An owner with a 19-minute Jev timeout set this deadline; this test's parent is alive, so only the deadline decides.
  const until = t0 + 20 * 60_000;
  fs.mkdirSync(path.dirname(leasePath(project, 'b1')), { recursive: true });
  fs.writeFileSync(leasePath(project, 'b1'), JSON.stringify({ pending: true, pid: process.ppid, at: new Date(t0).toISOString(), until: new Date(until).toISOString() }));
  const ask = () => { throw new Error('asked'); };
  // The reader's own timeout is one second; it does not shorten the owner's deadline.
  assert.deepEqual(judgeCause(project, 'b1', { request: {}, ask, now: until - 1, timeoutMs: 1000 }), { inFlight: true });
  assert.equal(fs.existsSync(judgementPath(project, 'b1')), false);
  assert.deepEqual(judgeCause(project, 'b1', { request: {}, ask, now: until, timeoutMs: 1000 }), { judged: { fallback: true } });
  assert.deepEqual(JSON.parse(fs.readFileSync(judgementPath(project, 'b1'), 'utf8')), { fallback: true });
});

test('a lease records its owner\'s own deadline: the Jev timeout plus the margin, not the default', () => {
  const project = tmp();
  const now = Date.parse('2026-11-06T10:00:00.000Z');
  let written;
  judgeCause(project, 'd1', {
    request: {}, now, timeoutMs: 20 * 60_000,
    ask: () => { written = JSON.parse(fs.readFileSync(leasePath(project, 'd1'), 'utf8')); return null; },
  });
  assert.equal(written.until, new Date(now + 20 * 60_000 + LEASE_MARGIN_MS).toISOString());
});

test('an attempt that loses the lease to a rival reports in flight and asks nothing; the rival lease is left as it was', () => {
  const project = tmp();
  const now = Date.parse('2026-11-06T10:00:00.000Z');
  const rival = JSON.stringify({ pending: true, pid: process.ppid, at: new Date(now).toISOString(), until: new Date(now + 600_000).toISOString() });
  const asked = [];
  const result = judgeCause(project, 'r1', {
    request: {}, now,
    ask: () => { asked.push(1); return null; },
    beforePublish: () => { fs.mkdirSync(path.dirname(leasePath(project, 'r1')), { recursive: true }); fs.writeFileSync(leasePath(project, 'r1'), rival); },
  });
  assert.deepEqual(result, { inFlight: true });
  assert.deepEqual(asked, []);
  assert.equal(fs.readFileSync(leasePath(project, 'r1'), 'utf8'), rival);
  assert.equal(fs.existsSync(judgementPath(project, 'r1')), false);
});

test('an owner whose lease was settled while it asked Jev cannot overwrite that outcome: the filing decision stays the fallback', () => {
  const project = tmp();
  const now = Date.parse('2026-11-06T10:00:00.000Z');
  const recovered = [];
  const owner = judgeCause(project, 'o1', {
    request: {}, now,
    ask: () => {
      // While the owner waits for Jev, another attempt finds the lease past its bound and settles the cause. (This test's
      // own lease reads as not in flight, so the bound is not what settles it here: the order of the two publishes is.)
      recovered.push(judgeCause(project, 'o1', { request: {}, now: now + 1000, ask: () => { throw new Error('asked again'); } }));
      // The owner's answer arrives late and names a task, which must not replace the fallback.
      return { verdict: 'task', task: 'DH-1' };
    },
  });
  assert.deepEqual(recovered, [{ judged: { fallback: true } }]);
  assert.deepEqual(owner, { judged: { fallback: true } });
  assert.deepEqual(JSON.parse(fs.readFileSync(judgementPath(project, 'o1'), 'utf8')), { fallback: true });
});

test('a Jev call that throws, or a lease that does not read, settles as a fallback and asks nothing more', () => {
  const project = tmp();
  assert.deepEqual(judgeCause(project, 't1', { request: {}, ask: () => { throw new Error('launcher crashed'); } }), { judged: { fallback: true } });
  assert.deepEqual(judgeCause(project, 't1', { request: {}, ask: () => { throw new Error('asked again'); } }), { judged: { fallback: true } });
  fs.mkdirSync(path.dirname(leasePath(project, 't2')), { recursive: true });
  fs.writeFileSync(leasePath(project, 't2'), '{"pending": tr');
  assert.deepEqual(judgeCause(project, 't2', { request: {}, ask: () => { throw new Error('asked'); } }), { judged: { fallback: true } });
});

// Two real `hb task improvement --judge` calls for one cause, both stopped between checking for a lease and linking it: the
// race DH-32-R1 describes. HB_JEV_HOLD makes each call wait on its stdin at that point. The test releases the first call to
// link its lease and to stop before its Jev call; only then does it release the second, whose link must fail, so it reports
// judging. The test waits on stderr events and process exits, never on time. Jev is asked once. If the link overwrote the
// lease, the second call would reach its own Jev call, which the test reports as a failure at once. The timeout allows for two
// real task processes on a loaded machine (31-45 s seen); a failure still ends both calls' process trees in the cleanup below.
test('two direct improvement calls race at the lease link: the call that links first asks Jev once, the other reports judging', { timeout: 300_000 }, async (t) => {
  const { project } = base();
  const dir = tmp();
  const asked = path.join(dir, 'asked.txt');
  const reply = JSON.stringify({ model: 'jev-stub-1.0.0', decisions: { kind: pick('harness'), task: pick('none') } });
  const launcher = path.join(dir, 'counting-launcher.cjs');
  fs.writeFileSync(launcher, [
    "require('node:fs').appendFileSync(process.env.RACE_ASKED, 'asked\\n');",
    `process.stdout.write(${JSON.stringify(reply)} + '\\n');`,
  ].join('\n'));
  const env = { HB_JEV_LAUNCHER: launcher, RACE_ASKED: asked, HB_JEV_HOLD: 'lease,ask' };
  const args = ['improvement', '--title', 'Race', '--body', body(), '--cause', 'race1', '--run', 'r1,r2', '--json', '--judge'];
  const e = { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_FETCH_WINDOW: '0', ...env };
  // Every call this test starts. The cleanup ends their process trees once, whether the test body finishes or the test times out.
  const calls = [];
  let cleaning;
  const cleanup = () => (cleaning ??= Promise.all(calls.map(endTree)));
  t.after(cleanup);
  const start = () => {
    const child = spawn(process.execPath, [path.join(project, '.harness/bin/task.mjs'), ...args, '--as', AS],
      { cwd: project, env: e, windowsHide: true, detached: process.platform !== 'win32' });
    // A call that has already exited ignores a release, so a write to its closed stdin is not an error.
    child.stdin.on('error', () => {});
    const call = { child, stdout: '', stderr: '' };
    child.stdout.on('data', (d) => { call.stdout += d; });
    child.stderr.on('data', (d) => { call.stderr += d; });
    // Each point resolves on the event that says the call has stopped there; the listener runs after the accumulator above.
    const reached = (point) => new Promise((resolve) => child.stderr.on('data', () => { if (call.stderr.includes(`hold: ${point}`)) resolve(call); }));
    call.lease = reached('lease');
    call.ask = reached('ask');
    call.exited = new Promise((resolve) => child.on('close', (code) => resolve({ code, stdout: call.stdout, call })));
    calls.push(call);
    return call;
  };
  start();
  start();
  try {
    // Both calls stop at the publication point before either publishes. A call that exits first failed before it got there.
    await Promise.race([
      Promise.all(calls.map((c) => c.lease)),
      ...calls.map((c) => c.exited.then((r) => { throw new Error(`a call exited before the lease point: ${r.stdout}`); })),
    ]);
    // The first call links its lease, then stops before its Jev call, with the lease in flight.
    const [holder, loser] = calls;
    holder.child.stdin.write('\n');
    await holder.ask;
    // The second call's link must fail: it reports judging and exits, and Jev is not asked by it.
    loser.child.stdin.write('\n');
    // A second call that reaches its own Jev call has overwritten the lease: that fails at once, not after a wait for its exit.
    const lost = await Promise.race([
      loser.exited,
      loser.ask.then(() => { throw new Error('the second call reached Jev: its link overwrote the lease'); }),
    ]);
    assert.deepEqual(JSON.parse(lost.stdout), { filed: false, reason: 'judging' });
    holder.child.stdin.write('\n');
    const done = await holder.exited;
    assert.equal(done.code, 0);
    const filed = JSON.parse(done.stdout);
    assert.equal(filed.filed, true);
    assert.equal(filed.jevFallback, undefined);
    assert.equal(fs.readFileSync(asked, 'utf8'), 'asked\n', 'Jev was asked once');
    assert.deepEqual(JSON.parse(fs.readFileSync(judgementPath(project, 'race1'), 'utf8')), { verdict: 'harness', task: null });
    assert.deepEqual(read(project, ['show', filed.task]).meta.labels, ['improvement']);
  } finally {
    // Ends both calls, and their children, before the test's folder is removed, even after a failed assertion left a call
    // stopped at a point. On a passing run both have already exited, so this resolves at once.
    await cleanup();
  }
});
