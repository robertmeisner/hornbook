import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { renderTask, taskFileName, taskVersion, parseTask } from '../components/backlog/lib/format.mjs';
import { compareReport, formatChange, parseChange } from '../src/metrics-compare.mjs';
import { formatMetrics, metricWindows, metricsReport, readMetricActivations, readMetricSources } from '../src/metrics.mjs';
import { TEST_TMP } from './temp-root.mjs';

const windows = metricWindows({ since: '2026-11-02', until: '2026-11-03' });
const HARNESS = 'hornbook-0.12.286';

const report = (project) => metricsReport([{ project, sources: readMetricSources(project) }], windows);
const sameDims = (a, b) => {
  const keys = Object.keys(b);
  return Object.keys(a).length === keys.length && keys.every((key) => a[key] === b[key]);
};
const rowOf = (window, measureId, dims = {}) => window.rows.find((row) => row.measureId === measureId && sameDims(row.dimensions, dims));

// A plain project for the run journal, a run record per build and the lane state.
function fixture(name) {
  const project = path.join(TEST_TMP, name);
  const state = path.join(project, '.hornbook');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'active.json'), JSON.stringify({ release: 'rel-1', history: [
    { release: 'rel-1', at: '2026-10-01T00:00:00Z' }, { release: 'rel-2', at: '2026-11-02T00:00:00Z' },
  ] }));
  const journal = path.join(state, 'runs.jsonl');
  fs.writeFileSync(journal, '');
  const append = (row) => fs.appendFileSync(journal, `${JSON.stringify(row)}\n`);
  const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
  function build(id, { workflow = 'hornbook-task', startedAt, verdict = 'passed', nodes = {}, provenance, checksNotApplicable } = {}) {
    const artifacts = fs.mkdtempSync(path.join(TEST_TMP, 'quality-record-'));
    const record = { run: id, workflow, startedAt, nodes, ...(provenance ? { provenance } : {}), ...(checksNotApplicable ? { checksNotApplicable } : {}) };
    write(path.join(artifacts, 'run-record.json'), record);
    append({ run: id, workflow, artifacts, verdict });
    return artifacts;
  }
  return { project, state, journal, append, write, build };
}

function buildCohort(name) {
  const f = fixture(name);
  // Three eligible builds: a first-time pass, a three-round pass recorded under the legacy workflow name, and a blocked
  // build whose rounds are unknown. Paused, launch-only and inapplicable-check records must not enter the cohort.
  f.build('first', { startedAt: '2026-11-02T01:00:00.000Z', nodes: { 'review-r1': 'completed' }, provenance: { release: 'rel-1' } });
  f.build('rounds', { workflow: 'harness-task', startedAt: '2026-11-02T02:00:00.000Z',
    nodes: { 'review-r1': 'completed', 'review-r2': 'completed', 'review-r3': 'completed' }, provenance: { release: 'rel-2' } });
  f.build('blocked', { startedAt: '2026-11-02T03:00:00.000Z', verdict: 'blocked' });
  f.build('inapplicable', { startedAt: '2026-11-02T04:00:00.000Z', nodes: { 'review-r1': 'completed' },
    provenance: { release: 'rel-1' }, checksNotApplicable: { state: 'not-applicable' } });
  f.append({ run: 'paused', workflow: 'hornbook-task', verdict: 'paused', at: '2026-11-02T05:00:00.000Z' });
  f.append({ run: 'launch-only', workflow: 'hornbook-task', launch: 'name', at: '2026-11-02T06:00:00.000Z' });
  f.build('before', { startedAt: '2026-11-01T01:00:00.000Z', nodes: { 'review-r1': 'completed' } });
  return f;
}

test('AC #1 build cohort reports one first-time pass in three eligible builds', () => {
  const result = report(buildCohort('quality-builds').project);
  const window = result.projects[0].current;
  const rate = rowOf(window, 'quality.first_pass_builds');
  assert.ok(rate, 'quality.first_pass_builds row must exist');
  assert.equal(rate.value, 1 / 3);
  assert.equal(rate.sampleSize, 1);
  assert.equal(rate.eligibleCount, 3);
  assert.equal(rate.sourceCoverage, 'complete');
  // The starting release groups the builds; a build without one is unattributed.
  assert.deepEqual([rowOf(window, 'quality.first_pass_builds', { release: 'rel-1' }).value,
    rowOf(window, 'quality.first_pass_builds', { release: 'rel-2' }).value,
    rowOf(window, 'quality.first_pass_builds', { release: null }).value], [1, 0, 0]);
  // An unreadable start cannot hide a build in the window: the count stays known but marked partial.
  const broken = fs.mkdtempSync(path.join(TEST_TMP, 'quality-broken-'));
  fs.writeFileSync(path.join(broken, 'run-record.json'), 'PRIVATE_RECORD');
  buildCohort('quality-builds-gap').append({ run: 'broken', workflow: 'hornbook-task', verdict: 'passed', artifacts: broken });
  const gap = report(path.join(TEST_TMP, 'quality-builds-gap')).projects[0].current;
  assert.equal(rowOf(gap, 'quality.first_pass_builds').value, 1 / 3);
  assert.equal(rowOf(gap, 'quality.first_pass_builds').sourceCoverage, 'partial');
});

test('AC #2 rounds fixture reports median 2 from rounds 1 and 3 with coverage of two of three builds', () => {
  const result = report(buildCohort('quality-rounds').project);
  const window = result.projects[0].current;
  const rounds = rowOf(window, 'quality.review_rounds');
  assert.ok(rounds, 'quality.review_rounds row must exist');
  assert.equal(rounds.value, 2);
  assert.equal(rounds.sampleSize, 2);
  assert.equal(rounds.eligibleCount, 3);
  assert.equal(rounds.sourceCoverage, 'partial');
  assert.equal(rowOf(window, 'quality.review_rounds', { release: 'rel-1' }).value, 1);
  assert.equal(rowOf(window, 'quality.review_rounds', { release: null }).value, null);
});

// A Git ledger fixture with fixed commit times and the ref the replay pins as the route's ledger tip.
function ledgerFixture(name) {
  const root = path.join(TEST_TMP, name);
  const project = path.join(root, 'repo');
  const origin = path.join(root, 'origin.git');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(origin, { recursive: true });
  const git = (cwd, args, { input, env } = {}) => {
    const res = spawnSync('git', args, { cwd, input, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', ...env }, windowsHide: true });
    assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
    return res.stdout.trim();
  };
  git(origin, ['init', '--bare', '-q']);
  git(project, ['init', '-q', '-b', 'main']);
  git(project, ['config', 'user.name', 'Fixture']);
  git(project, ['config', 'user.email', 'fixture@example.invalid']);
  git(project, ['remote', 'add', 'origin', origin]);
  const state = path.join(project, '.hornbook');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'active.json'), JSON.stringify({ release: 'rel-2', history: [
    { release: 'rel-1', at: '2026-10-01T00:00:00Z' }, { release: 'rel-2', at: '2026-11-02T00:00:00Z' },
  ] }));
  fs.writeFileSync(path.join(state, 'runs.jsonl'), '');
  fs.writeFileSync(path.join(project, 'app.txt'), 'base\n');
  git(project, ['add', 'app.txt']);
  git(project, ['commit', '-qm', 'base'], { env: { GIT_AUTHOR_DATE: '2026-10-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-10-01T00:00:00Z' } });
  const base = git(project, ['rev-parse', 'HEAD']);
  const code = (parent, tag) => {
    const blob = git(project, ['hash-object', '-w', '--stdin'], { input: `${tag}\n` });
    const tree = git(project, ['mktree'], { input: `100644 blob ${blob}\t${tag}.txt\n` });
    return git(project, ['commit-tree', tree, '-p', parent, '-m', tag], { env: { GIT_AUTHOR_DATE: '2026-10-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-10-01T00:00:00Z' } });
  };

  const ref = 'refs/remotes/origin/hb/backlog';
  const files = new Map();
  let tip = null;
  let seq = 0;
  const tree = (map) => {
    const entries = [];
    const dirs = new Map();
    for (const [file, oid] of map) {
      const slash = file.indexOf('/');
      if (slash < 0) entries.push(`100644 blob ${oid}\t${file}`);
      else {
        const dir = file.slice(0, slash);
        if (!dirs.has(dir)) dirs.set(dir, new Map());
        dirs.get(dir).set(file.slice(slash + 1), oid);
      }
    }
    for (const [dir, sub] of dirs) entries.push(`040000 tree ${tree(sub)}\t${dir}`);
    return git(project, ['mktree'], { input: `${entries.join('\n')}\n` });
  };
  const commit = (at, changes) => {
    for (const [file, content] of changes) {
      if (content === null) files.delete(file);
      else files.set(file, git(project, ['hash-object', '-w', '--stdin'], { input: content }));
    }
    const args = ['commit-tree', tree(files), ...(tip ? ['-p', tip] : []), '-m', 'ledger update'];
    tip = git(project, args, { env: { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } });
    git(project, ['update-ref', ref, tip]);
  };
  const task = (id, { status = 'IDEA', created = '2026-11-01 00:00', questions = '' } = {}) => {
    const meta = {
      id, title: `Task ${id}`, status, created_date: created, labels: [], dependencies: [], ordinal: 1,
      po: 'human:alice', owner: 'human:alice', coordinator: 'claude:coord', implementer: 'pool:agents',
      baseline: 'main', integration: 'main', environment: 'Linux', paths: ['src/a.mjs'], permissions: 'Local only',
    };
    const sections = {
      description: `Outcome for ${id}`, scope: `Scope for ${id}`, excluded: 'Nothing else',
      acceptance: [{ checked: false, text: `Check ${id}` }], dod: [{ checked: false, text: `Tests pass for ${id}` }],
      plan: `Plan for ${id}`, questions, notes: '', summary: '',
    };
    const raw = renderTask(meta, sections);
    return { id, file: `tasks/${taskFileName(id, meta.title)}`, raw, version: taskVersion(parseTask(raw)) };
  };
  const actor = (id) => ({ id, kind: id.startsWith('human:') ? 'human' : 'agent', host: id.split(':')[0], session: `sess-${id}`, model: 'fixture' });
  const receipt = (id, type, actorId, role, at, extra = {}) => {
    seq += 1;
    const stamp = at.replace(/[-:.]/g, '').replace('Z', '000Z');
    const file = `receipts/${id}/${stamp}-${String(seq).padStart(4, '0')}-${type}.json`;
    return [file, `${JSON.stringify({ task: id, type, at, actor: actor(actorId), role, harness: HARNESS, ...extra }, null, 2)}\n`];
  };
  commit('2026-10-01T00:00:00Z', [
    ['config.yml', `project_name: quality\ntask_prefix: APP\nrole_defaults:\n  po: 'human:alice'\n  owner: 'human:alice'\n  coordinator: 'claude:coord'\n  implementer: 'pool:agents'\n`],
    ['hb.json', JSON.stringify({ integration: 'main' })],
  ]);
  return { project, base, code, commit, task, receipt };
}

// A task that reaches ACCEPTANCE and DONE, so its acceptances and returns are evidenced.
function chain(f, id, spec, { start, codeTag, done } = {}) {
  const t = f.task(id, spec);
  const commit = f.code(f.base, codeTag);
  const verify = f.receipt(id, 'verify', 'claude:coord', 'coordinator', start, {
    integrated: commit, integration: 'main', range: { base: f.base, head: commit }, reviewedHead: commit, checks: [{ name: 'test', exitCode: 0 }],
  });
  f.commit(start, [
    [t.file, t.raw],
    f.receipt(id, 'draft', 'claude:drafter', 'coordinator', start, { taskVersion: t.version }),
    f.receipt(id, 'grill', 'codex:review', 'coordinator', start, { taskVersion: t.version, findings: [] }),
    f.receipt(id, 'po-decision', 'human:alice', 'po', start, { outcome: 'approve', taskVersion: t.version, channel: 'ok' }),
    f.receipt(id, 'claim', 'codex:w1', 'implementer', start, { taskVersion: t.version, branch: `hb/task/${id}`, baseline: f.base }),
    f.receipt(id, 'run', 'codex:w1', 'implementer', start, { run: `run-${id}`, head: commit, verdict: 'passed' }),
    f.receipt(id, 'review', 'claude:rev', 'coordinator', start, { base: f.base, head: commit, findings: [] }),
    verify,
  ]);
  if (done) {
    f.commit(done, [f.receipt(id, 'owner-decision', 'human:alice', 'owner', done, { outcome: 'accept', verify: verify[0], channel: 'ok' })]);
  }
  return { t, verify, commit };
}

test('AC #3 receipt fixture reports one recheck, a deferred blocker and a legacy should with no disposition', () => {
  const f = ledgerFixture('quality-receipts');
  const t = f.task('APP-1', { created: '2026-11-01 22:00' });
  // Two receipts share finding F1: a grill blocker and a recheck's legacy should.
  const grill = f.receipt('APP-1', 'grill', 'codex:review', 'coordinator', '2026-11-02T01:00:00Z', {
    taskVersion: t.version, findings: [{ id: 'F1', severity: 'blocker', text: 'PRIVATE_FINDING' }],
  });
  const recheck = f.receipt('APP-1', 'recheck', 'codex:review', 'coordinator', '2026-11-02T01:05:00Z', {
    subject: 'task', taskVersion: t.version, findings: [{ id: 'F1', severity: 'should', text: 'PRIVATE_LEGACY' }],
  });
  f.commit('2026-11-02T00:00:00Z', [[t.file, t.raw]]);
  f.commit('2026-11-02T01:00:00Z', [grill, recheck]);
  f.commit('2026-11-02T02:00:00Z', [
    f.receipt('APP-1', 'adjudication', 'claude:coord', 'coordinator', '2026-11-02T02:00:00Z', {
      subject: 'task', dispositions: [{ receipt: grill[0], finding: 'F1', disposition: 'deferred', note: 'later' }],
    }),
  ]);
  // A later decision at the exclusive window cutoff must not replace the deferred one.
  f.commit('2026-11-03T00:00:00Z', [
    f.receipt('APP-1', 'adjudication', 'claude:coord', 'coordinator', '2026-11-03T00:00:00Z', {
      subject: 'task', dispositions: [{ receipt: grill[0], finding: 'F1', disposition: 'accepted', note: 'too late' }],
    }),
  ]);
  const result = report(f.project);
  const window = result.projects[0].current;
  const rechecks = rowOf(window, 'quality.recheck_receipts');
  assert.equal(rechecks.value, 1);
  assert.equal(rechecks.sourceCoverage, 'complete');
  const deferred = rowOf(window, 'quality.findings', { severity: 'blocker', disposition: 'deferred' });
  assert.equal(deferred.value, 1);
  const legacy = rowOf(window, 'quality.findings', { severity: 'should', disposition: 'none' });
  assert.equal(legacy.value, 1);
  assert.equal(rowOf(window, 'quality.findings', { severity: 'blocker', disposition: 'accepted' }), undefined);
  // The findings are grouped under the release active at their receipt date.
  assert.equal(rowOf(window, 'quality.findings', { severity: 'blocker', disposition: 'deferred', release: 'rel-2' }).value, 1);
  for (const output of [JSON.stringify(result), formatMetrics(result)]) assert.doesNotMatch(output, /PRIVATE_/);
});

test('AC #4 lane fixture reports one failed execution under its release with partial coverage for an undated failure', () => {
  const f = fixture('quality-lane');
  const laneFile = (id) => `.hornbook/integration/host-checks/${id}`;
  const host = (id, name, exitCode) => {
    const output = `${laneFile(id)}/${'a'.repeat(31)}${id.length}.log`;
    f.write(path.join(f.project, output.replace(/\.log$/, '.json')), { name, exitCode, output });
    fs.writeFileSync(path.join(f.project, output), 'PRIVATE_LANE_LOG');
    return output;
  };
  const failed = host('lane1', 'test', 1);
  const undated = host('lane0', 'test', 1);
  f.write(path.join(f.state, 'integration/lane/current.json'), {
    id: 'lane1', result: { release: 'rel-2', checks: { test: 'npm test' }, at: '2026-11-02T05:00:00.000Z', records: [
      { name: 'test', exitCode: 1, suiteExitCode: 1, output: failed },
      { name: 'test', exitCode: 0, output: failed },
    ] },
  });
  f.write(path.join(f.state, 'integration/lane/lane0/lane.json'), {
    id: 'lane0', outcome: 'dropped', result: { release: 'rel-2', checks: { test: 'npm test' }, records: [
      { name: 'test', exitCode: 1, output: undated },
    ] },
  });
  const result = report(f.project);
  const window = result.projects[0].current;
  assert.deepEqual(result.projects[0].coverage.lane, { status: 'complete', invalid: 0, undated: 1, unmatched: 0 });
  const total = rowOf(window, 'quality.lane_failures');
  assert.equal(total.value, 1);
  assert.equal(total.sampleSize, 1);
  assert.equal(total.eligibleCount, null);
  assert.equal(total.sourceCoverage, 'partial');
  const release = rowOf(window, 'quality.lane_failures', { release: 'rel-2' });
  assert.equal(release.value, 1);
  assert.equal(release.sourceCoverage, 'partial');
});

test('AC #5 decisions fixture counts distinct rejected tasks and returns per window', () => {
  const f = ledgerFixture('quality-decisions');
  // APP-1 is rejected twice in the prior window, then reworked and accepted in the current one.
  const a = chain(f, 'APP-1', { created: '2026-11-01 00:30' }, { start: '2026-11-01T01:00:00Z', codeTag: 'app-1' });
  f.commit('2026-11-01T02:00:00Z', [
    f.receipt('APP-1', 'owner-decision', 'human:alice', 'owner', '2026-11-01T02:00:00Z', { outcome: 'reject', returnTo: 'IMPLEMENTING', channel: 'rework' }),
    f.receipt('APP-1', 'owner-decision', 'human:alice', 'owner', '2026-11-01T02:10:00Z', { outcome: 'reject', returnTo: 'IMPLEMENTING', channel: 'again' }),
  ]);
  // APP-2 is accepted in the prior window, then a scope change returns it to work in the current one.
  chain(f, 'APP-2', { created: '2026-11-01 02:30' }, { start: '2026-11-01T02:30:00Z', codeTag: 'app-2', done: '2026-11-01T03:00:00Z' });
  // APP-3 is closed and reopened without ever being accepted: no return.
  const c = f.task('APP-3', { created: '2026-11-01 04:00' });
  f.commit('2026-11-01T05:00:00Z', [
    [c.file, c.raw],
    f.receipt('APP-3', 'close', 'human:alice', 'po', '2026-11-01T05:00:00Z', { kind: 'declined', reason: 'not wanted' }),
  ]);
  // APP-1 is accepted again in the current window, after a fresh verify.
  const commit = f.code(a.commit, 'app-1-rework');
  const verify = f.receipt('APP-1', 'verify', 'claude:coord', 'coordinator', '2026-11-02T01:00:00Z', {
    integrated: commit, integration: 'main', range: { base: f.base, head: commit }, reviewedHead: commit, checks: [{ name: 'test', exitCode: 0 }],
  });
  f.commit('2026-11-02T01:00:00Z', [
    f.receipt('APP-1', 'claim', 'codex:w1', 'implementer', '2026-11-02T00:30:00Z', { taskVersion: a.t.version, branch: 'hb/task/APP-1', baseline: f.base }),
    f.receipt('APP-1', 'run', 'codex:w1', 'implementer', '2026-11-02T00:40:00Z', { run: 'run-app-1b', head: commit, verdict: 'passed' }),
    f.receipt('APP-1', 'review', 'claude:rev', 'coordinator', '2026-11-02T00:50:00Z', { base: f.base, head: commit, findings: [] }),
    verify,
  ]);
  f.commit('2026-11-02T02:00:00Z', [
    f.receipt('APP-1', 'owner-decision', 'human:alice', 'owner', '2026-11-02T02:00:00Z', { outcome: 'accept', verify: verify[0], channel: 'done' }),
  ]);
  // In the current window APP-2 returns to work and APP-3 reopens; neither is an owner rejection.
  f.commit('2026-11-02T03:00:00Z', [
    f.receipt('APP-2', 'scope-change', 'human:alice', 'po', '2026-11-02T03:00:00Z', { reason: 'the outcome changed' }),
  ]);
  f.commit('2026-11-02T04:00:00Z', [
    f.receipt('APP-3', 'reopen', 'human:alice', 'po', '2026-11-02T04:00:00Z', { channel: 'reopened' }),
  ]);

  const result = report(f.project);
  const { previous, current: now } = result.projects[0];
  assert.equal(rowOf(previous, 'quality.owner_rejections').value, 1);
  assert.equal(rowOf(previous, 'quality.returns').value, 0);
  assert.equal(rowOf(previous, 'quality.owner_rejections', { release: 'rel-1' }).value, 1);
  assert.equal(rowOf(now, 'quality.owner_rejections').value, 0);
  assert.equal(rowOf(now, 'quality.returns').value, 1);
  assert.equal(rowOf(now, 'quality.returns', { release: 'rel-2' }).value, 1);
});

test('AC #4 a failed execution that only its host record retains is an undated failure; recovered, setup and integration records are not', () => {
  const f = fixture('quality-lane-orphans');
  const lane = 'lane-mabc123-0123abcd';
  const host = (folder, id, record) => {
    const dir = path.join(f.project, '.hornbook/integration/host-checks', folder);
    f.write(path.join(dir, `${id}.json`), record);
    return `.hornbook/integration/host-checks/${folder}/${id}.log`;
  };
  // An earlier failed run of the lane's check, since overwritten by the lane's later result.
  host(lane, 'a'.repeat(32), { name: 'test', exitCode: 1, output: `.hornbook/integration/host-checks/${lane}/${'a'.repeat(32)}.log` });
  const later = host(lane, 'b'.repeat(32), { name: 'test', exitCode: 0, suiteExitCode: 1, output: `.hornbook/integration/host-checks/${lane}/${'b'.repeat(32)}.log` });
  host(lane, 'c'.repeat(32), { command: ['npm', 'ci'], exitCode: 1, output: `.hornbook/integration/host-checks/${lane}/${'c'.repeat(32)}.log` });
  host('integration-run-1', 'd'.repeat(32), { name: 'test', exitCode: 1, output: '.hornbook/integration/host-checks/integration-run-1/d.log' });
  f.write(path.join(f.state, 'integration/lane/current.json'), {
    id: lane, result: { release: 'rel-2', at: '2026-11-02T05:00:00.000Z', records: [{ name: 'test', exitCode: 0, suiteExitCode: 1, output: later }] },
  });
  const project = report(f.project).projects[0];
  assert.deepEqual(project.coverage.lane, { status: 'complete', invalid: 0, undated: 1, unmatched: 0 });
  const total = rowOf(project.current, 'quality.lane_failures');
  assert.equal(total.sampleSize, 0);
  assert.equal(total.sourceCoverage, 'unavailable');
  assert.equal(total.value, null);
});

// DH-1428: grill and review receipts named by run and node, with blocker, should and nit findings and their adjudications.
function reviewerFixture(name) {
  const f = ledgerFixture(name);
  const t = f.task('APP-1', { created: '2026-11-01 22:00' });
  const findings = (...severities) => severities.map((severity, i) => ({ id: `F${i + 1}`, severity, text: 'PRIVATE_FINDING' }));
  const r1 = f.receipt('APP-1', 'grill', 'codex:review', 'coordinator', '2026-11-02T01:00:00Z', {
    taskVersion: t.version, run: 'groom-1', node: 'grill-structure-r1', findings: findings('blocker', 'should', 'should', 'nit'),
  });
  const r2 = f.receipt('APP-1', 'grill', 'codex:review', 'coordinator', '2026-11-02T01:10:00Z', {
    taskVersion: t.version, run: 'groom-1', node: 'grill-structure-r2', findings: findings('blocker', 'should', 'should'),
  });
  const review = f.receipt('APP-1', 'review', 'claude:rev', 'coordinator', '2026-11-02T03:00:00Z', {
    base: f.base, head: f.base, run: 'build-1', node: 'review-r1', findings: findings('blocker', 'should'),
  });
  const decide = (at, subject, dispositions) => f.receipt('APP-1', 'adjudication', 'claude:coord', 'coordinator', at, {
    subject, dispositions: dispositions.map(([receipt, finding, disposition]) => ({ receipt: receipt[0], finding, disposition, note: 'n' })),
  });
  f.commit('2026-11-02T00:00:00Z', [[t.file, t.raw]]);
  f.commit('2026-11-02T01:10:00Z', [r1, r2]);
  // Six blocker or should grill findings: three accepted, one rejected, one deferred and r2#F3 never adjudicated.
  f.commit('2026-11-02T02:00:00Z', [decide('2026-11-02T02:00:00Z', 'task', [
    [r1, 'F1', 'accepted'], [r1, 'F2', 'accepted'], [r1, 'F3', 'rejected'], [r2, 'F1', 'accepted'], [r2, 'F2', 'deferred'],
  ])]);
  f.commit('2026-11-02T03:00:00Z', [review]);
  f.commit('2026-11-02T04:00:00Z', [decide('2026-11-02T04:00:00Z', 'code', [[review, 'F1', 'accepted'], [review, 'F2', 'rejected']])]);
  // Decisions at the exclusive window end change nothing in the window.
  f.commit('2026-11-03T00:00:00Z', [decide('2026-11-03T00:00:00Z', 'code', [[review, 'F2', 'accepted'], [r2, 'F3', 'rejected']])]);
  return f;
}
const reviewerRows = (window) => window.rows.filter((row) => row.measureId === 'quality.reviewer_findings');

test('DH-1428 AC #1 a grill step\'s rejected and deferred findings are a share of its adjudicated ones, the unadjudicated a gap', () => {
  const window = report(reviewerFixture('quality-reviewer').project).projects[0].current;
  const rows = reviewerRows(window).filter((row) => row.dimensions.reviewer === 'grill-structure');
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].value, rows[0].sampleSize, rows[0].eligibleCount, rows[0].sourceCoverage, rows[0].cohort], [0.4, 5, 6, 'partial', 'unknown']);
});

test('DH-1428 AC #2 the review step has its own row and a decision after the window end changes nothing', () => {
  const window = report(reviewerFixture('quality-reviewer-steps').project).projects[0].current;
  const rows = reviewerRows(window);
  assert.deepEqual(rows.map((row) => row.dimensions.reviewer).sort(), ['grill-structure', 'review']);
  const review = rows.find((row) => row.dimensions.reviewer === 'review');
  assert.deepEqual([review.value, review.sampleSize, review.eligibleCount, review.sourceCoverage], [0.5, 2, 2, 'complete']);
});

test('DH-1428 AC #4 the JSON names the 0.1 target, the text row shows it and --change lists the measure', () => {
  const f = reviewerFixture('quality-reviewer-report');
  const result = report(f.project);
  assert.equal(result.measures['quality.reviewer_findings'].target, 0.1);
  const text = formatMetrics(result).split('\n');
  assert.ok(text.includes('quality.reviewer_findings | Reviewer | grill-structure, target 0.1 | 0.4 | 5 | 6 | partial'), text.filter((l) => l.startsWith('quality.reviewer')).join('\n'));
  const change = compareReport([{ project: f.project, activation: readMetricActivations(f.project) }], parseChange('date:2026-11-02'), undefined, Date.parse('2026-11-30T00:00:00Z'));
  assert.equal(change.measures['quality.reviewer_findings'].target, 0.1);
  assert.ok(formatChange(change).split('\n').some((l) => l.startsWith('quality.reviewer_findings | unknown | Reviewer | review, target 0.1 | ')));
  for (const output of [JSON.stringify(result), formatMetrics(result)]) assert.doesNotMatch(output, /PRIVATE_/);
});
