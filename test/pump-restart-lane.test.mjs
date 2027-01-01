// hb pump --land after a restart (DH-1973): a lane the pump prepared itself (hb lane prep --by-pump marks it) whose
// check died with its process before anything was pushed is dropped once and prepared again; every other open lane is
// left alone. The lane commands are fakes, so only the pump's decisions are under test.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as pump from '../src/pump.mjs';

const { pumpCycle } = pump;
import './temp-root.mjs';

const PO = 'claude:po';
const NOW = Date.parse('2026-12-12T14:00:00Z');

// `lane` is what hb lane status answers while the old lane is open; `drop` is the Error hb lane drop throws.
function project({ lane, drop = null, verify = ['DH-2'] }) {
  const calls = [], lines = [];
  let current = lane;
  const io = {
    runs: () => [],
    recorded: () => new Map(),
    brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [] }),
    refining: () => [],
    propose: () => ({ ids: [], free: 0 }),
    launches: () => ({ tasks: [], unnamed: [] }),
    claim() { throw new Error('nothing is claimed here'); },
    start() { throw new Error('nothing starts here'); },
    roles: () => ({ coordinator: PO, po: PO, version: 'a'.repeat(64), material: 0 }),
    status: (id) => ({ stage: 'VERIFY', condition: null, reviewedHead: `${id}-head`, gates: [], open: { task: [], code: [], owed: [] }, fastLane: null }),
    splitDrafts: () => null,
    verifying: () => verify.map((id) => ({ id, condition: null })),
    lane(sub, tasks = []) {
      calls.push(['lane', sub, ...tasks].join(' '));
      if (sub === 'status') return current ?? { lane: null };
      if (sub === 'drop') { if (drop) throw drop; current = null; return { ok: true, lines: ['lane removed'] }; }
      if (sub === 'prep') { current = { lane: 'lane-new', preparedBy: 'pump', steps: tasks.map((task) => ({ task, reviewedHead: `${task}-head` })), pushed: null, checks: 'not run on this head' }; return { ok: true, steps: current.steps, missing: [], lines: [] }; }
      if (sub === 'check') return { ok: true, lines: [] };
      if (sub === 'land') { const ids = current.steps.map((s) => s.task); current = null; verify = verify.filter((id) => !ids.includes(id)); return { ok: true, tasks: ids, integration: 'main', integrated: 'f'.repeat(40), lines: [] }; }
      throw new Error(`unknown lane command ${sub}`);
    },
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = async () => { const r = await pumpCycle({ actor: PO, builds: 0, grooms: 0, land: true, io, memo, now: NOW, say: (l) => lines.push(l) }); await r.landing; };
  return { cycle, lines, lanes: () => calls.filter((c) => c.startsWith('lane ') && c !== 'lane status'), needs: () => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: ')) };
}

// The lane DH-1966's landing left on 2026-12-12: its check's process gone, nothing pushed.
const cutOff = (extra = {}) => ({ lane: 'lane-old', preparedBy: 'pump', steps: [{ task: 'DH-1' }], pushed: null, checks: 'interrupted', ...extra });

test('a marked interrupted lane is dropped and prepared again', async () => {
  const p = project({ lane: cutOff() });
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.lanes(), ['lane drop', 'lane prep DH-2', 'lane check', 'lane land']);
  assert.deepEqual(p.needs(), []);
  // A refused drop keeps today's drop-refused line, is tried once and prepares nothing.
  const refused = project({ lane: cutOff(), drop: new Error('the lane is locked'), verify: ['DH-1', 'DH-2'] });
  await refused.cycle();
  await refused.cycle();
  assert.deepEqual(refused.lanes(), ['lane drop']);
  assert.equal(refused.needs().length, 1, refused.lines.join('\n'));
  assert.match(refused.needs()[0], /lane-old.*hb lane drop was refused: .*the lane is locked.*this pump leaves the lane to you/);
});

test('an unmarked interrupted lane is left alone', async () => {
  for (const lane of [cutOff({ preparedBy: undefined }), cutOff({ checks: 'checking' }), cutOff({ checks: 'not run on this head' })]) {
    const p = project({ lane, verify: ['DH-1', 'DH-2'] });
    await p.cycle();
    assert.deepEqual(p.lanes(), [], JSON.stringify(lane));
    assert.equal(p.needs().length, 1, p.lines.join('\n'));
    assert.match(p.needs()[0], /lane lane-old \(DH-1\) already exists and this pump never touches it/);
  }
});

test('a marked lane that pushed is left alone', async () => {
  const p = project({ lane: cutOff({ pushed: 'c'.repeat(40) }) });
  await p.cycle();
  assert.deepEqual(p.lanes(), []);
  assert.match(p.needs()[0], /this pump never touches it/);
});

test("the pump's real io marks its prep and no other lane command", () => {
  assert.equal(typeof pump.laneArgs, 'function');
  assert.deepEqual(pump.laneArgs('prep', ['DH-1', 'DH-2'], PO, '/p'), ['lane', 'prep', 'DH-1', 'DH-2', '--by-pump', '--json', '--project', '/p']);
  for (const sub of ['status', 'check', 'drop', 'refresh']) assert.equal(pump.laneArgs(sub, [], PO, '/p').includes('--by-pump'), false, sub);
  assert.deepEqual(pump.laneArgs('land', [], PO, '/p'), ['lane', 'land', '--json', '--as', PO, '--project', '/p']);
});
