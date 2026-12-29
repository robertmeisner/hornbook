// DH-2197: a start refused because the workflow plugins are not ready (Claude Code's workspace trust never accepted in
// the main checkout) stops the pump: one NEEDS COORDINATOR line with the person's step, no claim or other start while it
// holds, one probe of the refused start per cycle, and a resume line once the probe passes. Fake reads only; the
// refusal text is the one the launch preflight builds, read back through pumpStartResult as the pump reads hb run.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as pump from '../src/pump.mjs';
import { workflowPluginsProblem } from '../src/workflow-plugins.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const ACTOR = 'claude:coordinator';
const NEEDS = 'NEEDS COORDINATOR: ';

// The preflight's own refusal for a project whose `claude plugin list` is unreadable (the untrusted-folder symptom).
const checkout = fs.mkdtempSync(path.join(TEST_TMP, 'plugins refusal-'));
const plugin = { id: 'read-guard', name: 'hb-read-guard', dir: 'hb-read-guard' };
const { message } = workflowPluginsProblem(checkout, { archon: {}, plugins: [plugin] }, [plugin], {
  noWorktree: true, env: {}, list: () => ({ ok: false, status: 1, stdout: '', stderr: 'workspace not trusted' }),
});
const { pumpCycle, pumpStartResult } = pump;
const refusedStart = () => pumpStartResult({ ok: false, status: 1, stdout: '', stderr: `hb: ${message}\nRun hb brief to see the current claims, runs and next steps.\n` });
const otherRefusal = () => pumpStartResult({ ok: false, status: 1, stdout: '', stderr: 'hb: DH-5 has no product owner yet. Nothing launched.\n' });
// What hb run <workflow> --preflight prints while the same check still fails, and once it passes, as the pump reads it.
const REPORT_REFUSED = { ok: false, status: 1, stderr: '', stdout: `preflight hornbook-groom for DH-5\nunmet: ${message}\nRun hb brief to see the current claims, runs and next steps.\n` };
const REPORT_PASSED = { ok: true, status: 0, stderr: '', stdout: 'preflight hornbook-groom for DH-5\nlaunch checks: Archon run-state checks unknown without an Archon process\n' };
const probeRefused = () => ({ error: message, launchBlocked: 'workflow-plugins' });
const probePassed = () => ({});

function fake({ ready = [], refining = [], answer = () => refusedStart() } = {}) {
  const calls = [], lines = [], rows = [], claimed = new Set();
  const state = { probe: probeRefused, answer };
  const io = {
    journal: () => {},
    runs: () => [],
    recorded: () => new Map(),
    start(workflow, task, receipt) {
      calls.push(`start ${workflow} ${task}${receipt ? ` ${receipt}` : ''}`);
      return state.answer(workflow, task);
    },
    probe(workflow, task, receipt) {
      calls.push(`probe ${workflow} ${task}${receipt ? ` ${receipt}` : ''}`);
      return state.probe();
    },
    propose: (n) => ({ ids: ready.filter((id) => !claimed.has(id)).slice(0, n), free: n }),
    claim(id) { calls.push(`claim ${id}`); claimed.add(id); return `receipt-${id}`; },
    release(id) { calls.push(`release ${id}`); },
    refresh(id) { calls.push(`refresh ${id}`); return { outcome: 'no-op' }; },
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => refining.map((id) => ({ id, condition: null })),
    status: (id) => claimed.has(id)
      ? { stage: 'IMPLEMENTING', condition: null, claim: { receipt: `receipt-${id}`, actor: { id: ACTOR }, at: new Date(NOW).toISOString() } }
      : { stage: refining.includes(id) ? 'REFINING' : 'READY', condition: null, fastLane: null },
    brief: () => ({
      claims: [...claimed].map((task) => ({ task, actor: { id: ACTOR }, since: new Date(NOW).toISOString() })),
      decisions: [],
      next: [...claimed].map((id) => ({ id, stage: 'IMPLEMENTING', action: `run: hb run hornbook-task --task ${id}` })),
    }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
    recordOutcome: (row) => rows.push(row),
  };
  const memo = { said: new Set(), tried: new Set(), refused: new Map() };
  const cycle = async ({ builds = 0, grooms = 1, total } = {}) => {
    const from = lines.length, at = calls.length;
    await pumpCycle({ actor: ACTOR, builds, grooms, total, io, memo, now: NOW, say: (line) => lines.push(line) });
    return { lines: lines.slice(from), calls: calls.slice(at) };
  };
  return { calls, lines, rows, cycle, state, ready, refining };
}

const blockLines = (lines) => lines.filter((l) => l.startsWith(NEEDS) && l.includes('Workflow plugins are not ready:'));

test('the preflight refusal is marked, its text kept, and the preflight report read the same way', () => {
  assert.match(message, /^Workflow plugins are not ready: claude plugin list --json is unreadable/);
  assert.deepEqual(refusedStart(), { error: message, launchBlocked: 'workflow-plugins' });
  assert.equal(typeof pump.pumpProbeResult, 'function');
  assert.deepEqual(pump.pumpProbeResult(REPORT_REFUSED), probeRefused());
  assert.deepEqual(pump.pumpProbeResult(REPORT_PASSED), probePassed());
  assert.equal(otherRefusal().launchBlocked, undefined);
});

test('a workflow-plugins refusal stops launches', async () => {
  const p = fake({ refining: ['DH-5', 'DH-6'] });
  const first = await p.cycle();
  assert.deepEqual(first.calls, ['start hornbook-groom DH-5'], first.lines.join('\n'));
  const said = blockLines(first.lines);
  assert.equal(said.length, 1, first.lines.join('\n'));
  assert.ok(said[0].includes(message.slice(0, 200)), said[0]);
  const quoted = "'" + checkout.split("'").join("'\\''") + "'";
  assert.ok(said[0].includes(`; run hb trust ${quoted} and do its Claude Code step there`), said[0]);
  assert.ok(!first.lines.some((l) => l.includes('did not start')), first.lines.join('\n'));
  assert.deepEqual(p.rows.map(({ launchBlocked, text, workflow, task, actor, at }) => ({ launchBlocked, text, workflow, task, actor, at })),
    [{ launchBlocked: 'workflow-plugins', text: message, workflow: 'hornbook-groom', task: 'DH-5', actor: ACTOR, at: new Date(NOW).toISOString() }]);
  // A READY task appears; the probe is refused again, so nothing is claimed or started and nothing more is said.
  p.ready.push('DH-1');
  const second = await p.cycle({ builds: 1 });
  assert.deepEqual(second.calls, ['probe hornbook-groom DH-5'], second.lines.join('\n'));
  assert.deepEqual(blockLines(second.lines), []);
  assert.equal(p.rows.length, 1);
});

test('a refused launch holds no place', async () => {
  const p = fake({ refining: ['DH-5', 'DH-6'] });
  await p.cycle({ total: 1 });
  await p.cycle({ total: 1 });
  const named = p.lines.filter((l) => (l.includes('no refine place is free') || l.includes('no place is free under --total')) && l.includes('DH-5'));
  assert.deepEqual(named, [], p.lines.join('\n'));
});

test('a refused build resumes', async () => {
  const p = fake({ ready: ['DH-1'], refining: ['DH-5'] });
  const first = await p.cycle({ builds: 1 });
  assert.ok(first.calls.includes('claim DH-1') && first.calls.includes('start hornbook-task DH-1'), first.calls.join('\n'));
  assert.ok(!first.lines.some((l) => l.includes('claims no further task')), first.lines.join('\n'));
  assert.ok(!p.calls.some((c) => c.startsWith('refresh ') || c.startsWith('release ')), p.calls.join('\n'));
  assert.equal(blockLines(first.lines).length, 1, first.lines.join('\n'));
  assert.ok(!p.rows.some((r) => 'launchRefused' in r || 'deferred' in r), JSON.stringify(p.rows));
  // Still refused: the probe of that build, under its claim receipt, and nothing else.
  const second = await p.cycle({ builds: 1 });
  assert.deepEqual(second.calls, ['probe hornbook-task DH-1 receipt-DH-1'], second.lines.join('\n'));
  // Trust accepted: the probe passes, the pump says so once and starts the build under the same receipt, and other work.
  p.state.probe = probePassed;
  p.state.answer = (workflow, task) => ({ run: `run-${task}` });
  const third = await p.cycle({ builds: 1 });
  assert.equal(third.calls[0], 'probe hornbook-task DH-1 receipt-DH-1');
  assert.ok(third.calls.includes('start hornbook-task DH-1 receipt-DH-1'), third.calls.join('\n'));
  assert.ok(third.calls.includes('start hornbook-groom DH-5'), third.calls.join('\n'));
  const resumed = third.lines.filter((l) => l.startsWith('launches resume'));
  assert.equal(resumed.length, 1, third.lines.join('\n'));
  // DH-2216: the passing probe leaves a row that ends the stop for hb brief, even when nothing launches after it.
  assert.deepEqual(p.rows.filter((r) => 'launchResumed' in r),
    [{ launchResumed: 'workflow-plugins', workflow: 'hornbook-task', task: 'DH-1', actor: ACTOR, at: new Date(NOW).toISOString() }]);
  assert.ok(!p.lines.some((l) => l.includes('claims no further task')), p.lines.join('\n'));
  // A later block is said again.
  p.state.answer = () => refusedStart();
  p.state.probe = probeRefused;
  p.refining.push('DH-6');
  const fourth = await p.cycle({ builds: 1 });
  assert.equal(blockLines(fourth.lines).length, 1, fourth.lines.join('\n'));
});

// DH-2216: a list that only timed out is a busy machine, not a setup fault: the pump says it checks again, not hb trust.
test('a refusal whose plugin list only timed out says the pump checks again', async () => {
  const timedOut = workflowPluginsProblem(checkout, { archon: {}, plugins: [plugin] }, [plugin], {
    noWorktree: true, env: {}, list: () => ({ ok: false, status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawnSync claude ETIMEDOUT'), { code: 'ETIMEDOUT' }) }),
  }).message;
  const p = fake({ refining: ['DH-5'], answer: () => pumpStartResult({ ok: false, status: 1, stdout: '', stderr: `hb: ${timedOut}\n` }) });
  const first = await p.cycle();
  const said = blockLines(first.lines);
  assert.equal(said.length, 1, first.lines.join('\n'));
  assert.ok(said[0].includes('timed out after 30 s') && said[0].includes('again each cycle'), said[0]);
  assert.ok(!said[0].includes('hb trust') && !said[0].includes('commit and push'), said[0]);
});

// DH-3065: a signed-out program refuses every launch alike, so it uses the same stop, under a reason of its own.
test('a sign-in refusal stops launches, names the sign-in command once and ends when its probe passes', async () => {
  const signIn = 'Sign in first: Claude Code is signed out; run claude auth login, then run this again. Nothing launched.';
  const start = () => pumpStartResult({ ok: false, status: 1, stdout: '', stderr: `hb: ${signIn}\n` });
  assert.deepEqual(start(), { error: signIn, launchBlocked: 'sign-in' });
  const probe = pump.pumpProbeResult({ ...REPORT_REFUSED, stdout: `preflight hornbook-task for DH-1\nunmet: ${signIn}\n` });
  assert.deepEqual(probe, { error: signIn, launchBlocked: 'sign-in' });
  const p = fake({ ready: ['DH-1', 'DH-2'], refining: ['DH-5'], answer: start });
  p.state.probe = () => probe;
  // One start: the pump sends the starts of one cycle together, so a second one may be under way before the first answers.
  const first = await p.cycle({ builds: 1, grooms: 0 });
  assert.equal(first.calls.filter((c) => c.startsWith('start ')).length, 1, first.calls.join('\n'));
  assert.equal(first.calls.filter((c) => c.startsWith('claim ')).length, 1, first.calls.join('\n'));
  const second = await p.cycle({ builds: 2 });
  assert.deepEqual(second.calls.filter((c) => !c.startsWith('probe ')), [], second.lines.join('\n'));
  const named = p.lines.filter((l) => l.includes('claude auth login'));
  assert.equal(named.length, 1, p.lines.join('\n'));
  assert.ok(named[0].startsWith(NEEDS), named[0]);
  assert.ok(!p.lines.some((l) => /hb trust|workspace trust|plugin/.test(l)), p.lines.join('\n'));
  assert.deepEqual(p.rows.map((r) => r.launchBlocked), ['sign-in']);
  p.state.probe = probePassed;
  p.state.answer = (workflow, task) => ({ run: `run-${task}` });
  const third = await p.cycle({ builds: 2 });
  assert.ok(third.calls.includes('start hornbook-task DH-1 receipt-DH-1'), third.calls.join('\n'));
  assert.ok(third.lines.some((l) => l.startsWith('launches resume') && l.includes('sign-in')), third.lines.join('\n'));
  assert.deepEqual(p.rows.filter((r) => 'launchResumed' in r).map((r) => r.launchResumed), ['sign-in']);
});

test('a probe that meets the other refusal ends the first stop, names the second one and still starts nothing', async () => {
  const signIn = 'Sign in first: Claude Code is signed out; run claude auth login, then run this again. Nothing launched.';
  const blocks = { 'sign-in': { error: signIn, launchBlocked: 'sign-in' }, 'workflow-plugins': probeRefused() };
  for (const [was, now, named] of [['sign-in', 'workflow-plugins', /hb trust/], ['workflow-plugins', 'sign-in', /claude auth login/]]) {
    const p = fake({ ready: ['DH-1'], refining: ['DH-5'], answer: () => blocks[was] });
    await p.cycle({ builds: 1, grooms: 0 });
    p.state.probe = () => blocks[now];
    const next = await p.cycle({ builds: 1 });
    assert.deepEqual(next.calls, ['probe hornbook-task DH-1 receipt-DH-1'], next.lines.join('\n'));
    assert.equal(next.lines.filter((l) => l.startsWith(NEEDS) && named.test(l)).length, 1, next.lines.join('\n'));
    assert.ok(!next.lines.some((l) => l.startsWith('launches resume')), next.lines.join('\n'));
    // hb brief reads the last of these rows, so it names the refusal that stands now.
    assert.deepEqual(p.rows.map((r) => r.launchBlocked ?? `ended ${r.launchResumed}`), [was, `ended ${was}`, now]);
    assert.deepEqual((await p.cycle({ builds: 1 })).lines.filter((l) => l.startsWith(NEEDS)), []);
  }
});

test('other refusals keep their line', async () => {
  const p = fake({ refining: ['DH-5'], answer: (workflow, task) => (task === 'DH-5' ? otherRefusal() : { run: `run-${task}` }) });
  const first = await p.cycle();
  assert.ok(first.lines.includes(`${NEEDS}the groom of DH-5 did not start: DH-5 has no product owner yet. Nothing launched.`), first.lines.join('\n'));
  p.refining.push('DH-6');
  const second = await p.cycle();
  assert.deepEqual(second.calls, ['start hornbook-groom DH-6'], second.lines.join('\n'));
  assert.deepEqual(p.rows, []);
});
