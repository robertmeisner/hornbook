import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { pumpLock } from '../src/pump.mjs';
import { WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';

const now = Date.parse('2026-12-10T12:00:00Z');
const ago = seconds => new Date(now - seconds * 1000).toISOString();
const head = 'a'.repeat(40);
const timing = { setupAt: ago(60), queuedAt: ago(50), runningAt: ago(20) };
const result = { head, at: ago(10), timing, checks: { test: 'test' }, records: [{ exitCode: 0 }] };

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'landing-progress-'));
  t.after(() => removeFolder(dir));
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
  t.after(await pumpLock(dir));
  fs.unlinkSync(statePath(dir, 'monitor/pump-status.json'));
  assert.match(await page({ result }), manual);
  assert.match(await show({}), /pump may land .*own cycle/i);
  assert.match(await show({ land: false }), /without --land.*coordinator .*hb lane land/i);
  const landing = { startedAt: ago(1800), lastCycleAt: ago(1500), phaseAt: ago(1500), landingSince: ago(1500), intervalMs: 60000 };
  write('active.json', { release: 'test' });
  const limit = 'releases/test/archon/hornbook/.shared/check-limit.json';
  write(limit, { seconds: 1800 });
  assert.match(await show(landing), /pump may land .*own cycle/i);
  write(limit, { seconds: 600 });
  const stalled = await show(landing);
  assert.match(stalled, manual);
  assert.doesNotMatch(stalled, /pump may land/i);
  for (const change of [{ pid: process.pid + 1 }, { startedAt: ago(86400) }, { land: undefined }, { builds: undefined }, { startedAt: 'bad' }]) {
    const text = await show(change);
    assert.match(text, manual);
    assert.doesNotMatch(text, /pump may land/i);
  }
});

// DH-2880: closed landings whose check ran 10, 16 and 40 minutes: the usual time is the middle one, as visible text.
test('a running check says how long the check usually takes from three landings, and nothing from two', async t => {
  const { write, page } = fixture(t);
  const landed = (id, minutes, closedAgo, more = {}) => write(`integration/lane/${id}/lane.json`, {
    id, integration: 'main', at: ago(closedAgo + 9000), closed: ago(closedAgo), outcome: 'landed', steps: [{ task: 'DH-7', merge: head }],
    result: { head, at: ago(closedAgo + 60), timing: { setupAt: ago(closedAgo + 160 + minutes * 60), queuedAt: ago(closedAgo + 150 + minutes * 60), runningAt: ago(closedAgo + 60 + minutes * 60), finishedAt: ago(closedAgo + 60) } }, ...more,
  });
  const checking = { head, pid: process.ppid, at: ago(60), timing };
  landed('a', 40, 9000);
  landed('b', 10, 6000);
  // A dropped landing, one without times and an unreadable one count for nothing.
  landed('c', 90, 3000, { outcome: 'dropped' });
  landed('d', 90, 2000, { result: { head, at: ago(2060) } });
  write('integration/lane/e/lane.json', null);
  assert.doesNotMatch(await page({ checking }), /usual/i, 'two landings are too few');
  landed('f', 16, 1000);
  const text = await page({ checking });
  assert.match(text, /Execution 20 s Usually takes 16 min/, 'the middle time stands beside the bar, not only in its tooltip');
  assert.equal(text.match(/usually takes/gi).length, 1);
  assert.doesNotMatch(await page({ result }), /usual/i, 'a finished check has its own time');
});
