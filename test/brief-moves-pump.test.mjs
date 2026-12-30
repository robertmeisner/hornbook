// DH-1919: while a pump that starts builds runs, the brief's build move leaves the READY builds to the pump and offers
// the watch; in every other case the move is the claim proposal it was. The ranking runs on in-memory parts; only the
// brief test builds a small real ledger, as brief-next-moves does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankMoves } from '../src/brief-moves.mjs';
import { brief } from '../src/brief.mjs';
import { makeReady, setup, snapshot, task } from './backlog-helpers.mjs';

process.env.HB_FETCH_WINDOW = '0';

const backlog = { decisions: [], plan: { parallel: ['DH-7', 'DH-8'] }, claims: [] };
// briefMonitor's answer, cut to the parts the move reads.
const read = (state, settings = { builds: 2, grooms: 1, land: true }) => ({ pump: { state, reason: 'test' }, settings });
const buildMove = (parts) => {
  const moves = rankMoves({ backlog, ...parts });
  assert.equal(moves.length, 1, JSON.stringify(moves));
  return moves[0];
};

test('pump starts the builds: a working or idle pump with build places gets the watch, not a claim', () => {
  for (const state of ['idle', 'working']) {
    const move = buildMove({ pump: read(state) });
    assert.equal(move.action, 'let the pump start 2 builds');
    assert.match(move.reason, /DH-7, DH-8/);
    assert.match(move.reason, new RegExp(`the pump is ${state} with 2 build places`));
    assert.equal(move.command, 'hb watch --all --as <you>');
    assert.deepEqual(Object.keys(move), ['action', 'reason', 'command']);
  }
});

test('no pump starts builds: no read, a pump that may not start them, or no build places keep the claim proposal', () => {
  const cases = {
    'no pump part': undefined,
    stopped: read('stopped'), stalled: read('stalled'), 'quota-held': read('quota-held'), unavailable: read('unavailable'),
    'read unavailable': { unavailable: 'no status' }, 'builds 0': read('idle', { builds: 0, grooms: 1, land: true }),
    'settings null': read('working', null),
  };
  for (const [name, pump] of Object.entries(cases)) {
    const move = buildMove({ pump });
    assert.equal(move.action, 'start 2 builds', name);
    assert.equal(move.command, 'hb task next --parallel 2', name);
  }
});

test('waiting landings and builds give one move that starts the pump, and a hold on the builds is still named (DH-3132)', () => {
  const now = '2026-12-30T12:00:00.000Z', until = '2026-12-30T15:00:00.000Z';
  const verify = { id: 'DH-1', stage: 'VERIFY', condition: null, children: [] };
  const quotaStop = { level: 'stop', account: 'claude', reset: until };
  const held = { pump: { state: 'stopped', reason: 'test', holds: [{ workflow: 'hornbook-task', route: 'claude/opus', until }] }, settings: null };
  // An approved task that has waited 3 hours has a build move of its own; one approved just now is only proposed.
  for (const since of ['2026-12-30T09:00:00.000Z', now]) {
    const tasks = [verify, ...['DH-7', 'DH-8'].map((id) => ({ id, stage: 'READY', stageSince: since, condition: null, children: [] }))];
    const move = (extra) => buildMove({ flow: { now }, tasks, as: 'claude:coord', pump: read('stopped'), ...extra });
    const both = move();
    assert.equal(both.action, 'start the pump to land 1 task and start 2 builds');
    assert.match(both.reason, /; 2 READY tasks can be built together now \(DH-7, DH-8\);.* hb lane prep DH-1$/);
    assert.equal(both.command, 'hb pump --as claude:coord --land --continuous --detach');
    for (const [extra, words] of [[{ quotaStop }, `claude, the account builds use, is at its usage limit until ${until}`], [{ pump: held }, `the route claude/opus is held until ${until}`]]) {
      const waits = move(extra);
      assert.equal(waits.action, 'start the pump to land 1 task');
      assert.ok(waits.reason.includes(`; 2 builds wait until the hold ends: ${words} (hb guide models#subscription-reset);`), waits.reason);
      assert.equal(waits.command, both.command);
    }
  }
});

test('brief passes the pump: hb brief ranks the build move from its own monitor read', () => {
  const { project } = snapshot('brief moves pump one ready task', () => {
    const p = setup(1);
    makeReady(p.project, 'DH-1');
    return p;
  });
  // A minute after the ledger's last receipt, so no wall clock decides the flow windows.
  const history = task(project, ['history', '--json', '--no-fetch']).history;
  const now = new Date(Math.max(...history.map((r) => Date.parse(r.at))) + 60000).toISOString();
  const archon = { runs: () => ({ runs: [] }), get: () => ({}) };
  const build = (moves) => moves.find((m) => /build/.test(m.action));
  const piped = brief(project, { fetch: false, now, archon, as: 'claude:coord', monitor: read('idle') });
  assert.ok(Array.isArray(piped.nextMoves), JSON.stringify(piped.nextMoves));
  assert.equal(build(piped.nextMoves)?.action, 'let the pump start 1 build', JSON.stringify(piped.nextMoves));
  const plain = brief(project, { fetch: false, now, archon, as: 'claude:coord' });
  assert.equal(build(plain.nextMoves)?.command, 'hb task next --parallel 1', JSON.stringify(plain.nextMoves));
});
