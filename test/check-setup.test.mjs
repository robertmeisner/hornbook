import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validate, loadManifest } from '../src/manifest.mjs';
import { buildRelease } from '../src/build.mjs';
import { keptSetup } from '../src/integrate.mjs';
import { sha256 } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const gate = path.join(root, 'components/workflows/.shared/gate.mjs');
const json = (p, x) => fs.writeFileSync(p, JSON.stringify(x));

test('setup validation, inheritance and release digest', async (t) => {
  const m = { name: 'p', version: '1.0.0', components: {} };
  for (const checkSetup of [[], [''], [1], 'node x', {}, null]) assert.throws(() => validate({ ...m, checkSetup }), /checkSetup/);
  assert.doesNotThrow(() => validate({ ...m, checkSetup: ['node', 'setup.mjs'] }));
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-setup-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const component = (name, kind) => ({ kind, source: { type: 'local', path: path.join(root, 'components', name) } });
  const base = { ...m, agents: ['codex'], archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] }, components: { core: component('core', 'plugin'), policy: component('policy', 'policy'), workflows: { ...component('workflows', 'workflows'), include: ['.shared', 'harness-selftest'] } }, checks: { test: 'node -e 0' } };
  json(path.join(dir, 'harness.json'), base);
  const a = await buildRelease(dir, { outDir: path.join(dir, 'a') });
  assert.equal(fs.existsSync(path.join(a.dir, 'archon/harness/.shared/check-setup.json')), false);
  json(path.join(dir, 'harness.json'), { ...base, checkSetup: ['node', 'scripts/setup.mjs'] });
  const b = await buildRelease(dir, { outDir: path.join(dir, 'b') });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b.dir, 'archon/harness/.shared/check-setup.json'))), ['node', 'scripts/setup.mjs']);
  assert.notEqual(fs.readFileSync(path.join(a.dir, 'archon/harness/harness-selftest/harness-selftest.yaml'), 'utf8'), fs.readFileSync(path.join(b.dir, 'archon/harness/harness-selftest/harness-selftest.yaml'), 'utf8'));
  const child = path.join(dir, 'child'); fs.mkdirSync(child);
  json(path.join(child, 'harness.json'), { extends: '..', checkSetup: ['node', 'other'] });
  assert.deepEqual(loadManifest(child).checkSetup, ['node', 'other']);
});

test('setup runs before checks, baseline setup and reuse; failures stop checks', (t) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-setup-gate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo'), out = path.join(dir, 'out'), shared = path.join(repo, '.archon/workflows/harness/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q'); fs.writeFileSync(path.join(repo, '.git/info/exclude'), '.archon/\nmarker\n');
  fs.writeFileSync(path.join(repo, 'setup.cjs'), `const fs=require('fs');fs.writeFileSync('marker','ok');fs.appendFileSync(${JSON.stringify(path.join(dir, 'order'))},'s')`);
  fs.writeFileSync(path.join(repo, 'check.cjs'), `const fs=require('fs');if(fs.readFileSync('marker','utf8')!=='ok')process.exit(1);fs.appendFileSync(${JSON.stringify(path.join(dir, 'order'))},'c');if(process.env.HB_TEST_RESULTS)fs.writeFileSync(process.env.HB_TEST_RESULTS,'[]');if(process.cwd()===${JSON.stringify(repo)} && fs.existsSync(${JSON.stringify(path.join(dir, 'fail'))}))process.exit(1)`);
  git('add', 'setup.cjs', 'check.cjs'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  json(path.join(out, 'provenance.json'), { claimBaseline: git('rev-parse', 'HEAD') });
  json(path.join(shared, 'identity.json'), { release: 'r' }); json(path.join(shared, 'checks.json'), { test: 'node check.cjs' });
  json(path.join(shared, 'check-setup.json'), ['node', 'setup.cjs']);
  const check = (o, ...args) => run(process.execPath, [gate, 'checks', o, ...args]);
  assert.equal(check(out, 'verify').status, 0); assert.equal(fs.readFileSync(path.join(dir, 'order'), 'utf8'), 'sc');
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'check-setup.json'))).exitCode, 0);
  assert.equal(check(out, 'verify', '--reuse').status, 0); assert.equal(fs.readFileSync(path.join(dir, 'order'), 'utf8'), 'sc');
  fs.unlinkSync(path.join(repo, 'marker'));
  json(path.join(shared, 'check-tiers.json'), { quick: { q: 'node check.cjs' }, full: { f: 'node check.cjs' }, singleTest: ['node', '{test}'], baselineSetup: ['node', '-e', `require('fs').appendFileSync(${JSON.stringify(path.join(dir, 'order'))},'b')`] });
  const seen = () => fs.readFileSync(path.join(dir, 'order'), 'utf8');
  assert.equal(check(out, 'implement').status, 0); assert.equal(seen(), 'scsc');
  assert.equal(check(out, 'verify').status, 0); assert.equal(seen(), 'scscsc');
  assert.equal(check(out, 'verify', '--reuse').status, 0); assert.equal(seen(), 'scscsc');
  assert.equal(fs.existsSync(path.join(out, 'baseline')), false);
  fs.writeFileSync(path.join(dir, 'fail'), '');
  assert.equal(check(out, 'verify').status, 1); assert.equal(seen(), 'scscscscsbc');
  let baseline = JSON.parse(fs.readFileSync(path.join(out, 'baseline/results.json'))); assert.equal(baseline.checkSetup.exitCode, 0); assert.ok(fs.existsSync(baseline.checkSetup.log));
  // A failed full check reuses complete baseline evidence, but missing setup logs force a refresh.
  assert.equal(check(out, 'verify').status, 1); assert.equal(seen(), 'scscscscsbcsc');
  fs.unlinkSync(baseline.checkSetup.log); assert.equal(check(out, 'verify').status, 1); assert.equal(seen(), 'scscscscsbcscscsbc');
  baseline = JSON.parse(fs.readFileSync(path.join(out, 'baseline/results.json'))); fs.unlinkSync(baseline.setup.log);
  assert.equal(check(out, 'verify').status, 1); assert.equal(seen(), 'scscscscsbcscscsbcscsbc');
  json(path.join(shared, 'check-setup.json'), ['node', '-e', `if(process.cwd()!==${JSON.stringify(repo)})process.exit(4);require('fs').writeFileSync('marker','ok')`]);
  baseline = JSON.parse(fs.readFileSync(path.join(out, 'baseline/results.json'))); fs.unlinkSync(baseline.checkSetup.log);
  assert.equal(check(out, 'verify').status, 1);
  baseline = JSON.parse(fs.readFileSync(path.join(out, 'baseline/results.json'))); assert.match(baseline.reason, /check setup failed/); assert.equal(baseline.checks.length, 0);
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

const SETUP_SENTENCE = 'If .archon/workflows/harness/.shared/check-setup.json exists, run its argv command once before your closest checks.';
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
  const yaml = sourceText('components/workflows/harness-task/harness-task.yaml');
  for (const id of ['implement', 'fix']) assertPromptSetup(yaml, id);
});

test('setup instruction checks reject moving either instruction into the other prompt', () => {
  const yaml = sourceText('components/workflows/harness-task/harness-task.yaml');
  for (const id of ['implement', 'fix']) {
    const offset = id === 'fix' ? yaml.indexOf('        - id: fix\n') : 0;
    let moved = yaml.slice(0, offset) + yaml.slice(offset).replace(SETUP_SENTENCE, '');
    const anchor = id === 'implement' ? "The verify step's setup evidence is in" : 'Failure evidence: setup evidence is in';
    const padding = id === 'implement' ? '            ' : '        ';
    moved = moved.replace(anchor, SETUP_SENTENCE + '\n\n' + padding + anchor);
    assert.equal(moved.split(SETUP_SENTENCE).length - 1, 2, 'whole-YAML count still passes');
    assert.throws(() => assertPromptSetup(moved, id), new RegExp(id));
  }
});

test('task and selftest artifact descriptions keep their own setup artifacts and nodes', () => {
  const page = sourceText('docs/workflows.md');
  const artifacts = (name) => page.split('## `' + name + '`:')[1].split('\n## ')[0]
    .split('### Artifacts and hb ui\n')[1].split('\n### ')[0];
  const task = artifacts('harness-task'), selftest = artifacts('harness-selftest');
  for (const body of [task, selftest]) {
    assert.equal(body.split("In the run's artifacts folder:").length - 1, 1);
    assert.ok(body.includes('check-setup.json') && body.includes('check-setup.log'));
  }
  assert.doesNotMatch(task, /required-check/);
  assert.match(task, /post-fix\/<round>/);
  assert.doesNotMatch(selftest, /\bimplement\b|\bverify\b|post-fix|baseline\//);
  assert.match(selftest, /required-check/);
});

test('setup guide distinguishes dirty checks evidence from later clean-tree gates', () => {
  const guide = sourceText('docs/guide.md');
  const note = guide.split('\n').find((line) => line.startsWith('This assumes the worktrees'));
  assert.match(note, /checks key none/);
  assert.match(note, /key: null/);
  assert.match(note, /implement-complete/);
  assert.match(note, /clean/);
  assert.doesNotMatch(note, /the next check or/);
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
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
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
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo'), out = path.join(dir, 'out'), shared = path.join(repo, '.archon/workflows/harness/.shared');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const preload = path.join(dir, 'inputs.cjs'), uuid = '00000000-0000-4000-8000-000000000001';
  fs.writeFileSync(preload, 'if(process.argv[1]===' + JSON.stringify(gate) + '&&process.argv[2]!=="check-supervisor"){Object.defineProperty(globalThis,"performance",{value:{now:()=>0}});require("node:os").loadavg=()=>[7,0,0];require("node:crypto").randomUUID=()=>"' + uuid + '";require("node:module").syncBuiltinESMExports();}');
  const env = { ...process.env, HB_HEAVY_CHECKS: '0', NODE_OPTIONS: [process.env.NODE_OPTIONS, '--require=' + JSON.stringify(preload)].filter(Boolean).join(' ') };
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q'); fs.writeFileSync(path.join(repo, '.git/info/exclude'), '.archon/\n');
  const order = path.join(dir, 'order'), fail = path.join(dir, 'fail');
  fs.writeFileSync(path.join(repo, 'setup.cjs'), 'require("fs").appendFileSync(' + JSON.stringify(order) + ',"s");process.stdout.write("setup\\n")');
  fs.writeFileSync(path.join(repo, 'check.cjs'), 'const fs=require("fs");fs.appendFileSync(' + JSON.stringify(order) + ',"c");process.stdout.write("check\\n");if(process.env.HB_TEST_RESULTS)fs.writeFileSync(process.env.HB_TEST_RESULTS,"[]");if(process.cwd()===' + JSON.stringify(repo) + '&&fs.existsSync(' + JSON.stringify(fail) + '))process.exit(1)');
  git('add', 'setup.cjs', 'check.cjs'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  const head = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}');
  const setup = ['node', 'setup.cjs'], command = 'node check.cjs';
  const tiers = { quick: { q: command }, full: { f: command }, singleTest: ['node', '{test}'], baselineSetup: ['node', '-e', 'process.stdout.write("baseline\\n")'] };
  json(path.join(out, 'provenance.json'), { claimBaseline: head });
  json(path.join(shared, 'identity.json'), { release: 'r' }); json(path.join(shared, 'check-tiers.json'), tiers);
  json(path.join(shared, 'check-setup.json'), setup); json(path.join(shared, 'check-limit.json'), { seconds: 10 });
  const check = (...args) => run(process.execPath, [gate, 'checks', out, ...args]);
  const execution = { node: process.version, platform: process.platform, arch: process.arch, limitSeconds: 10 };
  const key = sha256(JSON.stringify([tree, { tier: 'full', contract: tiers }, 'r'])).slice(0, 32);
  const stem = sha256('f').slice(0, 16), log = path.join(out, 'check-f.log'), results = path.join(out, 'test-results-' + stem + '.json');
  const expected = { name: 'f', command, exitCode: 0, log, head, tree, key, step: 'verify', reused: false, execution, durationMs: 0, loadAverage: 7, slowCheck: false, slowFiles: [], testConcurrency: null, testResults: results, testEvidenceAvailable: true };
  const raw = file => fs.readFileSync(file, 'utf8');
  assert.equal(check('verify').status, 0);
  assert.equal(raw(path.join(out, 'checks.json')), JSON.stringify([expected], null, 2));
  assert.equal(raw(path.join(out, 'check-setup.json')), JSON.stringify({ command: setup, exitCode: 0, timedOut: false, durationMs: 0, log: path.join(out, 'check-setup.log') }, null, 2));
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
    checks: [{ name: 'f', exitCode: 0, timedOut: false, results: path.join(baseDir, stem + '.json'), log: path.join(baseDir, stem + '.log'), durationMs: 0, loadAverage: 7 }],
    reason: null,
    checkSetup: { command: setup, exitCode: 0, timedOut: false, log: path.join(baseDir, 'check-setup.log') },
    setup: { exitCode: 0, timedOut: false, log: path.join(baseDir, 'setup.log') },
  };
  assert.equal(raw(path.join(baseDir, 'results.json')), JSON.stringify(baseline, null, 2));
  for (const [file, bytes] of [[stem + '.log', 'check\n'], ['check-setup.log', 'setup\n'], ['setup.log', 'baseline\n'], [stem + '.json', '[]']]) assert.equal(raw(path.join(baseDir, file)), bytes);
});
