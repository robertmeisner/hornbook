import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { LIMITS, WORKFLOWS_VIEW } from '../src/ui-workflows.mjs';
import { duration } from '../src/ui-flow.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { MIN, writeJournal } from './ui-workflow-helpers.mjs';

const midnight = Date.parse('2026-12-01T00:00:00Z');
function row(run, workflow, verdict, minutes, cost, end) {
  const at = new Date(midnight + end).toISOString();
  return { run, workflow, verdict, at, completedAt: at, startedAt: new Date(midnight + end - minutes * MIN).toISOString(), cost };
}
const build = row('build', 'hornbook-task', 'passed', 10, 1, 0);
const extra = row('extra', 'hornbook-selftest-extra', 'failed', 30, 3, MIN);
const diagnostic = row('check', 'hornbook-selftest', 'blocked', 90, 9, 2 * MIN);
const link = '<a href="/p/shop/workflows?workflow=hornbook-selftest">1 diagnostic self-test</a>';

async function strip(t, rows, list = LIMITS.list) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-today-'));
  t.after(() => removeFolder(dir));
  writeJournal(dir, { root: dir }, rows);
  const ctx = { now: midnight + 3 * MIN, limits: { ...LIMITS, list }, ownRuns: async () => ({ runs: [] }) };
  // No matching list rows or installed definitions, so only the strip requests records.
  const query = new URLSearchParams('task=DH-9&verdict=passed&workflow=hornbook-selftest&page=3');
  const body = await WORKFLOWS_VIEW.route({ project: { dir, key: 'shop' }, parts: ['p', 'shop', 'workflows'], ctx, query });
  return body.split('<div data-live="today">')[1].split('</div>')[0];
}

test('a blocked self-test alone leaves delivery empty and links to the unpaged workflow filter', async t => {
  const html = await strip(t, [diagnostic, row('prior', 'hornbook-task', 'passed', 5, 1, -1)]);
  assert.match(html, /No delivery runs today UTC/);
  assert.ok(html.includes(link));
  assert.doesNotMatch(html, /%|median|\$/);
});

test('only exact self-tests are separate from delivery counts and medians', async t => {
  const html = await strip(t, [build, extra, diagnostic]);
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.equal(text, `2 delivery runs today UTC 50% passed ${duration(20 * MIN)} median time · 2 runs $2.00 median cost · 2 runs 1 diagnostic self-test`);
  assert.ok(html.includes(link));
});

test('the two newest delivery records get both read slots', async t => {
  const stat = t.mock.method(fs, 'statSync');
  await strip(t, [build, extra, diagnostic], 2);
  const files = stat.mock.calls.map(c => c.arguments[0]).filter(f => path.basename(f) === 'run-record.json');
  assert.deepEqual(files.map(f => path.basename(path.dirname(f))), ['extra', 'build']);
});

test('diagnostic measurements cannot fill missing delivery figures', async t => {
  const html = await strip(t, [{ ...build, record: false }, diagnostic]);
  assert.match(html, /—<\/span><\/b> median time/);
  assert.match(html, /—<\/span><\/b> median cost/);
});
