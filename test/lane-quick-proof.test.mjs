import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, lanePrep } from '../src/lane.mjs';
import { git } from '../src/util.mjs';
import { fixture } from './lane-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';

function trace(mode) {
  const { project, root } = fixture();
  const shared = path.join(project, '.harness/releases/test/archon/hornbook/.shared');
  const script = path.join(root, 'count.cjs'), log = path.join(root, 'trace');
  const tiers = path.join(shared, 'check-tiers.json');
  const node = `"${process.execPath}" "${script}"`.replaceAll('\\', '/');
  const full = { test: node + ' full' };
  const quick = mode === 'lint' ? { lint: node + ' lint', test: node + ' quick' } : { test: node + ' quick' };
  if (mode === 'partial') quick.other = node + ' other';
  if (mode === 'skipped') quick.test = full.test;
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(full));
  fs.writeFileSync(tiers, JSON.stringify({ quick, full, afterFix: { test: node + ' changed' },
    singleTest: [process.execPath, script, 'solo', '{test}'] }));
  const prep = lanePrep(project, ['DH-1', 'DH-2']);
  assert.ok(prep.ok, prep.lines.join('\n'));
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
  const plan = mode === 'duplicate' ? ['quick','quick'] : [...ids];
  if (mode === 'missing' || tier === 'other') plan.push('omitted');
  if (mode === 'unreadable') fs.writeFileSync(results + '.expected', '{');
  else if (mode !== 'absent' && mode !== 'empty') fs.writeFileSync(results + '.expected', JSON.stringify(plan));
  if (mode === 'dirty') fs.writeFileSync('untracked', '');
  if (mode === 'contract') {
    const config = ${JSON.stringify(tiers)};
    fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(fs.readFileSync(config)), quick: { test: 'different' } }));
  }
  if (mode === 'moved') require('node:child_process').execFileSync('git', ['checkout','-q','--detach','HEAD^'], { windowsHide: true });
}
if (tier === 'changed' && proof !== ${JSON.stringify(tree)}) ids.unshift('quick');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({tier, ids, proof, base, head}) + '\\n');
const fail = (mode === 'retry' && tier === 'changed') || (mode === 'recovered' && tier === 'quick');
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

for (const mode of ['direct', 'retry', 'absent']) test(`two merges supply quick proof only to the changed command (${mode})`, () => {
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

test('a withheld line names the unreadable quick plan and its check', () => {
  const { calls, decision, base } = trace('unreadable');
  assert.deepEqual(calls.find(c => c.tier === 'changed'), { tier: 'changed', ids: ['quick', 'changed'], base });
  assert.match(decision, /quick proof withheld: quick tier test: .*host-checks\/.+\/results-[0-9a-f]{16}\.json\.expected/);
});

for (const mode of ['missing', 'empty', 'no-report', 'duplicate', 'partial', 'skipped', 'recovered', 'dirty', 'contract', 'moved']) {
  test(`ignore inherited quick proof when evidence is ${mode}`, () => {
    const { calls, decision, base } = trace(mode);
    assert.deepEqual(calls.find(c => c.tier === 'changed'), { tier: 'changed', ids: ['quick', 'changed'], base });
    assert.match(decision, /test.*quick proof withheld.+(coverage|plan|results|skipped|direct|dirty|contract|HEAD)/);
  });
}
