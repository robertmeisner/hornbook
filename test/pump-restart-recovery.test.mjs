// DH-1972: a first build or a groom cut off by a computer restart (Archon shows it running, its owner process on this
// machine is gone) is released by hb pump once its work is saved, and the same build or groom starts again. Work that
// could not be saved keeps the run and is named once. Two cycles each: in the second, a released run is listed as
// cancelled and the run journal holds its interrupted line. The journal is a real runs.jsonl in a temporary project read
// by projectIo(...).recorded() and interruptedAt(); every other fact and action is a fake.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { statePath } from '../src/names.mjs';
import { projectIo, pumpCycle } from '../src/pump.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-12-12T12:00:00Z');
const ACTOR = 'claude:coordinator';
const CLAIM_AT = new Date(NOW - 13 * 3600000).toISOString();
const DIED = NOW - 12 * 3600000;
const REVIEW_ACTION = 'review: no review covering the batch; start the review with hb run hornbook-task --task DH-7';

let n = 0;
function project(lines) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, `restart-recovery-${++n}-`));
  fs.mkdirSync(statePath(dir, ''), { recursive: true });
  fs.writeFileSync(statePath(dir, 'runs.jsonl'), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  return dir;
}

// Two pump cycles over one project. `dead` is the stale run; `release` answers releaseStale; `before` and `after` are the
// task's stage and brief action before and after the release (saving a build's commits moves it to REVIEW).
async function twoCycles({ dead, others = [], journal = [], release, before, after, builds = 1, grooms = 0, refining = [] }) {
  const dir = project(journal);
  const calls = [], lines = [];
  let released = false;
  const stage = () => (released ? after : before);
  const io = {
    runs: () => [...others, { ...dead, ...(released ? { status: 'cancelled', stale: false, ended: NOW - 60000 } : {}) }].map((r) => ({ ...r })),
    recorded: () => projectIo(dir, ACTOR).recorded(),
    interruptedAt: () => projectIo(dir, ACTOR).interruptedAt(),
    releaseStale(id) {
      calls.push(`release ${id}`);
      const out = release(id);
      if (out.released) {
        released = true;
        fs.appendFileSync(statePath(dir, 'runs.jsonl'), `${JSON.stringify({ run: id, workflow: dead.workflow, verdict: 'interrupted', cause: 'its owner process on this machine is gone', by: ACTOR, at: new Date(NOW).toISOString() })}\n`);
      }
      return out;
    },
    check(id) { calls.push(`check ${id}`); return { verdict: 'running' }; },
    start(workflow, task, receipt) { calls.push(`start ${workflow} ${task}${receipt ? ` ${receipt}` : ''}`); return { run: `new-${workflow}` }; },
    propose: () => ({ ids: [], free: 0 }),
    claim(id) { calls.push(`claim ${id}`); },
    refresh: () => ({ outcome: 'no-op' }),
    roles: () => ({ coordinator: ACTOR, po: ACTOR }),
    refining: () => refining,
    status: () => ({ ...stage()?.status }),
    brief: () => ({ claims: stage()?.claimed ? [{ task: 'DH-7', actor: { id: ACTOR }, since: CLAIM_AT, lastActivity: CLAIM_AT }] : [], decisions: [], next: stage()?.next ? [stage().next] : [] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
  };
  const memo = { said: new Set(), tried: new Set(), refused: new Map() };
  for (let i = 0; i < 2; i++) await pumpCycle({ actor: ACTOR, builds, grooms, io, memo, now: NOW, say: (line) => lines.push(line) });
  removeFolder(dir);
  return { calls, lines };
}

const claim = { actor: { id: ACTOR }, at: CLAIM_AT, receipt: 'rcpt-1' };
const implementing = { claimed: true, status: { stage: 'IMPLEMENTING', condition: null, claim }, next: { id: 'DH-7', stage: 'IMPLEMENTING', action: 'run: hb run hornbook-task --task DH-7' } };
const review = { claimed: true, status: { stage: 'REVIEW', condition: null, claim, open: {}, gates: [{ into: 'VERIFY', reasons: ['no review covering the batch'] }] }, next: { id: 'DH-7', stage: 'REVIEW', action: REVIEW_ACTION } };
const buildRun = (id) => ({ id, workflow: 'hornbook-task', task: 'DH-7', status: 'running', stale: true, live: false, started: DIED, ended: DIED });
const starts = (calls) => calls.filter((c) => c.startsWith('start '));
const releases = (calls) => calls.filter((c) => c.startsWith('release '));

test('a stale build with saved commits is released and built again', async () => {
  const { calls, lines } = await twoCycles({
    dead: buildRun('build-dead-commits'),
    release: () => ({ released: true, text: "hb delivered the run branch's commits to hb/task/DH-7: abc1234 the finished step." }),
    before: implementing, after: review,
  });
  assert.deepEqual(releases(calls), ['release build-dead-commits']);
  assert.deepEqual(starts(calls), ['start hornbook-task DH-7 rcpt-1']);
  assert.ok(lines.some((l) => l.includes('build-dead-commits') && /released/.test(l)), lines.join('\n'));
  assert.deepEqual(lines.filter((l) => l.startsWith('NEEDS COORDINATOR:') && l.includes('build-dead-commits')), []);
});

test('a stale build without commits is released and built again', async () => {
  const { calls, lines } = await twoCycles({
    dead: buildRun('build-dead-empty'),
    release: () => ({ released: true, text: '' }),
    before: implementing, after: implementing,
  });
  assert.deepEqual(releases(calls), ['release build-dead-empty']);
  assert.deepEqual(starts(calls), ['start hornbook-task DH-7 rcpt-1']);
  assert.deepEqual(lines.filter((l) => l.startsWith('NEEDS COORDINATOR:') && l.includes('build-dead-empty')), []);
});

test('a stale groom after a passed groom is groomed again', async () => {
  const groom = (id, fields) => ({ id, workflow: 'hornbook-groom', task: 'DH-7', live: false, stale: false, ...fields });
  const refiningRow = { stage: 'REFINING', condition: null };
  const { calls, lines } = await twoCycles({
    dead: groom('groom-dead', { status: 'running', stale: true, started: DIED, ended: DIED }),
    others: [groom('groom-old', { status: 'completed', started: DIED - 3600000, ended: DIED - 1800000 })],
    journal: [{ run: 'groom-old', workflow: 'hornbook-groom', verdict: 'passed', at: new Date(DIED - 1800000).toISOString() }],
    release: () => ({ released: true, text: '' }),
    before: { status: refiningRow }, after: { status: refiningRow },
    builds: 0, grooms: 1, refining: [{ id: 'DH-7', condition: null }],
  });
  assert.deepEqual(releases(calls), ['release groom-dead']);
  assert.deepEqual(starts(calls), ['start hornbook-groom DH-7']);
  assert.ok(lines.some((l) => l.includes('groom-dead') && /groom/.test(l) && /again/.test(l)), lines.join('\n'));
});

test('an unsaved stale build is not released and is named once', async () => {
  const text = "hb could not deliver the run branch's commits to hb/task/DH-7: the task branch moved. hb/task/DH-7 lacks: def5678 the unsaved step.";
  const { calls, lines } = await twoCycles({
    dead: buildRun('build-dead-unsaved'),
    release: () => ({ released: false, text }),
    before: implementing, after: implementing,
  });
  assert.deepEqual(releases(calls), ['release build-dead-unsaved']);
  assert.deepEqual(starts(calls), []);
  const named = lines.filter((l) => l.startsWith('NEEDS COORDINATOR:') && l.includes('build-dead-unsaved'));
  assert.equal(named.length, 1, lines.join('\n'));
  assert.match(named[0], /def5678 the unsaved step/);
});
