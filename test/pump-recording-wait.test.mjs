// DH-2232: a run whose record lock is held is still being recorded by the process that ended it. The pump neither checks
// it, counts a failed check of it, nor releases it as stale while the lock is held; it says so once and looks again next
// cycle, until it has seen the lock held for 30 minutes. The cycles use a fake io; the last case reads a real lock.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
// A namespace import, so the cases before the helper existed fail on their assertions rather than on the import.
import * as archon from '../src/verdict-recording.mjs';
import { pumpCycle } from '../src/pump.mjs';
import { git, run } from '../src/util.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-12-16T03:06:00Z');
const ACTOR = 'claude:coordinator';
const HOLDER = { host: 'workstation', pid: 4130602 };
const MIN = 60000;

const ended = (id) => ({ id, workflow: 'hornbook-task', task: 'DH-7', status: 'completed', stale: false, live: false, started: NOW - 20 * MIN, ended: NOW - MIN });
const staleGroom = (id) => ({ id, workflow: 'hornbook-groom', task: 'DH-7', status: 'running', stale: true, live: false, started: NOW - 20 * MIN, ended: NOW - 20 * MIN });

// Cycles over one run. `lock(call)` answers io.recording for the given state: { checks } is the number of checks so far.
// `check` answers io.check, and each check call names its cycle. `at(i)` is the time of cycle i. `brief` adds claims and next.
async function cycles({ run, count, lock, check = () => ({ verdict: 'passed', status: 'completed' }), at = () => NOW, brief = {}, release = () => ({ released: true, text: '' }) }) {
  const calls = [], lines = [], said = [];
  const state = { checks: 0, cycle: 0 };
  const io = {
    runs: () => [typeof run === 'function' ? run(state) : { ...run }],
    recorded: () => new Map(),
    recording(id) { calls.push(`recording ${id}`); return lock(state); },
    check(id) { calls.push(`check ${id} in cycle ${state.cycle}`); state.checks++; return check(state); },
    releaseStale(id) { calls.push(`release ${id}`); return release(id); },
    start(workflow, task) { calls.push(`start ${workflow} ${task}`); return { noWork: true }; },
    propose: () => ({ ids: [], free: 0 }),
    claim(id) { calls.push(`claim ${id}`); },
    refresh: () => ({ outcome: 'no-op' }),
    roles: () => ({ coordinator: ACTOR, po: ACTOR }),
    refining: () => [],
    status: () => ({ stage: 'REFINING', condition: null }),
    brief: () => ({ claims: [], decisions: [], next: [], ...brief }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
  };
  const memo = { said: new Set(), tried: new Set(), refused: new Map() };
  for (; state.cycle < count; state.cycle++) await pumpCycle({ actor: ACTOR, builds: 0, grooms: 0, io, memo, now: at(state.cycle), say: (l) => { lines.push(l); said.push([state.cycle, l]); } });
  return { calls, lines, said, checks: calls.filter((c) => c.startsWith('check ')), needs: lines.filter((l) => l.startsWith('NEEDS COORDINATOR:')) };
}

const recordingLine = (id) => `run ${id} of DH-7 is still being recorded by process ${HOLDER.pid} on ${HOLDER.host}; this pump checks it again next cycle`;

test('an ended build whose record lock is held is not checked, and the wait is said once', async () => {
  const { checks, needs, lines } = await cycles({ run: ended('run-held'), count: 3, lock: () => HOLDER });
  assert.deepEqual(checks, []);
  assert.deepEqual(needs, []);
  assert.deepEqual(lines.filter((l) => l === recordingLine('run-held')), [recordingLine('run-held')], lines.join('\n'));
});

test('a check that waited out the lock uses up no try while the lock is still held', async () => {
  // The lock is free before each check and taken again during it: the check answers as withRecordLock's refusal does.
  const refusal = { verdict: null, status: null, problems: ['run run-busy is being recorded by process 4130602 on workstation; waited 60 seconds; nothing recorded'] };
  const { checks, needs, lines } = await cycles({ run: ended('run-busy'), count: 4, lock: (s) => (s.checks > s.cycle ? HOLDER : null), check: () => refusal });
  assert.equal(checks.length, 4);
  assert.deepEqual(lines.filter((l) => l.startsWith('not recorded')), []);
  assert.deepEqual(needs, []);
});

test('a check refused by the ledger still counts toward the three tries while the lock is held', async () => {
  const refused = { verdict: 'passed', status: 'completed', recorded: { refused: 'the receipts write was refused' } };
  const { checks, needs } = await cycles({ run: ended('run-refused'), count: 4, lock: (s) => (s.checks > s.cycle ? HOLDER : null), check: () => refused });
  assert.equal(checks.length, 3);
  assert.equal(needs.length, 1, needs.join('\n'));
});

test('a stale groom whose record lock is held is not released or named', async () => {
  const { calls, lines, needs } = await cycles({ run: staleGroom('groom-held'), count: 1, lock: () => HOLDER });
  assert.deepEqual(calls.filter((c) => c.startsWith('release ')), []);
  assert.deepEqual(lines.filter((l) => l.startsWith('released run')), []);
  assert.deepEqual(needs, []);
  assert.ok(lines.includes(recordingLine('groom-held')), lines.join('\n'));
});

test('a freed lock is checked in the next cycle', async () => {
  const { checks } = await cycles({ run: ended('run-freed'), count: 3, lock: (s) => (s.cycle < 2 ? HOLDER : null) });
  assert.deepEqual(checks, ['check run-freed in cycle 2']);
});

test('a lock held for 30 minutes since the pump first saw it gets today\'s handling', async () => {
  const at = (i) => NOW + i * 15 * MIN;
  const build = await cycles({ run: ended('run-stuck'), count: 3, lock: () => HOLDER, at });
  // Cycles at 0 and 15 minutes wait; the cycle at 30 minutes checks the run.
  assert.deepEqual(build.checks, ['check run-stuck in cycle 2']);
  const groom = await cycles({ run: staleGroom('groom-stuck'), count: 3, lock: () => HOLDER, at });
  assert.deepEqual(groom.calls.filter((c) => c.startsWith('release ')), ['release groom-stuck']);
});

// DH-2439: a run that ended while the release looked at it is neutral, and checked as an ended run next cycle.
test('a stale groom that ended while being released is told neutrally and checked next cycle', async () => {
  const run = (s) => (s.cycle === 0 ? staleGroom('groom-ended') : { ...ended('groom-ended'), workflow: 'hornbook-groom' });
  const { calls, lines, said, needs, checks } = await cycles({ run, count: 2, lock: () => null, release: () => ({ released: false, ended: true, text: 'run groom-ended ended while the pump looked at it' }) });
  assert.deepEqual(calls.filter((c) => c.startsWith('release ')), ['release groom-ended']);
  assert.deepEqual(needs, [], lines.join('\n'));
  assert.deepEqual(lines.filter((l) => l.startsWith('released run')), []);
  assert.equal(said.filter(([cycle]) => cycle === 0).length, 1, lines.join('\n'));
  assert.deepEqual(checks, ['check groom-ended in cycle 1']);
});

// DH-2237: the last-build request of a task waits for its build's record like the check does.
const IMPLEMENT = `run: hb run hornbook-task --task DH-7 --as ${ACTOR}`;
const implementing = { claims: [{ task: 'DH-7', actor: { id: ACTOR } }], next: [{ id: 'DH-7', stage: 'IMPLEMENTING', action: IMPLEMENT }] };
const lastBuildNeeds = (lines) => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: DH-7 is IMPLEMENTING'));

test('a task whose ended build is still being recorded gets no request to build it again', async () => {
  const { lines } = await cycles({ run: ended('run-asked'), count: 3, lock: () => HOLDER, brief: implementing });
  assert.deepEqual(lastBuildNeeds(lines), [], lines.join('\n'));
  assert.deepEqual(lines.filter((l) => l === recordingLine('run-asked')), [recordingLine('run-asked')], lines.join('\n'));
});

test('the request to build a task again is said once its build has been recorded for 30 minutes', async () => {
  const { said } = await cycles({ run: ended('run-hung'), count: 3, lock: () => HOLDER, brief: implementing, at: (c) => NOW + c * 15 * MIN });
  const asked = said.filter(([, l]) => l.startsWith('NEEDS COORDINATOR: DH-7 is IMPLEMENTING and its last build'));
  // Cycles at 0 and 15 minutes wait; the cycle at 30 minutes says the request.
  assert.deepEqual(asked.map(([c]) => c), [2], JSON.stringify(said));
});

// DH-2240: the hold sees the task's last build at any stage, so a record that already moved the task to REVIEW waits too.
const reviewing = { claims: [{ task: 'DH-7', actor: { id: ACTOR } }], next: [{ id: 'DH-7', stage: 'REVIEW', action: 'review: no review covering the batch from 3904ba924de6' }] };
const reviewNeeds = (lines) => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: DH-7 is REVIEW'));

test('a task at REVIEW whose ended build is still being recorded gets no request', async () => {
  const { lines } = await cycles({ run: ended('run-review'), count: 3, lock: () => HOLDER, brief: reviewing });
  assert.deepEqual(reviewNeeds(lines), [], lines.join('\n'));
});

test('a task at REVIEW is asked about once in the cycle after its record lock frees', async () => {
  const { said } = await cycles({ run: ended('run-review-freed'), count: 4, lock: (s) => (s.cycle < 2 ? HOLDER : null), brief: reviewing });
  const asked = said.filter(([, l]) => l.startsWith('NEEDS COORDINATOR: DH-7 is REVIEW'));
  assert.deepEqual(asked.map(([c]) => c), [2], JSON.stringify(said));
});

test('recordLockHolder reads the real lock', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'record-lock-'));
  try {
    assert.ok(git(dir, 'init', '-q').ok);
    const id = '0d9bd1d2-6a4e-4a43-9e3c-6b0a5d3f2c11';
    assert.equal(archon.recordLockHolder(dir, id), null, 'no lock');
    const inside = await archon.withRecordLock(dir, id, () => archon.recordLockHolder(dir, id), { say: () => {} });
    assert.deepEqual(inside, { host: os.hostname(), pid: process.pid });
    assert.equal(archon.recordLockHolder(dir, id), null, 'released');
    // A holder that cannot be read counts as held, as withRecordLock treats it.
    const blob = run('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: 'not json\n' }).stdout.trim();
    assert.ok(git(dir, 'update-ref', `refs/hb/record/${id}`, blob).ok);
    assert.deepEqual(archon.recordLockHolder(dir, id), { host: null, pid: null });
  } finally {
    removeFolder(dir);
  }
});
