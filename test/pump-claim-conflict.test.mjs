// DH-1790: a claimed task whose build start fails and whose refresh stops on a merge conflict gets its hornbook-conflict
// repair from the pump itself, then its build under the first attempt's claim receipt once the repair is recorded passed.
// A repair that fails, or cannot start, is named to the coordinator once with the hand steps. Every fact is a fake.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const ACTOR = 'claude:coordinator';
const CLAIMED_AT = new Date(NOW - 60 * 60000).toISOString();
const RECEIPT = 'receipts/DH-10/20261210T110000000Z-claim-aaaa.json';
const CONFLICT = new Error('task refresh: task: merging origin/main into hb/task/DH-10 conflicts in a.txt; nothing was pushed and hb/task/DH-10 is unchanged. Resolve it by hand:\ngit fetch origin');

// One project: DH-10 is READY; its first build start is refused, and its refresh stops on a merge conflict. `conflict`
// is what each start of hornbook-conflict answers in turn (the last answer stays); `verdict` is what the check of the
// ended repair run answers. finish(status) ends the live repair run; the brief shows DH-10's claim in its real shape
// (no receipt) once it is claimed.
function project({ conflict = [{ run: 'repair-1' }], verdict = 'passed' } = {}) {
  const calls = [], lines = [], builds = [];
  const runs = [], recorded = new Map();
  let ready = ['DH-10'], claimed = false, buildStarts = 0;
  const io = {
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => new Map(recorded),
    check(id) { calls.push(`check ${id}`); recorded.set(id, verdict); return { verdict }; },
    start(workflow, task, receipt) {
      calls.push(`start ${workflow} ${task}`);
      if (workflow === 'hornbook-conflict') {
        const out = conflict.length > 1 ? conflict.shift() : conflict[0];
        if (out.run) runs.push({ id: out.run, workflow, task, status: 'running', live: true, stale: false, started: NOW, ended: NOW });
        return out;
      }
      if (++buildStarts === 1) return { error: 'the branch names an older harness release' };
      builds.push({ task, receipt });
      const id = `build-${buildStarts}`;
      runs.push({ id, workflow, task, status: 'running', live: true, stale: false, started: NOW, ended: NOW });
      return { run: id };
    },
    propose: (n) => ({ ids: ready.slice(0, n), free: n }),
    claim(id) { calls.push(`claim ${id}`); ready = ready.filter((t) => t !== id); claimed = true; return RECEIPT; },
    refresh(id) { calls.push(`refresh ${id}`); throw CONFLICT; },
    roles: () => ({ coordinator: ACTOR, po: ACTOR }),
    refining: () => [],
    status: () => ({ stage: 'IMPLEMENTING', condition: null, claim: claimed ? { actor: { id: ACTOR }, at: CLAIMED_AT, receipt: RECEIPT } : null }),
    brief: () => (claimed ? {
      claims: [{ task: 'DH-10', actor: { id: ACTOR }, since: CLAIMED_AT, lastActivity: CLAIMED_AT }],
      decisions: [],
      next: [{ id: 'DH-10', stage: 'IMPLEMENTING', action: `run: hb run hornbook-task --task DH-10 --as ${ACTOR}` }],
    } : { claims: [], decisions: [], next: [] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = () => pumpCycle({ actor: ACTOR, builds: 2, grooms: 0, io, memo, now: NOW, say: (line) => lines.push(line) });
  const finish = (status) => { for (const r of runs) if (r.workflow === 'hornbook-conflict' && r.live) Object.assign(r, { status, live: false }); };
  const needs = () => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: '));
  const starts = (workflow) => calls.filter((c) => c === `start ${workflow} DH-10`).length;
  return { calls, lines, builds, cycle, finish, needs, starts };
}

test('a claimed task whose refresh stops on a merge conflict gets its conflict repair started, and the coordinator is not asked', async () => {
  const p = project();
  await p.cycle();
  assert.deepEqual(p.calls, ['claim DH-10', 'start hornbook-task DH-10', 'refresh DH-10', 'start hornbook-conflict DH-10']);
  assert.ok(p.lines.includes('conflict repair of DH-10 started: run repair-1'), p.lines.join('\n'));
  assert.deepEqual(p.needs(), []);
});

test('once the repair is recorded passed, the task is built once under the first claim receipt without the coordinator', async () => {
  const p = project();
  await p.cycle();
  // The repair runs: DH-10 is listed in the brief as an IMPLEMENTING claim of the pump's actor and is left alone.
  await p.cycle();
  assert.equal(p.starts('hornbook-task'), 1);
  p.finish('completed');
  for (let i = 0; i < 3; i++) await p.cycle();
  assert.ok(p.calls.includes('check repair-1'), p.calls.join('\n'));
  assert.equal(p.starts('hornbook-task'), 2, p.calls.join('\n'));
  assert.deepEqual(p.builds, [{ task: 'DH-10', receipt: RECEIPT }]);
  assert.equal(p.calls.filter((c) => c === 'refresh DH-10').length, 1);
  assert.equal(p.starts('hornbook-conflict'), 1);
  assert.deepEqual(p.needs().filter((l) => l.includes('DH-10')), [], p.lines.join('\n'));
});

test('a repair recorded blocked is named once with its run and hand-off, and nothing more starts for the task', async () => {
  const p = project({ verdict: 'blocked' });
  await p.cycle();
  p.finish('failed');
  for (let i = 0; i < 3; i++) await p.cycle();
  const named = p.needs().filter((l) => l.includes('DH-10'));
  assert.equal(named.length, 1, p.lines.join('\n'));
  assert.match(named[0], /repair-1/);
  assert.match(named[0], /conflict-handoff\.json/);
  assert.match(named[0], /hb task refresh DH-10 --as claude:coordinator/);
  assert.match(named[0], /hb run hornbook-task --task DH-10 --as claude:coordinator/);
  assert.equal(p.starts('hornbook-conflict'), 1);
  assert.equal(p.starts('hornbook-task'), 1);
});

test('a refused repair start is named once with the refusal and the hand steps', async () => {
  const p = project({ conflict: [{ error: 'the branch holds an older release and origin/main does not hold the active one' }] });
  for (let i = 0; i < 3; i++) await p.cycle();
  const named = p.needs().filter((l) => l.includes('DH-10'));
  assert.equal(named.length, 1, p.lines.join('\n'));
  assert.match(named[0], /origin\/main does not hold the active one/);
  assert.match(named[0], /hb task refresh DH-10 --as claude:coordinator/);
  assert.equal(p.starts('hornbook-conflict'), 1);
  assert.equal(p.starts('hornbook-task'), 1);
});

test('a deferred repair start is tried again in a later cycle', async () => {
  const p = project({ conflict: [{ deferred: true, error: 'another launch of DH-10 is in progress' }, { run: 'repair-2' }] });
  await p.cycle();
  assert.equal(p.starts('hornbook-conflict'), 1);
  await p.cycle();
  assert.equal(p.starts('hornbook-conflict'), 2);
  assert.ok(p.lines.includes('conflict repair of DH-10 started: run repair-2'), p.lines.join('\n'));
  assert.deepEqual(p.needs().filter((l) => l.includes('DH-10')), [], p.lines.join('\n'));
});
