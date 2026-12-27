import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { acquireHeavyCheckSync, processIdentity, identityGone } from '../components/workflows/.shared/heavy-checks.mjs';
import { whenReady } from '../components/workflows/.shared/process-tree.mjs';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validate, loadManifest } from '../src/manifest.mjs';
import { buildRelease } from '../src/build.mjs';
import { keptSetup } from '../src/integrate.mjs';
import { sha256 } from '../src/util.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { preloadEnv } from './runtime-fakes.cjs';
const FAKES = path.join(import.meta.dirname, 'runtime-fakes.cjs');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const gate = path.join(root, 'components/workflows/.shared/gate.mjs');
const json = (p, x) => fs.writeFileSync(p, JSON.stringify(x));

test('setup validation, inheritance and release digest', async (t) => {
  const m = { name: 'p', version: '1.0.0', components: {} };
  for (const checkSetup of [[], [''], [1], 'node x', {}, null]) assert.throws(() => validate({ ...m, checkSetup }), /checkSetup/);
  assert.doesNotThrow(() => validate({ ...m, checkSetup: ['node', 'setup.mjs'] }));
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-setup-build-'));
  t.after(() => removeFolder(dir));
  const component = (name, kind) => ({ kind, source: { type: 'local', path: path.join(root, 'components', name) } });
  const base = { ...m, agents: ['codex'], archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] }, components: { core: component('core', 'plugin'), policy: component('policy', 'policy'), workflows: { ...component('workflows', 'workflows'), include: ['.shared', 'hornbook-selftest'] } }, checks: { test: 'node -e 0' } };
  json(path.join(dir, 'harness.json'), base);
  const a = await buildRelease(dir, { outDir: path.join(dir, 'a') });
  assert.equal(fs.existsSync(path.join(a.dir, 'archon/hornbook/.shared/check-setup.json')), false);
  json(path.join(dir, 'harness.json'), { ...base, checkSetup: ['node', 'scripts/setup.mjs'] });
  const b = await buildRelease(dir, { outDir: path.join(dir, 'b') });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b.dir, 'archon/hornbook/.shared/check-setup.json'))), ['node', 'scripts/setup.mjs']);
  assert.notEqual(fs.readFileSync(path.join(a.dir, 'archon/hornbook/hornbook-selftest/hornbook-selftest.yaml'), 'utf8'), fs.readFileSync(path.join(b.dir, 'archon/hornbook/hornbook-selftest/hornbook-selftest.yaml'), 'utf8'));
  const child = path.join(dir, 'child'); fs.mkdirSync(child);
  json(path.join(child, 'harness.json'), { extends: '..', checkSetup: ['node', 'other'] });
  assert.deepEqual(loadManifest(child).checkSetup, ['node', 'other']);
});

test('setup runs before checks, baseline setup and reuse; failures stop checks', (t) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-setup-gate-'));
  t.after(() => removeFolder(dir));
  const repo = path.join(dir, 'repo'), out = path.join(dir, 'out'), shared = path.join(repo, '.archon/workflows/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: { ...process.env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' }, windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q'); fs.writeFileSync(path.join(repo, '.git/info/exclude'), '.archon/\nmarker\n');
  fs.writeFileSync(path.join(repo, 'setup.cjs'), `const fs=require('fs');fs.writeFileSync('marker','ok');fs.appendFileSync(${JSON.stringify(path.join(dir, 'order'))},'s')`);
  // At the head, once the fail file exists, the check fails with the test `t`; a single run (`node check.cjs t`) has its own argument.
  fs.writeFileSync(path.join(repo, 'check.cjs'), `const fs=require('fs');if(fs.readFileSync('marker','utf8')!=='ok')process.exit(1);fs.appendFileSync(${JSON.stringify(path.join(dir, 'order'))},process.argv[2]?'t':'c');const failing=process.cwd()===${JSON.stringify(repo)} && fs.existsSync(${JSON.stringify(path.join(dir, 'fail'))});if(process.env.HB_TEST_RESULTS)fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify(failing?[{id:'t',status:'failed'}]:[{id:process.argv[2]||'t',status:'passed'}]));if(failing)process.exit(1)`);
  git('add', 'setup.cjs', 'check.cjs'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  json(path.join(out, 'provenance.json'), { claimBaseline: git('rev-parse', 'HEAD') });
  json(path.join(shared, 'identity.json'), { release: 'r' }); json(path.join(shared, 'checks.json'), { test: 'node check.cjs' });
  json(path.join(shared, 'check-setup.json'), ['node', 'setup.cjs']);
  const check = (o, ...args) => run(process.execPath, [gate, 'checks', o, ...args]);
  assert.equal(check(out, 'verify').status, 0); assert.equal(fs.readFileSync(path.join(dir, 'order'), 'utf8'), 'sc');
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'check-setup.json'))).exitCode, 0);
  assert.equal(check(out, 'verify', '--reuse').status, 0); assert.equal(fs.readFileSync(path.join(dir, 'order'), 'utf8'), 'sc');
  fs.unlinkSync(path.join(repo, 'marker'));
  json(path.join(shared, 'check-tiers.json'), { quick: { q: 'node check.cjs' }, full: { f: 'node check.cjs' }, singleTest: ['node', 'check.cjs', '{test}'], baselineSetup: ['node', '-e', `require('fs').appendFileSync(${JSON.stringify(path.join(dir, 'order'))},'b')`] });
  const seen = () => fs.readFileSync(path.join(dir, 'order'), 'utf8');
  assert.equal(check(out, 'implement').status, 0); assert.equal(seen(), 'scsc');
  assert.equal(check(out, 'verify').status, 0); assert.equal(seen(), 'scscsc');
  assert.equal(check(out, 'verify', '--reuse').status, 0); assert.equal(seen(), 'scscsc');
  assert.equal(fs.existsSync(path.join(out, 'baseline')), false);
  fs.writeFileSync(path.join(dir, 'fail'), '');
  // The failed full check ('c' at the head) runs its failing test alone at the head ('t'), then at the baseline after both setups ('sb' then 't').
  assert.equal(check(out, 'verify').status, 1); assert.equal(seen(), 'scscscsctsbt');
  let baseline = JSON.parse(fs.readFileSync(path.join(out, 'baseline/results.json'))); assert.equal(baseline.checkSetup.exitCode, 0); assert.ok(fs.existsSync(baseline.checkSetup.log));
  assert.deepEqual(baseline.identities.map((x) => [x.id, x.status]), [['t', 'passed']]);
  // A failed full check reuses complete baseline evidence, but missing setup logs force a refresh.
  assert.equal(check(out, 'verify').status, 1); assert.equal(seen(), 'scscscsctsbtsct');
  fs.unlinkSync(baseline.checkSetup.log); assert.equal(check(out, 'verify').status, 1); assert.equal(seen(), 'scscscsctsbtsctsctsbt');
  baseline = JSON.parse(fs.readFileSync(path.join(out, 'baseline/results.json'))); fs.unlinkSync(baseline.setup.log);
  assert.equal(check(out, 'verify').status, 1); assert.equal(seen(), 'scscscsctsbtsctsctsbtsctsbt');
  json(path.join(shared, 'check-setup.json'), ['node', '-e', `if(process.cwd()!==${JSON.stringify(repo)})process.exit(4);require('fs').writeFileSync('marker','ok')`]);
  baseline = JSON.parse(fs.readFileSync(path.join(out, 'baseline/results.json'))); fs.unlinkSync(baseline.checkSetup.log);
  assert.equal(check(out, 'verify').status, 1);
  baseline = JSON.parse(fs.readFileSync(path.join(out, 'baseline/results.json'))); assert.match(baseline.reason, /check setup failed/); assert.equal(baseline.identities.length, 0);
  json(path.join(shared, 'check-setup.json'), ['node', '-e', 'process.stderr.write("broken");process.exit(3)']);
  let r = check(out, 'verify'); assert.equal(r.status, 1); assert.match(r.stdout, /FAIL setup.*\nbroken/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'baseline/results.json'))), baseline);
  fs.unlinkSync(path.join(shared, 'check-tiers.json')); json(path.join(shared, 'check-limit.json'), { seconds: 0.2 });
  json(path.join(shared, 'check-setup.json'), ['node', '-e', 'setInterval(()=>{},1000)']);
  r = check(out, 'verify'); assert.equal(r.status, 1); assert.match(r.stdout, /FAIL setup/); assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'check-setup.json'))).timedOut, true);
  json(path.join(shared, 'check-setup.json'), ['node', '-e', 'process.exit(3)']);
  const post = path.join(out, 'post-fix/1'); fs.mkdirSync(post, { recursive: true }); r = check(post, 'post-fix'); assert.equal(r.status, 1); assert.match(r.stdout, /FAIL setup/); assert.ok(fs.existsSync(path.join(post, 'check-setup.log')));
});


const sourceText = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');

const SETUP_SENTENCE = 'If .archon/workflows/hornbook/.shared/check-setup.json exists, run its argv command once before your closest checks.';
const SETUP_EVIDENCE = {
  implement: ['Failure evidence: setup evidence is in `$ARTIFACTS_DIR/check-setup.json` and `$ARTIFACTS_DIR/check-setup.log`.'],
  fix: [
    "The verify step's setup evidence is in $ARTIFACTS_DIR/check-setup.json and $ARTIFACTS_DIR/check-setup.log.",
    'Setup evidence for post-fix is in $ARTIFACTS_DIR/post-fix/<round>/check-setup.json and $ARTIFACTS_DIR/post-fix/<round>/check-setup.log.',
  ],
};

// Read the literal prompt belonging to this node, including implement's loop prompt.
function promptOf(yaml, id) {
  const lines = yaml.split(/\r?\n/), node = new RegExp('^\\s*- id: ' + id + '(?:\\s|$)');
  const start = lines.findIndex((line) => node.test(line));
  assert.ok(start >= 0, id + ' node exists');
  const indent = (line) => line.match(/^ */)[0].length;
  const own = indent(lines[start]);
  const end = lines.findIndex((line, i) => i > start && /^\s*- id:/.test(line) && indent(line) <= own);
  const block = lines.slice(start, end < 0 ? undefined : end);
  const at = block.findIndex((line) => /^\s*prompt:\s*\|\s*$/.test(line));
  assert.ok(at >= 0, id + ' prompt exists');
  const body = [];
  for (const line of block.slice(at + 1)) {
    if (line.trim() && indent(line) <= indent(block[at])) break;
    body.push(line);
  }
  return body.join('\n');
}
function assertPromptSetup(yaml, id) {
  const prompt = promptOf(yaml, id);
  for (const sentence of [SETUP_SENTENCE, ...SETUP_EVIDENCE[id]]) {
    assert.equal(prompt.split(sentence).length - 1, 1, id + ': ' + sentence);
  }
}

test('implement and fix prompts each describe their own setup and evidence', () => {
  const yaml = sourceText('components/workflows/hornbook-task/hornbook-task.yaml');
  for (const id of ['implement', 'fix']) assertPromptSetup(yaml, id);
});

test('setup instruction checks reject moving either instruction into the other prompt', () => {
  const yaml = sourceText('components/workflows/hornbook-task/hornbook-task.yaml');
  for (const id of ['implement', 'fix']) {
    const offset = id === 'fix' ? yaml.indexOf('        - id: fix\n') : 0;
    let moved = yaml.slice(0, offset) + yaml.slice(offset).replace(SETUP_SENTENCE, '');
    const anchor = id === 'implement' ? "The verify step's setup evidence is in" : 'Failure evidence: setup evidence is in';
    const padding = id === 'implement' ? '            ' : '        ';
    moved = moved.replace(anchor, SETUP_SENTENCE + '\n\n' + padding + anchor);
    // Three prompts run closest checks: implement, the continued try, and fix.
    assert.equal(moved.split(SETUP_SENTENCE).length - 1, 3, 'whole-YAML count still passes');
    assert.throws(() => assertPromptSetup(moved, id), new RegExp(id));
  }
});


// Fresh-worktree project-check inventory; rows point at executable behavior coverage.
test('DH-869 fresh-worktree setup context inventory remains complete', () => {
  const inventory = [
    ['task and post-fix checks', 'test/check-setup.test.mjs', 'setup runs before checks, baseline setup and reuse'],
    ['implementation baseline', 'test/check-setup.test.mjs', 'missing setup logs force a refresh'],
    ['groom and sibling reuse', 'test/groom-baseline.test.mjs', 'DH-869 groom setup precedes baseline setup'],
    ['integration host and reuse', 'test/integrate-pins.test.mjs', 'DH-869 integration retains setup output'],
    ['lane host and reuse', 'test/lane.test.mjs', 'DH-869 lane setup evidence controls'],
    ['integration/lane to groom', 'test/groom-baseline.test.mjs', 'DH-869 integration and lane setup copies'],
  ];
  assert.equal(inventory.length, 6);
  for (const [context, file, behavior] of inventory) assert.ok(fs.readFileSync(path.join(root, file), 'utf8').includes(behavior), context);
});


test('DH-869 supervised setup duration is diagnostic while outcome and intact proof remain mandatory', (t) => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'hb-setup-duration-'));
  t.after(() => removeFolder(project));
  const run = 'duration', candidate = 'a'.repeat(40), command = ['project-setup'];
  const execution = { node: process.version, platform: process.platform, arch: process.arch, limitSeconds: 0.02 };
  const output = '.harness/integration/host-checks/duration/' + 'f'.repeat(32) + '.log';
  const log = path.join(project, output), bytes = Buffer.from('successful supervised setup\n');
  fs.mkdirSync(path.dirname(log), { recursive: true }); fs.writeFileSync(log, bytes);
  const setup = { command, candidate, execution, exitCode: 0, timedOut: false, cleanupConfirmed: true, durationMs: 38, output, outputSha256: sha256(bytes) };
  const valid = proof => keptSetup(project, run, proof, { command, candidate, execution });
  assert.equal(valid(setup), true, 'startup/I/O can put outer elapsed duration beyond the supervised command budget');
  assert.equal(valid({ ...setup, durationMs: 38.5 }), true, 'finite diagnostic timings need not be rounded');
  for (const change of [
    { exitCode: 7 }, { timedOut: true }, { cleanupConfirmed: false },
    { command: ['different'] }, { candidate: 'b'.repeat(40) }, { execution: { ...execution, limitSeconds: 1 } },
    { durationMs: -1 }, { durationMs: NaN }, { durationMs: Infinity }, { outputSha256: 'wrong' },
  ]) assert.equal(valid({ ...setup, ...change }), false, JSON.stringify(change));
  fs.appendFileSync(log, 'altered'); assert.equal(valid(setup), false);
  fs.rmSync(log); assert.equal(valid(setup), false);
});


test('DH-870 controlled checks, reuse and baseline records keep their literal bytes', (t) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-record-bytes-'));
  t.after(() => removeFolder(dir));
  const repo = path.join(dir, 'repo'), out = path.join(dir, 'out'), shared = path.join(repo, '.archon/workflows/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const preload = path.join(dir, 'inputs.cjs'), uuid = '00000000-0000-4000-8000-000000000001';
  fs.writeFileSync(preload, 'if(process.argv[1]===' + JSON.stringify(gate) + '&&process.argv[2]!=="check-supervisor"){Object.defineProperty(globalThis,"performance",{value:{now:()=>0}});require("node:os").loadavg=()=>[7,0,0];require("node:crypto").randomUUID=()=>"' + uuid + '";require(' + JSON.stringify(FAKES) + ').syncBuiltins();}');
  const env = { ...process.env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0', ...preloadEnv(preload, process.env) };
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q'); fs.writeFileSync(path.join(repo, '.git/info/exclude'), '.archon/\n');
  const order = path.join(dir, 'order'), fail = path.join(dir, 'fail');
  fs.writeFileSync(path.join(repo, 'setup.cjs'), 'require("fs").appendFileSync(' + JSON.stringify(order) + ',"s");process.stdout.write("setup\\n")');
  fs.writeFileSync(path.join(repo, 'check.cjs'), 'const fs=require("fs");fs.appendFileSync(' + JSON.stringify(order) + ',"c");process.stdout.write("check\\n");const failing=process.cwd()===' + JSON.stringify(repo) + '&&fs.existsSync(' + JSON.stringify(fail) + ');if(process.env.HB_TEST_RESULTS)fs.writeFileSync(process.env.HB_TEST_RESULTS,failing?JSON.stringify([{id:"t",status:"failed"}]):"[]");if(failing)process.exit(1)');
  fs.writeFileSync(path.join(repo, 'one.cjs'), 'process.stdout.write("one\\n");if(process.cwd()!==' + JSON.stringify(repo) + ')require("fs").writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id:process.argv[2],status:"passed"}]))');
  git('add', 'setup.cjs', 'check.cjs', 'one.cjs'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  const head = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}');
  const setup = ['node', 'setup.cjs'], command = 'node check.cjs';
  const tiers = { quick: { q: command }, full: { f: command }, singleTest: ['node', 'one.cjs', '{test}'], baselineSetup: ['node', '-e', 'process.stdout.write("baseline\\n")'] };
  json(path.join(out, 'provenance.json'), { claimBaseline: head });
  json(path.join(shared, 'identity.json'), { release: 'r' }); json(path.join(shared, 'check-tiers.json'), tiers);
  json(path.join(shared, 'check-setup.json'), setup); json(path.join(shared, 'check-limit.json'), { seconds: 10 });
  const check = (...args) => run(process.execPath, [gate, 'checks', out, ...args]);
  const execution = { node: process.version, platform: process.platform, arch: process.arch, limitSeconds: 10 };
  const key = sha256(JSON.stringify([tree, { tier: 'full', contract: tiers }, 'r'])).slice(0, 32);
  const stem = sha256('f').slice(0, 16), log = path.join(out, 'check-f.log'), results = path.join(out, 'test-results-' + stem + '.json');
  // DH-1576: each record of the step carries the successful setup's proof, and a --reuse copy keeps it.
  const setupLog = path.join(out, 'check-setup.log');
  const proof = { command: setup, exitCode: 0, timedOut: false, log: setupLog, outputSha256: sha256('setup\n') };
  const expected = { name: 'f', command, exitCode: 0, log, head, tree, key, step: 'verify', executionId: uuid, reused: false, execution, setup: proof, durationMs: 0, loadAverage: 7, slowCheck: false, slowFiles: [], testResults: results, testEvidenceAvailable: true };
  const raw = file => fs.readFileSync(file, 'utf8');
  assert.equal(check('verify').status, 0);
  assert.equal(raw(path.join(out, 'checks.json')), JSON.stringify([expected], null, 2));
  assert.equal(raw(path.join(out, 'check-setup.json')), JSON.stringify({ command: setup, exitCode: 0, timedOut: false, durationMs: 0, log: path.join(out, 'check-setup.log'), lfs: { files: 0, bytes: 0 } }, null, 2));
  assert.equal(raw(log), 'check\n'); assert.equal(raw(path.join(out, 'check-setup.log')), 'setup\n');
  assert.equal(check('verify', '--reuse').status, 0);
  assert.equal(raw(path.join(out, 'checks.json')), JSON.stringify([{ ...expected, reused: true }], null, 2));
  assert.equal(raw(order), 'sc');
  fs.writeFileSync(fail, '');
  const failed = check('verify'); assert.equal(failed.status, 1, failed.stderr);
  assert.equal(raw(path.join(out, 'checks.json')), JSON.stringify([{ ...expected, exitCode: 1, log: log + '.' + uuid }], null, 2));
  assert.equal(raw(log), 'check\n'); assert.equal(raw(log + '.' + uuid), 'check\n');
  const baseDir = path.join(out, 'baseline');
  const baseline = {
    key: sha256(JSON.stringify([head, tiers, 'r'])), baseline: head, complete: true,
    identities: [{ check: 'f', id: 't', status: 'passed', exitCode: 0, timedOut: false, results: path.join(baseDir, '0.json'), log: path.join(baseDir, '0.log'), durationMs: 0, executionId: uuid, loadAverage: 7 }],
    reason: null,
    checkSetup: { command: setup, exitCode: 0, timedOut: false, log: path.join(baseDir, 'check-setup.log') },
    setup: { exitCode: 0, timedOut: false, log: path.join(baseDir, 'setup.log') },
    durationMs: 0,
  };
  assert.equal(raw(path.join(baseDir, 'results.json')), JSON.stringify(baseline, null, 2));
  for (const [file, bytes] of [['0.log', 'one\n'], ['check-setup.log', 'setup\n'], ['setup.log', 'baseline\n'], ['0.json', '[{"id":"t","status":"passed"}]']]) assert.equal(raw(path.join(baseDir, file)), bytes);
});

// DH-872: replay the real two-command node bodies after their own interrupted check.
const retryGate = process.env.HB_GATE ?? path.join(root, 'components/workflows/.shared/gate.mjs');
const retryCaller = (node) => ({ WORKFLOW_ID: 'dh872-fixture', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'dh872-fixture', path: node }) });
function retryFixture(t, nodeArgs = []) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-post-fix-retry-'));
  const repo = path.join(dir, 'repo'), out = path.join(repo, 'art'), shared = path.join(repo, '.archon/workflows/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  // The check writes `done` after `ready` is complete, so a reader waiting for `done` never sees a partial `ready` (DH-1678).
  const ready = path.join(dir, 'ready'), done = path.join(dir, 'ready.done'), resume = path.join(dir, 'resume'), order = path.join(dir, 'order');
  const run = (args, node, input = '') => spawnSync(process.execPath, [...nodeArgs, retryGate, ...args], { cwd: repo, env: { ...process.env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0', ...retryCaller(node) }, input, encoding: 'utf8', windowsHide: true });
  const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 't'); git('config', 'user.email', 't@t');
  fs.writeFileSync(path.join(repo, '.git/info/exclude'), 'art/\n.archon/\n');
  fs.writeFileSync(path.join(repo, 'f'), 'base\n');
  fs.writeFileSync(path.join(repo, 'check.cjs'), "const fs=require('fs');const n=process.argv[2];fs.appendFileSync("+JSON.stringify(order)+",n+'\\n');console.log(n);if(n==='second'&&!fs.existsSync("+JSON.stringify(resume)+")){fs.writeFileSync("+JSON.stringify(ready)+",JSON.stringify({pid:process.pid,supervisor:process.ppid}));fs.writeFileSync("+JSON.stringify(done)+",'');setInterval(()=>{},1000);}");
  git('add', 'f', 'check.cjs'); git('commit', '-qm', 'base');
  json(path.join(shared, 'checks.json'), { first: 'node check.cjs first', second: 'node check.cjs second' });
  json(path.join(shared, 'identity.json'), { release: 'r1' });
  const review = (n, blockers) => JSON.stringify({ policy: 'defects-only-v1', blockers, advice: [], coverage: [] });
  const saved = review(1, [{ id: 'F1', text: 'fixture fix' }]);
  assert.equal(run(['head', out, '1'], 'review-head-r1').status, 0);
  assert.equal(run(['save-review', out, '1', 'defects-only-v1'], 'save-review-r1', saved).status, 0);
  fs.appendFileSync(path.join(repo, 'f'), 'fix\n'); git('add', 'f'); git('commit', '-qm', 'fix');
  const approve = review(2, []);
  const nodeBody = (mode) => mode === 'deferred'
    ? [['save-review', out, '2', 'defects-only-v1'], ['fix-route', out, '2']]
    : [['fixed', out, '1'], ['post-fix', out, '1', '1']];
  const caller = (mode) => mode === 'deferred' ? 'save-review-r2' : 'fix-check-r1';
  const prepare = (mode) => {
    if (mode === 'deferred') {
      assert.equal(run(['fixed', out, '1'], 'fix-check-r1').status, 0);
      assert.equal(run(['head', out, '2'], 'review-head-r2').status, 0);
    }
  };
  const body = (mode, input = approve) => {
    const results = [];
    for (const args of nodeBody(mode)) {
      const r = run(args, caller(mode), args[0] === 'save-review' ? input : '');
      results.push(r); if (r.status !== 0) break;
    }
    return results.at(-1);
  };
  const post = path.join(out, 'post-fix/1');
  // A busy machine (DH-2336): a slot store whose only heavy-check slot a live process (this test) holds, as the suites of a
  // landing hold the suite's shared store. A contender that waits for admission here never writes its ready marker.
  const machine = { HB_HOME: path.join(dir, 'hb-home'), HB_HEAVY_CHECKS: '1' };
  const busy = acquireHeavyCheckSync({ project: repo, run: 'busy-machine', env: machine, kind: 'build', log: () => {} });
  assert.equal(busy.slot, 1, 'the fixture holds the busy machine\'s only slot');
  t.after(() => { busy.releaseSync(); removeFolder(dir); });
  return { dir, repo, out, shared, ready, done, resume, order, post, run, git, prepare, body, nodeBody, caller, approve, machine };
}
// Waits for the marker file a started process writes once it is ready. A wait that reaches its ceiling without the marker
// fails naming it, and never reads on as if the marker had come (DH-2336).
function markerWait(file, child, output, ended, ceilingMs) {
  return new Promise((resolve, reject) => {
    const cancel = whenReady(file, () => (fs.existsSync(file) ? resolve() : reject(new Error(`ready marker ${file} did not come within ${ceilingMs ?? 60000} ms: ${output()}`))), ceilingMs);
    child.once('error', (e) => { cancel(); reject(e); });
    child.once('exit', () => { cancel(); reject(new Error(ended + output())); });
  });
}
// The contender takes no heavy-check slot, as the fixture's other commands (HB_HEAVY_CHECKS 0): a slot the machine's other
// checks hold would keep it from its ready marker past the wait (DH-2336).
const contenderEnv = (r, node) => ({ ...process.env, ...r.machine, HB_HEAVY_CHECKS: '0', ...retryCaller(node) });
async function interruptRetryFixture(t, r, mode, { ceilingMs } = {}) {
  r.prepare(mode);
  // The first command completes before the check runner, as it does in the workflow node.
  const [first, second] = r.nodeBody(mode);
  const saved = r.run(first, r.caller(mode), first[0] === 'save-review' ? r.approve : '');
  assert.equal(saved.status, 0, saved.stderr);
  const child = spawn(process.execPath, [retryGate, ...second], { cwd: r.repo, env: contenderEnv(r, r.caller(mode)), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const owner = processIdentity(child.pid);
  t.after(() => { if (!identityGone(owner)) child.kill('SIGTERM'); });
  let stderr = ''; child.stderr.on('data', (b) => { stderr += b; }); child.stdout.resume();
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  await markerWait(r.done, child, () => stderr, 'check exited before ready: ', ceilingMs).catch(async (e) => {
    if (!identityGone(owner)) { child.kill('SIGTERM'); await exited; }
    throw e;
  });
  const info = JSON.parse(fs.readFileSync(r.ready, 'utf8'));
  const check = processIdentity(info.pid), supervisor = processIdentity(info.supervisor);
  assert.ok(owner.start !== null && check.start !== null && supervisor.start !== null);
  assert.ok(!identityGone(owner)); child.kill('SIGTERM');
  assert.equal(await exited, 143, stderr);
  assert.ok(identityGone(owner) && identityGone(check) && identityGone(supervisor), 'only the owned fixture check tree ended');
  assert.equal(r.git('status', '--porcelain'), '');
  assert.equal(fs.existsSync(path.join(r.post, 'checks.json')), false);
  fs.writeFileSync(r.resume, '');
}
for (const mode of ['deferred', 'last']) test('interrupted post-fix '+mode+' whole node reenters with fresh evidence and intact old bytes', { skip: process.platform !== 'linux', timeout: 120000 }, async (t) => {
  const r = retryFixture(t);
  await interruptRetryFixture(t, r, mode);
  const reviewFile = path.join(r.out, 'reviews', mode === 'deferred' ? '02.json' : '01.json'), fixFile = path.join(r.out, 'fixes/01.json');
  const review = fs.readFileSync(reviewFile), fix = fs.readFileSync(fixFile), oldLog = fs.readFileSync(path.join(r.post, 'check-first.log'));
  assert.notEqual(r.run(['approved', r.out], 'approved').status, 0);
  if (mode === 'last') {
    fs.writeFileSync(fixFile, '{broken');
    const bad = r.body(mode);
    assert.notEqual(bad.status, 0, 'a malformed existing fix must refuse before the node can overwrite it');
    assert.equal(fs.readFileSync(fixFile, 'utf8'), '{broken');
    fs.writeFileSync(fixFile, fix);
  }
  const result = r.body(mode);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readFileSync(reviewFile), review); assert.deepEqual(fs.readFileSync(fixFile), fix);
  const archives = fs.readdirSync(path.dirname(r.post)).filter(n => n.startsWith('1.interrupted-'));
  const preservedLog = archives.length ? path.join(path.dirname(r.post), archives[0], 'check-first.log') : path.join(r.post, 'check-first.log');
  assert.deepEqual(fs.readFileSync(preservedLog), oldLog);
  const checks = JSON.parse(fs.readFileSync(path.join(r.post, 'checks.json')));
  assert.equal(checks.length, 2); assert.ok(checks.every(x => x.exitCode === 0 && !x.reused));
  assert.equal(fs.readFileSync(r.order, 'utf8'), 'first\nsecond\nfirst\nsecond\n');
  if (mode === 'last') {
    assert.equal(r.run(['head', r.out, '2'], 'review-head-r2').status, 0);
    assert.equal(r.run(['save-review', r.out, '2', 'defects-only-v1'], 'save-review-r2', r.approve).status, 0);
  }
  assert.equal(r.run(['approved', r.out], 'approved').status, 0);
});


test('deferred setup retry requires a controlled failure when the owner start is unavailable', { skip: process.platform !== 'linux' }, (t) => {
  const hideStart = `import fs from 'node:fs';
    const read = fs.readFileSync;
    fs.readFileSync = (file, ...args) => {
      if (file === '/proc/' + process.pid + '/stat') throw new Error('start unavailable');
      return read(file, ...args);
    };`;
  const r = retryFixture(t, ['--import', 'data:text/javascript,' + encodeURIComponent(hideStart)]);
  r.prepare('deferred');
  fs.writeFileSync(r.resume, '');
  const config = path.join(r.shared, 'check-setup.json');
  const fail = ['node', '-e', `process.argv[2]='setup';require('./check.cjs');process.exit(3)`];
  json(config, fail);
  const failed = r.body('deferred');
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /FAIL setup/);
  const snapshot = () => fs.readdirSync(r.post).map(name => [name, fs.readFileSync(path.join(r.post, name))]);
  const original = snapshot(), attempt = JSON.parse(fs.readFileSync(path.join(r.post, 'attempt.json')));
  assert.equal(attempt.owner.start, null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.post, 'check-setup.json'))).exitCode, 3);
  json(config, ['node', 'check.cjs', 'setup']);
  const refuse = (label, run = () => r.body('deferred')) => {
    const before = snapshot();
    assert.equal(run().status, 1, label);
    assert.deepEqual(snapshot(), before, label);
    assert.equal(fs.readFileSync(r.order, 'utf8'), 'setup\n', label);
  };
  const { setupFailure, ...legacy } = attempt;
  for (const [label, value] of [
    ['legacy null owner', legacy],
    ['invalid proof', { ...attempt, setupFailure: true }],
    ['live owner', { ...attempt, owner: processIdentity(process.pid) }],
    ['unknown supervisor', { ...attempt, supervisor: { pid: process.pid, start: null } }],
    ['wrong run', { ...attempt, context: { ...attempt.context, run: 'other' } }],
  ]) {
    json(path.join(r.post, 'attempt.json'), value);
    refuse(label);
  }
  for (const [name, bytes] of original) fs.writeFileSync(path.join(r.post, name), bytes);
  for (const [name, bytes] of original.filter(([name]) => name.startsWith('check-setup'))) {
    fs.appendFileSync(path.join(r.post, name), ' ');
    refuse('altered ' + name);
    fs.writeFileSync(path.join(r.post, name), bytes);
  }
  refuse('stale node', () => r.run(['fix-route', r.out, '2'], 'save-review-r3'));
  refuse('changed review', () => r.body('deferred', r.approve.replace('[]', '[{"id":"F2","text":"changed"}]')));
  refuse('approval before checks', () => r.run(['approved', r.out], 'approved'));
  const retry = r.body('deferred');
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(retry.stdout, 'skip\n');
  assert.equal(fs.readFileSync(r.order, 'utf8'), 'setup\nsetup\nfirst\nsecond\n');
  const archive = fs.readdirSync(path.dirname(r.post)).find(name => name.startsWith('1.interrupted-'));
  for (const [name, bytes] of original) assert.deepEqual(fs.readFileSync(path.join(r.post, '..', archive, name)), bytes);
  assert.equal(r.run(['approved', r.out], 'approved').status, 0);
});

// Model a failed Windows setup and what each look at the computer's processes shows after it: `looks` holds the rows
// [pid, parent, start, name] beside the gate and its query; the last entry answers every later look too, null is a failed
// query. The clock stands still except for the pauses between two looks, and no pause waits for real.
const children = Array.from({ length: 12 }, (_, i) => [900011 + i, 900002, 130 + i, `child-${i + 1}.exe`]);
for (const { name, looks, refusal, times, open = false, corrected = ['node', 'check.cjs', 'setup'] } of [
  { name: 'an empty corrected argument', looks: [[]], times: [0], corrected: ['node', '-e', ''] },
  { name: 'a stray that ends before the next look', looks: [[[900002, 900003, 110, 'stray.exe']], []], times: [0, 1000] },
  { name: 'an orphan worker whose children stay', looks: [[[900002, 900003, 110, 'worker.exe']], children],
    times: Array.from({ length: 11 }, (_, i) => i * 1000), refusal: new RegExp(`: ${children.slice(0, 10).map(([pid, , , n]) => `${n} \\(pid ${pid}\\)`).join(', ')} and 2 more$`, 'm') },
  { name: 'a look without an answer', looks: [null, []], times: [0], refusal: /hb could not find out what still runs/ },
  { name: 'a program that holds its output open', looks: [[[900002, 900003, 110, 'holder.exe']], []], times: [0], open: true,
    refusal: /output was still open.*holder\.exe \(pid 900002\)/ },
]) test('Windows deferred setup with ' + name, { skip: process.platform !== 'linux' }, (t) => {
  const preload = `import cp from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    import fs from 'node:fs';
    Object.defineProperty(process, 'platform', { value: 'win32' });
    process.env.SystemRoot = 'C:\\\\Windows';
    let clock = 0;
    performance.now = () => clock;
    Atomics.wait = (array, index, value, ms) => { clock += ms; return 'timed-out'; };
    const looks = ${JSON.stringify(looks)};
    const original = cp.spawnSync;
    cp.spawnSync = function spawnSync(cmd, args, opts) {
      if (!cmd.endsWith('powershell.exe')) {
        opts = { ...opts, windowsHide: true };
        return original.call(this, cmd, args, opts);
      }
      const script = args.at(-1);
      if (!cmd.endsWith('System32/WindowsPowerShell/v1.0/powershell.exe') ||
        opts.timeout !== 5000 || !opts.maxBuffer || !script.includes('Win32_Process')) throw new Error('unexpected probe');
      fs.appendFileSync('art/probed', clock + '\\n');
      const extra = looks.length > 1 ? looks.shift() : looks[0];
      if (!extra) return { pid: 900001, status: 1, stderr: 'no answer', stdout: '' };
      // The names come only when the query asks for them, and in base64 as it writes them.
      const rows = [[process.pid, 1, 100, 'node.exe'], [900001, process.pid, 120, 'powershell.exe'], ...extra]
        .map(([pid, parent, start, name]) => /SELECT [^"]*\\bName\\b/.test(script) ? [pid, parent, start, Buffer.from(name).toString('base64')] : [pid, parent, start]);
      return { pid: 900001, status: 0, stderr: '', stdout: JSON.stringify(rows) };
    };
    syncBuiltinESMExports();`;
  const r = retryFixture(t, ['--import', 'data:text/javascript,' + encodeURIComponent(preload)]);
  json(path.join(r.shared, 'checks.json'), { first: ['node', 'check.cjs', 'first'], second: ['node', 'check.cjs', 'second'] });
  r.prepare('deferred');
  fs.writeFileSync(r.resume, '');
  const config = path.join(r.shared, 'check-setup.json'), holder = path.join(r.dir, 'holder');
  // A real program that keeps the setup's output past the time the gate reads on; the test ends it before the retry.
  const leave = `const held=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:['ignore','inherit','inherit'],detached:true,windowsHide:true});require('fs').writeFileSync(${JSON.stringify(holder)},String(held.pid));`;
  json(config, ['node', '-e', `${open ? leave : ''}process.argv[2]='setup';require('./check.cjs');process.exit(3)`]);
  const failed = r.body('deferred');
  if (open) process.kill(Number(fs.readFileSync(holder, 'utf8')), 'SIGKILL');
  assert.match(failed.stderr, /FAIL setup/);
  const snapshot = () => fs.readdirSync(r.post).map(name => [name, fs.readFileSync(path.join(r.post, name))]);
  const before = snapshot();
  json(config, corrected);
  const retry = r.body('deferred');
  if (refusal) {
    assert.equal(retry.status, 1, retry.stdout);
    assert.deepEqual(snapshot(), before);
    assert.equal(fs.readFileSync(r.order, 'utf8'), 'setup\n');
    assert.match(retry.stderr, /cannot retry: attempt owner or check tree is live or unknown/);
    assert.match(retry.stderr, refusal);
  } else {
    assert.equal(retry.status, 0, retry.stderr);
    assert.equal(retry.stdout, 'skip\n');
    assert.equal(fs.readFileSync(r.order, 'utf8'), corrected.includes('setup') ? 'setup\nsetup\nfirst\nsecond\n' : 'setup\nfirst\nsecond\n');
    assert.equal(r.run(['approved', r.out], 'approved').status, 0);
  }
  assert.deepEqual(fs.readFileSync(path.join(r.out, 'probed'), 'utf8').trim().split('\n').map(Number), times);
});

test('interrupted post-fix refuses unsafe replay without rewriting evidence or running checks', { skip: process.platform !== 'linux', timeout: 120000 }, async (t) => {
  const r = retryFixture(t);
  await interruptRetryFixture(t, r, 'deferred');
  const attemptFile = path.join(r.post, 'attempt.json'), reviewFile = path.join(r.out, 'reviews/02.json');
  assert.ok(fs.existsSync(attemptFile), 'an interrupted round retains its bound owner evidence');
  const originalAttempt = fs.readFileSync(attemptFile), originalReview = fs.readFileSync(reviewFile);
  const attempt = JSON.parse(originalAttempt), unchanged = fs.readFileSync(r.order, 'utf8');
  const refuse = (label, run = () => r.body('deferred')) => {
    const before = fs.readdirSync(r.post).map(name => [name, fs.readFileSync(path.join(r.post, name))]);
    const review = fs.readFileSync(reviewFile), fix = fs.readFileSync(path.join(r.out, 'fixes/01.json'));
    const result = run();
    assert.notEqual(result.status, 0, label);
    assert.equal(fs.readFileSync(r.order, 'utf8'), unchanged, label + ': no checks ran');
    assert.deepEqual(fs.readFileSync(reviewFile), review, label + ': review retained');
    assert.deepEqual(fs.readFileSync(path.join(r.out, 'fixes/01.json')), fix, label + ': fix retained');
    assert.deepEqual(fs.readdirSync(r.post).map(name => [name, fs.readFileSync(path.join(r.post, name))]), before, label + ': prior evidence retained');
  };
  for (const [label, value] of [
    ['malformed attempt', '{broken'],
    ['conflicting round', JSON.stringify({ ...attempt, context: { ...attempt.context, n: 9 } })],
    ['unknown owner', JSON.stringify({ ...attempt, owner: { ...attempt.owner, start: null } })],
    ['invalid owner start', JSON.stringify({ ...attempt, owner: { ...attempt.owner, start: -1 } })],
    ['live owner', JSON.stringify({ ...attempt, owner: processIdentity(process.pid) })],
    ['live supervisor', JSON.stringify({ ...attempt, supervisor: processIdentity(process.pid) })],
    ['unknown supervisor', JSON.stringify({ ...attempt, supervisor: { ...attempt.supervisor, start: null } })],
  ]) {
    fs.writeFileSync(attemptFile, value); refuse(label); fs.writeFileSync(attemptFile, originalAttempt);
  }
  fs.unlinkSync(attemptFile); refuse('missing owner evidence'); fs.writeFileSync(attemptFile, originalAttempt);
  for (const content of ['{broken', '[]']) {
    fs.writeFileSync(path.join(r.post, 'checks.json'), content); refuse('invalid check evidence'); fs.unlinkSync(path.join(r.post, 'checks.json'));
  }
  fs.writeFileSync(reviewFile, '{broken'); refuse('malformed saved review'); fs.writeFileSync(reviewFile, originalReview);
  refuse('different review input', () => r.body('deferred', JSON.stringify({ policy: 'defects-only-v1', blockers: [{ id: 'new', text: 'different' }], advice: [], coverage: [] })));
  refuse('wrong node', () => r.run(['save-review', r.out, '2', 'defects-only-v1'], 'fix-check-r1', r.approve));
  const tracked = fs.readFileSync(path.join(r.repo, 'f'));
  fs.appendFileSync(path.join(r.repo, 'f'), 'dirty\n'); refuse('dirty tree'); fs.writeFileSync(path.join(r.repo, 'f'), tracked);
  const originalHead = r.git('rev-parse', 'HEAD');
  fs.appendFileSync(path.join(r.repo, 'f'), 'new commit\n'); r.git('add', 'f'); r.git('commit', '-qm', 'new fixture head');
  refuse('changed head'); r.git('checkout', '-q', '--detach', originalHead);
  const changedContract = path.join(r.shared, 'checks.json'), oldContract = fs.readFileSync(changedContract);
  json(changedContract, { changed: 'node check.cjs first' }); refuse('changed check contract'); fs.writeFileSync(changedContract, oldContract);
  const result = r.body('deferred');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(r.run(['approved', r.out], 'approved').status, 0);
});


test('interrupted post-fix contender respects a failure completed before its lock admission', { skip: process.platform !== 'linux', timeout: 120000 }, async (t) => {
  const r = retryFixture(t), fail = path.join(r.dir, 'fail'), paused = path.join(r.dir, 'paused');
  fs.appendFileSync(path.join(r.repo, 'check.cjs'), "\nif(n==='second'&&fs.existsSync("+JSON.stringify(fail)+"))process.exit(9);\n");
  r.git('add', 'check.cjs'); r.git('commit', '-qm', 'fixture failure control');
  await interruptRetryFixture(t, r, 'deferred');
  assert.equal(r.run(['save-review', r.out, '2', 'defects-only-v1'], 'save-review-r2', r.approve).status, 0);
  // Pause B after validating old interrupted O, immediately before its lockOwner read.
  const preload = path.join(r.dir, 'pause.mjs');
  fs.writeFileSync(preload, [
    "import fs from 'node:fs';",
    "const read=fs.readFileSync, lock="+JSON.stringify(r.post+'.lock/owner.json')+";",
    "let once=false;",
    "fs.readFileSync=function(file,...args){if(String(file)===lock&&!once){once=true;fs.writeFileSync("+JSON.stringify(paused)+",'ready');fs.readSync(0,Buffer.alloc(1),0,1,null);}return read.call(this,file,...args);};",
  ].join('\n'));
  const child = spawn(process.execPath, ['--import', preload, retryGate, 'fix-route', r.out, '2'], { cwd: r.repo, env: contenderEnv(r, 'save-review-r2'), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const owner = processIdentity(child.pid);
  t.after(() => { if (!identityGone(owner)) child.kill('SIGTERM'); });
  let stderr = ''; child.stderr.on('data', b => { stderr += b; }); child.stdout.resume();
  const exited = new Promise(resolve => child.once('exit', code => resolve(code)));
  await markerWait(paused, child, () => stderr, 'contender ended before pause: ');
  fs.writeFileSync(fail, '');
  const a = r.body('deferred');
  assert.equal(a.status, 0, a.stderr); assert.equal(a.stdout, 'fix\n');
  const checks = path.join(r.post, 'checks.json'), attempt = path.join(r.post, 'attempt.json');
  const failure = fs.readFileSync(checks), completed = fs.readFileSync(attempt);
  assert.deepEqual(JSON.parse(failure).map(x => x.exitCode), [0, 9]);
  assert.equal(JSON.parse(completed).state, 'complete');
  const order = fs.readFileSync(r.order), archives = fs.readdirSync(path.dirname(r.post)).filter(n => n.startsWith('1.interrupted-'));
  fs.unlinkSync(fail); child.stdin.end('continue');
  assert.notEqual(await exited, 0, 'a stale contender must refuse instead of replacing complete failure with a pass');
  assert.deepEqual(fs.readFileSync(checks), failure); assert.deepEqual(fs.readFileSync(attempt), completed);
  assert.deepEqual(fs.readFileSync(r.order), order, 'no extra check ran after the completed failure');
  assert.deepEqual(fs.readdirSync(path.dirname(r.post)).filter(n => n.startsWith('1.interrupted-')), archives, 'the complete failed attempt was not archived');
  assert.notEqual(r.run(['approved', r.out], 'approved').status, 0);
  const next = r.body('deferred');
  assert.equal(next.status, 0, next.stderr); assert.equal(next.stdout, 'fix\n', 'the complete failure keeps the normal fix route');
});


// DH-2336: a check that stays alive without ever writing its marker; the wait for it reaches its ceiling.
test('interrupted post-fix stops naming its ready marker when the marker never comes', { skip: process.platform !== 'linux', timeout: 120000 }, async (t) => {
  const r = retryFixture(t);
  fs.writeFileSync(path.join(r.repo, 'check.cjs'), "const fs=require('fs');const n=process.argv[2];fs.appendFileSync("+JSON.stringify(r.order)+",n+'\\n');if(n==='second')setInterval(()=>{},1000);");
  r.git('add', 'check.cjs'); r.git('commit', '-qm', 'fixture check that never gets ready');
  await assert.rejects(interruptRetryFixture(t, r, 'deferred', { ceilingMs: 1000 }), (err) => {
    assert.notEqual(err.code, 'ENOENT', err.message);
    assert.ok(err.message.includes(r.done), err.message);
    return true;
  });
});
