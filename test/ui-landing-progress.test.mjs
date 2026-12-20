import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { pumpLockAddress } from '../src/pump-status.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';

const now = Date.parse('2026-12-10T12:00:00Z');
const ago = seconds => new Date(now - seconds * 1000).toISOString();
const head = 'a'.repeat(40);
const timing = { setupAt: ago(60), queuedAt: ago(50), runningAt: ago(20) };
const result = { head, at: ago(10), timing, checks: { test: 'test' }, records: [{ exitCode: 0 }] };

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'landing-progress-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '.git'));
  const write = (name, data) => {
    const file = statePath(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  };
  const page = async (data) => {
    write('integration/lane/current.json', { id: 'one', integration: 'main', at: ago(90), steps: [{ task: 'DH-1', merge: head, samePatch: true }], ...data });
    const body = await WORKFLOWS_VIEW.route({ project: { dir, key: 'shop' }, parts: ['p', 'shop', 'workflows', 'landing', 'one'], ctx: { now }, query: new URLSearchParams() });
    return body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  };
  return { dir, write, page };
}

test('the current check replaces previous timings and freezes finished phases', async t => {
  const { page } = fixture(t);
  const checking = { head, pid: process.ppid, at: ago(60), timing: { setupAt: ago(60) } };
  assert.match(await page({ checking }), /Preparing checks .*Setup 1 min 00 s/);
  checking.timing.queuedAt = ago(50);
  const queued = await page({ checking });
  assert.equal(queued.split('Waiting for a shared slot').length, 2);
  assert.match(queued, /Setup 10 s Queue 50 s/);
  checking.timing = timing;
  assert.match(await page({ checking }), /Checks running .*Setup 10 s Queue 30 s Execution 20 s/);
  assert.match(await page({ result, checking }), /Checks passed .*Setup 10 s Queue 30 s Execution 10 s/);
  const failed = { ...result, records: [{ exitCode: 1 }] };
  assert.match(await page({ result: failed }), /Checks failed .*Execution 10 s/);
  const retry = { ...checking, at: ago(5), timing: { setupAt: ago(5) } };
  const again = await page({ result: failed, checking: retry });
  assert.match(again, /Preparing checks .*Setup 5 s/);
  assert.doesNotMatch(again, /Execution|Queue/);
  const stopped = await page({ result: failed, checking: { ...retry, pid: process.pid } });
  assert.match(stopped, /stopped without a result .*hb lane check/);
  assert.doesNotMatch(stopped, /Execution|Setup 5 s/);
  assert.match(await page({ checking: { ...checking, timing: { ...timing, queuedAt: 'bad' } } }), /Check phase unknown/);
});

test('only a matching live pump with fresh settings can offer conditional landing', async t => {
  const { dir, write, page } = fixture(t);
  const status = { schema: 1, pid: process.pid, phase: 'cycle', startedAt: ago(50), phaseAt: ago(50), builds: 2, grooms: 1, land: true, actor: 'private-marker' };
  const show = async changes => {
    write('monitor/pump-status.json', { ...status, ...changes });
    const text = await page({ result });
    assert.doesNotMatch(text, /private-marker/);
    return text;
  };
  const manual = /coordinator .*hb lane land --as &lt;coordinator&gt;/i;
  assert.match(await show({ phase: 'ended' }), /Pump stopped.*coordinator .*hb lane land/i);
  const lock = net.createServer(socket => socket.end(String(process.pid)));
  lock.listen(pumpLockAddress(dir));
  await once(lock, 'listening');
  t.after(() => new Promise(resolve => lock.close(resolve)));
  assert.match(await show({}), /pump may land .*own cycle/i);
  assert.match(await show({ land: false }), /without --land.*coordinator .*hb lane land/i);
  for (const change of [{ pid: process.pid + 1 }, { startedAt: ago(86400) }, { land: undefined }, { startedAt: 'bad' }]) {
    const text = await show(change);
    assert.match(text, manual);
    assert.doesNotMatch(text, /pump may land/i);
  }
});
