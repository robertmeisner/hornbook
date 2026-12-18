// DH-2363: a slot record written by a release before DH-2304 names no kind; when its run is an `hb lane check`
// (`lane-<time>-<hex>`) it still counts as a landing for the DH-2346 cap. All projects are made up under the test folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { acquireHeavyCheck, lockDirectory, slotName } from '../components/workflows/.shared/heavy-checks.mjs';

const folder = (name) => fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
const project = (name) => { const dir = folder(name); fs.mkdirSync(path.join(dir, '.git')); return fs.realpathSync(dir); };

function setup(name, limit) {
  const home = folder(`hb-older-lane-${name}`);
  const procs = path.join(home, 'proc');
  fs.mkdirSync(procs);
  const dir = lockDirectory({ HB_HOME: home });
  fs.mkdirSync(dir, { recursive: true });
  return { dir, env: { HB_HOME: home, HB_HEAVY_CHECKS: String(limit), HB_TEST_PROC_ROOT: procs, HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '10000' } };
}

const take = (env, kind, options = {}) => acquireHeavyCheck({ env, project: project(kind), run: `${kind}-run`, kind, log: () => {}, ...options });

// Starts a waiter; `blocked` settles with its first waiting line, or fails when the waiter is admitted without waiting.
function wait(env, kind, options = {}) {
  let blocked;
  const line = new Promise((resolve) => { blocked = resolve; });
  const admitted = take(env, kind, { pollMs: 10, ...options, log: (text) => { if (/^(still )?waiting/.test(text)) blocked(text); } });
  const waiting = Promise.race([line, admitted.then((h) => { throw new Error(`the ${kind} check got slot ${h.slot} without waiting`); })]);
  return { admitted, waiting };
}

// Takes slot 1 and rewrites its record as a release before DH-2304 writes it: no `kind`, the given run.
async function olderHolder(dir, env, run) {
  const held = await take(env, 'build');
  assert.equal(held.slot, 1);
  const file = path.join(dir, slotName(1));
  const { kind, ...record } = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...record, run }));
  return file;
}

test("an older release's lane holder counts as a landing", async () => {
  const { dir, env } = setup('lane', 3);
  const file = await olderHolder(dir, env, 'lane-mxsqjcoe-e20139b1');
  const lane = wait(env, 'lane');
  assert.match(await lane.waiting, /; slot 2 is kept for build checks while another landing check runs$/);
  const build = await take(env, 'build');
  assert.equal(build.slot, 2);
  fs.rmSync(file);
  const admitted = await lane.admitted;
  assert.equal(admitted.slot, 1);
  for (const h of [build, admitted]) assert.equal(h.releaseSync(), true);
});

test("an older release's other holder is not a landing", async () => {
  const { dir, env } = setup('other', 3);
  const file = await olderHolder(dir, env, 'build-run');
  const lane = await take(env, 'lane');
  assert.equal(lane.slot, 2);
  assert.equal(lane.releaseSync(), true);
  fs.rmSync(file);
});
