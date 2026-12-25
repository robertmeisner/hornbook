// DH-2970: hb brief says when each landed task carries more landing work than the week before, with one cause and what
// helps; hb metrics and the Metrics view give both figures per week. Landing records are written by the test and the time
// is given, so the figures are exact.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { brief, briefText } from '../src/brief.mjs';
import { statePath } from '../src/names.mjs';
import { METRICS_VIEW } from '../src/ui-metrics.mjs';
import { fixtures, git } from './backlog-helpers.mjs';

process.env.HB_FETCH_WINDOW = '0';

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

let n = 0;
// One closed landing of `tasks` tasks that ended `hoursAgo` and whose check ran `minutes` (none when it reused a build's).
function lane(hoursAgo, tasks, minutes = 0, over = {}) {
  const closed = NOW - hoursAgo * HOUR;
  const steps = Array.from({ length: tasks }, (_, i) => ({ task: `DH-${n}${i}` }));
  return { v: 1, id: `lane-${++n}`, steps, conflicts: [], landedSteps: steps.length, outcome: 'landed', at: iso(closed - 2 * HOUR), closed: iso(closed),
    result: { records: [{ name: 'test', exitCode: 0 }], timing: minutes ? { runningAt: iso(closed - MINUTE - minutes * MINUTE), finishedAt: iso(closed - MINUTE) } : null }, ...over };
}
// Landings holding `total` tasks between them, each check as long as the others, ending from `from` hours ago on.
const lanes = (count, total, minutes, from, over) => Array.from({ length: count }, (_, i) => lane(from + i / 2, Math.floor((total * (i + 1)) / count) - Math.floor((total * i) / count), minutes / count, over));
const day = (count, total, minutes = 0, over) => lanes(count, total, minutes, 1, over);
const week = (count, total, minutes = 0, over = { preparedBy: 'pump' }) => lanes(count, total, minutes, 30, over);

function projectWith(records, manifest = {}) {
  const { project } = fixtures.tasks(1);
  if (manifest.pump) fs.writeFileSync(path.join(project, 'harness.json'), JSON.stringify({ name: 'fixture', ...manifest }));
  for (const l of records) write(project, l.id, JSON.stringify(l));
  return project;
}
function write(project, id, text) {
  const file = path.join(statePath(project, 'integration/lane'), id, 'lane.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const lineOf = (project) => briefText(brief(project, { fetch: false, now: iso(NOW), archon: { runs: () => ({ runs: [] }), get: () => ({}) } }), iso(NOW)).split('\n').find((l) => l.startsWith('landing overhead:'));
const line = (records, manifest) => lineOf(projectWith(records, manifest));

test('a day of small landings that no pump made gives the line with both figures, that cause and what helps', () => {
  const found = line([...day(10, 17), ...week(10, 49)]);
  assert.match(found ?? '', /1\.7 tasks per landing/);
  assert.match(found, /4\.9/);
  assert.match(found, /no landing .*made by the pump/);
  assert.match(found, /hb pump --as <you> --land/);
});

test('a smaller fall, a cheaper task and too few landings in either period give no line', () => {
  assert.equal(line([...day(10, 33, 33 * 5.7), ...week(10, 57, 57 * 6.2)]), undefined, '3.3 against 5.7 at 5.7 against 6.2 minutes');
  assert.equal(line([...day(4, 4), ...week(10, 49)]), undefined, 'four landings in the last 24 hours');
  assert.equal(line([...day(10, 10), ...week(4, 20)]), undefined, 'four landings in the 7 days before');
  assert.equal(line([]), undefined, 'no landing at all');
});

test('the check minutes count: one and a half times as many per task give the line, an interrupted check adds its own', () => {
  const steady = [...day(5, 20, 80, { preparedBy: 'pump' }), ...week(10, 40, 160)];
  assert.equal(line(steady), undefined);
  // 40 minutes until its lane was closed make 6 minutes per task against 4.
  const cut = lane(2, 1, 0, { outcome: 'dropped', landedSteps: 0, result: null, checking: { timing: { runningAt: iso(NOW - 2 * HOUR - 40 * MINUTE) } } });
  assert.match(line([...steady, cut]) ?? '', /6\.0 check minutes per landed task.*4\.0/);
  // So do the 40 minutes of a landing that was dropped after its check failed.
  const failed = lane(2, 1, 40, { outcome: 'dropped', landedSteps: 0 });
  assert.match(line([...steady, failed]) ?? '', /6\.0 check minutes per landed task.*4\.0/);
});

test('no check before and some now gives the line, no check in either period does not, and landings without a task have no cost', () => {
  assert.match(line([...day(5, 20, 10), ...week(10, 40, 0)]) ?? '', /0\.5 check minutes per landed task/);
  assert.equal(line([...day(5, 20, 0), ...week(10, 40, 0)]), undefined);
  assert.equal(line([...day(5, 0, 50), ...week(10, 40, 160)]), undefined);
  assert.equal(line([...day(5, 20, 80), ...week(10, 0, 160)]), undefined);
});

test('the cause is the first that holds: full landings, then failed checks, then few tasks finishing close together', () => {
  const pump = { preparedBy: 'pump' };
  const fails = { ...pump, outcome: 'dropped', landedSteps: 0 };
  const failing = (l) => ({ ...l, result: { ...l.result, records: [{ name: 'test', exitCode: 1 }] } });
  const full = line([...day(10, 20, 0, pump), ...week(10, 49)], { pump: { lane: 2 } });
  assert.match(full ?? '', /pump\.lane/);
  const failed = line([...day(9, 9, 90, pump), ...lanes(3, 3, 30, 3, fails).map(failing), ...week(10, 49)]);
  assert.match(failed ?? '', /failed in 3 of 12 .*hb lane status/);
  const few = line([...day(10, 17, 100, pump), ...week(10, 49)]);
  assert.match(few ?? '', /hb task next --parallel <n>/);
});

test('a record that cannot be read makes the line say unknown and why', () => {
  const project = projectWith([...day(10, 17), ...week(10, 49)]);
  write(project, 'lane-broken', '{ "id": ');
  assert.match(lineOf(project) ?? '', /^landing overhead: unknown \(.*lane-broken/);
  // Readable, but with something else where a list belongs: the brief goes on all the same.
  for (const odd of [{ steps: {} }, { result: { records: {} } }]) {
    write(project, 'lane-broken', JSON.stringify({ ...lane(1, 1, 5), ...odd }));
    assert.match(lineOf(project) ?? '', /^landing overhead: unknown \(.*lane-broken/);
  }
});

test('from a linked worktree the brief reads the records of the main checkout', () => {
  const project = projectWith([...day(10, 17), ...week(10, 49)]);
  const linked = path.join(path.dirname(project), 'linked');
  git(project, 'worktree', 'add', '-q', '--detach', linked);
  assert.match(lineOf(linked) ?? '', /1\.7 tasks per landing/);
});

test('hb metrics gives both figures per week with their number of landings', () => {
  // The week of Monday 30 November: 6 landings with 24 tasks and 48 minutes. That of 7 December: 5 with 10 and 40, and one
  // check that failed for 10 more.
  const project = projectWith([...lanes(6, 24, 48, 7 * 24), ...lanes(5, 10, 40, 1), lane(3, 2, 10, { outcome: 'dropped', landedSteps: 0 })]);
  const result = spawnSync(process.execPath, [path.resolve('bin/hb.mjs'), 'metrics', '--by', 'week', '--since', '2026-11-30', '--until', '2026-12-14', '--json'], { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  const rows = (id) => report.projects[0].current.rows.filter((r) => r.measureId === id).map((r) => [r.dimensions.since?.slice(0, 10) ?? 'whole', r.value, r.sampleSize]);
  assert.deepEqual(rows('landing.tasks_per_landing'), [['whole', 34 / 11, 11], ['2026-11-30', 4, 6], ['2026-12-07', 2, 5]]);
  assert.deepEqual(rows('landing.check_minutes_per_task'), [['whole', 98 / 34, 11], ['2026-11-30', 2, 6], ['2026-12-07', 5, 5]]);
  for (const id of ['landing.tasks_per_landing', 'landing.check_minutes_per_task']) assert.ok(report.measures[id].definition, id);
});

test('the Metrics view shows both figures for the whole project, beside the period before', async () => {
  const KEY = 'hornbook-task.implement=claude/claude-opus-5-5 high';
  const row = (measureId, value, cohort) => ({ measureId, cohort, dimensions: {}, value, sampleSize: 7, eligibleCount: 7, sourceCoverage: 'complete' });
  const windowOf = (since, until, tasks, minutes) => ({ since, until, headline: {}, rows: [row('runs.count', 5, KEY), row('landing.tasks_per_landing', tasks, 'none'), row('landing.check_minutes_per_task', minutes, 'none')] });
  const report = { schemaVersion: 2, measures: {}, projects: [{ project: '/p', coverage: {}, cohortChange: { onlyCurrent: [], onlyPrevious: [] },
    cohorts: [{ key: KEY, workflow: 'hornbook-task', steps: [{ step: 'implement', provider: 'claude', model: 'claude-opus-5-5', class: 'frontier', effort: 'high' }] }],
    current: windowOf('2026-12-02T00:00:00.000Z', '2026-12-09T00:00:00.000Z', 1.7, 5.7), previous: windowOf('2026-11-25T00:00:00.000Z', '2026-12-02T00:00:00.000Z', 4.9, 6.2) }] };
  const project = { key: 'overhead', dir: '/nowhere' }; // one object, as the view keeps the reports of each
  let html;
  for (let i = 0; i < 100 && (html === undefined || html.includes(' data-pending>')); i++) {
    html = await METRICS_VIEW.route({ project, parts: ['p', 'overhead', 'metrics'], query: new URLSearchParams(), ctx: { now: NOW }, metrics: async () => report });
    await new Promise((resolve) => setImmediate(resolve));
  }
  const tiles = [...html.matchAll(/<div class="tile"[^>]*>([\s\S]*?)<\/div>/g)].map(([, inner]) => inner.replace(/<title>[\s\S]*?<\/title>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  assert.ok(tiles.some((t) => /^Tasks per landing 1\.7 was 4\.9 · worse/.test(t)), tiles.join('\n'));
  assert.ok(tiles.some((t) => /^Check time per landed task 5 min 42 s was 6 min 12 s · better/.test(t)), tiles.join('\n'));
});
