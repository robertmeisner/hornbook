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
  // afterFix is optional (DH-931); when named it is validated like quick and full.
  assert.doesNotThrow(() => validate(manifest({ ...valid, afterFix: { a: 'npm run test:changed' } })));
  for (const afterFix of [{}, { a: ' ' }, { ' ': 'x' }, { a: 1 }, null, [], 'npm test']) assert.throws(() => validate(manifest({ ...valid, afterFix })), /checkTiers\.afterFix must be a nonempty map of commands/);
  for (const tiers of [null, {}, { ...valid, quick: {} }, { ...valid, full: { x: ' ' } }, { ...valid, baselineSetup: [] }, { ...valid, singleTest: ['x'] }, { ...valid, singleTest: ['{test}', '{test}'] }, { ...valid, singleTest: ['x{test}'] }]) assert.throws(() => validate(manifest(tiers)));
});

test('tiers isolate and cache baseline and classify full failures without changing the gate', (t) => {
  const temp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-tiers-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const repo = path.join(temp, 'repo'), out = path.join(temp, 'out'), shared = path.join(repo, '.archon/workflows/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const run = (cmd, args, cwd = repo) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' }, windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const write = (f, data) => fs.writeFileSync(f, data);
  git('init', '-q');
  write(path.join(repo, '.git/info/exclude'), '.archon/\n');
  write(path.join(repo, 'state'), 'baseline');
  write(path.join(repo, 'suite.cjs'), `const fs=require('fs'); fs.appendFileSync(${JSON.stringify(path.join(temp, 'runs'))},'f'); fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id:'a; $x',status:'failed'}])); process.exit(1);`);
  write(path.join(repo, 'one.cjs'), `const fs=require('fs'); const base=fs.readFileSync('state','utf8')==='baseline'; fs.appendFileSync(${JSON.stringify(path.join(temp, 'singles'))},process.cwd()===${JSON.stringify(repo)}?'h':'b'); fs.writeFileSync(${JSON.stringify(path.join(temp, 'arg'))},process.argv[2]); if(process.cwd()!==${JSON.stringify(repo)})fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id:process.argv[2],status:base?'passed':'failed'}])); process.exit(base?0:1)`);
  git('add', 'state', 'suite.cjs', 'one.cjs'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'baseline');
  const baseline = git('rev-parse', 'HEAD');
  const tiers = { quick: { quick: 'node -e ""' }, full: { full: 'node suite.cjs' }, singleTest: ['node', 'one.cjs', '{test}'], baselineSetup: ['node', '-e', `require('fs').appendFileSync(${JSON.stringify(path.join(temp, 'setup'))},'s')`] };
  write(path.join(shared, 'checks.json'), '{}'); write(path.join(shared, 'identity.json'), '{"release":"r1"}'); write(path.join(shared, 'check-tiers.json'), JSON.stringify(tiers));
  write(path.join(repo, 'state'), 'changed');
  git('add', 'state'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'batch change');
  const batch = git('rev-parse', 'HEAD');
  write(path.join(repo, 'state'), 'baseline');
  git('add', 'state'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'claim baseline');
  const claim = git('rev-parse', 'HEAD');
  write(path.join(repo, 'state'), 'changed');
  git('add', 'state'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'implementation');
  fs.mkdirSync(path.join(repo, '.harness'), { recursive: true });
  write(path.join(repo, '.harness/active.json'), JSON.stringify({ release: 'r1' }));
  fs.mkdirSync(path.join(repo, '.archon/workflows/hornbook/hornbook-task'), { recursive: true });
  write(path.join(repo, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), 'workflow');
  const task = `Backlog task DH-1 (version abcdef012345): test\n\nAcceptance criteria:\n1. Works\n\nDefinition of done:\n1. Done\n\nClaim baseline: ${claim}`;
  const provenance = run(process.execPath, [gateFile, 'provenance', out, 'run', 'hornbook-task', task]);
  assert.equal(provenance.status, 0, provenance.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'provenance.json'))).baseline, git('rev-parse', 'HEAD'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'provenance.json'))).claimBaseline, claim);
  const gate = (...args) => run(process.execPath, [gateFile, 'checks', out, ...args]);
  let result = gate('implement'); assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(temp, 'runs')), false);
  assert.equal(fs.existsSync(path.join(temp, 'setup')), false);
  assert.equal(fs.existsSync(path.join(out, 'baseline')), false);
  result = gate('verify', '--reuse'); assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(fs.readFileSync(path.join(temp, 'runs'), 'utf8'), 'f');
  assert.equal(fs.readFileSync(path.join(temp, 'singles'), 'utf8'), 'bh');
  assert.equal(fs.readFileSync(path.join(temp, 'arg'), 'utf8'), 'a; $x');
  const classified = JSON.parse(fs.readFileSync(path.join(out, 'classification/results.json')));
  assert.equal(classified.evidence[0].classification, 'regression');
  assert.equal(fs.readFileSync(path.join(repo, 'state'), 'utf8'), 'changed');
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
  assert.equal(fs.readFileSync(path.join(temp, 'setup'), 'utf8'), 's');
  const saved = JSON.parse(fs.readFileSync(path.join(out, 'baseline/results.json')));
  assert.equal(saved.baseline, claim);
  assert.deepEqual(saved.identities.map((x) => [x.check, x.id, x.status, x.exitCode]), [['full', 'a; $x', 'passed', 0]]);
  assert.equal(typeof saved.identities[0].durationMs, 'number'); assert.equal(typeof saved.durationMs, 'number');
  assert.equal(gate('verify').status, 1);
  assert.equal(fs.readFileSync(path.join(temp, 'singles'), 'utf8'), 'bhh');
  assert.equal(fs.readFileSync(path.join(temp, 'setup'), 'utf8'), 's');
  fs.unlinkSync(saved.identities[0].log);
  assert.equal(gate('verify').status, 1);
  assert.equal(fs.readFileSync(path.join(temp, 'runs'), 'utf8'), 'fff');
  assert.equal(fs.readFileSync(path.join(temp, 'singles'), 'utf8'), 'bhhbh');
  assert.equal(fs.readFileSync(path.join(temp, 'setup'), 'utf8'), 'ss');
  tiers.baselineSetup = ['node', '-e', 'process.exit(1)'];
  write(path.join(shared, 'check-tiers.json'), JSON.stringify(tiers));
  tiers.quick.quick = 'node -e "process.exit(1)"';
  write(path.join(shared, 'check-tiers.json'), JSON.stringify(tiers));
  result = gate('implement'); assert.equal(result.status, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'baseline/results.json'))).key, saved.key);
  tiers.singleTest = ['node', '-e', 'process.exit(0)', '{test}'];
  write(path.join(shared, 'check-tiers.json'), JSON.stringify(tiers));
  result = gate('verify'); assert.equal(result.status, 1);
  const unavailable = JSON.parse(fs.readFileSync(path.join(out, 'classification/results.json')));
  assert.match(unavailable.baseline.reason, /setup failed/);
  assert.equal(unavailable.evidence[0].classification, 'unknown');
  assert.equal(unavailable.evidence[0].baseline, null);
  assert.equal(unavailable.evidence[0].isolated.exitCode, 0);
  assert.match(unavailable.evidence[0].guidance, /logs.*evidence/);
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
  tiers.singleTest = ['node', 'one.cjs', '{test}'];
  tiers.baselineSetup = ['node', '-e', `require('fs').appendFileSync(${JSON.stringify(path.join(temp, 'setup'))},'s')`];
  write(path.join(shared, 'check-tiers.json'), JSON.stringify(tiers));
  write(path.join(out, 'provenance.json'), JSON.stringify({ claimBaseline: batch, task: `Batch baseline: ${baseline}` }));
  result = gate('verify'); assert.equal(result.status, 1);
  const next = JSON.parse(fs.readFileSync(path.join(out, 'baseline/results.json')));
  assert.equal(next.baseline, batch);
  assert.notEqual(next.key, saved.key);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'classification/results.json'))).evidence[0].classification, 'baseline');
  const historicalBaseline = fs.readFileSync(path.join(out, 'baseline/results.json'), 'utf8');
  const historicalClassification = fs.readFileSync(path.join(out, 'classification/results.json'), 'utf8');
  tiers.full.full = 'node -e "process.exit(0)"';
  write(path.join(shared, 'check-tiers.json'), JSON.stringify(tiers));
  assert.equal(gate('verify').status, 0);
  assert.equal(fs.readFileSync(path.join(out, 'baseline/results.json'), 'utf8'), historicalBaseline);
  assert.equal(fs.readFileSync(path.join(out, 'classification/results.json'), 'utf8'), historicalClassification);
});

test('failure classifications use valid same-check baseline evidence and cap isolated reruns', (t) => {
  const temp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-classify-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const repo = path.join(temp, 'repo'), out = path.join(temp, 'out'), shared = path.join(repo, '.archon/workflows/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: { ...process.env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' }, windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const write = (f, data) => fs.writeFileSync(f, data);
  git('init', '-q'); write(path.join(repo, '.git/info/exclude'), '.archon/\n');
  const ids = ['00-baseline', '01-suite', '02-regression', '03-absent', ...Array.from({ length: 18 }, (_, i) => `z${String(i).padStart(2, '0')}`)];
  write(path.join(repo, 'state.json'), JSON.stringify(ids.filter((x) => x !== '03-absent').map((id) => ({ id, status: id === '00-baseline' ? 'failed' : 'passed' }))));
  write(path.join(repo, 'suite.cjs'), `const fs=require('fs'); const data=JSON.parse(fs.readFileSync('state.json')); fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify(data)); process.exit(1)`);
  // At the baseline a named run writes its own entry from state.json (none for 03-absent) and logs its id; the head rerun follows the id list.
  write(path.join(repo, 'one.cjs'), `const fs=require('fs'),id=process.argv[2]; if(fs.existsSync('head'))process.exit(['01-suite','03-absent'].includes(id)?0:1); const e=JSON.parse(fs.readFileSync('state.json')).find((x)=>x.id===id); fs.appendFileSync(${JSON.stringify(path.join(temp, 'singles'))},id+'\\n'); if(e)fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([e])); process.exit(e?.status==='failed'?1:0)`);
  git('add', 'state.json', 'suite.cjs', 'one.cjs'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  write(path.join(out, 'provenance.json'), JSON.stringify({ claimBaseline: git('rev-parse', 'HEAD') }));
  write(path.join(shared, 'checks.json'), '{}'); write(path.join(shared, 'identity.json'), '{"release":"r1"}');
  write(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { q: 'node -e ""' }, full: { f: 'node suite.cjs' }, singleTest: ['node', 'one.cjs', '{test}'] }));
  write(path.join(repo, 'state.json'), JSON.stringify(ids.map((id) => ({ id, status: 'failed' })))); write(path.join(repo, 'head'), '');
  const result = run(process.execPath, [gateFile, 'checks', out, 'verify']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const c = JSON.parse(fs.readFileSync(path.join(out, 'classification/results.json')));
  assert.deepEqual(c.evidence.slice(0, 4).map((x) => x.classification), ['baseline', 'suite-only', 'regression', 'unknown']);
  assert.equal(c.limitReached, true);
  assert.equal(c.evidence.filter((x) => x.isolated).length, 20);
  assert.equal(c.evidence.at(-1).reason, '20 isolated rerun limit reached');
  assert.equal(c.baseline.reason, null);
  assert.deepEqual(c.baseline.identities.map((x) => x.id), c.evidence.slice(0, 20).map((x) => x.id));
  assert.equal(c.baseline.identities[3].status, null); assert.equal(c.baseline.identities[3].exitCode, 0);
  assert.equal(c.evidence[3].baseline, null);
  assert.deepEqual(fs.readFileSync(path.join(temp, 'singles'), 'utf8').trim().split('\n'), c.baseline.identities.map((x) => x.id));
});

test('a failed full check runs only its failing tests at the baseline, once per run, and names none for no test', (t) => {
  const temp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-single-baseline-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const repo = path.join(temp, 'repo'), out = path.join(temp, 'out'), shared = path.join(repo, '.archon/workflows/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const run = (cmd, args, env = process.env) => spawnSync(cmd, args, { cwd: repo, env: { ...env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' }, encoding: 'utf8', windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const write = (f, data) => fs.writeFileSync(f, data);
  const log = (name) => path.join(temp, name), seen = (name) => fs.existsSync(log(name)) ? fs.readFileSync(log(name), 'utf8').trim().split('\n') : [];
  git('init', '-q'); write(path.join(repo, '.git/info/exclude'), '.archon/\nhead\n');
  // The suite fails with the tests named in IDS; a single run is the head's (the untracked head file) or the baseline's, which refuses the test file `new`.
  write(path.join(repo, 'suite.cjs'), `require('fs').appendFileSync(${JSON.stringify(log('suites'))},'f\\n'); require('fs').writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify((process.env.IDS||'').split(',').filter(Boolean).map((id)=>({id,status:'failed'})))); process.exit(1)`);
  write(path.join(repo, 'one.cjs'), `const fs=require('fs'),id=process.argv[2],head=fs.existsSync('head'); fs.appendFileSync(${JSON.stringify(log('singles'))},(head?'h ':'b ')+id+'\\n'); if(head||id==='new')process.exit(1); fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id,status:'passed'}]))`);
  git('add', 'suite.cjs', 'one.cjs'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  write(path.join(repo, 'head'), '');
  write(path.join(out, 'provenance.json'), JSON.stringify({ claimBaseline: git('rev-parse', 'HEAD') }));
  write(path.join(shared, 'checks.json'), '{}'); write(path.join(shared, 'identity.json'), '{"release":"r1"}');
  const setup = ['node', '-e', `require('fs').appendFileSync(${JSON.stringify(log('setup'))},'s\\n')`];
  write(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { q: 'node -e ""' }, full: { f: 'node suite.cjs' }, singleTest: ['node', 'one.cjs', '{test}'], baselineSetup: setup }));
  const gate = (ids) => { const r = run(process.execPath, [gateFile, 'checks', out, 'verify'], { ...process.env, IDS: ids }); assert.equal(r.status, 1, r.stdout + r.stderr); return JSON.parse(fs.readFileSync(path.join(out, 'classification/results.json'))); };
  // A failure that names no test makes no baseline checkout, no setup and no baseline record.
  let c = gate('');
  assert.deepEqual(c.baseline, { reason: null, identities: [] });
  assert.equal(c.evidence[0].reason, 'no identifiable failed tests');
  assert.equal(fs.existsSync(path.join(out, 'baseline')), false); assert.equal(fs.existsSync(log('setup')), false); assert.equal(fs.existsSync(log('singles')), false);
  // One named test: its own run at the baseline, never the full command, then the head rerun.
  c = gate('t1');
  assert.deepEqual(seen('singles'), ['b t1', 'h t1']); assert.deepEqual(seen('setup'), ['s']);
  assert.deepEqual(c.evidence.map((x) => [x.id, x.baseline, x.classification]), [['t1', 'passed', 'regression']]);
  // The same test in a later failing check of the run: no baseline command and no setup.
  gate('t1');
  assert.deepEqual(seen('singles'), ['b t1', 'h t1', 'h t1']); assert.deepEqual(seen('setup'), ['s']);
  // A test not yet run at the baseline, a file the change adds, makes a fresh baseline run; its refused run is unknown, never baseline.
  c = gate('new,t1');
  assert.deepEqual(seen('singles').slice(3), ['b new', 'b t1', 'h new', 'h t1']); assert.deepEqual(seen('setup'), ['s', 's']);
  assert.deepEqual(c.evidence.map((x) => [x.id, x.baseline, x.classification]), [['new', null, 'unknown'], ['t1', 'passed', 'regression']]);
  assert.deepEqual(c.baseline.identities.map((x) => [x.id, x.status, x.exitCode]), [['new', null, 1], ['t1', 'passed', 0]]);
  assert.equal(seen('suites').length, 4);
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
});

test('a path identity outside the checkout is unknown and never run at the baseline, while plain identities are', (t) => {
  const temp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-outside-baseline-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const repo = path.join(temp, 'repo'), out = path.join(temp, 'out'), shared = path.join(repo, '.archon/workflows/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const run = (cmd, args, env = process.env) => spawnSync(cmd, args, { cwd: repo, env: { ...env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' }, encoding: 'utf8', windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const write = (f, data) => fs.writeFileSync(f, data);
  const log = (name) => path.join(temp, name), seen = (name) => fs.existsSync(log(name)) ? fs.readFileSync(log(name), 'utf8').trim().split('\n') : [];
  git('init', '-q'); write(path.join(repo, '.git/info/exclude'), '.archon/\nhead\n');
  // The suite fails with the tests named in IDS. A head rerun (the untracked head file) fails; a baseline run writes a
  // `failed` entry for any identity it is given but t1, so a gate that runs a path identity there labels it `baseline`.
  write(path.join(repo, 'suite.cjs'), `require('fs').writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify((process.env.IDS||'').split(',').filter(Boolean).map((id)=>({id,status:'failed'})))); process.exit(1)`);
  write(path.join(repo, 'one.cjs'), `const fs=require('fs'),id=process.argv[2],head=fs.existsSync('head'); fs.appendFileSync(${JSON.stringify(log('singles'))},(head?'h ':'b ')+id+'\\n'); if(head)process.exit(1); const ok=id==='t1'; fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id,status:ok?'passed':'failed'}])); process.exit(ok?0:1)`);
  git('add', 'suite.cjs', 'one.cjs'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  write(path.join(repo, 'head'), '');
  write(path.join(out, 'provenance.json'), JSON.stringify({ claimBaseline: git('rev-parse', 'HEAD') }));
  write(path.join(shared, 'checks.json'), '{}'); write(path.join(shared, 'identity.json'), '{"release":"r1"}');
  const setup = ['node', '-e', `require('fs').appendFileSync(${JSON.stringify(log('setup'))},'s\\n')`];
  write(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { q: 'node -e ""' }, full: { f: 'node suite.cjs' }, singleTest: ['node', 'one.cjs', '{test}'], baselineSetup: setup }));
  const gate = (ids) => { const r = run(process.execPath, [gateFile, 'checks', out, 'verify'], { ...process.env, IDS: ids.join(',') }); assert.equal(r.status, 1, r.stdout + r.stderr); return JSON.parse(fs.readFileSync(path.join(out, 'classification/results.json'))); };
  // Absolute identities, one of a file the baseline lacks: unknown with a reason, a head rerun each, and no baseline checkout, setup or record.
  const absolute = [path.join(repo, 'test/a.test.mjs'), path.join(temp, 'gone/new.test.mjs')].sort();
  let c = gate(absolute);
  assert.deepEqual(c.evidence.map((x) => [x.id, x.baseline, x.classification]), absolute.map((id) => [id, null, 'unknown']));
  for (const x of c.evidence) { assert.match(x.reason, /path outside the baseline checkout/); assert.equal(x.isolated.exitCode, 1); }
  assert.deepEqual(c.baseline, { reason: null, identities: [] });
  assert.deepEqual(seen('singles'), absolute.map((id) => `h ${id}`));
  assert.equal(fs.existsSync(path.join(out, 'baseline')), false); assert.equal(fs.existsSync(log('setup')), false);
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
  // A `..` identity, also one that climbs out after normalising, is outside too; plain names, even one starting with two dots, are run at the baseline.
  const up = ['../outside.test.mjs', 'test/../../up.test.mjs'], plain = ['..dots', 't1', 'test/a.test.mjs', 'a; $x'];
  c = gate([...up, ...plain]);
  assert.deepEqual(Object.fromEntries(c.evidence.map((x) => [x.id, [x.baseline, x.classification]])), {
    '../outside.test.mjs': [null, 'unknown'], 'test/../../up.test.mjs': [null, 'unknown'],
    '..dots': ['failed', 'baseline'], t1: ['passed', 'regression'], 'test/a.test.mjs': ['failed', 'baseline'], 'a; $x': ['failed', 'baseline'] });
  for (const x of c.evidence.filter((y) => up.includes(y.id))) assert.match(x.reason, /path outside the baseline checkout/);
  assert.deepEqual(seen('singles').filter((x) => x.startsWith('b ')), [...plain].sort().map((id) => `b ${id}`));
  assert.equal(seen('singles').filter((x) => x.startsWith('h ') && up.some((id) => x === `h ${id}`)).length, 2);
  assert.deepEqual(c.baseline.identities.map((x) => x.id), [...plain].sort());
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'baseline/results.json'))).identities.map((x) => x.id), [...plain].sort());
  assert.deepEqual(seen('setup'), ['s']);
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
});

test('release ships the tier contract and full checks for host integration', async (t) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-tier-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const component = (name, kind) => ({ kind, source: { type: 'local', path: path.join(root, 'components', name) } });
  const tiers = { quick: { q: 'node -e 0' }, full: { f: 'node -e 0' }, singleTest: ['node', '{test}'] };
  const workflows = { ...component('workflows', 'workflows'), include: ['.shared', 'hornbook-selftest'] };
  fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ name: 'fixture', version: '1.0.0', agents: ['codex'], archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] }, components: { core: component('core', 'plugin'), policy: component('policy', 'policy'), workflows }, checks: { legacy: 'bad' }, checkTiers: tiers }));
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  const shared = path.join(built.dir, 'archon/hornbook/.shared');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(shared, 'check-tiers.json'))), tiers);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(shared, 'checks.json'))), tiers.full);
});

test('quick passes never satisfy a full gate even when commands are identical', (t) => {
  const temp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-tier-reuse-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const repo = path.join(temp, 'repo'), out = path.join(temp, 'out'), shared = path.join(repo, '.archon/workflows/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: { ...process.env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' }, windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q'); fs.writeFileSync(path.join(repo, '.git/info/exclude'), '.archon/\n');
  fs.writeFileSync(path.join(repo, 'check.cjs'), `const fs=require('fs'); fs.appendFileSync(${JSON.stringify(path.join(temp, 'marker'))},'x'); if(process.env.HB_TEST_RESULTS) fs.writeFileSync(process.env.HB_TEST_RESULTS,'[]');`);
  git('add', 'check.cjs'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(out, 'provenance.json'), JSON.stringify({ claimBaseline: git('rev-parse', 'HEAD') }));
  fs.writeFileSync(path.join(shared, 'checks.json'), '{}'); fs.writeFileSync(path.join(shared, 'identity.json'), '{"release":"r1"}');
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { t: 'node check.cjs' }, full: { t: 'node check.cjs' }, singleTest: ['node', '{test}'] }));
  const gate = (...args) => run(process.execPath, [gateFile, 'checks', out, ...args]);
  assert.equal(gate('implement').status, 0);
  const quick = JSON.parse(fs.readFileSync(path.join(out, 'checks.json')))[0].key;
  const verify = gate('verify', '--reuse'); assert.equal(verify.status, 0, verify.stderr);
  const full = JSON.parse(fs.readFileSync(path.join(out, 'checks.json')))[0];
  assert.notEqual(quick, full.key); assert.equal(full.reused, false);
  assert.equal(fs.readFileSync(path.join(temp, 'marker'), 'utf8'), 'xx');
  assert.equal(fs.existsSync(path.join(out, 'baseline')), false);
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
  assert.equal(gate('final-gate', '--reuse').status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'checks.json')))[0].reused, true);
  assert.equal(fs.readFileSync(path.join(temp, 'marker'), 'utf8'), 'xx');
  assert.equal(fs.existsSync(path.join(out, 'baseline')), false);
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
  const blocked = path.join(temp, 'blocked'); fs.mkdirSync(blocked);
  fs.writeFileSync(path.join(blocked, 'provenance.json'), JSON.stringify({ claimBaseline: git('rev-parse', 'HEAD') }));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { t: 'node check.cjs' }, full: { t: 'command-that-does-not-exist-dh850' }, singleTest: ['node', '{test}'] }));
  const cannotStart = run(process.execPath, [gateFile, 'checks', blocked, 'verify']);
  assert.equal(cannotStart.status, 1); assert.match(cannotStart.stderr, /checks cannot start/);
  assert.equal(fs.existsSync(path.join(blocked, 'baseline')), false);
  assert.equal(fs.existsSync(path.join(blocked, 'classification')), false);
});

test('workflow prompts direct retries to evidence and groom changed expectations', () => {
  const task = fs.readFileSync(path.join(root, 'components/workflows/hornbook-task/hornbook-task.yaml'), 'utf8');
  const groom = fs.readFileSync(path.join(root, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8');
  for (const word of ['baseline', 'suite-only', 'regression', 'unknown', 'classification/results.json', 'baseline/results.json']) assert.ok(task.includes(word), word);
  assert.match(groom, /Name existing tests whose expectations must change/);
});
