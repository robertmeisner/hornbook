import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runAsync } from '../src/util.mjs';
import { projectIo, pumpCycle } from '../src/pump.mjs';
import { preloadEnv } from './runtime-fakes.cjs';
import { TEST_TMP } from './temp-root.mjs';

const actor = 'claude:po';
const io = projectIo(TEST_TMP, actor);

// Intercept both hb and the installed task script before either touches a real ledger.
const script = path.join(TEST_TMP, 'stand-in.mjs');
fs.writeFileSync(script, `
  import assert from 'node:assert/strict';
  const [file, ...args] = process.argv.slice(1);
  const ready = file.endsWith('task.mjs');
  const id = ready ? args[1] : args[2];
  const action = ['--check', '--answer', '--handoff'].includes(args[1]);
  const expected = ready ? ['ready', id, '--channel', 'approved', '--expect-version', 'v', '--as', 'claude:po', '--json', '--unless-held']
    : ['run', ...(args[1] === 'hornbook-task' ? ['hornbook-task', '--task', args[3]] : [args[1], id]),
       '--as', 'claude:po', ...(action || args[1] === 'hornbook-task' ? ['--json'] : []), '--project', process.cwd()];
  assert.deepEqual(args, expected);

  if (args[1] === 'hornbook-task' && args[3] === 'DH-99') process.exit(0);
  if (id === 'DH-9') { console.error('approval refused'); process.exit(1); }
  console.log(JSON.stringify(ready ? { id } : { run: action ? id : args[3] }));
  process.exit(0);
`);
Object.assign(process.env, preloadEnv(script, process.env));

test('hb commands let timers run and keep their results and refusals', async () => {
  const turns = [];
  async function during(name, call) {
    let fired = false;
    const timer = setImmediate(() => { fired = true; });
    try { return await call(); } finally {
      clearImmediate(timer);
      if (fired) turns.push(name);
    }
  }
  assert.deepEqual(await during('start', () => io.start('hornbook-task', 'DH-1')), { run: 'DH-1' });
  assert.deepEqual(await during('check', () => io.check('run-1')), { run: 'run-1' });
  assert.deepEqual(await during('answer', () => io.answer('run-2')), { run: 'run-2' });
  assert.deepEqual(await during('handoff', () => io.handoff('run-3')), { run: 'run-3' });
  assert.deepEqual(await during('ready', () => io.ready('DH-1', 'v', 'approved')), { id: 'DH-1' });
  await assert.rejects(during('refusal', () => io.ready('DH-9', 'v', 'approved')), /task ready: approval refused/);
  assert.deepEqual(turns, ['start', 'check', 'answer', 'handoff', 'ready', 'refusal']);
});

test('a start cut off at its ten-minute limit returns the existing failure', async (t) => {
  const schedule = setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => ms === 600000 ? queueMicrotask(fn) : schedule(fn, ms, ...args));
  assert.deepEqual(await io.start('hornbook-task', 'DH-99'), { error: 'exited null', claimChanged: false });
});

test('a checked lane lands during the next cycle’s starts, once', async () => {
  const landed = Promise.withResolvers();
  const calls = [], ready = [], lines = [];
  const checking = Promise.withResolvers(), checked = Promise.withResolvers();
  const memo = { said: new Set(), tried: new Set(), refused: new Map() };
  const cycle = () => pumpCycle({ actor, builds: 3, grooms: 0, land: true, memo, now: 1, say: line => lines.push(line), io: {
    runs: () => [], recorded: () => new Map(), brief: () => ({ claims: [], next: [] }),
    launches: () => ({ tasks: [], unnamed: [] }), refining: () => [],
    roles: () => ({ coordinator: actor, po: actor }), status: () => ({ stage: 'VERIFY' }),
    verifying: () => [{ id: 'DH-4' }],
    propose: () => ({ ids: ready, free: 3 }), claim() {},
    start(workflow, id) {
      calls.push(id);
      if (id === 'DH-1') checked.resolve({ ok: true, lines: [] });
      return Promise.all([io.start(workflow, id), landed.promise]).then(([answer]) => {
        calls.push('named ' + id);
        return answer;
      });
    },
    lane(sub, tasks) {
      calls.push(sub);
      if (sub === 'status') return { lane: null };
      if (sub === 'prep') return { ok: true, steps: tasks.map(task => ({ task })), lines: [] };
      if (sub === 'check') { checking.resolve(); return checked.promise; }
      if (sub === 'land') { landed.resolve(); return { ok: true, tasks: ['DH-4'], integration: 'main', lines: [] }; }
      throw new Error(sub);
    },
  } });
  const first = await cycle();
  await checking.promise;
  ready.push('DH-1', 'DH-2', 'DH-3');
  const second = await cycle();
  assert.equal(second.builds, 3, lines.join('\n'));
  await first.landing;
  await second.landing;
  assert.deepEqual(calls.slice(0, 7), ['status', 'prep', 'check', 'DH-1', 'DH-2', 'DH-3', 'land']);
  assert.deepEqual(calls.slice(7).sort(), ready.map(id => 'named ' + id));
});

for (const adjudicated of [false, true]) {
  test(`READY refusal after ${adjudicated ? 'confirmation' : 'a clean groom'} is reported before announcing approval`, async () => {
    const lines = [], task = 'DH-1';
    const runs = adjudicated ? ['groom', 'adjudicate'].map((id, started) => ({
      id, workflow: 'hornbook-' + id, task, started, ended: started, status: 'completed',
    })) : [];
    const proposal = { subject: 'task', taskVersion: 'v', findings: [{ disposition: 'rejected' }] };
    await pumpCycle({ actor, builds: 0, grooms: 0, land: !adjudicated, say: line => lines.push(line), io: {
      runs: () => runs, recorded: () => new Map(runs.map(r => [r.id, 'passed'])),
      brief: () => ({ settings: { pumpConfirm: { value: true } }, claims: [], next: [],
        decisions: adjudicated ? [] : [{ task, kind: 'po-approval' }] }),
      refining: () => adjudicated ? [{ id: task }] : [], verifying: () => [], lane: () => ({ lane: null }),
      roles: () => ({ coordinator: actor, po: actor, version: 'v' }),
      status: () => ({ stage: 'REFINING', gates: [{ into: 'READY', reasons: ['no PO approval for the current version'] }] }),
      check: () => ({ verdict: 'passed', proposal: { text: JSON.stringify(proposal), digest: 'd' } }),
      confirm() {},
      async ready() { await Promise.resolve(); throw new Error('version changed'); },
    } });
    assert.match(lines.join('\n'), /READY was refused: version changed/);
    assert.doesNotMatch(lines.join('\n'), /recorded READY/);
  });
}

for (const launch of ['build', 'handoff']) for (const manual of [false, true]) {
  test(`repair waits for ${launch} and respects hand launch = ${manual}`, async () => {
    const memo = { said: new Set(), tried: new Set(), refused: new Map() };
    const calls = [], lines = [], tasks = [];
    const release = Promise.withResolvers(), entered = Promise.withResolvers();
    async function pending() {
      calls.push(launch);
      entered.resolve();
      await release.promise;
      calls.push('done');
      return launch === 'build' ? { run: 'build' } : { state: 'started', successor: 'next' };
    }
    const cycle = repair => pumpCycle({ actor, builds: 1, grooms: 0, memo, now: 100, say: line => lines.push(line), io: {
      runs: () => [], recorded: () => new Map(), brief: () => ({ claims: [], next: [] }),
      roles: () => ({ coordinator: actor, po: actor }), refining: () => [],
      launches: () => ({ tasks }), verifying: () => [{ id: 'DH-2' }],
      conflicts: () => repair ? [{ task: 'DH-2', at: new Date(50).toISOString() }] : [],
      propose: () => ({ ids: !repair && launch === 'build' ? ['DH-1'] : [], free: 1 }), claim() {},
      handoffs: () => !repair && launch === 'handoff' ? [{ workflow: 'hornbook-task', task: 'DH-1', run: 'old' }] : [],
      handoff: pending,
      start(workflow, id) {
        if (id === 'DH-1') return pending();
        calls.push([workflow, id]);
        return { run: 'repair' };
      },
    } });
    const first = cycle(false);
    await entered.promise;
    const second = cycle(true);
    await new Promise(resolve => setImmediate(resolve));
    if (manual) tasks.push('DH-2');
    release.resolve();
    await Promise.all([first, second]);
    const repair = ['hornbook-conflict', 'DH-2'];
    assert.deepEqual(calls, manual ? [launch, 'done'] : [launch, 'done', repair], lines.join('\n'));
    if (manual) {
      assert.match(lines.join('\n'), /DH-2 is being launched/);
      tasks.pop();
      await cycle(true);
      assert.deepEqual(calls, [launch, 'done', repair]);
    }
  });
}

test('signal ends the group holding stdout before the hard deadline', { skip: process.platform !== 'linux' }, async t => {
  const emit = ChildProcess.prototype.emit;
  const kill = t.mock.method(process, 'kill');
  let deadline, expired = false;
  const schedule = setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    if (ms === 600000) deadline = fn;
    return schedule(fn, ms, ...args);
  });
  // Advance the deadline after exit listeners have run if the group still needs cleanup.
  t.mock.method(ChildProcess.prototype, 'emit', function (event, ...args) {
    const result = emit.call(this, event, ...args);
    if (event === 'exit' && !kill.mock.calls.some(c => c.arguments[0] === -this.pid && c.arguments[1] === 'SIGKILL')) {
      expired = true;
      deadline?.();
    }
    return result;
  });
  const result = await runAsync('/bin/sh', ['-c',
    `"$1" -e 'setTimeout(() => console.log("survived"), 5000)' & echo started; kill -TERM $$`, 'leader', process.execPath,
  ], { timeout: 600000, env: {} });
  assert.equal(result.stdout, 'started\n');
  assert.equal(result.status, null);
  assert.equal(expired, false);
});

test('a groom queued behind a conflict repair respects a new hold until cleared', async () => {
  const memo = { said: new Set(), tried: new Set() };
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const starts = [], lines = [];
  let groomHold;
  const cycle = repair => pumpCycle({ actor, builds: 0, grooms: 1, memo, now: 100, say: line => lines.push(line), io: {
    runs: () => [], recorded: () => new Map(), brief: () => ({ claims: [], next: [] }),
    roles: () => ({ coordinator: actor, po: actor }), launches: () => ({ tasks: [] }),
    verifying: () => [{ id: 'DH-2' }], refining: () => repair ? [] : [{ id: 'DH-1' }],
    conflicts: () => repair ? [{ task: 'DH-2', at: new Date(50).toISOString() }] : [],
    status: id => id === 'DH-1' ? { stage: 'REFINING', groomHold } : { stage: 'VERIFY' },
    async start(workflow, id) {
      starts.push([workflow, id]);
      if (workflow === 'hornbook-conflict') { entered.resolve(); await release.promise; }
      return { run: workflow };
    },
  } });
  const first = cycle(true);
  await entered.promise;
  const queued = cycle(false);
  await new Promise(resolve => setImmediate(resolve));
  groomHold = { reason: 'needs input' };
  release.resolve();
  const [, result] = await Promise.all([first, queued]);
  assert.equal(result.grooms, 0);
  assert.match(lines.join('\n'), /DH-1 is held from grooming \(needs input\)/);
  assert.deepEqual(starts, [['hornbook-conflict', 'DH-2']]);
  groomHold = null;
  assert.equal((await cycle(false)).grooms, 1);
  assert.deepEqual(starts.at(-1), ['hornbook-groom', 'DH-1']);
});
