import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { flowCatalogue } from '../src/metrics-flow.mjs';
import { defaultView } from '../src/ui-metrics.mjs';
import { catalogue } from '../src/ui-workflows.mjs';
import { TEST_TMP } from './temp-root.mjs';

test('Flow links reach completion groups without current runs and show reported values and gaps', () => {
  const rows = ['wait', 'verify', 'accept'].flatMap((field, i) => ['A', 'B'].map(cohort => ({
    measureId: 'flow.landing.' + field, cohort, size: 'S', dimensions: {},
    ...(cohort === 'A' ? { value: [300000, 420000, 240000][i], sampleSize: 2, eligibleCount: 2, missingCount: 0, sourceCoverage: 'complete' }
      : { value: null, sampleSize: 0, eligibleCount: 1, missingCount: 1, sourceCoverage: 'unavailable' }),
  })));
  const current = { since: '2026-11-02', until: '2026-11-03', rows };
  const report = { measures: flowCatalogue, projects: [{ current, previous: { since: '2026-11-01', until: current.since, rows: [] } }] };
  const view = cohort => defaultView({ key: 'demo' }, report, [['since', current.since], ['until', current.until]], cohort && { cohort, group: 'Flow' });
  for (const cohort of ['A', 'B']) assert.ok(view().includes('cohort=' + cohort + '&amp;group=Flow'));
  const a = view('A');
  assert.match(a, /2026-11-02.*2026-11-03/s);
  for (const v of [300000, 420000, 240000]) assert.match(a, new RegExp(v + '.*?sample 2 of 2, missing 0', 's'));
  assert.match(view('B'), /sample 0 of 1, missing 1/);
  assert.doesNotMatch(view('B'), /300000/);
});

test('Integrate keeps its usual single-task figure and counts each shared landing once', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'catalogue-'));
  const name = 'hornbook-integrate';
  const page = () => catalogue({ dir, key: 'demo' }, [{ name, definition: { nodes: [] } }], new Map([[name, { durationMs: 120000, usd: 1 }]]));
  assert.match(page(), /Single-task.*2 min 00 s.*Shared.*not measured/s);
  const add = minutes => {
    const folder = path.join(dir, '.hornbook/integration/lane', String(minutes));
    fs.mkdirSync(folder, { recursive: true });
    const steps = Array.from({ length: minutes === 18 ? 5 : 2 }, (_, i) => ({ task: 'APP-' + i }));
    fs.writeFileSync(path.join(folder, 'lane.json'), JSON.stringify({ id: String(minutes), outcome: 'landed', steps,
      givenUp: minutes === 30 ? [steps[1]] : [], at: '2026-11-02T00:00Z', recorded: new Date(Date.UTC(2026, 10, 2, 0, minutes)).toISOString() }));
  };
  [6, 10, 30].forEach(add);
  assert.match(page(), /Shared.*not measured/);
  add(18);
  assert.match(page(), /Single-task.*2 min 00 s.*Shared.*10 min 00 s/s);
  [20, 21, 22, 23, 24, 25, 26].forEach(add);
  assert.match(page(), /Shared.*22 min 00 s/s);
});
