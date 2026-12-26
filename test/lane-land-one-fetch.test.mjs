// hb lane land reads its tasks from one fetch per validation attempt (DH-1770): a real backlog with two tasks at VERIFY
// and a local bare origin (test/lane-fixture.mjs). The task script's git processes are counted by test/count-git.mjs.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { commitOnTaskBranch, git, startedOnly, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { laneLand } from '../src/lane.mjs';
import { COORD, fixture, message, originMain, reusedLane } from './lane-fixture.mjs';

const { prepared } = reusedLane(); // one lane for the file, put back for each case (DH-3005)

process.env.HB_HEAVY_CHECKS = '0';

const COUNTER = `--import ${pathToFileURL(path.join(import.meta.dirname, 'count-git.mjs')).href}`;
const LEDGER_FETCH = (l) => l.args[0] === 'fetch' && l.args.some((a) => a.includes('refs/heads/hb/'));

// Runs fn with every task-script process counting its git processes; returns the ledger fetches in order.
function countingFetches(p, fn) {
  startedOnly(p.project); // the preload counts the git starts of the processes started here, not of this one
  const log = path.join(p.root, 'git.log');
  const saved = { NODE_OPTIONS: process.env.NODE_OPTIONS, HB_TEST_GIT_LOG: process.env.HB_TEST_GIT_LOG };
  Object.assign(process.env, { NODE_OPTIONS: `${saved.NODE_OPTIONS ?? ''} ${COUNTER}`.trim(), HB_TEST_GIT_LOG: log });
  try { fn(); } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  return fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter(LEDGER_FETCH);
}

// Lands up to the push and stops before the receipts: everything the land read is its validation.
const landToPush = (p) => {
  process.env.HB_TEST_LANE_FAIL = 'before-record';
  try { assert.match(message(() => laneLand(p.project, { actor: COORD })), /stopped by HB_TEST_LANE_FAIL/); } finally { delete process.env.HB_TEST_LANE_FAIL; }
};

// Before the first task-script read of DH-2 starts, another writer moves origin's ledger (a new idea, as the pump's
// records do), once.
function ledgerMovesBeforeDh2(p, fn) {
  startedOnly(p.project); // the start of the program is the moment the ledger moves
  const original = cp.spawnSync;
  let moved = false;
  cp.spawnSync = function spawnSync(command, args, options) {
    if (!moved && command === process.execPath && args.some((a) => a.endsWith('task.mjs')) && args.includes('DH-2')) {
      moved = true;
      task(p.project, ['lesson', 'a record written while the lane lands'], { as: COORD, env: { HB_TEST_GIT_LOG: '' } });
    }
    return original.call(this, command, args, options);
  };
  syncBuiltinESMExports();
  try { return fn(); } finally {
    cp.spawnSync = original;
    syncBuiltinESMExports();
  }
}

test('a land fetches origin\'s ledger and task branches once per validation attempt, not once per task read', () => {
  const p = fixture();
  const prep = prepared(p);
  const fetches = countingFetches(p, () => landToPush(p));
  assert.equal(originMain(p), prep.head);
  // Two tasks, each read with show and integration-check: four reads, one attempt, one fetch.
  assert.equal(fetches.length, 1, JSON.stringify(fetches));
});

test('a ledger write to other records during an attempt is tolerated: the land reads from its one fetch, then lands', () => {
  const p = fixture();
  const prep = prepared(p);
  const fetches = countingFetches(p, () => ledgerMovesBeforeDh2(p, () => landToPush(p)));
  assert.equal(originMain(p), prep.head);
  // The write touches no lane task's records, so no round reads again (DH-1699) and the one fetch serves the land.
  assert.equal(fetches.length, 1, JSON.stringify(fetches));
});

test('a ledger that moves during an attempt still makes the land try again before it pushes', () => {
  const p = fixture();
  const prep = prepared(p);
  const landed = ledgerMovesBeforeDh2(p, () => laneLand(p.project, { actor: COORD }));
  assert.equal(landed.ok, true, landed.lines.join('\n'));
  assert.deepEqual([originMain(p), landed.stages], [prep.head, { 'DH-1': 'ACCEPTANCE', 'DH-2': 'ACCEPTANCE' }]);
});

// DH-3005: the two traps of test/rewind.mjs, which the cases above rely on: a script they edit is the original again in the
// next case, and a script nobody edited keeps its change time, so hb goes on answering reads in this process.
test('a script that one case edits is the original again in the next, and the others are never copied', () => {
  const p = fixture();
  prepared(p);
  const bin = path.join(p.project, '.harness/bin'), edited = path.join(bin, 'task.mjs'), other = path.join(bin, 'lib/format.mjs');
  const original = fs.readFileSync(edited, 'utf8'), { ctimeMs } = fs.statSync(other);
  startedOnly(p.project);
  assert.notEqual(fs.readFileSync(edited, 'utf8'), original, 'the script already held the edit of an earlier case');
  prepared(p);
  assert.equal(fs.readFileSync(edited, 'utf8'), original);
  assert.equal(fs.statSync(other).ctimeMs, ctimeMs);
});

test('a lane task whose reviewed head moved after prep is refused with the existing message and nothing is pushed', () => {
  const p = fixture();
  const prep = prepared(p);
  const before = originMain(p);
  const head = commitOnTaskBranch(p.project, 'DH-1', 'src/dh-1/later.txt');
  const base = task(p.project, ['status', 'DH-1', '--json']).batchBaseline;
  task(p.project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
  git(p.project, 'checkout', '-q', 'main');
  const reviewed = prep.steps[0].reviewedHead.slice(0, 12);
  assert.match(message(() => laneLand(p.project, { actor: COORD })),
    new RegExp(`^DH-1: its reviewed head is now ${head.slice(0, 12)}, the lane merged ${reviewed}; remove the lane with hb lane drop and build it again$`));
  assert.equal(originMain(p), before);
});
