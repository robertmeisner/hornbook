// DH-2284: a failed build of the pump's own claim whose coordinator items all have recorded answers is continued by the
// pump as the same run, once, by the rule hb task next-step and hb deliver use (stoppedContinuation); every other stop
// keeps today's request line. The cycles use a fake io, as test/pump.test.mjs does.
import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import test from 'node:test';
// A namespace import, so the cases before the helper existed fail on their assertions rather than on the import.
import * as pump from '../src/pump.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const MIN = 60000;
const at = (minutesAgo) => new Date(NOW - minutesAgo * MIN).toISOString();
const ACTOR = 'claude:coordinator';
const RUN = 'run-stopped-1';
// The brief's next step for such a task, as hb task next-step words it.
const ACTION = `run ${RUN}: all exact coordinator items are answered; continuation rechecks the recovery gates`;
const RESUMED = `resumed run ${RUN} of DH-2: every coordinator item had a recorded answer, and the same run continues`;

// One project with DH-2 claimed by `holder`, its last build RUN failed and recorded blocked. `facts` adds the optional
// continuation(id) and resume(id); `more` adds or replaces io fields.
function fake({ facts = true, continuation = { action: 'resume', run: RUN, reason: 'all exact coordinator items are answered' }, resume, holder = ACTOR, stage = 'IMPLEMENTING', more = {} } = {}) {
  const calls = [], lines = [];
  const runs = [{ id: RUN, workflow: 'hornbook-task', task: 'DH-2', status: 'failed', stale: false, live: false, started: NOW - 90 * MIN, ended: NOW - 30 * MIN }];
  const io = {
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => new Map([[RUN, 'blocked']]),
    check(id) { calls.push(`check ${id}`); return { verdict: 'blocked' }; },
    start(workflow, task) { calls.push(`start ${workflow} ${task}`); return { noWork: 'nothing to start' }; },
    propose: () => ({ ids: [], free: 0 }),
    claim(id) { calls.push(`claim ${id}`); },
    refresh: () => ({ outcome: 'no-op' }),
    roles: () => ({ coordinator: ACTOR, po: ACTOR }),
    refining: () => [],
    status: () => ({ stage, condition: null, claim: { receipt: 'rc-1', actor: { id: holder }, at: at(120) } }),
    brief: () => ({ claims: [{ task: 'DH-2', actor: { id: holder }, since: at(120), lastActivity: at(30) }], decisions: [], next: [{ id: 'DH-2', stage, action: ACTION }] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
    ...(facts && {
      continuation(id) {
        calls.push(`continuation ${id}`);
        if (continuation instanceof Error) throw continuation;
        return continuation;
      },
      resume(id) {
        calls.push(`resume ${id}`);
        if (resume) return resume(id);
        // The resumed run is running again under its own id.
        Object.assign(runs[0], { status: 'running', live: true });
        return { run: id, workflow: 'hornbook-task', status: 'running', mode: 'resume' };
      },
    }),
    ...more,
  };
  const memo = { said: new Set(), tried: new Set(), refused: new Map() };
  const cycle = (builds = 1, opts = {}) => pump.pumpCycle({ actor: ACTOR, builds, grooms: 0, io, memo, now: NOW, say: (line) => lines.push(line), ...opts });
  return { runs, calls, lines, cycle, resumes: () => calls.filter((c) => c.startsWith('resume ')), needs: () => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: ')) };
}

test('resumes an answered failed build once', async () => {
  const p = fake();
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.resumes(), [`resume ${RUN}`]);
  assert.deepEqual(p.lines.filter((l) => l === RESUMED), [RESUMED]);
  assert.ok(p.calls.includes('continuation DH-2'), p.calls.join('\n'));
  assert.deepEqual(p.needs(), []);
  // The resumed run fails again: the same pump resumes nothing more and names the stop with today's line.
  Object.assign(p.runs[0], { status: 'failed', live: false });
  await p.cycle();
  assert.deepEqual(p.resumes(), [`resume ${RUN}`]);
  assert.deepEqual(p.needs(), [`NEEDS COORDINATOR: DH-2 is IMPLEMENTING and its last build ${RUN.slice(0, 8)} ended blocked: ${ACTION}`]);
});

test('leaves other stops to the coordinator', async () => {
  const HOLD = { route: 'claude/opus', until: '2026-12-17T18:00:00Z' };
  const STOP = { account: 'claude', usedPercent: 99, remainingPercent: 1, window: 'seven_day', reset: '2026-12-20T00:00:00Z', observedAt: at(5) };
  const cases = {
    'a blocked continuation': { continuation: { action: 'blocked', run: RUN, reason: 'the source claim or claimant changed', nextAction: 'hb task status DH-2' } },
    'a fresh continuation': { continuation: { action: 'fresh', run: RUN, reason: 'the task version changed', nextAction: `hb run hornbook-task --task DH-2 --as ${ACTOR}` } },
    'no continuation': { continuation: null },
    'an unreadable continuation': { continuation: new Error('the ledger could not be read') },
    'a continuation of another run': { continuation: { action: 'resume', run: 'run-older', reason: 'all exact coordinator items are answered' } },
    'a claim of another actor at IMPLEMENTING': { holder: 'codex:other' },
    'a claim of another actor at REVIEW': { holder: 'codex:other', stage: 'REVIEW' },
    'no free build place': { builds: 0 },
    'a held route': { more: { holds: (wf) => (wf === 'hornbook-task' ? [HOLD] : []) } },
    'a held quota': { more: { quota: () => ({ readings: [STOP], workflows: { 'hornbook-task': ['claude'] } }) } },
    'a launch of the task in progress': { more: { launches: () => ({ tasks: ['DH-2'], unnamed: [] }) } },
  };
  for (const [name, { builds = 1, ...given }] of Object.entries(cases)) {
    const withFacts = fake(given), today = fake({ ...given, facts: false });
    for (const p of [withFacts, today]) { await p.cycle(builds); await p.cycle(builds); }
    assert.deepEqual(withFacts.resumes(), [], name);
    assert.deepEqual(withFacts.needs(), today.needs(), name);
    if (!given.holder) assert.equal(today.needs().length, 1, name);
  }
});

test('a wait for a build place takes no try', async () => {
  const p = fake();
  await p.cycle(0);
  assert.deepEqual(p.resumes(), []);
  await p.cycle(1);
  assert.deepEqual(p.resumes(), [`resume ${RUN}`]);
});

// DH-2290: each guard alone keeps the pump from the continuation read, which starts processes in the real io.
test('a build that could not start costs no continuation read', async () => {
  const HOLD = { route: 'claude/opus', until: '2026-12-17T18:00:00Z' };
  const STOP = { account: 'claude', usedPercent: 99, remainingPercent: 1, window: 'seven_day', reset: '2026-12-20T00:00:00Z', observedAt: at(5) };
  const cases = {
    'no free build place': { builds: 0 },
    'no place under --total': { opts: { total: 0 } },
    'a held route': { more: { holds: (wf) => (wf === 'hornbook-task' ? [HOLD] : []) } },
    'a held quota': { more: { quota: () => ({ readings: [STOP], workflows: { 'hornbook-task': ['claude'] } }) } },
    'a launch of the task in progress': { more: { launches: () => ({ tasks: ['DH-2'], unnamed: [] }) } },
  };
  for (const [name, { builds = 1, opts, ...given }] of Object.entries(cases)) {
    const p = fake(given);
    await p.cycle(builds, opts);
    assert.ok(!p.calls.includes('continuation DH-2'), `${name}, cycle 1: ${p.calls.join(', ')}`);
    await p.cycle(builds, opts);
    assert.ok(!p.calls.includes('continuation DH-2'), `${name}, cycle 2: ${p.calls.join(', ')}`);
    assert.deepEqual(p.resumes(), [], name);
  }
});

// DH-2290: a source run in quota custody is left to the handoff, as hb deliver leaves it, and takes no try.
test('leaves a build held for a usage-limit handoff to the handoff', async () => {
  const HELD = `run ${RUN} is held for a usage-limit handoff`;
  const cases = {
    'custody of the source run': () => HELD,
    'an unreadable custody': () => { throw new Error('the journal could not be read'); },
  };
  for (const [name, read] of Object.entries(cases)) {
    let custody = read;
    const asked = [];
    const p = fake({ more: { custody(id) { asked.push(id); return id === RUN ? custody(id) : null; } } }), today = fake({ facts: false });
    for (const q of [p, today]) { await q.cycle(); await q.cycle(); }
    assert.deepEqual(p.resumes(), [], name);
    assert.deepEqual(p.needs(), today.needs(), name);
    assert.equal(today.needs().length, 1, name);
    assert.ok(asked.length && asked.every((id) => id === RUN), `${name}: ${asked.join(', ')}`);
    // The handoff gives the run back: the try was not taken, so the next cycle continues it once.
    custody = () => null;
    await p.cycle();
    await p.cycle();
    assert.deepEqual(p.resumes(), [`resume ${RUN}`], name);
  }
});

test('names a refused resume once', async () => {
  const p = fake({ resume: () => { throw new Error('the source started on release 0.12.600, but the active release is 0.12.608'); } });
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.resumes(), [`resume ${RUN}`]);
  assert.deepEqual(p.needs(), [`NEEDS COORDINATOR: run ${RUN} of DH-2 has every coordinator item answered, but its resume was refused: the source started on release 0.12.600, but the active release is 0.12.608; run it by hand with hb run --resume ${RUN} --as ${ACTOR}`]);
  assert.ok(!p.lines.includes(RESUMED));
});

// DH-3086: a resume refused for a missing sign-in waits like a new start, keeps its one try and goes on after the sign-in.
test('a build whose resume needs a sign-in waits for it and is then continued once', async () => {
  const signIn = 'Sign in first: Claude Code is signed out; run claude auth login, then run this again. Nothing launched.';
  // On a pump with a profile of its own the new starts sign in another way, so only this build waits.
  for (const profile of [undefined, 'work']) {
    let signedIn = false;
    const started = [];
    const p = fake({
      resume(id) {
        if (!signedIn) return pump.pumpStartResult({ ok: false, status: 1, stdout: '', stderr: `hb: ${signIn}\n` });
        started.push(id);
        Object.assign(p.runs[0], { status: 'running', live: true });
        return { run: id };
      },
      more: { probe: () => (signedIn ? {} : { error: signIn, launchBlocked: 'sign-in' }) },
    });
    const cycle = () => p.cycle(1, { profile });
    await cycle();
    await cycle();
    assert.deepEqual(started, []);
    assert.ok(!p.lines.includes(RESUMED), p.lines.join('\n'));
    signedIn = true;
    await cycle();
    assert.deepEqual(started, [RUN]);
    assert.deepEqual(p.lines.filter((l) => l === RESUMED), [RESUMED]);
    assert.equal(p.needs().length, 1, p.lines.join('\n'));
    assert.ok(p.needs()[0].includes('claude auth login') && p.needs()[0].includes('by itself after the sign-in'), p.needs()[0]);
    assert.equal(p.lines.some((l) => l.startsWith('launches resume')), profile === undefined, p.lines.join('\n'));
  }
});

test('the real io resumes with hb run --resume under the pump actor', async (t) => {
  assert.equal(typeof pump.resumeArgs, 'function', 'src/pump.mjs exports resumeArgs, the argument list its real io runs');
  assert.deepEqual(pump.resumeArgs(RUN, ACTOR), ['run', '--resume', RUN, '--as', ACTOR]);
  // DH-3086: what it makes of the command's reply: a missing sign-in is an answer, every other refusal is thrown.
  const reply = (status, stdout, stderr) => {
    t.mock.method(ChildProcess.prototype, 'spawn', function ({ args }) {
      assert.deepEqual(args.slice(2, 7), pump.resumeArgs(RUN, ACTOR));
      this.stdout = new PassThrough();
      this.stderr = new PassThrough();
      queueMicrotask(() => {
        this.stdout.end(stdout);
        this.stderr.end(stderr);
        this.emit('exit', status, null);
        this.emit('close', status, null);
      });
      return 0;
    }, { times: 1 });
    return pump.projectIo(TEST_TMP, ACTOR).resume(RUN);
  };
  assert.deepEqual(await reply(0, JSON.stringify({ run: RUN, mode: 'resume' }), ''), { run: RUN, mode: 'resume' });
  assert.deepEqual(await reply(1, '', 'hb: Sign in first: Claude Code is signed out.\n'), { error: 'Sign in first: Claude Code is signed out.', launchBlocked: 'sign-in' });
  await assert.rejects(reply(1, '', 'hb: the claim moved\n'), /^Error: the claim moved$/);
});
