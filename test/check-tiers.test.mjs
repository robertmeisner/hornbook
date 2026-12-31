import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validate } from '../src/manifest.mjs';
import { buildRelease } from '../src/build.mjs';
import { failureLine, fingerprintOf, readRecord, recordPath, recoverable, writeRecord } from '../components/workflows/.shared/fingerprints.mjs';
import { HARNESS_GITIGNORE } from '../src/util.mjs';
import { removeFolder } from './remove-folder.mjs';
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

test('tiers isolate and cache baseline and classify full failures; a failure that passes alone with its own result recovers', (t) => {
  const temp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-tiers-'));
  t.after(() => removeFolder(temp));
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
  assert.equal(fs.readFileSync(path.join(temp, 'singles'), 'utf8'), 'hb');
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
  assert.equal(fs.readFileSync(path.join(temp, 'singles'), 'utf8'), 'hbh');
  assert.equal(fs.readFileSync(path.join(temp, 'setup'), 'utf8'), 's');
  fs.unlinkSync(saved.identities[0].log);
  assert.equal(gate('verify').status, 1);
  assert.equal(fs.readFileSync(path.join(temp, 'runs'), 'utf8'), 'fff');
  assert.equal(fs.readFileSync(path.join(temp, 'singles'), 'utf8'), 'hbhhb');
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

test('failure classifications use valid same-check baseline evidence', (t) => {
  const temp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-classify-'));
  t.after(() => removeFolder(temp));
  const repo = path.join(temp, 'repo'), out = path.join(temp, 'out'), shared = path.join(repo, '.archon/workflows/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: { ...process.env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' }, windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const write = (f, data) => fs.writeFileSync(f, data);
  git('init', '-q'); write(path.join(repo, '.git/info/exclude'), '.archon/\n');
  const ids = ['00-baseline', '01-suite', '02-regression', '03-absent'];
  write(path.join(repo, 'state.json'), JSON.stringify(ids.filter((x) => x !== '03-absent').map((id) => ({ id, status: id === '00-baseline' ? 'failed' : 'passed' }))));
  write(path.join(repo, 'suite.cjs'), `const fs=require('fs'); const data=JSON.parse(fs.readFileSync('state.json')); fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify(data)); process.exit(1)`);
  // At the baseline a named run writes its own entry from state.json (none for 03-absent) and logs its id; the head rerun follows the id list.
  write(path.join(repo, 'one.cjs'), `const fs=require('fs'),id=process.argv[2]; if(fs.existsSync('head')){if(id==='01-suite')fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id,status:'passed'}]));process.exit(['01-suite','03-absent'].includes(id)?0:1)} const e=JSON.parse(fs.readFileSync('state.json')).find((x)=>x.id===id); fs.appendFileSync(${JSON.stringify(path.join(temp, 'singles'))},id+'\\n'); if(e)fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([e])); process.exit(e?.status==='failed'?1:0)`);
  git('add', 'state.json', 'suite.cjs', 'one.cjs'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  write(path.join(out, 'provenance.json'), JSON.stringify({ claimBaseline: git('rev-parse', 'HEAD') }));
  write(path.join(shared, 'checks.json'), '{}'); write(path.join(shared, 'identity.json'), '{"release":"r1"}');
  write(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { q: 'node -e ""' }, full: { f: 'node suite.cjs' }, singleTest: ['node', 'one.cjs', '{test}'] }));
  write(path.join(repo, 'state.json'), JSON.stringify(ids.map((id) => ({ id, status: 'failed' })))); write(path.join(repo, 'head'), '');
  const result = run(process.execPath, [gateFile, 'checks', out, 'verify']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const c = JSON.parse(fs.readFileSync(path.join(out, 'classification/results.json')));
  assert.deepEqual(c.evidence.map((x) => x.classification), ['baseline', 'suite-only', 'regression', 'unknown']);
  assert.equal(c.evidence[2].touched, null);
  assert.equal(c.baseline.reason, null);
  assert.deepEqual(c.baseline.identities.map((x) => x.id), ids);
  assert.equal(c.baseline.identities[3].status, null); assert.equal(c.baseline.identities[3].exitCode, 0);
  assert.equal(c.evidence[3].baseline, null);
  assert.deepEqual(fs.readFileSync(path.join(temp, 'singles'), 'utf8').trim().split('\n'), c.baseline.identities.map((x) => x.id));
});

test('a failed full check runs only its failing tests at the baseline, once per run, and names none for no test', (t) => {
  const temp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-single-baseline-'));
  t.after(() => removeFolder(temp));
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
  // One named test: its own run at the head, then at the baseline, never the full command.
  c = gate('t1');
  assert.deepEqual(seen('singles'), ['h t1', 'b t1']); assert.deepEqual(seen('setup'), ['s']);
  assert.deepEqual(c.evidence.map((x) => [x.id, x.baseline, x.classification]), [['t1', 'passed', 'regression']]);
  // The same test in a later failing check of the run: no baseline command and no setup.
  gate('t1');
  assert.deepEqual(seen('singles'), ['h t1', 'b t1', 'h t1']); assert.deepEqual(seen('setup'), ['s']);
  // A test not yet run at the baseline, a file the change adds, makes a fresh baseline run; its refused run is unknown, never baseline.
  c = gate('new,t1');
  assert.deepEqual(seen('singles').slice(3), ['h new', 'h t1', 'b new', 'b t1']); assert.deepEqual(seen('setup'), ['s', 's']);
  assert.deepEqual(c.evidence.map((x) => [x.id, x.baseline, x.classification]), [['new', null, 'unknown'], ['t1', 'passed', 'regression']]);
  assert.deepEqual(c.baseline.identities.map((x) => [x.id, x.status, x.exitCode]), [['new', null, 1], ['t1', 'passed', 0]]);
  assert.equal(seen('suites').length, 4);
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
});

test('a path identity outside the checkout is unknown and never run at the baseline, while plain identities are', (t) => {
  const temp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-outside-baseline-'));
  t.after(() => removeFolder(temp));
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
  t.after(() => removeFolder(dir));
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
  t.after(() => removeFolder(temp));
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
  const missing = 'command-that-does-not-exist-dh850';
  // cmd returns 1 for a missing command, just like an ordinary failed check.
  const commands = [[missing]];
  if (process.platform !== 'win32') commands.push(missing);
  for (const command of commands) {
    const direct = Array.isArray(command);
    const blocked = path.join(temp, direct ? 'direct' : 'shell');
    fs.mkdirSync(blocked);
    fs.writeFileSync(path.join(blocked, 'provenance.json'), JSON.stringify({ claimBaseline: git('rev-parse', 'HEAD') }));
    fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { t: 'node check.cjs' }, full: { t: command }, singleTest: ['node', '{test}'] }));
    const cannotStart = run(process.execPath, [gateFile, 'checks', blocked, 'verify']);
    assert.equal(cannotStart.status, 1);
    assert.match(cannotStart.stderr, /checks cannot start/);
    const [entry] = JSON.parse(fs.readFileSync(path.join(blocked, 'checks.json')));
    assert.deepEqual([entry.name, entry.exitCode, entry.cannotStart], direct
      ? ['t', null, 'the check process did not start (ENOENT)']
      : ['t', 127, 'a command of the check is missing or cannot be run (exit code 127)']);
    assert.equal(fs.existsSync(path.join(blocked, 'baseline')), false);
    assert.equal(fs.existsSync(path.join(blocked, 'classification')), false);
  }
});

test('workflow prompts direct retries to evidence and groom changed expectations', () => {
  const task = fs.readFileSync(path.join(root, 'components/workflows/hornbook-task/hornbook-task.yaml'), 'utf8');
  const groom = fs.readFileSync(path.join(root, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8');
  for (const word of ['baseline', 'suite-only', 'regression', 'flaky', 'loadSensitive', 'unknown', 'classification/results.json', 'baseline/results.json']) assert.ok(task.includes(word), word);
  assert.match(groom, /Name existing tests whose expectations must change/);
});

// A disposable repository with a committed claim baseline (the files), the gate's run folder and a gate runner. The untracked
// `head` file marks the head checkout: a single-test run that finds it is the head rerun, otherwise it is the baseline one.
function scratch(t, prefix, tiers, files) {
  const temp = fs.mkdtempSync(path.join(TEST_TMP, prefix));
  t.after(() => removeFolder(temp));
  const repo = path.join(temp, 'repo'), out = path.join(temp, 'out'), shared = path.join(repo, '.archon/workflows/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const run = (cmd, args, env = process.env) => spawnSync(cmd, args, { cwd: repo, env: { ...env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' }, encoding: 'utf8', windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const commit = (changes, message) => {
    for (const [name, data] of Object.entries(changes)) { fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true }); fs.writeFileSync(path.join(repo, name), data); }
    git('add', ...Object.keys(changes)); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q'); fs.writeFileSync(path.join(repo, '.git/info/exclude'), '.archon/\nhead\n');
  git('config', 'maintenance.auto', 'false'); git('config', 'gc.auto', '0');
  const claim = commit(files, 'base');
  fs.writeFileSync(path.join(out, 'provenance.json'), JSON.stringify({ claimBaseline: claim }));
  fs.writeFileSync(path.join(shared, 'checks.json'), '{}'); fs.writeFileSync(path.join(shared, 'identity.json'), '{"release":"r1"}');
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { q: 'node -e ""' }, singleTest: ['node', 'one.cjs', '{test}'], ...tiers }));
  fs.writeFileSync(path.join(repo, 'head'), '');
  const gate = (step, env = {}, dir = out) => run(process.execPath, [gateFile, 'checks', dir, step], { ...process.env, ...env });
  return { repo, out, commit, gate, read: (name) => JSON.parse(fs.readFileSync(path.join(out, name), 'utf8')) };
}
// The suite named by its first argument fails with the tests that environment variable lists. A single run writes its own entry:
// passed, except at the head for the tests FAIL_ALONE lists, which fail.
const suiteFiles = {
  'suite.cjs': `require('fs').writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify((process.env[process.argv[2]]||'').split(',').filter(Boolean).map((id)=>({id,status:'failed'})))); process.exit(1)`,
  'one.cjs': `const fs=require('fs'),id=process.argv[2],failing=fs.existsSync('head')&&(process.env.FAIL_ALONE||'').split(',').includes(id); fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id,status:failing?'failed':'passed'}])); process.exit(failing?1:0)`,
};

test('a failed check whose only failing test passed at the baseline and passes alone with its own result counts as passed', (t) => {
  const s = scratch(t, 'hb-recover-', { full: { full: 'node suite.cjs A' } }, suiteFiles);
  const result = s.gate('verify', { A: 't1' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^recovered full: .*t1/m);
  const records = s.read('checks.json');
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.exitCode, 0); assert.equal(record.suiteExitCode, 1);
  assert.equal(record.loadSensitive.length, 1);
  const [alone] = record.loadSensitive;
  assert.deepEqual(Object.keys(alone).sort(), ['durationMs', 'id', 'log', 'results']);
  assert.equal(alone.id, 't1'); assert.equal(typeof alone.durationMs, 'number');
  assert.equal(path.relative(s.out, alone.log), path.join('classification', 'verify', '0.log'));
  assert.equal(path.relative(s.out, alone.results), path.join('classification', 'verify', '0.json'));
  assert.deepEqual(JSON.parse(fs.readFileSync(alone.results, 'utf8')), [{ id: 't1', status: 'passed' }]);
  assert.equal(s.read('classification/results.json').evidence[0].classification, 'suite-only');
});

test('a recovered check never hides another failing check, a failure that does not pass alone or an exit 0 without a result', (t) => {
  const files = { ...suiteFiles, 'quiet.cjs': `process.exit(0)` };
  const s = scratch(t, 'hb-recover-guard-', { full: { a: 'node suite.cjs A', b: 'node suite.cjs B' }, singleTest: ['node', 'one.cjs', '{test}'] }, files);
  // The first check's only failing test passes alone; the second's fails alone: the gate fails and only the first record is recovered.
  let result = s.gate('verify', { A: 't1', B: 't2', FAIL_ALONE: 't2' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  let [a, b] = s.read('checks.json');
  assert.equal(a.exitCode, 0); assert.equal(a.suiteExitCode, 1); assert.deepEqual(a.loadSensitive.map((x) => x.id), ['t1']);
  assert.equal(b.exitCode, 1); assert.equal('loadSensitive' in b, false); assert.equal('suiteExitCode' in b, false);
  // One of two failing tests of a check fails alone: that check stays failed.
  result = s.gate('verify', { A: 't1,t3', FAIL_ALONE: 't3' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  [a] = s.read('checks.json'); assert.equal(a.exitCode, 1); assert.equal('loadSensitive' in a, false);
  // A check that names no failing test is never recovered.
  result = s.gate('verify', { A: '', B: '' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.deepEqual(s.read('checks.json').map((x) => x.exitCode), [1, 1]);
});

// DH-2676: `exec` leaves no shell to turn the signal into an exit code, so the gate itself must record it.
test('a killed check and a planned test without a result keep the check failed, and an old plan never counts', { skip: process.platform === 'win32' }, (t) => {
  const files = { ...suiteFiles, 'planned.cjs': `const fs=require('fs'),out=process.env.HB_TEST_RESULTS,{PLAN,KILL}=process.env; if(PLAN)fs.writeFileSync(out+'.expected',JSON.stringify(PLAN.split(','))); fs.writeFileSync(out,JSON.stringify([{id:'t1',status:'failed'}])); if(KILL)process.kill(process.pid,'SIGKILL'); process.exit(1)` };
  const s = scratch(t, 'hb-recover-killed-', { full: { full: 'exec node planned.cjs' } }, files);
  const round = (env) => {
    const { status, stdout, stderr } = s.gate('verify', env), [record] = s.read('checks.json');
    return { status, out: stdout + stderr, record, reasons: s.read('classification/results.json').evidence.map((x) => x.reason ?? '').join('\n') };
  };
  const killed = round({ PLAN: 't1', KILL: '1' });
  assert.deepEqual([killed.status, killed.record.exitCode, 'loadSensitive' in killed.record], [1, 137, false], killed.out);
  assert.match(killed.reasons, /killed.*137/);
  const missing = round({ PLAN: 't1,t2' });
  assert.deepEqual([missing.status, missing.record.exitCode, 'loadSensitive' in missing.record], [1, 1, false], missing.out);
  assert.match(missing.reasons, /1 planned test has no result: t2/);
  const last = round({});
  assert.deepEqual([last.status, last.record.exitCode, last.record.suiteExitCode], [0, 0, 1], last.out);
});

// DH-2785: every test fails on the old code (no head file) and passes alone on the new one unless FAIL_ALONE lists it. The old
// code also writes a failed entry for a file it does not have, and no entry for the test NO_RESULT names. SINGLES logs each single run.
test('a test that passes alone on the new code goes on without a run on the old code, unless the old code lacks its file', (t) => {
  const kept = 'test/kept.test.mjs', broken = 'test/broken.test.mjs', added = 'test/added.test.mjs';
  const files = { ...suiteFiles, [kept]: '// kept\n', [broken]: '// broken\n', 'one.cjs': `const fs=require('fs'),id=process.argv[2],head=fs.existsSync('head'); fs.appendFileSync(process.env.SINGLES,(head?'new ':'old ')+id+'\\n'); const failing=!head||(process.env.FAIL_ALONE||'').split(',').includes(id); if(head||process.env.NO_RESULT!==id)fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id,status:failing?'failed':'passed'}])); process.exit(failing?1:0)` };
  const s = scratch(t, 'hb-alone-first-', { full: { full: 'node suite.cjs A' } }, files);
  const singles = path.join(path.dirname(s.repo), 'singles');
  const round = (env) => {
    fs.rmSync(singles, { force: true });
    const { status, stdout, stderr } = s.gate('verify', { ...env, SINGLES: singles }), { evidence } = s.read('classification/results.json');
    return { status, out: stdout + stderr, record: s.read('checks.json')[0], evidence, labels: evidence.map((x) => [x.id, x.classification]), runs: fs.readFileSync(singles, 'utf8').trim().split('\n') };
  };
  // A file the old code has: one run, on the new code, and the check goes on for the reason it prints.
  let r = round({ A: kept });
  assert.deepEqual([r.status, r.labels], [0, [[kept, 'suite-only']]], r.out);
  assert.deepEqual(r.record.loadSensitive.map((x) => x.id), [kept]);
  assert.deepEqual(r.runs, [`new ${kept}`]);
  assert.equal(fs.existsSync(path.join(s.out, 'baseline/results.json')), false);
  for (const text of [r.evidence[0].guidance, r.out.match(/^recovered full: .*$/m)?.[0]]) {
    assert.match(text, /passes (?:when run )?alone/i);
    assert.doesNotMatch(text, /passed (?:at|before)/i);
  }
  // One of two also fails alone: only that one is run on the old code, and it still stops the build.
  r = round({ A: `${kept},${broken}`, FAIL_ALONE: broken });
  assert.deepEqual([r.status, r.labels], [1, [[broken, 'baseline'], [kept, 'suite-only']]], r.out);
  assert.deepEqual(r.runs, [`new ${broken}`, `new ${kept}`, `old ${broken}`]);
  // A plain name goes on when the old code gives a result, passed or failed, and stays unknown when it gives none.
  r = round({ A: 'a plain name' });
  assert.deepEqual([r.status, r.labels, r.runs], [0, [['a plain name', 'suite-only']], ['new a plain name', 'old a plain name']], r.out);
  r = round({ A: 'no result', NO_RESULT: 'no result' });
  assert.deepEqual([r.status, r.labels], [1, [['no result', 'unknown']]], r.out);
  // A file the claim baseline does not have still stops the build, although its run there reports it as failed.
  s.commit({ [added]: '// added\n' }, 'add a test');
  r = round({ A: added });
  assert.deepEqual([r.status, r.labels, r.runs], [1, [[added, 'unknown']], [`new ${added}`, `old ${added}`]], r.out);
  assert.match(r.evidence[0].reason, /claim baseline has no such test file/);
  // Without a claim baseline nothing says who added a file, so the reason names what is missing.
  fs.writeFileSync(path.join(s.out, 'provenance.json'), '{}');
  r = round({ A: kept });
  assert.deepEqual([r.status, r.labels, r.runs], [1, [[kept, 'unknown']], [`new ${kept}`]], r.out);
  assert.match(r.evidence[0].reason, /no usable claim baseline/);
});

test('an isolated run that exits 0 without a passed entry of its own is unknown and keeps the check failing', (t) => {
  const s = scratch(t, 'hb-recover-noentry-', { full: { full: 'node suite.cjs A' } }, { ...suiteFiles, 'one.cjs': `if(!require('fs').existsSync('head'))require('fs').writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id:process.argv[2],status:'passed'}]))` });
  const result = s.gate('verify', { A: 't1' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const [item] = s.read('classification/results.json').evidence;
  assert.equal(item.baseline, 'passed'); assert.equal(item.isolated.exitCode, 0);
  assert.equal(item.classification, 'unknown'); assert.match(item.reason, /no passed entry/);
  assert.equal('loadSensitive' in s.read('checks.json')[0], false);
});

test('a failure that fails alone is flaky when the change touches neither the test nor its imports, and a regression when it does', (t) => {
  const files = {
    ...suiteFiles,
    'lib.mjs': 'export const x = 1;\n', 'other.txt': 'a\n',
    'test/a.test.mjs': "import { x } from '../lib.mjs';\nconsole.log(x);\n",
    'test/b.test.mjs': "import {\n  x,\n} from '../lib';\nconsole.log(x);\n",
  };
  const s = scratch(t, 'hb-flaky-', { full: { full: 'node suite.cjs A' } }, files);
  const env = { A: 'test/a.test.mjs,test/b.test.mjs,t1', FAIL_ALONE: 'test/a.test.mjs,test/b.test.mjs,t1' };
  // The change touches neither test file nor the module they import: flaky. A title that names no file stays a regression.
  s.commit({ 'other.txt': 'b\n' }, 'change');
  let result = s.gate('verify', env);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /^2 flaky /m);
  let evidence = Object.fromEntries(s.read('classification/results.json').evidence.map((x) => [x.id, x]));
  for (const id of ['test/a.test.mjs', 'test/b.test.mjs']) {
    assert.equal(evidence[id].classification, 'flaky'); assert.equal(evidence[id].touched, false);
    assert.match(evidence[id].guidance, /does not touch the test, the modules it imports or a file they name/); assert.match(evidence[id].guidance, /Do not repair it/); assert.match(evidence[id].guidance, /coordinator:/);
  }
  assert.equal(evidence.t1.classification, 'regression'); assert.equal(evidence.t1.touched, null);
  assert.equal('loadSensitive' in s.read('checks.json')[0], false);
  // The change now touches the imported module: both are regressions.
  s.commit({ 'lib.mjs': 'export const x = 2;\n' }, 'touch the import');
  result = s.gate('verify', env);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /\d flaky/);
  evidence = Object.fromEntries(s.read('classification/results.json').evidence.map((x) => [x.id, x]));
  for (const id of ['test/a.test.mjs', 'test/b.test.mjs']) { assert.equal(evidence[id].classification, 'regression'); assert.equal(evidence[id].touched, true); }
});

// DH-1796: a test, or a module it imports, that names a changed file in a whole string literal is touched by the change.
function namedFileCase(t, prefix, files, id) {
  const s = scratch(t, prefix, { full: { full: 'node suite.cjs A' } }, { ...suiteFiles, 'docs/x.md': 'a\n', ...files });
  s.commit({ 'docs/x.md': 'b\n' }, 'change');
  const result = s.gate('verify', { A: id, FAIL_ALONE: id });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const [item] = s.read('classification/results.json').evidence;
  assert.equal(item.id, id); assert.equal(item.classification, 'regression'); assert.equal(item.touched, true);
  assert.match(item.guidance, /Repair it first/);
}

test('a failure that fails alone is a regression when the test names a changed file by its repository path', (t) => {
  namedFileCase(t, 'hb-named-root-', { 'test/n.test.mjs': "import fs from 'node:fs';\nfs.readFileSync(\"docs/x.md\", 'utf8');\n" }, 'test/n.test.mjs');
});

test('a failure that fails alone is a regression when only an imported helper names a changed file', (t) => {
  namedFileCase(t, 'hb-named-helper-', {
    'helper.mjs': "export const doc = `docs/x.md`;\n",
    'test/n.test.mjs': "import { doc } from '../helper.mjs';\nconsole.log(doc);\n",
  }, 'test/n.test.mjs');
});

test('a failure that fails alone is a regression when the test names a changed file relative to its own folder', (t) => {
  namedFileCase(t, 'hb-named-relative-', { 'test/n.test.mjs': "// it's read from the test folder\nconst doc = '../docs/x.md';\nconsole.log(doc);\n" }, 'test/n.test.mjs');
});

test('a recovered verify check under an afterFix tier is marked as owing the whole suite', (t) => {
  const s = scratch(t, 'hb-recover-afterfix-', { full: { f: 'node suite.cjs A' }, afterFix: { a: 'node suite.cjs A' } }, suiteFiles);
  const result = s.gate('verify', { A: 't1' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const [record] = s.read('checks.json');
  assert.equal(record.name, 'a'); assert.equal(record.exitCode, 0); assert.equal(record.suiteExitCode, 1); assert.equal(record.wholeSuiteOwed, true);
  assert.deepEqual(record.loadSensitive.map((x) => x.id), ['t1']);
});

// DH-1245: the project's record of classified failure fingerprints. The suite prints REPORT (a spec-style failure report for ID) and
// fails with ID; a single run logs h (head) or b (baseline) to SINGLES and fails alone at the head for the ids FAIL_ALONE lists.
const ID = 'test/a.test.mjs';
const fpFiles = {
  'suite.cjs': `const fs=require('fs');
    fs.appendFileSync(process.env.SINGLES+'-suite','s');
    console.log(process.env.REPORT);
    const ids=process.env.ID.split(',');
    if(process.env.SCAN && !require('./scan.cjs')()) process.exit(0);
    fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify(ids.map(id=>({id,status:'failed'}))));
    process.exit(1)`,
  'one.cjs': `const fs=require('fs'),id=process.argv[2],head=fs.existsSync('head');
    fs.appendFileSync(process.env.SINGLES,head?'h':'b');
    const failing=process.env.SCAN ? require('./scan.cjs')() : head&&(process.env.FAIL_ALONE||'').split(',').includes(id);
    if(head && process.env.BAD==='missing') process.exit(0);
    fs.writeFileSync(process.env.HB_TEST_RESULTS,head && process.env.BAD==='malformed' ? '{' : JSON.stringify([{id,status:failing?'failed':'passed'}]));
    process.exit(failing?1:0)`,
  'scan.cjs': `const fs=require('fs');
    module.exports=()=>fs.readdirSync('inputs').some(name=>{
      if(fs.readFileSync('inputs/'+name,'utf8')!=='bad') return false;
      console.log('invalid input',name); return true;
    })`,
  [ID]: "import scan from '../scan.cjs'; scan();\n", 'inputs/value': 'ok', 'other.txt': 'a\n',
};
const report = ({ ansi = false, ms = 12, tmp = '/tmp/hb-aaa111', line = 'boom' } = {}) =>
  `${ansi ? '\u001b[31m' : ''}${ID}:3:1${ansi ? '\u001b[0m' : ''}\n✖ a flaky one (${ms}ms)\n  Error: ${line} after ${ms}ms in ${tmp}/lib.js\n      at foo (${tmp}/lib.js:1:1)\n`;
const fpOf = (text, id = ID) => fingerprintOf('full', id, failureLine(text, id));
function fpScratch(t, prefix, files = {}) {
  const full = { full: 'node suite.cjs' };
  const s = scratch(t, prefix, { full, afterFix: full }, { ...fpFiles, ...files });
  const singles = path.join(path.dirname(s.repo), 'singles'), record = path.join(s.repo, '.hornbook/checks/fingerprints.json');
  const reruns = () => (fs.existsSync(singles) ? fs.readFileSync(singles, 'utf8') : '');
  const seed = (entries) => { fs.mkdirSync(path.dirname(record), { recursive: true }); fs.writeFileSync(record, JSON.stringify({ version: 1, entries })); };
  const entry = (text, over = {}) => ({ fingerprint: fpOf(text), check: 'full', id: ID, classification: 'load-sensitive', baseline: null, task: 'DH-1', run: 'r', firstSeen: new Date().toISOString(), lastSeen: new Date().toISOString(), hits: 1, ...over });
  const go = (text, over = {}, dir) => s.gate(dir ? 'post-fix' : 'verify', { ID, REPORT: text, SINGLES: singles, ...over }, dir);
  return { ...s, suites: () => fs.readFileSync(singles + '-suite', 'utf8'), reruns, seed, entry, go, record, entries: () => JSON.parse(fs.readFileSync(record, 'utf8')).entries };
}

test('failure fingerprints ignore ANSI, durations and temporary paths and change with the error line', (t) => {
  const same = [report(), report({ ansi: true, ms: 987, tmp: '/var/folders/zz/other' })].map((x) => fpOf(x));
  assert.match(same[0], /^[0-9a-f]{64}$/);
  assert.equal(same[0], same[1]);
  assert.notEqual(same[0], fpOf(report({ line: 'another failure' })));
  assert.notEqual(same[0], fingerprintOf('quick', ID, failureLine(report(), ID)));
  // No readable line: no fingerprint. Markup is never the line, and a name with no line after it has none.
  assert.equal(failureLine('nothing here\n', ID), null);
  assert.equal(failureLine(`${ID}\n✖ x\n  at y\n`, ID), null);
  assert.equal(fingerprintOf('full', ID, null), null);
  assert.ok(failureLine(report({ line: 'x'.repeat(500) }), ID).length <= 200);
  // DH-3141: a folder with a space counts as one path where hb knows the folder or Node itself quotes the file.
  const saved = Object.fromEntries(['TMPDIR', 'TMP', 'TEMP'].map((key) => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  const drive = process.platform === 'win32' ? 'C:' : '';
  const known = ['run a1', 'run b2'].map((name) => {
    const tmp = `${drive}/srv/${name}`;
    Object.assign(process.env, { TMPDIR: tmp, TMP: tmp, TEMP: tmp });
    return fpOf(report({ tmp }));
  });
  assert.equal(known[0], known[1], 'two temporary folders with a space');
  const lines = (...texts) => new Set(texts.map((line) => fpOf(report({ line })))).size;
  for (const quoted of [(f) => `ENOENT: no such file or directory, open '${f}/list.json'`, (f) => `EXDEV: cross-device link not permitted, rename '${f}/a' -> '${f}/b'`, (f) => `Cannot find module '${f}/list.mjs'`])
    assert.equal(lines(quoted('/work/run a1'), quoted('/work/run b2')), 1, quoted('/work/run a1'));
  // The search for Node's wording has an end, so a long log line stays quick to read.
  const far = (f) => `ENOENT: no such file${' '.repeat(300)}or directory, open '${f}/list.json'`;
  assert.equal(lines(far('/work/run a1'), far('/work/run b2')), 2, 'a file named far behind the error code');
  // What was recorded for a path without a space stays valid, and a quoted command or message is not a path.
  assert.equal(failureLine(report(), ID), `${ID}:3:1 | Error: boom after <duration> in <path>`);
  assert.equal(failureLine(report({ line: "ENOENT: no such file or directory, open '/work/a(1)/list.json'" }), ID), `${ID}:3:1 | Error: ENOENT: no such file or directory, open '<path>(1)<path>' after <duration> in <path>`);
  for (const pair of [["'/usr/bin/git push origin' exited 1", "'/usr/bin/git status --short' exited 1"], ['"/api/cart returned 500"', '"/api/cart returned 404"'],
    ["E2E: failed, run '/usr/bin/git push origin'", "E2E: failed, run '/usr/bin/git status --short'"]]) assert.equal(lines(...pair), 2, pair[0]);
});

test('the gate records a new failure fingerprint as load-sensitive, once, and never the raw output', (t) => {
  const s = fpScratch(t, 'hb-fp-new-');
  assert.equal(fs.existsSync(s.record), false);
  const result = s.go(report());
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const [item] = s.read('classification/results.json').evidence;
  assert.equal(item.classification, 'suite-only'); assert.equal(item.record, 'new');
  assert.equal(item.fingerprint, fpOf(report()));
  assert.match(result.stdout, new RegExp(`^new failure fingerprint ${item.fingerprint} .*${ID}`, 'm'));
  const [entry, ...rest] = s.entries();
  assert.equal(rest.length, 0);
  assert.deepEqual([entry.check, entry.id, entry.classification, entry.baseline], ['full', ID, 'load-sensitive', null]);
  assert.equal(entry.hits, 1);
  assert.ok(!fs.readFileSync(s.record, 'utf8').includes('boom'));
  // A second log that differs only in ANSI codes, a duration and a temporary path is the same fingerprint and is known; a changed error line is new.
  assert.equal(s.go(report({ ansi: true, ms: 987, tmp: '/var/q' })).status, 0);
  assert.equal(s.read('classification/results.json').evidence[0].fingerprint, item.fingerprint);
  assert.equal(s.go(report({ line: 'another failure' })).status, 0);
  const next = s.read('classification/results.json').evidence[0];
  assert.equal(next.record, 'new'); assert.notEqual(next.fingerprint, item.fingerprint);
  assert.equal(s.entries().length, 2);
});

test('a failure with no readable line, a regression and an unknown are never recorded', (t) => {
  const s = fpScratch(t, 'hb-fp-never-');
  let result = s.go('nothing names the test');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal('fingerprint' in s.read('classification/results.json').evidence[0], false);
  result = s.go(report(), { FAIL_ALONE: ID });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const [item] = s.read('classification/results.json').evidence;
  assert.equal(item.classification, 'flaky'); assert.equal(item.record, 'new');
  // The change now touches the test: a regression, kept out of the record.
  fs.rmSync(path.dirname(s.record), { recursive: true });
  s.commit({ [ID]: "console.log('changed');\n" }, 'touch the test');
  result = s.go(report(), { FAIL_ALONE: ID });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(s.read('classification/results.json').evidence[0].classification, 'regression');
  assert.equal(fs.existsSync(s.record), false);
});

test('a load-sensitive fingerprint recovers only after one fresh head pass without a baseline run', (t) => {
  const s = fpScratch(t, 'hb-fp-known-');
  s.seed([s.entry(report())]);
  const result = s.go(report({ ansi: true, ms: 3 }));
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(s.suites(), 's');
  assert.equal(s.reruns(), 'h');
  assert.match(result.stdout, new RegExp(`^1 known \\(already classified by a recorded fingerprint\\): ${ID}`, 'm'));
  const [item] = s.read('classification/results.json').evidence;
  assert.deepEqual([item.classification, item.stored, item.record, item.fingerprint], ['known', 'load-sensitive', 'known', fpOf(report())]);
  assert.match(item.guidance, /recorded fingerprint/);
  const [record] = s.read('checks.json');
  assert.equal(record.exitCode, 0); assert.equal(record.suiteExitCode, 1);
  assert.equal(record.wholeSuiteOwed, true);
  const { log, results, durationMs } = item.isolated;
  assert.deepEqual(JSON.parse(fs.readFileSync(results)), [{ id: ID, status: 'passed' }]);
  assert.deepEqual(record.loadSensitive, [{ id: ID, known: true, classification: 'load-sensitive', fingerprint: fpOf(report()), log, results, durationMs }]);
  assert.equal(fs.existsSync(path.join(s.out, 'baseline')), false);
  // A reuse bumps lastSeen and hits.
  assert.equal(s.entries()[0].hits, 2);
});

test('post-fix keeps a matching scanner failure that reproduces on a changed input', (t) => {
  const s = fpScratch(t, 'hb-fp-scan-');
  s.seed([s.entry(report())]);
  s.commit({ 'inputs/value': 'bad' }, 'break a discovered input');
  const dir = path.join(s.out, 'post-fix/1');
  fs.mkdirSync(dir, { recursive: true });
  const result = s.go(report(), { SCAN: '1' }, dir);
  assert.equal(result.status, 0, result.stdout + result.stderr); // post-fix reports through the round receipt
  const [check] = s.read('post-fix/1/checks.json');
  assert.equal(check.exitCode, 1, result.stdout);
  assert.equal(check.loadSensitive, undefined);
  assert.equal(s.suites(), 's');
  assert.equal(s.reruns(), 'hb');
  const [item] = s.read('classification/results.json').evidence;
  assert.deepEqual([item.fingerprint, item.baseline, item.classification, item.isolated.exitCode], [fpOf(report()), 'passed', 'flaky', 1]);
  assert.equal(path.relative(s.out, item.isolated.log), path.join('classification', 'post-fix', '1', '0.log'));
  for (const log of [check.log, item.isolated.log]) assert.match(fs.readFileSync(log, 'utf8'), /invalid input value/);
  assert.deepEqual(JSON.parse(fs.readFileSync(item.isolated.results)), [{ id: ID, status: 'failed' }]);
});

for (const bad of ['missing', 'malformed', 'timeout']) test(`a recorded match cannot recover with ${bad} evidence`, (t) => {
  const s = fpScratch(t, 'hb-fp-invalid-');
  s.seed([s.entry(report())]);
  const env = { BAD: bad };
  if (bad === 'timeout') {
    // Advance the gate's deadline timer only after the suite has run.
    fs.writeFileSync(path.join(s.repo, 'clock.cjs'), `
      if (process.argv[2] === 'checks') {
        const timer = setTimeout;
        global.setTimeout = (fn, ms, ...args) => {
          if (ms > 5000 && require('fs').existsSync(process.env.SINGLES+'-suite')) {
            performance.now = () => Number.MAX_SAFE_INTEGER;
            return timer(fn, 0);
          }
          return timer(fn, ms, ...args);
        };
      }`);
    env.NODE_OPTIONS = '--require=./clock.cjs';
  }
  const result = s.go(report(), env);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const c = s.read('classification/results.json');
  const item = c.evidence.find(x => x.id === ID);
  assert.equal(item.classification, 'unknown');
  assert.equal(s.read('checks.json')[0].exitCode, 1);
  if (bad === 'timeout') assert.equal(item.isolated.timedOut, true);
  else assert.match(item.reason, /no passed entry/);
});

// The first 20 have a file on the old code and pass alone, so they need no run there: a `b` would come from the test beyond the limit.
test('at most 20 failing tests run alone, and one beyond that limit keeps the check failed and is not asked on the old code', (t) => {
  const first = Array.from({ length: 20 }, (_, i) => `a${String(i).padStart(2, '0')}`);
  const s = fpScratch(t, 'hb-fp-limit-', Object.fromEntries(first.map((id) => [id, `${id}\n`])));
  const round = (entries) => {
    s.seed(entries);
    const before = s.reruns().length, result = s.go(report(), { ID: [ID, ...first].join(',') });
    const { evidence, limitReached } = s.read('classification/results.json'), [check] = s.read('checks.json'), beyond = evidence.at(-1);
    return {
      status: result.status, exitCode: check.exitCode, recovered: 'loadSensitive' in check, limitReached, runs: s.reruns().slice(before),
      first: evidence.slice(0, -1).map((x) => [x.id, x.classification]), beyond: [beyond.id, beyond.classification, beyond.isolated, beyond.baseline, beyond.reason],
    };
  };
  const kept = {
    status: 1, exitCode: 1, recovered: false, limitReached: true, runs: 'h'.repeat(20),
    first: first.map((id) => [id, 'suite-only']), beyond: [ID, 'unknown', null, null, '20 isolated rerun limit reached'],
  };
  assert.deepEqual({ recorded: round([s.entry(report())]), unrecorded: round([]) }, { recorded: kept, unrecorded: kept });
});

test('a recorded fingerprint is not reused for a touched test, an expired entry or another claim baseline', (t) => {
  const s = fpScratch(t, 'hb-fp-guards-');
  const claim = s.read('provenance.json').claimBaseline;
  const alone = { FAIL_ALONE: ID };
  // An entry that expired 31 days ago: reclassified, so the reruns run and the flaky test keeps the check failing.
  const old = new Date(Date.now() - 31 * 86400000).toISOString();
  s.seed([s.entry(report(), { firstSeen: old, lastSeen: old })]);
  let result = s.go(report(), alone);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(s.reruns(), 'hb');
  assert.equal(s.read('classification/results.json').evidence[0].classification, 'flaky');
  // A baseline entry of another claim baseline is not reused; one of this claim baseline is. The baseline run is kept from the first rerun.
  s.seed([s.entry(report(), { classification: 'baseline', baseline: 'f'.repeat(40) })]);
  result = s.go(report(), alone);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(s.reruns(), 'hbh');
  s.seed([s.entry(report(), { classification: 'baseline', baseline: claim })]);
  result = s.go(report(), alone);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(s.reruns(), 'hbh');
  assert.equal(s.read('classification/results.json').evidence[0].stored, 'baseline');
  // A change that touches the test is never masked.
  s.seed([s.entry(report())]);
  s.commit({ [ID]: "console.log('changed');\n" }, 'touch the test');
  result = s.go(report(), alone);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(s.reruns(), 'hbhh');
  assert.equal(s.read('classification/results.json').evidence[0].classification, 'regression');
});

test('a record that cannot be read or written never fails a check and leaves no record value', (t) => {
  const s = fpScratch(t, 'hb-fp-store-');
  fs.mkdirSync(path.dirname(s.record), { recursive: true }); fs.writeFileSync(s.record, '{not json');
  let result = s.go(report());
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^fingerprint record unreadable, classifying as before/m);
  assert.equal(s.entries().length, 1);
  // The store folder is a file: nothing can be written, the check is classified as before and the identity keeps no record value.
  fs.rmSync(path.dirname(s.record), { recursive: true }); fs.writeFileSync(path.dirname(s.record), 'x');
  result = s.go(report());
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^fingerprint record not written, classifying as before/m);
  const [item] = s.read('classification/results.json').evidence;
  assert.equal(item.classification, 'suite-only'); assert.equal('record' in item, false);
});

test('the record drops entries older than 30 days, keeps the newest 200 and is written whole', (t) => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'hb-fp-record-'));
  t.after(() => removeFolder(project));
  assert.deepEqual(readRecord(project), []);
  const at = (days) => new Date(Date.now() - days * 86400000).toISOString();
  const make = (n, firstSeen, lastSeen) => ({ fingerprint: n.toString(16).padStart(64, '0'), check: 'full', id: `t${n}`, classification: 'load-sensitive', baseline: null, task: 'DH-1', run: 'r', firstSeen, lastSeen, hits: 1 });
  const entries = [make(0, at(31), at(0)), ...Array.from({ length: 201 }, (_, i) => make(i + 1, at(1), at(i === 0 ? 5 : 1 + i / 1000)))];
  const kept = writeRecord(project, entries);
  assert.equal(kept.length, 200);
  assert.equal(kept.some((e) => e.id === 't0'), false); assert.equal(kept.some((e) => e.id === 't1'), false);
  assert.equal(readRecord(project).length, 200);
  assert.deepEqual(fs.readdirSync(path.dirname(recordPath(project))), ['fingerprints.json']);
  assert.equal(recoverable(make(1, at(31), at(0)), null), false);
  assert.equal(recoverable(make(1, at(1), at(0)), null), true);
  assert.equal(recoverable({ ...make(1, at(1), at(0)), classification: 'baseline', baseline: 'a'.repeat(40) }, null), false);
});

test('the project state folder ignores the fingerprint record the gate writes', () => {
  assert.match(HARNESS_GITIGNORE, /^checks\/$/m);
});

test('the two fingerprints module copies are byte-identical', () => {
  assert.equal(fs.readFileSync(path.join(root, 'components/workflows/.shared/fingerprints.mjs'), 'utf8'), fs.readFileSync(path.join(root, 'components/backlog/lib/fingerprints.mjs'), 'utf8'));
});
