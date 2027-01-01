import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, lanePrep } from '../src/lane.mjs';
import { quickCoverage } from '../src/lane-report-proof.mjs';
import { resultsList } from '../src/rerun-alone.mjs';
import { git } from '../src/util.mjs';
import { LANE_ENV, fixture } from './lane-fixture.mjs';
import { preparedOnce } from './rewind.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { sealRelease } from './release-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';

// One prepared lane of two tasks, put back for each case (DH-3005); a case writes its own check commands after that.
const preparedLane = preparedOnce(() => {
  const p = fixture(), prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.ok(prep.ok, prep.lines.join('\n'));
  return { p };
}, { env: LANE_ENV });

function trace(mode) {
  const { p: { project, root } } = preparedLane();
  const shared = path.join(project, '.harness/releases/test/archon/hornbook/.shared');
  const script = path.join(root, 'count.cjs'), log = path.join(root, 'trace');
  const tiers = path.join(shared, 'check-tiers.json');
  const node = `"${process.execPath}" "${script}"`.replaceAll('\\', '/');
  const full = { test: node + ' full' };
  const afterFix = {};
  if (mode === 'omissions') {
    full.offline = node + ' offline-full';
    afterFix.offline = node + ' offline';
    fs.writeFileSync(path.join(shared, 'host-check-omit-env.json'), JSON.stringify({ offline: ['LANE_CHECK_COUNTER'] }));
  }
  afterFix.test = node + ' changed';
  const quick = mode === 'lint' ? { lint: node + ' lint', test: node + ' quick' } : { test: node + ' quick' };
  if (mode === 'partial') quick.other = node + ' other';
  if (mode === 'skipped') quick.test = full.test;
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(full));
  fs.writeFileSync(tiers, JSON.stringify({ quick, full, afterFix,
    singleTest: [process.execPath, script, 'solo', '{test}'] }));
  sealRelease(path.join(project, '.harness/releases/test'));
  const { steps } = JSON.parse(fs.readFileSync(path.join(project, '.harness/integration/lane/current.json')));
  const tree = git(project, 'rev-parse', steps[1].merge + '^{tree}').stdout.trim();
  fs.writeFileSync(script, `
const fs = require('node:fs'), mode = ${JSON.stringify(mode)};
const [tier, file] = process.argv.slice(2);
const { HB_TEST_RESULTS: results, HB_QUICK_PASS_TREE: proof, HB_CHANGED_BASE: base, HB_FULL_PASS_HEAD: head } = process.env;
let ids = [file || tier];
// A lint writes no plan and no results.
if (tier === 'lint') { fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({tier}) + '\\n'); return; }
if (tier === 'quick' && mode === 'empty') ids = [];
if (tier === 'quick' || tier === 'other') {
  const plan = [...ids];
  if (tier === 'other') plan.push('omitted');
  if (mode === 'unreadable') fs.writeFileSync(results + '.expected', '{');
  else if (mode !== 'empty') fs.writeFileSync(results + '.expected', JSON.stringify(plan));
  if (mode === 'dirty') fs.writeFileSync('untracked', '');
  if (mode === 'contract') {
    const config = ${JSON.stringify(tiers)};
    fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(fs.readFileSync(config)), quick: { test: 'different' } }));
  }
  if (mode === 'moved') require('node:child_process').execFileSync('git', ['checkout','-q','--detach','HEAD^'], { windowsHide: true });
}
if (tier === 'offline') fs.writeFileSync(process.env.HB_CHANGED_WHOLE_SUITE, 'whole');
if (['changed', 'offline'].includes(tier) && proof !== ${JSON.stringify(tree)}) ids.unshift('quick');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({tier, ids, proof, base, head}) + '\\n');
const fail = mode === 'retry' && tier === 'changed';
if (mode !== 'no-report' || tier !== 'quick') fs.writeFileSync(results, JSON.stringify(ids.map(id => ({id, status: fail ? 'failed' : 'passed'}))));
if (fail) process.exitCode = 1;
`);
  const saved = process.env;
  process.env = { ...saved, HB_FULL_PASS_HEAD: steps[1].merge, HB_QUICK_PASS_TREE: tree };
  if (mode === 'direct') delete process.env.HB_QUICK_PASS_TREE;
  let result;
  try { result = laneCheck(project); } finally { process.env = saved; }
  assert.ok(result.ok, result.lines.join('\n'));
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  const decision = result.lines.find(line => line.includes('quick proof'));
  console.log(`${mode} - ${decision ?? 'no decision'}`);
  return { calls, decision, tree, base: steps[0].base };
}

for (const mode of ['direct', 'retry']) test(`two merges supply quick proof only to the changed command (${mode})`, () => {
  const { calls, decision, tree, base } = trace(mode);
  assert.deepEqual(calls, [
    { tier: 'quick', ids: ['quick'] },
    { tier: 'changed', ids: ['changed'], proof: tree, base },
    ...(mode === 'retry' ? [{ tier: 'solo', ids: ['changed'], base }] : []),
    { tier: 'full', ids: ['full'] },
  ]);
  assert.match(decision, /test.*quick proof supplied/);
});

test('a quick check with no plan and no results supplies quick proof', () => {
  const { calls, decision, tree, base } = trace('lint');
  assert.deepEqual(calls, [
    { tier: 'lint' },
    { tier: 'quick', ids: ['quick'] },
    { tier: 'changed', ids: ['changed'], proof: tree, base },
    { tier: 'full', ids: ['full'] },
  ]);
  assert.match(decision, /test.*quick proof supplied/);
});

test('quick proof only lets changed checks with matching omissions skip quick tests', () => {
  const { calls, decision, tree, base } = trace('omissions');
  assert.deepEqual(calls, [
    { tier: 'quick', ids: ['quick'] },
    { tier: 'offline', ids: ['quick', 'offline'], base },
    { tier: 'changed', ids: ['changed'], proof: tree, base },
    { tier: 'full', ids: ['full'] },
  ]);
  assert.match(decision, /offline.*quick proof withheld.*omissions/);
});

test('a withheld line names the unreadable quick plan and its check', () => {
  const { calls, decision, base } = trace('unreadable');
  assert.deepEqual(calls.find(c => c.tier === 'changed'), { tier: 'changed', ids: ['quick', 'changed'], base });
  assert.match(decision, /quick proof withheld: quick tier test: .*host-checks\/.+\/results-[0-9a-f]{16}\.json\.expected/);
});

for (const mode of ['empty', 'no-report', 'partial', 'skipped', 'dirty', 'contract', 'moved']) {
  test(`ignore inherited quick proof when evidence is ${mode}`, () => {
    const { calls, decision, base } = trace(mode);
    assert.deepEqual(calls.find(c => c.tier === 'changed'), { tier: 'changed', ids: ['quick', 'changed'], base });
    assert.match(decision, /test.*quick proof withheld.+(coverage|plan|results|skipped|direct|dirty|contract|HEAD)/);
  });
}

// The rule itself, on the files a quick command leaves: its plan, its results and its record. The lanes above show that the
// check asks it and obeys the answer.
test('a quick pass is proof only when it is direct and its results cover its plan', () => {
  const folder = fs.mkdtempSync(path.join(TEST_TMP, 'coverage-')), results = path.join(folder, 'results.json');
  const list = (...ids) => JSON.stringify(ids.map((id) => ({ id, status: 'passed' }))), failed = JSON.stringify([{ id: 'a', status: 'failed' }]);
  for (const [what, plan, written, expected, record = {}] of [
    ['no plan and no results, as a lint', null, null, null],
    ['no plan, all passed', null, list('a'), null],
    ['no plan, unreadable results', null, '{', 'unreadable quick results results.json'],
    ['no plan, empty results', null, '[]', 'empty quick results results.json'],
    ['no plan, a failed entry', null, failed, 'failed entry in quick results results.json'],
    ['a covered plan', '["a","b"]', list('b', 'a'), null],
    ['an unreadable plan', '{', list('a'), 'unreadable quick plan results.json.expected'],
    ['an empty plan', '[]', '[]', 'empty or ambiguous quick plan'],
    ['a plan that names a test twice', '["a","a"]', list('a', 'b'), 'empty or ambiguous quick plan'],
    ['a plan without results', '["a"]', null, 'missing quick results results.json'],
    ['a plan with unreadable results', '["a"]', '{', 'unreadable quick results results.json'],
    ['a planned test without a result', '["a","b"]', list('a'), 'incomplete or invalid quick coverage'],
    ['a planned test that failed', '["a"]', failed, 'incomplete or invalid quick coverage'],
    ['a result nobody planned', '["a"]', list('a', 'b'), 'incomplete or invalid quick coverage'],
    ['a suite that passed only after reruns alone', '["a"]', list('a'), 'no direct pass', { suiteExitCode: 1 }],
    ['a suite that ran out of time', '["a"]', list('a'), 'no direct pass', { timedOut: true }],
  ]) {
    for (const [file, text] of [[results, written], [`${results}.expected`, plan]]) if (text === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, text);
    assert.equal(quickCoverage(folder, results, resultsList(results), record), expected, what);
  }
});
