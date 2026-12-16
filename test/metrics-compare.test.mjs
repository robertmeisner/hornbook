import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git as ledgerGit } from '../components/backlog/lib/ledger.mjs';
import { resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { compareReport, formatChange, parseChange } from '../src/metrics-compare.mjs';
import { metricsReport, readMetricActivations, readMetricSources } from '../src/metrics.mjs';
import { buildMapping, retainRelease } from './metrics-cohort-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { preloadEnv } from './runtime-fakes.cjs';

const CLI = path.resolve('bin/hb.mjs');
const NOW = Date.parse('2026-11-30T00:00:00Z');
const ns = (value) => BigInt(Date.parse(value)) * 1000000n;
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };

function fixture(name, active = { release: 'new', history: [] }) {
  const project = path.join(TEST_TMP, name);
  const state = path.join(project, '.hornbook');
  fs.mkdirSync(state, { recursive: true });
  if (active) write(path.join(state, 'active.json'), active);
  const journal = path.join(state, 'runs.jsonl');
  fs.writeFileSync(journal, '');
  const append = (row) => fs.appendFileSync(journal, `${JSON.stringify(row)}\n`);
  // Every run starts on one retained release, so its runs share a known cohort unless a record says otherwise.
  retainRelease(state, 'rel-frontier', { 'hornbook-task': buildMapping('claude', 'claude-opus-5-5') });
  let n = 0;
  function run(id, startedAt, { workflow = 'hornbook-task', record = {}, journalRow = {} } = {}) {
    const artifacts = path.join(project, 'artifacts', String(n++));
    write(path.join(artifacts, 'run-record.json'), { run: id, workflow, startedAt, provenance: { release: 'rel-frontier' }, ...record });
    append({ run: id, workflow, artifacts, verdict: 'passed', ...journalRow });
    return artifacts;
  }
  return { project, state, journal, append, run };
}

const compare = (projects, selector, { days, by, now = NOW } = {}) => compareReport(
  projects.map((project) => ({ project, activation: readMetricActivations(project) })), parseChange(selector, days), by, now);
const total = (p, id = 'runs.count') => p.comparisons.find((c) => c.measureId === id && !Object.keys(c.dimensions).length);
const nodeUse = (node, fields = {}) => ({ node, state: 'completed', use: 'reported', input: 10, cacheRead: 0, output: 1, costUsd: null, includedIn: null, ...fields });
const usage = (...cohorts) => ({
  tokens: { run: { input: 10 * cohorts.length, cacheRead: 0, output: cohorts.length, costUsd: null }, nodes: cohorts.map(([id]) => nodeUse(id)) },
  bindings: Object.fromEntries(cohorts.map(([id, provider, requestedModel, effort]) => [id, { provider, requestedModel, effort }])),
});

// A Git ledger at `ref` holding the given files, written with plumbing only: no fetch, remote or working tree.
function ledgerAt(project, ref, files) {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  const git = (args, input) => {
    const result = spawnSync('git', args, { cwd: project, input, encoding: 'utf8', env, windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(['init', '-q']);
  const tree = git(['mktree'], Object.entries(files).map(([name, text]) => `100644 blob ${git(['hash-object', '-w', '--stdin'], text)}\t${name}\n`).join(''));
  const commit = git(['commit-tree', tree, '-m', 'ledger']);
  git(['update-ref', ref, commit]);
  return { git, commit };
}
const log = (...events) => `${events.map((event) => JSON.stringify({ option: 'x', effect: 'y', status: 'works', actor: 'claude:fixture', evidence: 'e', ...event })).join('\n')}\n`;
const ORIGIN_LEDGER = 'refs/remotes/origin/hb/backlog';

test('anchor fixture resolves each project on its own and marks missing, repeated and unreadable anchors unavailable', () => {
  const a = fixture('anchor-a', { release: 'rel-d', history: [
    { release: 'rel-a', at: '2026-11-15T09:30:00+01:00' }, { release: 'rel-b', at: '2026-11-01T00:00Z' },
    { release: 'rel-c', at: '2026-11-05T00:00Z' }, { release: 'rel-b', at: '2026-11-10T00:00Z', action: 'rollback' }, { release: 'rel-d' },
  ] });
  const b = fixture('anchor-b', null);
  const anchors = (selector) => compare([a.project, b.project], selector).projects.map((p) => [p.anchor.status, p.anchor.at ?? p.anchor.reason]);
  assert.deepEqual(anchors('release:rel-a')[0], ['available', '2026-11-15T08:30:00.000Z']);
  assert.equal(compare([a.project, b.project], 'release:rel-a').projects[0].anchor.source, 'recorded release activation');
  assert.match(anchors('release:rel-a')[1][1], /not in the recorded activation history/);
  assert.match(anchors('release:rel-b')[0][1], /appears 2 times/);
  assert.match(anchors('release:rel-d')[0][1], /no usable timestamp/);
  assert.match(anchors('release:rel-z')[0][1], /not in the recorded/);
  // An explicit date is UTC midnight; a zone-qualified instant is normalised to UTC; both apply to every project.
  assert.deepEqual(anchors('date:2026-11-15').map(([, at]) => at), ['2026-11-15T00:00:00.000Z', '2026-11-15T00:00:00.000Z']);
  assert.equal(anchors('date:2026-11-15T01:30:00.5+02:00')[0][1], '2026-11-14T23:30:00.500Z');
});

test('anchor fixture reads an archived entry first recorded date from the pinned local ledger, on the configured route', () => {
  const entries = log(
    { event: 'add', id: 'O1', date: '2026-11-10' }, { event: 'add', id: 'O2', date: '2026-11-12' },
    { event: 'archive', id: 'O2', date: '2026-11-18', reason: 'done' }, { event: 'confirm', id: 'O1', date: '2026-11-20' });
  const p = fixture('anchor-log');
  ledgerAt(p.project, ORIGIN_LEDGER, { 'optimisation.jsonl': entries });
  const none = fixture('anchor-log-none', null);
  const read = (selector) => compare([p.project, none.project], selector).projects.map((x) => x.anchor);
  assert.equal(read('optimisation:O1')[0].at, '2026-11-10T00:00:00.000Z');
  assert.equal(read('optimisation:O2')[0].at, '2026-11-12T00:00:00.000Z');
  assert.match(read('optimisation:O3')[0].reason, /O3 is not in the optimisation log/);
  // A project without a ledger gives its own reason while the other project still reports.
  assert.equal(read('optimisation:O1')[1].status, 'unavailable');
  assert.match(read('optimisation:O1')[1].reason, /no Git repository/);

  // A private route reads its own ledger and ignores a conflicting origin one.
  const priv = fixture('anchor-private');
  const bare = path.join(TEST_TMP, 'anchor-private-remote.git');
  const origin = path.join(TEST_TMP, 'anchor-private-origin.git');
  for (const dir of [bare, origin]) spawnSync('git', ['init', '--bare', '-q', dir], { windowsHide: true });
  ledgerAt(priv.project, ORIGIN_LEDGER, { 'optimisation.jsonl': log({ event: 'add', id: 'O1', date: '2026-11-01' }) });
  for (const [name, url] of [['origin', origin], ['private', bare]]) assert.equal(spawnSync('git', ['remote', 'add', name, url], { cwd: priv.project, windowsHide: true }).status, 0);
  fs.writeFileSync(path.join(priv.project, 'hornbook.json'), JSON.stringify({ workflowRemote: 'private' }));
  const route = resolveWorkflowRoute(priv.project, workflowConfig(priv.project, ledgerGit), ledgerGit);
  assert.notEqual(route.alias, 'origin');
  ledgerAt(priv.project, route.ref('hb/backlog'), { 'optimisation.jsonl': log({ event: 'add', id: 'O1', date: '2026-11-12' }) });
  assert.equal(compare([priv.project], 'optimisation:O1').projects[0].anchor.at, '2026-11-12T00:00:00.000Z');

  // A tip whose log object is not available locally gives an unavailable anchor, with no fetch and no ref or state change.
  const gone = fixture('anchor-missing-object');
  const { git, commit } = ledgerAt(gone.project, ORIGIN_LEDGER, { 'optimisation.jsonl': log({ event: 'add', id: 'O1', date: '2026-11-13' }) });
  const hash = git(['rev-parse', `${commit}:optimisation.jsonl`]);
  fs.rmSync(path.join(gone.project, '.git/objects', hash.slice(0, 2), hash.slice(2)));
  const [refsBefore, filesBefore] = [git(['for-each-ref']), fs.readdirSync(gone.project, { recursive: true }).sort()];
  assert.match(compare([gone.project], 'optimisation:O1').projects[0].anchor.reason, /not available locally/);
  assert.deepEqual([git(['for-each-ref']), fs.readdirSync(gone.project, { recursive: true }).sort()], [refsBefore, filesBefore]);
});

test('two-window fixture compares run counts either side of the 15 November anchor with sample sizes and a difference', () => {
  const f = fixture('windows');
  f.run('too-early', '2026-11-07T23:59:59.999Z');
  f.run('b1', '2026-11-08T00:00:00Z');
  f.run('b2', '2026-11-14T23:59:59.999Z');
  f.run('a1', '2026-11-15T00:00:00Z');
  f.run('a2', '2026-11-18T12:00:00Z');
  f.run('a3', '2026-11-21T23:59:59.999Z');
  f.run('at-end', '2026-11-22T00:00:00Z');
  const [p] = compare([f.project], 'date:2026-11-15').projects;
  assert.deepEqual([p.before.since, p.before.until, p.after.since, p.after.until],
    ['2026-11-08T00:00:00.000Z', '2026-11-15T00:00:00.000Z', '2026-11-15T00:00:00.000Z', '2026-11-22T00:00:00.000Z']);
  const row = total(p);
  assert.deepEqual([row.before.value, row.before.sampleSize, row.after.value, row.after.sampleSize, row.difference, row.unit],
    [2, 2, 3, 3, 1, 'runs']);
  assert.deepEqual([row.before.complete, row.after.complete, row.reason], [true, true, null]);
  const rate = total(p, 'quality.first_pass_builds');
  // A rate keeps the count it stands on: no build passed first time, so the sample alone would hide the 2 and 3 builds.
  assert.deepEqual([rate.before.sampleSize, rate.before.eligibleCount, rate.after.sampleSize, rate.after.eligibleCount], [0, 2, 0, 3]);
  // An explicit window length changes both sides: three days either side keeps one run before and one after.
  const [narrow] = compare([f.project], 'date:2026-11-15', { days: '3' }).projects;
  assert.deepEqual([narrow.before.since, narrow.after.until], ['2026-11-12T00:00:00.000Z', '2026-11-18T00:00:00.000Z']);
  assert.deepEqual([total(narrow).before.value, total(narrow).after.value, total(narrow).difference], [1, 1, 0]);
  assert.equal(formatChange(compare([f.project], 'date:2026-11-15')).split('\n').filter((l) => /^runs\.count \| [^|]+ \| Total \| all runs/.test(l))
    .map((l) => l.replace(/^runs\.count \| [^|]+ \|/, 'runs.count |')).join(''),
    'runs.count | Total | all runs | runs | 2 | 2 | complete | 3 | 3 | complete | +1 | ');
});

test('catalogue parity fixture matches the ordinary report for the same two windows and grouping', () => {
  const f = fixture('parity');
  f.run('start', '2026-11-08T00:00:00Z', { record: usage(['implement', 'p', 'm', 'high']) });
  f.run('b1', '2026-11-10T08:00:00Z', { record: { nodes: { 'review-r1': 'completed' }, ...usage(['implement', 'p', 'm', 'high']) } });
  f.run('a1', '2026-11-16T08:00:00Z', { record: { nodes: { 'review-r1': 'completed', 'review-r2': 'completed' }, ...usage(['implement', 'p', 'm', 'high'], ['review', 'q', 'n', 'max']) } });
  f.run('a2', '2026-11-17T08:00:00Z', { journalRow: { verdict: 'blocked' } });
  f.append({ run: 'paused', workflow: 'hornbook-task', verdict: 'paused', at: '2026-11-17T09:00:00Z' });
  const change = parseChange('date:2026-11-15');
  for (const by of [undefined, 'day', 'week']) {
    const [p] = compareReport([{ project: f.project, activation: readMetricActivations(f.project) }], change, by, NOW).projects;
    const ordinary = metricsReport([{ project: f.project, sources: readMetricSources(f.project) }],
      { current: [ns('2026-11-15'), ns('2026-11-22')], previous: [ns('2026-11-08'), ns('2026-11-15')] }, by).projects[0];
    // The dashboard's headline (DH-1264), the spend per completed task (DH-2143) and the tasks with a carried step beside the rest
    // (DH-2266) are members of the ordinary report only; every other member matches.
    const plain = ({ headline, spendPerTask, carriedTasks, ...window }) => window; // eslint-disable-line no-unused-vars
    assert.deepEqual(p.before, plain(ordinary.previous));
    assert.deepEqual(p.after, plain(ordinary.current));
  }
  const [p] = compare([f.project], 'date:2026-11-15').projects;
  const families = new Set(p.before.rows.map((r) => r.measureId.split('.')[0]));
  for (const family of ['runs', 'flow', 'quality', 'reliability', 'task', 'step', 'model']) assert.ok(families.has(family), family);
});

test('bucket fixture compares a shared bucket only when both clipped spans are equally long', () => {
  const f = fixture('buckets');
  f.run('b0', '2026-11-08T00:00:00Z');
  f.run('b1', '2026-11-15T00:30:00Z');
  f.run('a1', '2026-11-15T01:30:00Z');
  f.run('a2', '2026-11-15T13:00:00Z');
  const day = (selector) => compare([f.project], selector, { by: 'day', days: '1' }).projects[0];
  const bucket = (p) => p.comparisons.filter((c) => c.measureId === 'runs.count' && c.bucket);
  // A 01:00 anchor splits 15 November into one hour before and 23 hours after.
  const [unequal] = bucket(day('date:2026-11-15T01:00:00Z')).filter((c) => c.bucket.before && c.bucket.after);
  assert.equal(unequal.difference, null);
  assert.match(unequal.reason, /spans differ/);
  // A noon anchor splits it into two halves, so the shared bucket has a difference.
  const [equal] = bucket(day('date:2026-11-15T12:00:00Z')).filter((c) => c.bucket.before && c.bucket.after);
  assert.equal(equal.bucket.before.until, equal.bucket.after.since);
  assert.equal(equal.reason, null);
});

test('missing-record fixture keeps the observed sample of a partly observed window and withholds the difference', () => {
  const f = fixture('missing');
  f.run('b1', '2026-11-08T00:00:00Z');
  f.run('b2', '2026-11-10T00:00:00Z');
  f.run('a1', '2026-11-15T00:00:00Z');
  f.run('a2', '2026-11-16T00:00:00Z');
  // The report runs on 18 November: the after window is observed only up to that instant.
  const [partial] = compare([f.project], 'date:2026-11-15', { now: Date.parse('2026-11-18T00:00:00Z') }).projects;
  assert.deepEqual([total(partial).after.value, total(partial).after.sampleSize, total(partial).after.observed, total(partial).after.complete], [2, 2, false, false]);
  assert.equal(total(partial).before.complete, true);
  assert.equal(total(partial).difference, null);
  assert.match(total(partial).reason, /after evidence incomplete/);
  assert.match(formatChange(compare([f.project], 'date:2026-11-15', { now: Date.parse('2026-11-18T00:00:00Z') })), /outside observed bounds/);
  // History that begins after the before window starts cannot show that no earlier run existed.
  const late = fixture('missing-start');
  late.run('b1', '2026-11-10T00:00:00Z');
  late.run('a1', '2026-11-15T00:00:00Z');
  assert.equal(total(compare([late.project], 'date:2026-11-15').projects[0]).before.observed, false);
  // A record that cannot be read leaves a gap in both windows: the count stays known but partial.
  fs.writeFileSync(path.join(f.run('broken', '2026-11-16T00:00:00Z'), 'run-record.json'), 'PRIVATE_RECORD');
  const [gap] = compare([f.project], 'date:2026-11-15').projects;
  assert.deepEqual([total(gap).after.value, total(gap).after.sourceCoverage, total(gap).after.complete, total(gap).difference], [2, 'partial', false, null]);
  assert.doesNotMatch(JSON.stringify(gap), /PRIVATE_RECORD/);
});

test('model cohort fixture pairs only identical recorded cohorts and leaves distinct models descriptive', () => {
  const f = fixture('models');
  const same = { review: { provider: 'deepseek', model: 'flash', effort: 'max' } };
  retainRelease(f.state, 'rel-a', { 'hornbook-task': { implement: { provider: 'anthropic', model: 'opus-x', effort: 'high' }, ...same } });
  retainRelease(f.state, 'rel-b', { 'hornbook-task': { implement: { provider: 'openai', model: 'sol-y', effort: 'high' }, ...same } });
  const a = usage(['implement', 'anthropic', 'opus-x', 'high'], ['review', 'deepseek', 'flash', 'max']);
  const b = usage(['implement', 'openai', 'sol-y', 'high'], ['review', 'deepseek', 'flash', 'max']);
  f.run('start', '2026-11-08T00:00:00Z', { record: { ...a, provenance: { release: 'rel-a' } } });
  f.run('same', '2026-11-09T00:00:00Z', { record: { ...a, provenance: { release: 'rel-a' } } });
  f.run('a1', '2026-11-16T00:00:00Z', { record: { ...b, provenance: { release: 'rel-b' } } });
  f.run('a2', '2026-11-17T00:00:00Z', { record: { ...a, provenance: { release: 'rel-a' } } });
  f.run('a3', '2026-11-18T00:00:00Z', { record: { ...a, provenance: { release: 'rel-a' } } });
  const [p] = compare([f.project], 'date:2026-11-15').projects;
  const rows = p.comparisons.filter((c) => c.measureId === 'model.input' && c.dimensions.provider);
  const by = (provider, cohort) => rows.find((c) => c.dimensions.provider === provider && c.cohort.includes(cohort));
  // The openai cohort exists on the after side only: a cohort change, never a difference against another cohort.
  assert.equal(by('openai', 'openai/sol-y').difference, null);
  assert.match(by('openai', 'openai/sol-y').reason, /cohort change/);
  // The same cohort on both sides pairs, and its rows keep the recorded provider, model and effort: the class is shown.
  assert.equal(by('deepseek', 'anthropic/opus-x').difference, 0);
  assert.deepEqual(by('deepseek', 'anthropic/opus-x').model, { class: 'deepseek flash', beforeEffort: 'max', afterEffort: 'max' });
  assert.match(formatChange(compare([f.project], 'date:2026-11-15')), /model\.input \| [^|]*openai\/sol-y[^|]* \| Model \| openai sol-y effort high .*difference unavailable: cohort change/);
});

const invoke = (project, args, env = {}) => spawnSync(process.execPath, [CLI, 'metrics', ...args], { cwd: project, encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true });

test('CLI prints the same rows as text and JSON, takes an explicit window length and continues past an unavailable anchor', () => {
  const f = fixture('cli', { release: 'rel-1', history: [{ release: 'rel-1', at: '2026-11-15T00:00:00Z' }] });
  const other = fixture('cli-other', null);
  f.run('b1', '2026-11-12T00:00:00Z');
  f.run('a1', '2026-11-15T00:00:00Z');
  f.run('a2', '2026-11-16T00:00:00Z');
  const clock = path.join(TEST_TMP, 'compare-clock.cjs');
  fs.writeFileSync(clock, `Object.defineProperty(performance, 'timeOrigin', { value: ${NOW} });`);
  const env = preloadEnv(clock);
  const args = ['--change', 'release:rel-1', '--window-days', '3', '--project', f.project, '--project', other.project];
  const json = invoke(f.project, [...args, '--json'], env);
  assert.equal(json.status, 0, json.stderr);
  const report = JSON.parse(json.stdout);
  assert.deepEqual(report.change, { selector: 'release:rel-1', windowDays: 3 });
  assert.deepEqual(report.projects.map((p) => p.anchor.status), ['available', 'unavailable']);
  const row = total(report.projects[0]);
  assert.deepEqual([row.before.value, row.after.value, row.difference], [1, 2, 1]);
  const text = invoke(f.project, args, env);
  assert.equal(text.status, 0, text.stderr);
  assert.equal(text.stdout.trimEnd(), formatChange(report));
  assert.match(text.stdout, /^Anchor \| 2026-11-15T00:00:00\.000Z \| recorded release activation$/m);
  assert.match(text.stdout, /^Anchor \| unavailable \| release rel-1 is not in the recorded activation history$/m);
  assert.match(text.stdout, /^runs\.count \| [^|]+ \| Total \| all runs \| runs \| 1 \| 1 \| complete \| 2 \| 2 \| complete \| \+1 \| $/m);
});

test('CLI rejects malformed selectors, bad window lengths and flag combinations before reading any project', () => {
  const f = fixture('cli-reject');
  for (const [args, error] of [
    [['--change', 'release:'], /--change release:/],
    [['--change', 'release:a b'], /--change release:/],
    [['--change', 'optimisation:12'], /--change optimisation:/],
    [['--change', 'optimisation:O0'], /--change optimisation:/],
    [['--change', 'sprint:4'], /--change must be/],
    [['--change', 'date:2026-02-30'], /--change date:/],
    [['--change', 'date:2026-11-15T10:00'], /--change date:/],
    [['--change', 'date:+275760-09-13'], /representable/],
    [['--change', 'date:2026-11-15', '--window-days', '0'], /--window-days/],
    [['--change', 'date:2026-11-15', '--window-days', '1.5'], /--window-days/],
    [['--change', 'date:2026-11-15', '--window-days', '-3'], /--window-days/],
    [['--change', 'date:2026-11-15', '--window-days', '99999999999'], /representable/],
    [['--change', 'date:2026-11-15', '--since', '2026-11-01'], /cannot be combined/],
    [['--change', 'date:2026-11-15', '--until', '2026-11-01'], /cannot be combined/],
    [['--window-days', '3'], /--window-days needs --change/],
    [['--change', 'date:2026-11-15', '--by', 'month'], /--by/],
  ]) {
    const result = invoke(f.project, args);
    assert.notEqual(result.status, 0, args.join(' '));
    assert.equal(result.stdout, '', args.join(' '));
    assert.match(result.stderr, error, args.join(' '));
  }
  // The window around a recorded activation is checked per project: one outside the date range is unavailable, not fatal.
  const edge = fixture('cli-edge', { release: 'r', history: [{ release: 'r', at: '2026-11-15T00:00:00Z' }] });
  const result = invoke(edge.project, ['--change', 'release:r', '--window-days', '99999999', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(JSON.parse(result.stdout).projects[0].anchor.reason, /representable/);
});
