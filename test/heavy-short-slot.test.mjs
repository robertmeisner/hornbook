// DH-1667: with a heavy-check limit of 2 or more a long check (a whole suite) leaves the top slot for short checks, so a
// build's quick check never waits behind whole suites; with a limit of 1 nothing changes. Acquires run in this process
// against stand-in slot files that name this live process, and every release reads an empty fixture process list.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { acquireHeavyCheck, lockDirectory, processStart, slotName } from '../components/workflows/.shared/heavy-checks.mjs';

function setup(name, limit, held) {
  const home = fs.mkdtempSync(path.join(TEST_TMP, `hb-short-slot-${name}-`));
  const procs = path.join(home, 'proc');
  fs.mkdirSync(procs);
  const dir = lockDirectory({ HB_HOME: home });
  fs.mkdirSync(dir, { recursive: true });
  const stand = held.map((n) => {
    const file = path.join(dir, slotName(n));
    fs.writeFileSync(file, JSON.stringify({ version: 1, slot: n, pid: process.pid, start: processStart(process.pid), project: `/work/holder-${n}`, run: `holder-${n}`, at: new Date().toISOString() }));
    return file;
  });
  const env = { HB_HOME: home, HB_HEAVY_CHECKS: String(limit), HB_TEST_PROC_ROOT: procs, HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '60000' };
  const waiters = [];
  // A waiter's messages and, once admitted, its holder. waitLimitMs 100 makes a waiting check report again soon, which
  // shows it is still waiting without a sleep.
  const start = (run, short) => {
    const w = { log: [], holder: null };
    w.done = acquireHeavyCheck({ project: `/work/${run}`, run, env, short, pollMs: 20, waitLimitMs: 100, log: (t) => w.log.push(t) }).then((h) => { w.holder = h; return h; });
    waiters.push(w);
    return w;
  };
  return { dir, stand, start, waiters };
}

async function waitFor(fn, label, ms = 10000) {
  for (const deadline = Date.now() + ms; Date.now() < deadline;) {
    const value = fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
}

// What a waiter did first: took a slot, or said it waits.
const first = (w) => waitFor(() => (w.holder ? { slot: w.holder.slot } : w.log[0]?.startsWith('waiting for a slot') ? { waiting: w.log[0] } : null), 'the waiter to take a slot or wait');
// A report made after this point: the waiter is still waiting.
const stillWaiting = (w) => { const seen = w.log.length; return waitFor(() => !w.holder && w.log.length > seen && w.log.at(-1).startsWith('still waiting after'), 'the waiter to report again'); };
const record = (dir, n) => JSON.parse(fs.readFileSync(path.join(dir, slotName(n)), 'utf8'));

// Empties the slot folder until every waiter is admitted, then releases them all, so no wait outlives its test.
async function drain({ dir, waiters }) {
  let done = false;
  const all = Promise.allSettled(waiters.map((w) => w.done)).then((r) => { done = true; return r; });
  for (const deadline = Date.now() + 30000; !done && Date.now() < deadline;) {
    for (const name of fs.readdirSync(dir)) fs.rmSync(path.join(dir, name), { force: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (done) for (const r of await all) if (r.status === 'fulfilled') r.value.releaseSync();
}

test('limit 2: a long check waits instead of taking the last free slot, and says the slot is kept for short checks', async () => {
  const s = setup('long-waits', 2, [1]);
  try {
    const long = s.start('long', false);
    assert.deepEqual(await first(long), { waiting: 'waiting for a slot; held by /work/holder-1 (run holder-1); waiting until a slot is free; slot 2 is kept for short checks' });
    await stillWaiting(long);
    assert.equal(fs.existsSync(path.join(s.dir, slotName(2))), false, 'slot 2 stays free');
    assert.match(long.log.at(-1), /; slot 2 is kept for short checks$/);
  } finally { await drain(s); }
});

test('limit 2: a short check arriving after a waiting long check takes the kept slot at once, and the long check keeps waiting', async () => {
  const s = setup('short-passes', 2, [1]);
  try {
    const long = s.start('long', false);
    await first(long);
    const short = s.start('short', true);
    assert.deepEqual(await first(short), { slot: 2 });
    assert.deepEqual(short.log, [], 'admitted without waiting');
    assert.equal(record(s.dir, 2).short, true, 'the slot record says its holder is short');
    await stillWaiting(long);
    assert.equal(long.holder, null);
    // Once the stand-in leaves slot 1, the long check takes it and its record says it is not short.
    fs.rmSync(s.stand[0]);
    assert.equal((await long.done).slot, 1);
    assert.equal(record(s.dir, 1).short, false);
    assert.equal(short.holder.releaseSync(), true);
    assert.equal(long.holder.releaseSync(), true);
  } finally { await drain(s); }
});

test('limit 2: arrival order holds where both may use the freed slot: the earlier short check takes it, the later long check waits', async () => {
  const s = setup('order', 2, [1, 2]);
  try {
    const short = s.start('short', true);
    assert.match((await first(short)).waiting, /^waiting for a slot; held by /);
    const long = s.start('long', false);
    await first(long);
    fs.rmSync(s.stand[0]);
    assert.equal((await short.done).slot, 1);
    await stillWaiting(long);
    assert.equal(long.holder, null);
    assert.equal(short.holder.releaseSync(), true);
    assert.equal((await long.done).slot, 1);
    assert.equal(long.holder.releaseSync(), true);
  } finally { await drain(s); }
});

test('limit 1: nothing changes: the earlier long check takes the freed slot and the later short check waits', async () => {
  const s = setup('limit-1', 1, [1]);
  try {
    const long = s.start('long', false);
    assert.equal((await first(long)).waiting, 'waiting for a slot; held by /work/holder-1 (run holder-1); waiting until a slot is free');
    const short = s.start('short', true);
    await first(short);
    fs.rmSync(s.stand[0]);
    assert.equal((await long.done).slot, 1);
    await stillWaiting(short);
    assert.equal(short.holder, null);
    assert.equal(long.holder.releaseSync(), true);
    assert.equal((await short.done).slot, 1);
    assert.equal(short.holder.releaseSync(), true);
  } finally { await drain(s); }
});
