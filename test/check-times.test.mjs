import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fileTimes from '../components/workflows/.shared/file-times.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHARED_SRC = path.join(root, 'components/workflows/.shared');
const GATE = path.join(SHARED_SRC, 'gate.mjs');
const SHARED = '.archon/workflows/hornbook/.shared';
const FLAGS = `--test-reporter=spec --test-reporter-destination=stdout --test-reporter=${pathToFileURL(path.join(SHARED_SRC, 'file-times.mjs')).href} --test-reporter-destination=stdout`;

test('file-times: one line per file, slowest first, from the top-level durations only', async () => {
  const at = (...p) => path.join(process.cwd(), ...p);
  const ev = (type, nesting, file, ms) => ({ type, data: { nesting, ...(file && { file }), details: { duration_ms: ms } } });
  async function* events() {
    yield ev('test:pass', 0, at('a', 'x.mjs'), 10.4);
    yield ev('test:fail', 0, at('a', 'x.mjs'), 5.3);
    yield ev('test:pass', 1, at('a', 'x.mjs'), 1000);
    yield ev('test:pass', 0, at('b', 'y.mjs'), 30.6);
    yield ev('test:pass', 0, null, 5000);
    yield { type: 'test:diagnostic', data: { nesting: 0, message: 'tests 3' } };
  }
  const lines = [];
  for await (const l of fileTimes(events())) lines.push(l);
  assert.deepEqual(lines, ['# hb-test-file 31 b/y.mjs\n', '# hb-test-file 16 a/x.mjs\n']);
});

function project(testBudget) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-budget-'));
  fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ name: 'p', version: '1.0.0', extends: 'hb:default', ...(testBudget !== undefined && { testBudget }) }));
  return dir;
}

test('loadManifest: testBudget merges key by key over the default profile', () => {
  assert.deepEqual(loadManifest(project()).testBudget, { suiteSeconds: 240, fileSeconds: null, fileWriteMB: 512 });
  assert.equal(loadManifest(project({ fileWriteMB: 1024 })).testBudget.fileWriteMB, 1024);
  assert.equal(loadManifest(project({ fileWriteMB: null })).testBudget.fileWriteMB, null);
  assert.deepEqual(loadManifest(project({ fileSeconds: 60 })).testBudget, { suiteSeconds: 240, fileSeconds: 60, fileWriteMB: 512 });
});

test('loadManifest: refuses a testBudget that is not an object, an unknown key and a value that is not a positive number or null', () => {
  const refuses = (testBudget, message) => assert.throws(() => loadManifest(project(testBudget)), { message }, JSON.stringify(testBudget));
  for (const v of [0, -1, '60']) refuses({ fileSeconds: v }, 'harness.json: testBudget.fileSeconds must be a positive number or null');
  for (const v of [0, -1, '60']) refuses({ fileWriteMB: v }, 'harness.json: testBudget.fileWriteMB must be a positive number or null');
  refuses({ other: 1 }, 'harness.json: testBudget.other is not a setting');
  for (const v of [5, null, []]) refuses(v, 'harness.json: testBudget must be an object');
});

// One committed git repo, copied per gate case. The fixtures live only here, never under test/.
let template;
function repo(budget, check = 'node --test fixture-ok.mjs') {
  if (!template) {
    template = fs.mkdtempSync(path.join(TEST_TMP, 'hb-times-'));
    const git = (...a) => assert.equal(spawnSync('git', a, { cwd: template, encoding: 'utf8', windowsHide: true }).status, 0, a.join(' '));
    git('init', '-q');
    fs.appendFileSync(path.join(template, '.git/info/exclude'), '\n.archon/\n');
    const wait = 'await new Promise((r) => setTimeout(r, 50));';
    fs.writeFileSync(path.join(template, 'fixture-ok.mjs'), `import fs from 'node:fs';\nimport test from 'node:test';\ntest('hb fixture records its process', async () => {\n  ${wait}\n  fs.writeFileSync('.archon/seen.json', JSON.stringify({ options: process.env.NODE_OPTIONS ?? null, required: globalThis.hbRequired === true }));\n});\n`);
    fs.writeFileSync(path.join(template, 'fixture-fail.mjs'), `import test from 'node:test';\ntest('hb fixture fails on purpose', async () => {\n  ${wait}\n  throw new Error('on purpose');\n});\n`);
    fs.writeFileSync(path.join(template, 'fixture-names.mjs'), "test('late known failure', () => {});\n");
    fs.writeFileSync(path.join(template, 'require-flag.cjs'), 'globalThis.hbRequired = true;\n');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'fixtures');
    fs.mkdirSync(path.join(template, SHARED), { recursive: true });
    fs.writeFileSync(path.join(template, SHARED, 'identity.json'), JSON.stringify({ release: 'r1' }));
  }
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-times-case-'));
  fs.cpSync(template, dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SHARED, 'checks.json'), JSON.stringify({ test: check }));
  if (budget) fs.writeFileSync(path.join(dir, SHARED, 'test-budget.json'), JSON.stringify(budget));
  const out = path.join(dir, '.archon/out');
  fs.mkdirSync(out);
  const requireFlag = `--require="${path.join(dir, 'require-flag.cjs').replaceAll('\\', '/')}"`;
  // Never pass on the inherited NODE_OPTIONS: under an outer gate it carries that gate's reporters.
  const gate = (nodeOptions) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    if (nodeOptions) env.NODE_OPTIONS = nodeOptions;
    else delete env.NODE_OPTIONS;
    const res = spawnSync(process.execPath, [GATE, 'checks', out, 'manual'], { cwd: dir, encoding: 'utf8', env, windowsHide: true });
    const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
    return { ...res, entry: read(path.join(out, 'checks.json'))[0], seen: () => read(path.join(dir, '.archon/seen.json')), key: res.stdout.match(/^checks key (\S+)$/m)?.[1] };
  };
  return { gate, requireFlag };
}

const budget = { suiteSeconds: 0.001, fileSeconds: 0.001 };
let keyWithBudget;

test('checks: with a file budget, the gate adds its reporters after the inherited NODE_OPTIONS and reports the slow check and file', () => {
  const r = repo(budget);
  const res = r.gate(r.requireFlag);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const e = res.entry;
  assert.ok(Number.isInteger(e.durationMs));
  assert.deepEqual(Object.keys(e.fileMs), ['fixture-ok.mjs']);
  assert.ok(e.fileMs['fixture-ok.mjs'] > 1, 'the 50 ms wait is over the 1 ms budget');
  assert.equal(e.slowCheck, true);
  assert.deepEqual(e.slowFiles, [{ file: 'fixture-ok.mjs', ms: e.fileMs['fixture-ok.mjs'] }]);
  assert.match(res.stdout, /^pass test \(node --test fixture-ok\.mjs\)\nslow check test: \d+\.\d s, budget 0\.001 s\nslow test file fixture-ok\.mjs: \d+\.\d s, budget 0\.001 s$/m);
  assert.deepEqual(res.seen(), { options: `${r.requireFlag} ${FLAGS}`, required: true });
  keyWithBudget = res.key;
});

test('checks: without a budget the environment is unchanged and nothing is slow', () => {
  const r = repo(null);
  const res = r.gate(r.requireFlag);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(res.seen(), { options: r.requireFlag, required: true });
  const { durationMs, slowCheck, slowFiles } = res.entry;
  assert.ok(Number.isInteger(durationMs));
  assert.deepEqual([slowCheck, slowFiles, 'fileMs' in res.entry], [false, [], false]);
  assert.doesNotMatch(res.stdout, /^slow /m);
  assert.notEqual(res.key, 'none');
  assert.equal(res.key, keyWithBudget);
});

test('checks: a failing check over budget still fails, and its tail keeps the failure without the file-time lines', () => {
  const r = repo(budget, 'node --test fixture-fail.mjs');
  const res = r.gate(null);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /hb fixture fails on purpose/);
  assert.equal(res.entry.failureDetail, 'failing test: hb fixture fails on purpose');
  assert.match(res.stdout, /^slow test file fixture-fail\.mjs: /m);
  assert.doesNotMatch(res.stdout, /# hb-test-file/);
  assert.match(fs.readFileSync(res.entry.log, 'utf8'), /^# hb-test-file \d+ fixture-fail\.mjs$/m);
});


test('checks retain a late tracked test name and omit unknown credentials from summary evidence', () => {
  const output = "console.log('x'.repeat(8000)); console.log('failing tests:'); console.log('✖ late known failure (5ms)'); process.exit(1)";
  const late = repo(null, `node -e "${output}"`).gate(null);
  assert.equal(late.status, 1);
  assert.equal(late.entry.failureDetail, 'failing test: late known failure');
  const credential = Buffer.from('not-in-environment-unknown-credential').toString('base64');
  const unknown = `console.log('failing tests:'); console.log('✖ ' + Buffer.from('${credential}','base64').toString()); process.exit(1)`;
  const unsafe = repo(null, `node -e "${unknown}"`).gate(null);
  assert.equal(unsafe.status, 1);
  assert.equal(unsafe.entry.failureDetail, undefined);
  assert.ok(!JSON.stringify(unsafe.entry).includes('not-in-environment-unknown-credential'));
});
