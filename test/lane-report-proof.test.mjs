import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { reportAdditions, reportProof } from '../src/lane-report-proof.mjs';
import { closedLanes, laneCheck, laneLand, lanePrep } from '../src/lane.mjs';
import { COORD, LANE_ENV, fixture, originMain, receipts } from './lane-fixture.mjs';
import { commitOnTaskBranch, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { preparedOnce } from './rewind.mjs';
import { sealRelease } from './release-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';
process.env.REPORT_OPT_IN = '1';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const readers = { guide: 'npm test -- test/guide-links.test.mjs', bun: 'npm test -- test/bun-files.test.mjs' };
const reportOnly = { directory: 'docs/investigations', checks: readers };
const omissions = { test: ['REPORT_OPT_IN'], guide: ['REPORT_OPT_IN'] };
const pass = r => assert.equal(r.ok, true, r.lines.join('\n'));

function prepare(whole) {
  const p = fixture({ base: {
    'package.json': JSON.stringify({ scripts: { test: 'node trace.cjs', 'test:quick': 'node trace.cjs quick', 'test:changed': 'node trace.cjs changed' } }),
    'trace.cjs': `const fs = require('fs');
if (${!whole} && Object.hasOwn(process.env, 'REPORT_OPT_IN') !== ['setup', 'test/bun-files.test.mjs'].includes(process.argv[2])) process.exit(9);
if (process.argv[2] === 'quick') {
  fs.writeFileSync(process.env.HB_TEST_RESULTS + '.expected', JSON.stringify(['test/q.test.mjs']));
  if (!process.env.REPORT_MISSING) fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: 'test/q.test.mjs', status: 'passed' }]));
}
if (process.argv[2] === 'changed' && process.env.REPORT_WHOLE) {
  fs.writeFileSync(process.env.HB_CHANGED_WHOLE_SUITE, 'whole');
  fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: 'test/a.test.mjs', status: 'passed' }]));
}
if (process.env.REPORT_FAIL && process.argv[2] === process.env.REPORT_FAIL) process.exit(1);
fs.appendFileSync(process.env.LANE_CHECK_COUNTER, (process.argv[2] || 'full') + '\\n');`,
  }, adds: { 'DH-2': { 'docs/investigations/new.md': whole ? ['private', 'fixture.example'].join('@') : '# Findings' } } });
  const { project } = p;
  const shared = path.join(project, '.harness/releases/test/archon/hornbook/.shared');
  const { checkTiers: tiers } = read(new URL('../hornbook.json', import.meta.url));
  assert.deepEqual(tiers.reportOnly, reportOnly);
  write(path.join(shared, 'check-tiers.json'), tiers);
  write(path.join(shared, 'checks.json'), tiers.full);
  if (!whole) write(path.join(shared, 'host-check-omit-env.json'), omissions);
  write(path.join(shared, 'check-setup.json'), [process.execPath, 'trace.cjs', 'setup']);
  sealRelease(path.join(project, '.harness/releases/test'));
  const trace = () => fs.readFileSync(process.env.LANE_CHECK_COUNTER, 'utf8').trim().split('\n');
  // Rollback reader: the fixture installs the unchanged claim-baseline backlog CLI.
  const verified = id => {
    const { history } = task(project, ['history', '--task', id, '--json'], { cli: true });
    assert.equal(history.filter(entry => entry.type === 'verify').length, 1);
    assert.equal(task(project, ['status', id, '--json'], { cli: true }).stage, 'ACCEPTANCE');
  };
  if (whole) {
    const file = path.join(project, 'harness.json'), manifest = read(file);
    manifest.integration.commitEmails = [git(project, 'log', '-1', '--format=%ae')];
    write(file, manifest);
    git(project, 'commit', '-qm', 'enable privacy checks', 'harness.json');
    git(project, 'push', '-q', 'origin', 'main');
  }
  pass(lanePrep(project, ['DH-1']));
  if (whole) process.env.REPORT_WHOLE = '1';
  let base;
  try { base = laneCheck(project); } finally { delete process.env.REPORT_WHOLE; }
  pass(base);
  assert.deepEqual(trace(), whole ? ['setup', 'quick', 'changed'] : ['setup', 'quick', 'changed', 'full']);
  pass(laneLand(project, { actor: COORD }));
  verified('DH-1');
  const lane = receipts(p, 'DH-1', 'verify')[0].run;
  fs.writeFileSync(process.env.LANE_CHECK_COUNTER, '');
  pass(lanePrep(project, ['DH-2']));
  const current = path.join(project, '.harness/integration/lane/current.json');
  return { p, project, current, shared, trace, verified, base, lane, tiers };
}
// The state after a full pass is prepared once and put back for each case (DH-3005); the whole-pass state has one case.
const preparedFull = preparedOnce(() => prepare(false), { env: LANE_ENV });
const prepared = (whole = false) => (whole ? prepare(true) : preparedFull());

test('a landed full pass covers the base, only quick and report checks run fresh', () => {
  const { p, project, current, trace, verified, base, lane, tiers, shared } = prepared();
  const checked = laneCheck(project);
  pass(checked);
  const expected = ['setup', 'quick', 'test/guide-links.test.mjs', 'test/bun-files.test.mjs'];
  assert.deepEqual(trace(), expected);
  const { result } = read(current);
  assert.equal(result.setup.execution.hostCheckOmitEnv, undefined);
  assert.deepEqual(result.reportBase, { lane, commit: base.head, release: 'test' });
  assert.ok(checked.lines.some(l => l.includes(lane) && l.includes(base.head)));
  assert.deepEqual(result.records.map(c => c.command), [tiers.quick.test, ...Object.values(readers)]);
  assert.equal(laneCheck(project).reused, true);
  assert.deepEqual(trace(), expected);
  const policy = path.join(shared, 'host-check-omit-env.json');
  write(policy, { test: ['OTHER'] });
  assert.equal(reportProof(project, read(current), checked.head, 'test', closedLanes, true), null);
  write(policy, omissions);
  pass(laneLand(project, { actor: COORD }));
  const receipt = receipts(p, 'DH-2', 'verify')[0];
  assert.deepEqual(receipt.reportBase, result.reportBase);
  assert.deepEqual(receipt.checks, result.records);
  assert.deepEqual(receipt.checks[0].execution.hostCheckOmitEnv, omissions);
  verified('DH-1');
  verified('DH-2');
});

test('only direct non-executable Markdown additions qualify across the entire range', () => {
  const { project } = fixture();
  const { directory } = reportOnly;
  const old = directory + '/old.md', added = directory + '/new.md';
  const blob = git(project, 'rev-parse', 'HEAD:guide.md');
  const put = (file, mode = '100644', id = blob) => git(project, 'update-index', '--add', '--cacheinfo', mode, id, file);
  const commit = parent => git(project, 'commit-tree', git(project, 'write-tree'), '-p', parent, '-m', 'range');
  put(old);
  const base = commit('HEAD');
  const eligible = () => reportAdditions(project, base, commit(base), reportOnly);
  assert.equal(eligible(), false);
  put(added);
  put(directory + '/another report.md');
  assert.equal(eligible(), true);
  put('code.js');
  assert.equal(eligible(), false);
  for (const edit of [
    () => put('code.js'), () => put(directory + '/nested/new.md'), () => put(added + 'x'),
    () => put(added, '100755'), () => put(added, '120000'), () => put(old, '100755'),
    () => put(old, '100644', git(project, 'rev-parse', 'HEAD:harness.json')),
    () => git(project, 'update-index', '--force-remove', old),
    () => { git(project, 'update-index', '--force-remove', old); put(added); },
  ]) {
    git(project, 'read-tree', base);
    edit();
    assert.equal(eligible(), false, String(edit));
  }
});

test('a genuine whole changed pass qualifies, uncertain base or fresh evidence cannot land', () => {
  const { project, p, current, shared, tiers, base } = prepared(true);
  const state = read(current), head = state.steps[0].merge;
  const proof = (closed = closedLanes) => reportProof(project, state, head, 'test', closed);
  assert.ok(proof());
  const [prior] = closedLanes(project);
  assert.equal(proof(() => []), null);
  assert.equal(proof(() => [prior, prior]), null);
  for (const change of [
    l => delete l.pushProof, l => l.outcome = 'dropped', l => l.pushed = head,
    l => l.result.reportBase = {}, l => l.result.release = 'old', l => l.result.head = head,
    l => l.result.records.pop(), l => l.result.records[0].timing.wholeSuite = false,
    l => l.result.records[0].exitCode = 1, l => l.result.records[0].execution.limitSeconds++,
    l => l.result.records[0].command = 'other', l => l.result.setup.exitCode = 1,
  ]) {
    const altered = structuredClone(prior);
    change(altered);
    assert.equal(proof(() => [altered]), null, String(change));
  }
  const policy = path.join(shared, 'check-tiers.json');
  for (const altered of [{}, { ...tiers, reportOnly: {} }, { ...tiers, quick: { test: 'other' } }]) {
    write(policy, altered);
    assert.equal(proof(), null);
  }
  write(policy, tiers);
  pass(laneCheck(project));
  const checked = read(current);
  assert.throws(() => laneLand(project, { actor: COORD }), /privacy check refused/);
  assert.equal(originMain(p), base.head);
  assert.ok(checked.result.reportBase);
  const refused = () => {
    assert.throws(() => laneLand(project, { actor: COORD }), /checks did not pass/);
    assert.equal(originMain(p), base.head);
  };
  const repeat = () => reportProof(project, checked, head, 'test', closedLanes, true);
  assert.ok(repeat());
  const results = c => path.join(project, path.dirname(c.output), c.timing.results);
  const whole = results(prior.result.records[0]), quick = results(checked.result.records[0]);
  const original = read(whole);
  for (const replacement of [[], [{ ...original[0], status: 'failed' }], [{ id: 'other', status: 'passed' }]]) {
    write(whole, replacement);
    assert.equal(proof(), null);
    assert.equal(repeat(), null);
  }
  refused();
  write(whole, original);
  const plan = read(quick + '.expected');
  fs.unlinkSync(quick + '.expected');
  assert.equal(repeat(), null);
  write(quick + '.expected', plan);
  const passed = read(quick);
  fs.unlinkSync(quick);
  assert.equal(repeat(), null);
  refused();
  write(quick, passed);
  assert.ok(repeat());
  write(policy, { ...tiers, afterFix: { test: 'changed contract' } });
  refused();
  write(policy, tiers);
  write(current, { ...checked, result: { ...checked.result, records: checked.result.records.slice(1) } });
  refused();
  write(current, checked);
  const log = path.join(project, prior.result.records[0].output);
  const bytes = fs.readFileSync(log);
  fs.appendFileSync(log, 'changed');
  refused();
  fs.writeFileSync(log, bytes);
  fs.unlinkSync(path.join(project, checked.result.records.at(-1).output));
  refused();
  const again = laneCheck(project);
  pass(again);
  assert.deepEqual(again.checks.map(c => c.timing.tier), ['full']);
});

test('reader failure and a moved review each stop a report landing', () => {
  const { project, p, current, base } = prepared();
  process.env.REPORT_FAIL = 'test/bun-files.test.mjs';
  try { assert.equal(laneCheck(project).ok, false); } finally { delete process.env.REPORT_FAIL; }
  assert.equal(read(current).result.records.at(-1).name, 'bun');
  assert.throws(() => laneLand(project, { actor: COORD }), /checks did not pass/);
  const head = commitOnTaskBranch(project, 'DH-2', 'src/later.txt');
  const baseline = task(project, ['status', 'DH-2', '--json']).batchBaseline;
  task(project, ['record', 'DH-2', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base: baseline, head, findings: [] })], { as: 'claude:reviewer' });
  git(project, 'checkout', '-q', 'main');
  pass(laneCheck(project));
  assert.ok(read(current).result.reportBase);
  assert.throws(() => laneLand(project, { actor: COORD }), /reviewed head is now/);
  assert.equal(originMain(p), base.head);
});

test('a quick plan without results stops focused checks before readers run', () => {
  const { project, p, base, trace } = prepared();
  process.env.REPORT_MISSING = '1';
  let checked;
  try { checked = laneCheck(project); } finally { delete process.env.REPORT_MISSING; }
  assert.equal(checked.ok, false);
  assert.deepEqual(trace(), ['setup', 'quick']);
  assert.match(checked.lines.join('\n'), /missing quick results/);
  assert.throws(() => laneLand(project, { actor: COORD }), /checks did not pass/);
  assert.equal(originMain(p), base.head);
});
