import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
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
  const expected = ready ? ['ready', id, '--channel', 'approved', '--expect-version', 'v', '--as', 'claude:po', '--json']
    : ['run', ...(args[1] === 'hornbook-task' ? ['hornbook-task', '--task', args[3]] : ['--check', id]),
       '--as', 'claude:po', ...(args[1] === '--check' ? ['--json'] : []), '--project', process.cwd()];
  assert.deepEqual(args, expected);
  await new Promise(resolve => setTimeout(resolve, process.env.START_MS || 1000));
  if (id === 'DH-9') { console.error('approval refused'); process.exit(1); }
  console.log(JSON.stringify(ready ? { id } : { run: args[1] === '--check' ? id : args[3] }));
  process.exit(0);
`);
Object.assign(process.env, preloadEnv(script, process.env));

test('hb commands let timers run and keep their results and refusals', async () => {
  const turns = [];
  async function during(name, call) {
    let fired = false;
    const timer = setTimeout(() => { fired = true; }, 0);
    try { return await call(); } finally {
      clearTimeout(timer);
      if (fired) turns.push(name);
    }
  }
  assert.deepEqual(await during('start', () => io.start('hornbook-task', 'DH-1')), { run: 'DH-1' });
  assert.deepEqual(await during('check', () => io.check('run-1')), { run: 'run-1' });
  assert.deepEqual(await during('ready', () => io.ready('DH-1', 'v', 'approved')), { id: 'DH-1' });
  await assert.rejects(during('refusal', () => io.ready('DH-9', 'v', 'approved')), /task ready: approval refused/);
  assert.deepEqual(turns, ['start', 'check', 'ready', 'refusal']);
});

test('a start cut off at its ten-minute limit returns the existing failure', async (t) => {
  const schedule = setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => schedule(fn, ms === 600000 ? 10 : ms, ...args));
  assert.deepEqual(await io.start('hornbook-task', 'DH-1'), { error: 'exited null', claimChanged: false });
});

test('a checked lane lands during the next cycle’s starts, once', async () => {
  process.env.START_MS = '500';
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
      if (id === 'DH-1') setTimeout(() => checked.resolve({ ok: true, lines: [] }), 0);
      return io.start(workflow, id);
    },
    lane(sub, tasks) {
      calls.push(sub);
      if (sub === 'status') return { lane: null };
      if (sub === 'prep') return { ok: true, steps: tasks.map(task => ({ task })), lines: [] };
      if (sub === 'check') { checking.resolve(); return checked.promise; }
      if (sub === 'land') return { ok: true, tasks: ['DH-4'], integration: 'main', lines: [] };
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
  assert.deepEqual(calls, ['status', 'prep', 'check', 'DH-1', 'land', 'DH-2', 'DH-3']);
});
