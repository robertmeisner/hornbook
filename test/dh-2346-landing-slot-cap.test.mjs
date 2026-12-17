// DH-2346: landing checks (kind `lane` or `landing`) together hold at most one long slot fewer than there are, so a build
// keeps a long slot while a landing runs. All projects here are made up, under the test folder, with an empty process folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { acquireHeavyCheck, acquireHeavyCheckSync, lockDirectory, slotName } from '../components/workflows/.shared/heavy-checks.mjs';

const folder = (name) => fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
const project = (name) => { const dir = folder(name); fs.mkdirSync(path.join(dir, '.git')); return fs.realpathSync(dir); };

function setup(name, limit) {
  const home = folder(`hb-landing-cap-${name}`);
  const procs = path.join(home, 'proc');
  fs.mkdirSync(procs);
  const dir = lockDirectory({ HB_HOME: home });
  fs.mkdirSync(dir, { recursive: true });
  return { dir, env: { HB_HOME: home, HB_HEAVY_CHECKS: String(limit), HB_TEST_PROC_ROOT: procs, HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '10000' } };
}

const take = (env, kind, options = {}) => acquireHeavyCheck({ env, project: project(kind), run: `${kind}-run`, kind, log: () => {}, ...options });

// Starts a waiter; `blocked` settles with its first waiting line, or fails when the waiter is admitted without waiting.
function wait(env, kind, options = {}) {
  const log = [];
  let blocked;
  const line = new Promise((resolve) => { blocked = resolve; });
  const admitted = take(env, kind, { pollMs: 10, ...options, log: (text) => { log.push(text); if (/^(still )?waiting/.test(text)) blocked(text); } });
  const waiting = Promise.race([line, admitted.then((h) => { throw new Error(`the ${kind} check got slot ${h.slot} without waiting`); })]);
  return { log, admitted, waiting };
}

test('a second landing leaves the last long slot to a build', async () => {
  const { env } = setup('second', 3);
  const lane = await take(env, 'lane');
  assert.equal(lane.slot, 1);
  const landing = wait(env, 'landing');
  await landing.waiting;
  // The build arrived after the held-back landing and still gets the free long slot at once.
  const build = await take(env, 'build');
  assert.equal(build.slot, 2);
  assert.equal(lane.releaseSync(), true);
  assert.equal((await landing.admitted).slot, 1);
  for (const h of [build, await landing.admitted]) assert.equal(h.releaseSync(), true);
});

test('a held-back landing keeps its place ahead of later builds', async () => {
  const { env } = setup('order', 3);
  const lane = await take(env, 'lane');
  const landing = wait(env, 'landing', { pollMs: 50 });
  await landing.waiting;
  const build = await take(env, 'build');
  assert.equal(build.slot, 2);
  // A later build polls often and reports every pass, so it is seen to try the freed slot before the landing does.
  let firstPass, afterRelease;
  const waiting = new Promise((resolve) => { firstPass = resolve; });
  const later = take(env, 'build', { pollMs: 5, waitLimitMs: 0, log: (text) => { firstPass(); if (afterRelease && /^still waiting/.test(text)) afterRelease(); } });
  await waiting;
  const polled = new Promise((resolve) => { afterRelease = resolve; });
  assert.equal(lane.releaseSync(), true);
  await polled;
  const admitted = await landing.admitted;
  assert.equal(admitted.slot, 1, 'the landing that arrived first gets the freed slot');
  assert.equal(build.releaseSync(), true);
  assert.equal((await later).slot, 2);
  for (const h of [admitted, await later]) assert.equal(h.releaseSync(), true);
});

test('the short slot and small limits are unchanged', async () => {
  const { env } = setup('short', 3);
  const lane = await take(env, 'lane');
  const build = await take(env, 'build');
  assert.deepEqual([lane.slot, build.slot], [1, 2]);
  const quick = await take(env, 'build', { short: true });
  assert.equal(quick.slot, 3);
  for (const h of [lane, build, quick]) assert.equal(h.releaseSync(), true);
  for (const limit of [1, 2]) {
    const small = setup(`limit-${limit}`, limit);
    const first = await take(small.env, 'lane');
    assert.equal(first.slot, 1, `at limit ${limit} a landing takes a free slot at once`);
    if (limit === 2) {
      const short = await take(small.env, 'landing', { short: true });
      assert.equal(short.slot, 2);
      assert.equal(short.releaseSync(), true);
    }
    assert.equal(first.releaseSync(), true);
    const sync = acquireHeavyCheckSync({ env: small.env, project: project('sync'), run: 'sync-run', kind: 'landing', log: () => {} });
    assert.equal(sync.slot, 1);
    assert.equal(sync.releaseSync(), true);
  }
});

test('a held-back landing says why it waits', async () => {
  const { dir, env } = setup('why', 3);
  const lane = await take(env, 'lane');
  // An unverifiable slot above the long slots ends the wait at its first report, so the sync acquire returns.
  fs.writeFileSync(path.join(dir, slotName(3)), '{');
  const reason = /; slot 2 is kept for build checks while another landing check runs$/;
  const syncLog = [];
  const sync = acquireHeavyCheckSync({ env, project: project('sync'), run: 'sync-run', kind: 'landing', waitLimitMs: 0, log: (text) => syncLog.push(text) });
  assert.equal(sync.slot, null, `the sync landing waited instead of taking slot ${sync.slot}`);
  assert.match(syncLog[0], /^waiting for a slot; /);
  assert.match(syncLog[0], reason);
  const asyncLog = [];
  const held = await take(env, 'landing', { waitLimitMs: 0, log: (text) => asyncLog.push(text) });
  assert.equal(held.slot, null, `the landing waited instead of taking slot ${held.slot}`);
  assert.match(asyncLog[0], reason);
  assert.equal(lane.releaseSync(), true);
});
