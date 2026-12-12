// DH-1960: hb metrics counts, per model cohort, the accepted tasks a repair task later linked to with hb task fixes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readCohorts } from '../src/metrics-cohorts.mjs';
import { formatMetrics, metricsReport, metricWindows, readMetricActivations, readMetricSources } from '../src/metrics.mjs';
import { buildMapping, retainRelease, stubLedger } from './metrics-cohort-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ns = (value) => BigInt(Date.parse(value)) * 1000000n;
const OPUS = 'claude/claude-opus-5-5', HAIKU = 'claude/claude-haiku-5-5';
const key = (model, work, review) => `hornbook-task.fix=${model} ${work}; hornbook-task.implement=${model} ${work}; hornbook-task.review=${model} ${review}`;
const FRONTIER = key(OPUS, 'high', 'max'), LIGHT = key(HAIKU, 'medium', 'medium');
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };

// A project whose builds ran APP-1 and APP-3 on the frontier cohort and APP-2 and APP-4 on the light one.
function project() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'later-fixes-'));
  const state = path.join(dir, '.hornbook');
  write(path.join(state, 'active.json'), { release: 'rel-frontier', history: [] });
  retainRelease(state, 'rel-frontier', { 'hornbook-task': buildMapping('claude', 'claude-opus-5-5') });
  retainRelease(state, 'rel-light', { 'hornbook-task': buildMapping('claude', 'claude-haiku-5-5', { work: 'medium', review: 'medium' }) });
  const journal = path.join(state, 'runs.jsonl');
  fs.writeFileSync(journal, '');
  [['APP-1', 'rel-frontier'], ['APP-2', 'rel-light'], ['APP-3', 'rel-frontier'], ['APP-4', 'rel-light']].forEach(([task, release], n) => {
    const artifacts = path.join(dir, 'artifacts', String(n));
    write(path.join(artifacts, 'run-record.json'), { run: `r${n}`, workflow: 'hornbook-task', startedAt: `2026-11-16T0${n}:00:00Z`, completedAt: `2026-11-16T0${n}:30:00Z`,
      nodes: { 'review-r1': 'completed' }, provenance: { release, task: `Backlog task ${task} title` } });
    fs.appendFileSync(journal, `${JSON.stringify({ run: `r${n}`, workflow: 'hornbook-task', artifacts, verdict: 'passed' })}\n`);
  });
  return dir;
}

// The accepted tasks, and repair tasks (no build, not accepted) created at `created`, each linked by a counted fixes receipt
// unless `typed`, which carries only a repair line typed into its notes.
function ledger() {
  const l = stubLedger([
    { id: 'APP-1', criteria: 1, doneAt: ns('2026-11-17T10:00:00Z') }, { id: 'APP-2', criteria: 1, doneAt: ns('2026-11-17T10:00:00Z') },
    { id: 'APP-3', criteria: 1, doneAt: ns('2026-11-18T10:00:00Z') }, { id: 'APP-4', criteria: 1, doneAt: ns('2026-11-18T10:00:00Z') },
  ]);
  const model = l.tipModel;
  for (const t of model.tasks.values()) t.meta.coordinator = 'claude:coord';
  const repairs = [
    { id: 'APP-11', repaired: 'APP-1', found: 'acceptance', created: '2026-11-17 09:00' },
    { id: 'APP-12', repaired: 'APP-2', found: 'after', created: '2026-11-19 11:00' },
    { id: 'APP-14', repaired: 'APP-2', found: 'after', created: '2026-11-24 10:00' },
    { id: 'APP-15', repaired: 'APP-4', found: 'after', created: '2026-11-21 12:00' },
    { id: 'APP-13', repaired: 'APP-3', found: 'after', created: '2026-11-20 10:00', typed: true },
  ];
  repairs.forEach(({ id, repaired, found, created, typed }, n) => {
    const notes = typed ? `- 2026-11-20: Repair of ${repaired} (found after acceptance): typed by hand` : '';
    model.tasks.set(id, { version: 'v1', meta: { id, title: `Repair ${id}`, created_date: created, coordinator: 'claude:coord', paths: ['src/a.mjs'], integration: 'main' },
      sections: { description: 'd', scope: 's', excluded: 'e', acceptance: [{ checked: false, text: 'c' }], dod: [], plan: '1. step', questions: '', notes, summary: '' } });
    if (typed) return;
    model.receipts.set(id, [{ at: '2026-11-25T00:00:00.000Z', harness: { release: 'test', scriptHash: 'test' }, repaired, found, what: 'a flaw', task: id, type: 'fixes',
      actor: { kind: 'agent', id: 'claude:coord', host: 'claude', model: 'm', session: 's' }, role: 'coordinator', file: `receipts/${id}/fixes-${n}.json`, order: n + 1 }]);
  });
  return l;
}

test('AC5: later fixes per cohort, at and after acceptance, with the median days; a typed line counts nothing and no row pools cohorts', () => {
  const dir = project();
  const l = ledger();
  let sources = readMetricSources(dir, readMetricActivations(dir));
  sources = { ...sources, ledger: l, cohorts: readCohorts(dir, { runs: sources.runs, launches: sources.launches, ledger: l }) };
  const report = metricsReport([{ project: dir, sources }], metricWindows({ since: '2026-11-15', until: '2026-11-22' }));
  const rows = report.projects[0].current.rows;
  const fixes = (cohort, found) => rows.filter((r) => r.measureId === 'quality.later_fixes' && r.cohort === cohort && r.dimensions.found === found);
  for (const cohort of [FRONTIER, LIGHT]) for (const found of ['acceptance', 'after']) assert.equal(fixes(cohort, found).length, 1, `${cohort} ${found} has one row`);
  const values = (cohort) => ['acceptance', 'after'].map((found) => { const [r] = fixes(cohort, found); return [r.value, r.eligibleCount, r.size, r.sourceCoverage]; });
  // Frontier: APP-1 repaired at acceptance, APP-3 only a typed line (no fix); light: APP-2 (two repairs, one task) and APP-4 after.
  assert.deepEqual(values(FRONTIER), [[1, 2, 'S', 'complete'], [0, 2, 'S', 'complete']]);
  assert.deepEqual(values(LIGHT), [[0, 2, 'S', 'complete'], [2, 2, 'S', 'complete']]);
  const days = (cohort) => rows.filter((r) => r.measureId === 'quality.later_fix_days' && r.cohort === cohort).map((r) => [r.value, r.sampleSize, r.eligibleCount]);
  // Light: 2, 7 and 3 whole days from DONE to the repair's creation; median 3. Frontier has no fix found after acceptance.
  assert.deepEqual(days(LIGHT), [[3, 3, 3]]);
  assert.deepEqual(days(FRONTIER), [[null, 0, 0]]);
  // Nothing pooled: every row of both measures names a cohort, and none names two.
  for (const r of rows.filter((x) => x.measureId.startsWith('quality.later_fix'))) assert.ok([FRONTIER, LIGHT, 'none'].includes(r.cohort), `${r.measureId} names one cohort`);
  assert.equal(report.measures['quality.later_fixes'].observed, 'task');
  // The text table tells the two found rows apart and counts both measures over tasks.
  const text = formatMetrics(report);
  for (const found of ['at', 'after']) assert.match(text, new RegExp(`quality\\.later_fixes \\| Found, Size \\| ${found} acceptance, S \\|`));
  assert.match(text, /quality\.later_fix_days \| Total, Size \| all tasks, S \|/);
});
