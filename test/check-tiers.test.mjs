import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validate } from '../src/manifest.mjs';
import { buildRelease } from '../src/build.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const gateFile = path.join(root, 'components/workflows/.shared/gate.mjs');
const valid = { quick: { q: 'node quick.js' }, full: { f: 'node suite.js' }, singleTest: ['node', 'one.js', '{test}'] };
const manifest = (checkTiers) => ({ name: 'p', version: '1.0.0', components: {}, checkTiers });

test('tier contract rejects partial, empty and ambiguous settings', () => {
  assert.doesNotThrow(() => validate(manifest(valid)));
  assert.doesNotThrow(() => validate(manifest(undefined)));
  for (const tiers of [null, {}, { ...valid, quick: {} }, { ...valid, full: { x: ' ' } }, { ...valid, baselineSetup: [] }, { ...valid, singleTest: ['x'] }, { ...valid, singleTest: ['{test}', '{test}'] }, { ...valid, singleTest: ['x{test}'] }]) assert.throws(() => validate(manifest(tiers)));
});

test('tiers isolate and cache baseline and classify full failures without changing the gate', (t) => {
  const temp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-tiers-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const repo = path.join(temp, 'repo'), out = path.join(temp, 'out'), shared = path.join(repo, '.archon/workflows/harness/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const run = (cmd, args, cwd = repo) => spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const write = (f, data) => fs.writeFileSync(f, data);
  git('init', '-q');
  write(path.join(repo, '.git/info/exclude'), '.archon/\n');
  write(path.join(repo, 'state'), 'baseline');
  write(path.join(repo, 'suite.cjs'), `const fs=require('fs'); const base=fs.readFileSync('state','utf8')==='baseline'; fs.appendFileSync(${JSON.stringify(path.join(temp, 'runs'))},base?'b':'f'); fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id:'a; $x',status:base?'passed':'failed'}])); process.exit(base?0:1);`);
  write(path.join(repo, 'one.cjs'), `require('fs').writeFileSync(${JSON.stringify(path.join(temp, 'arg'))},process.argv[2]); process.exit(1)`);
  git('add', 'state', 'suite.cjs', 'one.cjs'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'baseline');
  const baseline = git('rev-parse', 'HEAD');
  const tiers = { quick: { quick: 'node -e ""' }, full: { full: 'node suite.cjs' }, singleTest: ['node', 'one.cjs', '{test}'], baselineSetup: ['node', '-e', `require('fs').appendFileSync(${JSON.stringify(path.join(temp, 'setup'))},'s')`] };
  write(path.join(shared, 'checks.json'), '{}'); write(path.join(shared, 'identity.json'), '{"release":"r1"}'); write(path.join(shared, 'check-tiers.json'), JSON.stringify(tiers));
  write(path.join(repo, 'state'), 'changed');
  git('add', 'state'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'task change');
  write(path.join(out, 'provenance.json'), JSON.stringify({ baseline: git('rev-parse', 'HEAD'), task: `Batch baseline: ${baseline}` }));
  const gate = (...args) => run(process.execPath, [gateFile, 'checks', out, ...args]);
  let result = gate('implement'); assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(temp, 'runs'), 'utf8'), 'b');
  assert.equal(fs.readFileSync(path.join(temp, 'setup'), 'utf8'), 's');
  result = gate('verify', '--reuse'); assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(fs.readFileSync(path.join(temp, 'runs'), 'utf8'), 'bf');
  assert.equal(fs.readFileSync(path.join(temp, 'arg'), 'utf8'), 'a; $x');
  const classified = JSON.parse(fs.readFileSync(path.join(out, 'classification/results.json')));
  assert.equal(classified.evidence[0].classification, 'regression');
  assert.equal(fs.readFileSync(path.join(repo, 'state'), 'utf8'), 'changed');
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
  assert.equal(fs.readFileSync(path.join(temp, 'setup'), 'utf8'), 's');
  const saved = JSON.parse(fs.readFileSync(path.join(out, 'baseline/results.json')));
  fs.unlinkSync(saved.checks[0].results);
  assert.equal(gate('verify').status, 1);
  assert.equal(fs.readFileSync(path.join(temp, 'runs'), 'utf8'), 'bfbf');
  assert.equal(fs.readFileSync(path.join(temp, 'setup'), 'utf8'), 'ss');
  tiers.baselineSetup = ['node', '-e', 'process.exit(1)'];
  write(path.join(shared, 'check-tiers.json'), JSON.stringify(tiers));
  result = gate('verify'); assert.equal(result.status, 1);
  const unavailable = JSON.parse(fs.readFileSync(path.join(out, 'classification/results.json')));
  assert.match(unavailable.baseline.reason, /setup failed/);
  assert.equal(unavailable.evidence[0].classification, 'unknown');
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
});

test('failure classifications use valid same-check baseline evidence and cap isolated reruns', (t) => {
  const temp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-classify-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const repo = path.join(temp, 'repo'), out = path.join(temp, 'out'), shared = path.join(repo, '.archon/workflows/harness/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const write = (f, data) => fs.writeFileSync(f, data);
  git('init', '-q'); write(path.join(repo, '.git/info/exclude'), '.archon/\n');
  const ids = ['00-baseline', '01-suite', '02-regression', '03-absent', ...Array.from({ length: 18 }, (_, i) => `z${String(i).padStart(2, '0')}`)];
  write(path.join(repo, 'state.json'), JSON.stringify(ids.filter((x) => x !== '03-absent').map((id) => ({ id, status: id === '00-baseline' ? 'failed' : 'passed' }))));
  write(path.join(repo, 'suite.cjs'), `const fs=require('fs'); const data=JSON.parse(fs.readFileSync('state.json')); fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify(data)); process.exit(1)`);
  write(path.join(repo, 'one.cjs'), `process.exit(process.argv[2]==='01-suite'?0:1)`);
  git('add', 'state.json', 'suite.cjs', 'one.cjs'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  write(path.join(out, 'provenance.json'), JSON.stringify({ baseline: git('rev-parse', 'HEAD') }));
  write(path.join(shared, 'checks.json'), '{}'); write(path.join(shared, 'identity.json'), '{"release":"r1"}');
  write(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { q: 'node -e ""' }, full: { f: 'node suite.cjs' }, singleTest: ['node', 'one.cjs', '{test}'] }));
  write(path.join(repo, 'state.json'), JSON.stringify(ids.map((id) => ({ id, status: 'failed' }))));
  const result = run(process.execPath, [gateFile, 'checks', out, 'verify']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const c = JSON.parse(fs.readFileSync(path.join(out, 'classification/results.json')));
  assert.deepEqual(c.evidence.slice(0, 4).map((x) => x.classification), ['baseline', 'suite-only', 'regression', 'unknown']);
  assert.equal(c.limitReached, true);
  assert.equal(c.evidence.filter((x) => x.isolated).length, 20);
  assert.equal(c.evidence.at(-1).reason, '20 isolated rerun limit reached');
  assert.match(c.baseline.reason, /failed/);
});


test('release ships the tier contract and full checks for host integration', async (t) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-tier-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const component = (name, kind) => ({ kind, source: { type: 'local', path: path.join(root, 'components', name) } });
  const tiers = { quick: { q: 'node -e 0' }, full: { f: 'node -e 0' }, singleTest: ['node', '{test}'] };
  const workflows = { ...component('workflows', 'workflows'), include: ['.shared', 'harness-selftest'] };
  fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ name: 'fixture', version: '1.0.0', agents: ['codex'], archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] }, components: { core: component('core', 'plugin'), policy: component('policy', 'policy'), workflows }, checks: { legacy: 'bad' }, checkTiers: tiers }));
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  const shared = path.join(built.dir, 'archon/harness/.shared');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(shared, 'check-tiers.json'))), tiers);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(shared, 'checks.json'))), tiers.full);
});

test('quick passes never satisfy a full gate even when commands are identical', (t) => {
  const temp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-tier-reuse-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const repo = path.join(temp, 'repo'), out = path.join(temp, 'out'), shared = path.join(repo, '.archon/workflows/harness/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q'); fs.writeFileSync(path.join(repo, '.git/info/exclude'), '.archon/\n');
  fs.writeFileSync(path.join(repo, 'check.cjs'), `const fs=require('fs'); fs.appendFileSync(${JSON.stringify(path.join(temp, 'marker'))},'x'); if(process.env.HB_TEST_RESULTS) fs.writeFileSync(process.env.HB_TEST_RESULTS,'[]');`);
  git('add', 'check.cjs'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(out, 'provenance.json'), JSON.stringify({ baseline: git('rev-parse', 'HEAD') }));
  fs.writeFileSync(path.join(shared, 'checks.json'), '{}'); fs.writeFileSync(path.join(shared, 'identity.json'), '{"release":"r1"}');
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { t: 'node check.cjs' }, full: { t: 'node check.cjs' }, singleTest: ['node', '{test}'] }));
  const gate = (...args) => run(process.execPath, [gateFile, 'checks', out, ...args]);
  assert.equal(gate('implement').status, 0);
  const quick = JSON.parse(fs.readFileSync(path.join(out, 'checks.json')))[0].key;
  const verify = gate('verify', '--reuse'); assert.equal(verify.status, 0, verify.stderr);
  const full = JSON.parse(fs.readFileSync(path.join(out, 'checks.json')))[0];
  assert.notEqual(quick, full.key); assert.equal(full.reused, false);
  assert.equal(fs.readFileSync(path.join(temp, 'marker'), 'utf8'), 'xxx');
  assert.equal(gate('final-gate', '--reuse').status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'checks.json')))[0].reused, true);
  assert.equal(fs.readFileSync(path.join(temp, 'marker'), 'utf8'), 'xxx');
});

test('workflow prompts direct retries to evidence and groom changed expectations', () => {
  const task = fs.readFileSync(path.join(root, 'components/workflows/harness-task/harness-task.yaml'), 'utf8');
  const groom = fs.readFileSync(path.join(root, 'components/workflows/harness-groom/harness-groom.yaml'), 'utf8');
  for (const word of ['baseline', 'suite-only', 'regression', 'unknown', 'classification/results.json']) assert.ok(task.includes(word), word);
  assert.match(groom, /Name existing tests whose expectations must change/);
});
