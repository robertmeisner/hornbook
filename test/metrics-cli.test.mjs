import assert from 'node:assert/strict';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { nodeProgram, preloadEnv } from './runtime-fakes.cjs';

const CLI = path.resolve('bin/hb.mjs');
const current = ['--since', '2026-11-01T12:00Z', '--until', '2026-11-04T13:00+01:00'];
const start = '2026-11-01T12:00:00.000Z';
const end = '2026-11-04T12:00:00.000Z';
const preceding = '2026-10-29T12:00:00.000Z';
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
function fixture(name, layout = '.hornbook', active = { release: 'new', history: [] }) {
  const project = path.join(TEST_TMP, name);
  const state = path.join(project, layout);
  fs.mkdirSync(state, { recursive: true });
  if (active) write(path.join(state, 'active.json'), active);
  const journal = path.join(state, 'runs.jsonl');
  fs.writeFileSync(journal, '');
  const append = (row) => fs.appendFileSync(journal, `${JSON.stringify(row)}\n`);
  function run(id, startedAt, { workflow = 'harness-task', journalRow = {}, record = {} } = {}) {
    const artifacts = fs.mkdtempSync(path.join(TEST_TMP, 'metrics-record-'));
    write(path.join(artifacts, 'run-record.json'), { run: id, workflow, startedAt, ...record });
    const row = { run: id, workflow, artifacts, verdict: 'passed', ...journalRow };
    append(row);
    return row;
  }
  return { project, state, journal, append, run };
}
function invoke(project, args, env = {}) {
  return spawnSync(process.execPath, [CLI, 'metrics', ...args], {
    cwd: project, encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true,
  });
}
// A source-only reference even when test:bin redirects direct CLI starts to the executable.
function source(project, setup = '', env = {}, after = '') {
  const script = path.join(TEST_TMP, 'metrics-source.mjs');
  fs.writeFileSync(script, `${setup}\nawait import(${JSON.stringify(pathToFileURL(CLI).href)});\n${after}`);
  return spawnSync(nodeProgram(), [script, 'metrics', ...current, '--json'], {
    cwd: project, encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true,
  });
}
function success(result) {
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
const json = (project, ...args) => JSON.parse(success(invoke(project, [...args, '--json'])));
// DH-1162 adds flow.* rows and DH-1165 reliability rows to every window; the tests in this file cover the runs.count rows.
const runRows = (window) => window.rows.filter(row => row.measureId === 'runs.count');
const rows = (window) => runRows(window).map(({ dimensions, value }) => [dimensions, value]);

test('window fixture counts starts once in adjacent UTC windows and clips day and Monday-week rows', () => {
  const f = fixture('windows');
  f.run('previous', preceding);
  const boundary = f.run('boundary', start, { journalRow: { verdict: 'blocked' } });
  f.append({ ...boundary, verdict: 'passed' });
  f.run('monday', '2026-11-02T07:00:00Z', { workflow: 'custom-workflow' });
  f.run('end', end);
  f.append({ run: 'launch-only', workflow: 'hornbook-task', launch: 'launch', at: start });
  f.run('paused', start, { record: { verdict: 'paused' }, journalRow: { verdict: 'paused' } });
  const day = json(f.project, ...current, '--by', 'day');
  assert.equal(day.schemaVersion, 2);
  const [p] = day.projects;
  assert.deepEqual([p.current.since, p.current.until, p.previous.since, p.previous.until], [start, end, preceding, start]);
  const expectedDay = [
    [{}, 2], [{ workflow: 'custom-workflow' }, 1], [{ workflow: 'hornbook-task' }, 1],
    [{ since: start, until: '2026-11-02T00:00:00.000Z' }, 1],
    [{ since: '2026-11-02T00:00:00.000Z', until: '2026-11-03T00:00:00.000Z' }, 1],
  ];
  assert.deepEqual(rows(p.current), expectedDay);
  assert.deepEqual(rows(p.previous), [
    [{}, 1], [{ workflow: 'hornbook-task' }, 1], [{ since: preceding, until: '2026-10-30T00:00:00.000Z' }, 1],
  ]);
  const [week] = json(f.project, ...current, '--by', 'week').projects;
  assert.deepEqual(rows(week.current), [
    ...expectedDay.slice(0, 3),
    [{ since: start, until: '2026-11-02T00:00:00.000Z' }, 1],
    [{ since: '2026-11-02T00:00:00.000Z', until: end }, 1],
  ]);
  assert.deepEqual(rows(week.previous), [[{}, 1], [{ workflow: 'hornbook-task' }, 1], [{ since: preceding, until: start }, 1]]);
  const out = success(invoke(f.project, [...current, '--by', 'day']));
  const table = out.split('\n').filter(line => line.startsWith('runs.count | '));
  assert.deepEqual(table, [p.current, p.previous].flatMap(window => runRows(window).map(row => {
    const d = row.dimensions;
    const scope = d.workflow ? `Workflow | ${d.workflow}` : d.since ? `UTC bucket | ${d.since} to ${d.until}` : 'Total | all runs';
    return `runs.count | ${scope} | ${row.value} | ${row.sampleSize} | ${row.eligibleCount} | complete`;
  })));
});

test('project fixture scopes shared IDs to each canonical checkout and reads both layouts', () => {
  const a = fixture('project-a');
  const b = fixture('project-b', '.harness');
  a.run('shared', start);
  b.run('shared', start);
  b.run('second', start);
  const alias = path.join(TEST_TMP, 'project-a-alias');
  fs.symlinkSync(a.project, alias, 'junction');
  const result = json(TEST_TMP, ...current, '--project', a.project, '--project', b.project, '--project', alias);
  assert.deepEqual(result.projects.map(p => [p.project, p.current.rows[0].value]), [[a.project, 1], [b.project, 2]]);
});

test('release fixture uses starting provenance and leaves check-time-only or conflicting bindings unattributed', () => {
  const f = fixture('releases', '.hornbook', {
    release: 'new', history: [{ release: 'old', at: '2026-10-30T00:00Z' }, { release: 'new', at: '2026-11-02T00:00Z' }],
  });
  f.run('old', start, { record: { provenance: { release: 'old' } }, journalRow: { release: 'old', at: '2026-11-03T00:00Z' } });
  f.run('unknown', start, { journalRow: { release: 'new', at: '2026-11-03T00:00Z' } });
  const out = success(invoke(f.project, [...current, '--by', 'release']));
  assert.match(out, /^runs\.count \| Release \| old \| 1 \|/m);
  assert.match(out, /^runs\.count \| Release \| unattributed \| 1 \|/m);
  f.run('conflict', start, { record: { provenance: { release: 'old' } }, journalRow: { release: 'new' } });
  f.append({ run: 'bound-at-launch', workflow: 'hornbook-task', deliveryLaunch: { release: 'old' } });
  f.run('bound-at-launch', start, { journalRow: { release: 'new' } });
  f.append({ run: 'conflicting-launch', workflow: 'hornbook-task', deliveryLaunch: { release: 'new' } });
  f.run('conflicting-launch', start, { record: { provenance: { release: 'old' } } });
  const [p] = json(f.project, ...current, '--by', 'release').projects;
  assert.deepEqual(rows(p.current).slice(2), [[{ release: 'old' }, 2], [{ release: null }, 3]]);
});

test('coverage distinguishes observed zero, unavailable results and known counts with gaps', () => {
  const f = fixture('coverage', '.hornbook', { release: 'new', history: [null] });
  const read = () => json(f.project, ...current).projects[0];
  assert.equal(read().current.rows[0].value, 0);
  fs.unlinkSync(f.journal);
  assert.equal(read().current.rows[0].value, null);
  assert.equal(read().coverage.journal.status, 'missing');
  fs.writeFileSync(f.journal, 'PRIVATE_DIAGNOSTIC{\n');
  const bad = f.run('corrupt', start);
  fs.writeFileSync(path.join(bad.artifacts, 'run-record.json'), 'PRIVATE_ARTIFACT');
  f.run('mismatch', start, { record: { run: 'another' } });
  f.run('workflow-mismatch', start, { record: { workflow: 'wrong-workflow' } });
  f.run('pause-overwrite', start, { record: { verdict: 'paused', attempt: 2 }, journalRow: { attempt: 1 } });
  f.append({ run: 'missing', workflow: 'hornbook-task', verdict: 'blocked' });
  f.run('no-start', null);
  fs.mkdirSync(path.join(f.state, 'unreferenced'));
  write(path.join(f.state, 'unreferenced/run-record.json'), { startedAt: start, workflow: 'unreferenced' });
  let p = read();
  assert.equal(p.current.rows[0].value, null);
  assert.equal(p.current.rows[0].sampleSize, 0);
  assert.equal(p.current.rows[0].eligibleCount, null);
  assert.equal(p.coverage.journal.invalid, 1);
  assert.deepEqual(p.coverage.runRecords, { missing: 1, invalid: 2, mismatched: 3 });
  assert.equal(p.coverage.activations.invalid, 1);
  f.run('known', start);
  p = read();
  assert.equal(p.current.rows[0].value, 1);
  assert.equal(p.current.rows[0].sourceCoverage, 'partial');
  assert.equal(p.current.rows[0].eligibleCount, null);
  for (const args of [[], ['--json']]) {
    assert.doesNotMatch(success(invoke(f.project, [...current, ...args])), /PRIVATE_|wrong-workflow|unreferenced/);
  }
});

test('default bounds are seven days ending at invocation time and invalid inputs are refused', () => {
  const f = fixture('bounds');
  const clock = path.join(TEST_TMP, 'metrics-clock.cjs');
  fs.writeFileSync(clock, `
    Object.defineProperty(performance, 'timeOrigin', { value: ${Date.parse(end)} });
    Date.now = () => ${Date.parse(end) + 1000};
  `);
  const result = invoke(f.project, ['--json'], preloadEnv(clock));
  const [p] = JSON.parse(success(result)).projects;
  assert.equal(p.current.until, end);
  assert.equal(Date.parse(p.current.until) - Date.parse(p.current.since), 7 * 86400000);
  assert.equal(p.previous.until, p.current.since);
  assert.equal(Date.parse(p.previous.until) - Date.parse(p.previous.since), 7 * 86400000);
  assert.equal(json(f.project, '--until', '2026-11-04').projects[0].current.since, '2026-10-28T00:00:00.000Z');
  for (const [args, error] of [
    [['--since', '2026-02-30'], /--since/],
    [['--until', '2026-11-04T12:00'], /--until/],
    [['--since', '2026-11-04', '--until', '2026-11-04'], /range/],
    [['--since=-271821-04-20', '--until', '2026-11-04'], /preceding/],
    [['--by', 'month'], /--by/],
    [['--project', path.join(f.project, 'absent')], /project/],
    [['--project', f.journal], /project/],
    [['--project', TEST_TMP], /no Hornbook project/],
  ]) {
    const result = invoke(f.project, args);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, error);
  }
});

function initGit(f) {
  const fixtureTrace = path.join(TEST_TMP, path.basename(f.project) + '-git-trace');
  // DH-1589: the commit would start Git's detached auto maintenance, whose objects/maintenance.lock can vanish mid-snapshot().
  for (const args of [['init', '-q'], ['-c', 'maintenance.auto=false', '-c', 'gc.auto=0', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture']]) {
    const git = spawnSync('git', args, { cwd: f.project, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_TRACE2_EVENT: fixtureTrace } });
    assert.equal(git.status, 0, git.stderr);
  }
  const children = fs.readFileSync(fixtureTrace, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    .filter(e => e.event === 'child_start').map(e => e.argv.join(' '));
  assert.ok(!children.some(argv => argv.includes('maintenance')), `fixture git starts a maintenance child: ${children.join('; ')}`);
}

test('read-boundary fixture works offline and checks each checkout without writing', () => {
  const f = fixture('offline', '.hornbook', { release: 'older', builder: { version: '0.0.1' }, history: [] });
  const gated = fixture('gated', '.harness', { release: 'future', builder: { version: '999.0.0' }, history: [] });
  f.run('one', start);
  initGit(f);
  const user = path.join(TEST_TMP, 'metrics-user');
  fs.mkdirSync(user);
  const binaries = path.join(TEST_TMP, 'metrics-bin');
  fs.mkdirSync(binaries);
  const gitName = process.platform === 'win32' ? 'git.exe' : 'git';
  const gitPath = (process.env.PATH ?? '').split(path.delimiter)
    .map(dir => path.join(dir, gitName)).find(file => fs.existsSync(file));
  assert.ok(gitPath, 'git is on PATH for this test');
  const isolatedGit = path.join(binaries, gitName);
  try { fs.symlinkSync(gitPath, isolatedGit); }
  catch { fs.copyFileSync(gitPath, isolatedGit); }
  const proc = path.join(TEST_TMP, 'metrics-proc');
  const pid = path.join(proc, '3456');
  fs.mkdirSync(pid, { recursive: true });
  fs.writeFileSync(path.join(pid, 'cmdline'), 'codex\0');
  fs.writeFileSync(path.join(pid, 'stat'), '3456 (codex) S 1');
  const offline = path.join(TEST_TMP, 'offline.cjs');
  fs.writeFileSync(offline, "require('node:net').Socket.prototype.connect = () => { throw Error('network unavailable'); };");
  const env = { HB_HOME: user, HB_PROC_ROOT: proc, HB_PROC_START: '3456', PATH: binaries,
    ...preloadEnv(offline), GIT_ALLOW_PROTOCOL: '', GIT_TRACE: path.join(f.state, 'git-trace'),
    GIT_TRACE2_EVENT: path.join(user, 'git-trace-events'), HB_PASS_OLD_RELEASE: undefined };
  // DH-1924: the one write allowed is the kept metrics reads of the run files, under <git common dir>/hb/cache/.
  const kept = path.join('.git', 'hb', 'cache', 'metrics-runs-1.json');
  const snapshot = () => [f.project, gated.project, user].map(dir =>
    fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => !(kept + path.sep).startsWith(path.relative(dir, path.join(e.parentPath, e.name)) + path.sep)).map(e => {
      const file = path.join(e.parentPath, e.name);
      return [path.relative(dir, file), e.isFile() ? fs.readFileSync(file).toString('hex') : null];
    }).sort());
  const cache = path.join(f.project, kept);
  assert.equal(fs.existsSync(cache), false);
  const before = snapshot();
  const ok = invoke(f.project, [...current, '--json'], env);
  assert.equal(JSON.parse(success(ok)).projects[0].current.rows[0].value, 1);
  assert.match(ok.stderr, /newer hb is available/);
  const saved = fs.readFileSync(cache, 'utf8');
  const entry = JSON.parse(saved).runs.one;
  assert.ok(Array.isArray(entry.value.steps));
  assert.match(JSON.parse(entry.key)[0], /^[a-f0-9]{64}$/);
  // A miss rewrites compact JSON, losing this harmless marker.
  fs.writeFileSync(cache, saved + '\n');
  assert.deepEqual(JSON.parse(success(invoke(f.project, [...current, '--json'], env))), JSON.parse(ok.stdout));
  assert.equal(fs.readFileSync(cache, 'utf8'), saved + '\n');
  fs.unlinkSync(cache);
  assert.deepEqual(JSON.parse(success(source(f.project, '', env))), JSON.parse(ok.stdout));
  assert.equal(JSON.parse(fs.readFileSync(cache)).runs.one.key, entry.key);
  const refused = invoke(f.project, [...current, '--project', gated.project, '--project', f.project], env);
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /this hb is older/);
  const override = invoke(f.project, current, { ...env, HB_PASS_OLD_RELEASE: '1' });
  assert.equal(override.status, 1);
  assert.equal(override.stdout, '');
  assert.match(override.stderr, /HB_PASS_OLD_RELEASE.*cannot be used/);
  assert.deepEqual(snapshot(), before);
  assert.ok(fs.existsSync(path.join(f.project, kept)), 'the metrics read kept its run reads');
});

test('sources retain launch, status and activation times without filling missing timestamps', async () => {
  const { readMetricSources } = await import('../src/metrics.mjs');
  const f = fixture('observations', '.harness', {
    release: 'new', history: [{ release: 'old', at: start }, { release: 'new' }],
  });
  f.append({ run: 'one', workflow: 'harness-task', launch: 'name', at: start });
  f.append({ run: 'one', workflow: 'hornbook-task', verdict: 'paused', at: '2026-11-03T01:00+01:00', diagnostic: 'private' });
  f.append({ run: 'two', workflow: 'custom-workflow', launch: 'name', state: 'starting' });
  const { runs, launches, statuses, activations, coverage } = readMetricSources(f.project);
  assert.deepEqual(runs, []);
  const ns = value => BigInt(Date.parse(value)) * 1000000n;
  assert.deepEqual(launches, [
    { run: 'one', workflow: 'hornbook-task', at: ns(start), attempt: null, release: null },
    { run: 'two', workflow: 'custom-workflow', at: null, attempt: null, release: null },
  ]);
  assert.deepEqual(statuses, [
    { run: 'one', workflow: 'hornbook-task', at: ns('2026-11-03T00:00Z'), attempt: null, status: null, verdict: 'paused' },
    { run: 'two', workflow: 'custom-workflow', at: null, attempt: null, status: 'starting', verdict: null },
  ]);
  assert.deepEqual(activations, [{ release: 'old', at: ns(start) }, { release: 'new', at: null }]);
  assert.equal(coverage.journal.unknownTimes, 1);
  assert.deepEqual(coverage.activations, { status: 'partial', invalid: 1 });
  const retained = fixture('retained-only', '.harness', null);
  retained.run('old-record', preceding, { journalRow: { verdict: 'blocked' } });
  retained.run('old-record', start, { record: { run: undefined } });
  assert.equal(readMetricSources(retained.project).runs[0].verdict, 'passed');
  const [p] = json(retained.project, ...current).projects;
  assert.equal(p.current.rows[0].value, 1);
  assert.equal(p.coverage.activations.status, 'missing');
});

test('final verdicts survive paused status and malformed journal updates', async () => {
  const { readMetricSources } = await import('../src/metrics.mjs');
  const f = fixture('verdicts');
  const stopped = f.run('stopped', start, {
    journalRow: { verdict: 'blocked' }, record: { verdict: 'blocked', status: 'paused' },
  });
  f.append({ ...stopped, verdict: 'unrecognized' });
  f.run('unknown', start, { journalRow: { verdict: 'unrecognized' } });
  const { runs, coverage } = readMetricSources(f.project);
  assert.equal(coverage.journal.invalid, 2);
  assert.deepEqual(runs.map(({ run, verdict }) => [run, verdict]), [['stopped', 'blocked']]);
});

test('a pre-spawn profile intent is a valid journal row, so coverage stays complete', async () => {
  const { readMetricSources } = await import('../src/metrics.mjs');
  const f = fixture('prelaunch-profile');
  f.append({ launchPending: 'launch-1', workflow: 'profile-demo', profile: { id: 'work', variant: 'a'.repeat(64), source: 'b'.repeat(64) }, at: start });
  const { coverage } = readMetricSources(f.project);
  assert.equal(coverage.journal.invalid, 0);
});

test('conflicting launch workflows and shared ID-less artifacts leave coverage gaps', async () => {
  const { readMetricSources } = await import('../src/metrics.mjs');
  const f = fixture('conflicting-bindings');
  f.append({ run: 'conflicting', workflow: 'another-workflow', deliveryLaunch: { release: 'wrong' } });
  f.run('conflicting', start);
  const legacy = f.run('legacy-1', start, { record: { run: undefined } });
  const alias = path.join(TEST_TMP, 'legacy-alias');
  fs.symlinkSync(legacy.artifacts, alias, 'junction');
  f.append({ ...legacy, run: 'legacy-2', artifacts: alias });
  const { runs, coverage } = readMetricSources(f.project);
  assert.deepEqual(runs.map(({ run, release }) => [run, release]), [['conflicting', null]]);
  assert.equal(coverage.journal.invalid, 1);
  assert.equal(coverage.runRecords.mismatched, 2);
});

test('foreground launch rows preserve missing observation times', async () => {
  const { readMetricSources } = await import('../src/metrics.mjs');
  const f = fixture('foreground-launches');
  f.append({ run: 'task', workflow: 'hornbook-task', task: 'APP-1' });
  f.append({ run: 'config', workflow: 'custom', claudeConfig: { dir: 'private' } });
  f.run('final-with-config', start, { journalRow: { claudeConfig: { dir: 'private' } } });
  const { launches } = readMetricSources(f.project);
  assert.deepEqual(launches.map(({ run, at }) => [run, at]), [['task', null], ['config', null]]);
});

test('sub-millisecond windows preserve exact bounds and starts', () => {
  const f = fixture('precise');
  f.run('before', '2026-11-01T12:00:00.000Z');
  f.run('included', '2026-11-01T12:00:00.0005Z');
  f.run('excluded-end', '2026-11-01T12:00:00.0009Z');
  const [p] = json(f.project, '--since', '2026-11-01T13:00:00.0001+01:00',
    '--until', '2026-11-01T12:00:00.0009Z', '--by', 'day').projects;
  assert.deepEqual([p.current.since, p.current.until, p.previous.since, p.previous.until], [
    '2026-11-01T12:00:00.0001Z', '2026-11-01T12:00:00.0009Z',
    '2026-11-01T11:59:59.9993Z', '2026-11-01T12:00:00.0001Z',
  ]);
  assert.equal(p.current.rows[0].value, 1);
  assert.equal(p.previous.rows[0].value, 1);
  assert.deepEqual(runRows(p.current).at(-1).dimensions, { since: p.current.since, until: p.current.until });
});

// DH-1331: plain reports and views read only the runs that finished since the previous window opened.
const old = '2026-10-20T00:00:00.000Z';
test('a run that finished before the previous window is not read, so its invalid record leaves no gap', () => {
  const f = fixture('bounded-read');
  f.run('in-window', start, { journalRow: { at: '2026-11-02T00:00Z' } });
  const stale = f.run('stale', old, { journalRow: { at: '2026-10-20T01:00Z' } });
  fs.writeFileSync(path.join(stale.artifacts, 'run-record.json'), 'not json');
  const [p] = json(f.project, ...current).projects;
  assert.equal(p.coverage.runRecords.invalid, 0);
  assert.equal(p.current.rows[0].value, 1);
});

test('window rows and the class-ladder view are the same read with and without the bound', async () => {
  const { metricsReport, metricWindows, readMetricSources } = await import('../src/metrics.mjs');
  const { parseView, viewReport } = await import('../src/metrics-cohorts.mjs');
  const f = fixture('bounded-equivalence');
  f.run('early-build', old, { journalRow: { at: '2026-10-20T01:00Z', task: 'APP-1' } });
  f.run('late-build', start, { journalRow: { at: '2026-11-02T00:00Z', task: 'APP-1' } });
  f.run('other-old', old, { journalRow: { at: '2026-10-20T02:00Z', task: 'APP-2' } });
  f.run('previous-window', preceding, { journalRow: { at: '2026-10-30T00:00Z', task: 'APP-3' } });
  const windows = metricWindows({ since: current[1], until: current[3] });
  const read = since => [{ project: f.project, sources: readMetricSources(f.project, undefined, { since }) }];
  const [all, bounded] = [read(undefined), read(windows.previous[0])];
  assert.ok(bounded[0].sources.runs.some(run => run.run === 'early-build'), 'a kept task keeps its earlier build');
  const [a, b] = [metricsReport(all, windows).projects[0], metricsReport(bounded, windows).projects[0]];
  assert.deepEqual(b.current.rows, a.current.rows);
  assert.deepEqual(b.previous.rows, a.previous.rows);
  const spec = parseView({ view: 'class-ladder', step: 'harness-task.implement' });
  const view = sources => { const { coverage, ...rest } = viewReport(sources, windows, spec).projects[0]; return rest; };
  assert.deepEqual(view(bounded), view(all));
});

let many;
const manyRuns = () => {
  if (many) return many;
  many = fixture('progress');
  for (let i = 0; i < 120; i++) many.run(`run-${i}`, start, { journalRow: { at: '2026-11-02T00:00Z' } });
  return many;
};
test('a pending Metrics write completes before dispatch returns', () => {
  const f = fixture('pending');
  const result = source(f.project, `
    let pending = false;
    process.stdout.write = (data, done) => {
      pending = true;
      setImmediate(() => { pending = false; done?.(); });
      return true;
    };
  `, {}, "if (pending) throw Error('Metrics returned before stdout completed');");
  success(result);
});

test('Metrics keeps closed pipes quiet and reports other write errors once', () => {
  const f = fixture('pipe-errors');
  for (const code of ['EPIPE', 'ENOSPC']) {
    const result = source(f.project, `
      process.stdout.write = (data, done) => {
        const error = Object.assign(Error('${code}'), { code: '${code}' });
        setImmediate(() => {
          done?.(error);
          process.stdout.emit('error', error);
        });
        return false;
      };
    `);
    assert.equal(result.status, code === 'EPIPE' ? 0 : 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.deepEqual(result.stderr.split('\n').filter(line => /stdout|EPIPE|ENOSPC/.test(line)),
      code === 'EPIPE' ? [] : ['hb: stdout: ENOSPC']);
  }
});

test('compiled evidence uses the matching digest even without source files', () => {
  const f = fixture('embedded');
  f.run('one', start);
  initGit(f);
  const cache = path.join(f.project, '.git/hb/cache/metrics-runs-1.json');
  const expected = JSON.parse(success(source(f.project)));
  const saved = fs.readFileSync(cache, 'utf8');
  const digest = JSON.parse(JSON.parse(saved).runs.one.key)[0];
  fs.unlinkSync(cache);
  const simulate = hash => {
    const result = source(f.project, `
      import fs from 'node:fs';
      globalThis.HB_METRICS_HASH = ${JSON.stringify(hash)};
      const read = fs.readFileSync;
      fs.readFileSync = (file, ...args) => {
        if (args[0] === 'utf8' && file instanceof URL && file.pathname.endsWith('/metrics-tools.mjs')) throw Error('no source');
        return read(file, ...args);
      };
    `);
    assert.deepEqual(JSON.parse(success(result)), expected);
  };
  simulate(digest);
  assert.ok(fs.existsSync(cache), 'embedded digest enables caching');
  assert.deepEqual(JSON.parse(fs.readFileSync(cache)), JSON.parse(saved));
  const other = 'a'.repeat(64);
  simulate(other);
  assert.equal(JSON.parse(JSON.parse(fs.readFileSync(cache)).runs.one.key)[0], other);
  fs.unlinkSync(cache);
  simulate(null);
  assert.equal(fs.existsSync(cache), false);
});

test('unavailable cache storage still gives the fresh report', () => {
  const f = fixture('unavailable');
  f.run('one', start);
  const cache = path.join(f.project, '.git/hb/cache/metrics-runs-1.json');
  initGit(f);
  const expected = json(f.project, ...current);
  fs.writeFileSync(cache, '{');
  assert.deepEqual(json(f.project, ...current), expected);
  fs.unlinkSync(cache);
  fs.mkdirSync(cache);
  assert.deepEqual(json(f.project, ...current), expected);
});

test('a long read reports progress on stderr while a slow reader receives one JSON document', async () => {
  const { project } = manyRuns();
  const child = spawn(process.execPath, [CLI, 'metrics', ...current, '--json'], { cwd: project, windowsHide: true });
  const closed = once(child, 'close');
  let stderr = '', stdout = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  // Leave the pipe unread while Node computes the reference, then yield between chunks.
  child.stdout.setEncoding('utf8');
  await once(child.stdout, 'readable');
  const reference = source(project);
  child.stdout.on('data', chunk => {
    child.stdout.pause();
    stdout += chunk;
    setImmediate(() => child.stdout.resume());
  });
  const [status] = await closed;
  const result = { status, stderr, stdout };
  const report = JSON.parse(success(result));
  assert.deepEqual(report, JSON.parse(success(reference)));
  assert.equal(report.projects[0].current.rows[0].value, 120);
  assert.match(result.stderr, /hb metrics: reading 120 runs finished since \S+/);
  assert.match(result.stderr, /hb metrics: read 100 of 120 runs/);
});

test('progress never reaches stdout of the text report or the class-ladder view', () => {
  const f = manyRuns();
  for (const args of [[], ['--view', 'class-ladder', '--step', 'harness-task.implement']]) {
    assert.doesNotMatch(success(invoke(f.project, [...current, ...args])), /hb metrics:/);
  }
});
