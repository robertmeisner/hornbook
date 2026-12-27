// DH-2846: with the gate's sign that no check of the build has failed (HB_NO_FAILED_CHECK=1) the changed tier runs the tests closest
// to the change and the cheapest others up to 3.5 percent of the summed times in test/test-seconds.json, and names what it
// leaves to the landing. The cases run the real runner in a small project of their own.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const dir = fs.mkdtempSync(path.join(TEST_TMP, 'tier-budget-'));
const write = (name, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};
const git = (...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const body = (extra = '') => `import test from 'node:test';\n${extra}test('t', () => {});\n`;
const USES = "import '../src/mod.mjs';\n";

// Six tests of src/mod.mjs; the times of the existing files sum to 400 s, so 14 s are free for those that are not closest.
const TIMES = { 'cheap-a': 5, 'cheap-b': 6, dear: 20, edited: 70, gone: 100000, mod: 60, pad: 239 };
const table = (factor = 1) => JSON.stringify(Object.fromEntries(Object.entries(TIMES).map(([name, s]) => [`test/${name}.test.mjs`, s * factor])));
const files = (...names) => names.map((name) => `test/${name}.test.mjs`);
write('src/mod.mjs', 'export const mod = 1;\n');
for (const name of ['cheap-a', 'cheap-b', 'dear', 'edited', 'mod', 'untimed']) write(`test/${name}.test.mjs`, body(USES));
for (const name of ['pad', 'pad-b', 'pad-c', 'pad-d', 'pad-e', 'pad-f', 'pad-g', 'pad-h', 'pad-i']) write(`test/${name}.test.mjs`, body());
// For the second change: a hook that no test imports, and a script that imports the hook's helper.
write('components/hooks/greet.mjs', 'export const greet = 1;\n');
write('components/hooks/words.mjs', 'export const words = 1;\n');
write('scripts/say.mjs', "import '../components/hooks/words.mjs';\n");
write('test/starts-hook.test.mjs', body("const HOOK = 'components/hooks/greet.mjs';\n"));
write('test/runs-script.test.mjs', body("const SCRIPT = 'scripts/say.mjs';\n"));
write('test/scan/rule.test.mjs', body("import '../../components/hooks/words.mjs';\n"));
write('test/test-seconds.json', table());
git('init', '-q');
git('add', '-A');
git('commit', '-qm', 'base');
const base = git('rev-parse', 'HEAD');
write('src/mod.mjs', 'export const mod = 2;\n');
write('test/edited.test.mjs', body(`${USES}// edited\n`));
git('commit', '-qam', 'change the module and one test');

const SIGN = { HB_NO_FAILED_CHECK: '1' };
// The runner's changed tier in the project: its output, the test files in its results file and its line about what is left out.
function changed(extra, from = base) {
  const results = path.join(dir, 'results.json');
  const env = { ...process.env, HB_TEST_TMP: path.join(TEST_TMP, 'runner'), HB_HEAVY_CHECKS: '0' };
  for (const name of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'HB_FULL_PASS_HEAD', 'HB_QUICK_PASS_TREE', 'HB_CHANGED_WHOLE_SUITE', 'HB_NO_FAILED_CHECK']) delete env[name];
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, 'run-suite.mjs'), '--changed'],
    { cwd: dir, encoding: 'utf8', env: { ...env, HB_CHANGED_BASE: from, HB_TEST_RESULTS: results, ...extra }, windowsHide: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return { out: r.stdout, ran: JSON.parse(fs.readFileSync(results, 'utf8')).map((x) => x.id).sort(), left: r.stdout.split('\n').filter((line) => line.includes('test/dear.test.mjs (')) };
}
const FITS = files('cheap-a', 'cheap-b', 'edited', 'mod', 'scan/rule', 'untimed');
const ALL = files('cheap-a', 'cheap-b', 'dear', 'edited', 'mod', 'scan/rule', 'untimed');

test("a build's closing check runs what is closest and the cheapest rest, and names what it leaves to the landing", () => {
  const { out, ran, left } = changed(SIGN);
  assert.deepEqual(ran, FITS);
  assert.deepEqual(left, ['--changed: 1 test file(s), 20 s of test time, are left to the landing, which runs the whole suite: test/dear.test.mjs (20 s)']);
  assert.match(out, /the quick tier plus 5 selected test file\(s\)/, 'the count is what runs');
});

test('without the sign of the gate every chosen file runs', () => {
  for (const extra of [{}, { HB_NO_FAILED_CHECK: '' }]) {
    const { ran, left } = changed(extra);
    assert.deepEqual(ran, ALL);
    assert.deepEqual(left, []);
  }
});

test('a landing check runs the whole suite even with the sign, in a project without the 3D world tests', () => {
  const whole = path.join(dir, 'whole.txt');
  const { ran, left } = changed({ ...SIGN, HB_CHANGED_WHOLE_SUITE: whole });
  assert.equal(ran.length, 18);
  assert.deepEqual(left, []);
  assert.equal(fs.existsSync(whole), true);
});

test('times from a busy computer pick the same files, and an unreadable table leaves nothing out', () => {
  try {
    write('test/test-seconds.json', table(2.3));
    assert.deepEqual(changed(SIGN).ran, FITS);
    for (const [why, text] of [['not JSON', '<<<<<<<\n{}\n'], ['a list', '[]'], ['a time that is no number', table().replace('20', '"20"')], ['missing', null]]) {
      if (text === null) fs.rmSync(path.join(dir, 'test/test-seconds.json'));
      else write('test/test-seconds.json', text);
      assert.deepEqual(changed(SIGN).ran, ALL, why);
    }
  } finally { write('test/test-seconds.json', table()); }
});

test('a test that names a changed module and a quick test run whatever they cost, one that names an unchanged script does not', () => {
  const head = git('rev-parse', 'HEAD');
  try {
    write('components/hooks/greet.mjs', 'export const greet = 2;\n');
    write('components/hooks/words.mjs', 'export const words = 2;\n');
    git('commit', '-qam', 'change the hooks');
    write('test/test-seconds.json', JSON.stringify(Object.fromEntries([...files('starts-hook', 'runs-script', 'scan/rule'), 'test/pad.test.mjs'].map((file) => [file, 100]))));
    const { out, ran } = changed(SIGN, head);
    assert.deepEqual(ran, files('scan/rule', 'starts-hook'));
    assert.match(out, /left to the landing, which runs the whole suite: test\/runs-script\.test\.mjs \(100 s\)$/m);
    // The quick tier passed on this tree and the only other file does not fit: nothing runs, and the run does not say that nothing changed.
    write('components/hooks/greet.mjs', 'export const greet = 1;\n');
    git('commit', '-qam', 'restore one hook');
    write('test/scan/rule.test.mjs', body());
    git('commit', '-qam', 'a quick test without an import');
    const from = git('rev-parse', 'HEAD');
    write('components/hooks/words.mjs', 'export const words = 3;\n');
    git('commit', '-qm', 'change the helper', '--', 'components/hooks/words.mjs');
    const idle = changed({ ...SIGN, HB_QUICK_PASS_TREE: git('rev-parse', 'HEAD^{tree}') }, from);
    assert.deepEqual(idle.ran, []);
    assert.match(idle.out, /test\/runs-script\.test\.mjs \(100 s\)$/m);
    assert.doesNotMatch(idle.out, /nothing changed/);
  } finally { git('checkout', '-qf', '--detach', head); }
});

test('one command writes the table from the durations file of a whole-suite run', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'tier-seconds-'));
  fs.mkdirSync(path.join(project, 'test'));
  const row = (file, nesting, durationMs) => ({ file, name: 'n', nesting, line: 1, durationMs, status: 'passed' });
  const durations = path.join(project, 'durations.json');
  const target = path.join(project, 'test/test-seconds.json');
  const command = (text) => {
    fs.writeFileSync(durations, text);
    return spawnSync(process.execPath, [path.join(import.meta.dirname, 'test-seconds.mjs'), durations], { cwd: project, encoding: 'utf8', windowsHide: true });
  };
  const rows = JSON.stringify([row('test/z.test.mjs', 0, 2000), row('test/b.test.mjs', 0, 1500), row('test/b.test.mjs', 1, 1400), row('test/b.test.mjs', 0, 2240),
    row('test/fast.test.mjs', 0, 1999), row('test/B.test.mjs', 0, 9000)]);
  const first = command(rows);
  assert.equal(first.status, 0, first.stderr);
  const written = fs.readFileSync(target, 'utf8');
  assert.equal(written, '{\n  "test/B.test.mjs": 9,\n  "test/b.test.mjs": 3.7,\n  "test/z.test.mjs": 2\n}\n');
  assert.equal(command(rows).status, 0);
  assert.equal(fs.readFileSync(target, 'utf8'), written);
  // A file that holds no times is refused and the table stays.
  for (const text of ['[]', '{}', 'no JSON']) assert.equal(command(text).status, 1, text);
  assert.equal(fs.readFileSync(target, 'utf8'), written);
  // The checked-in table has the form the command writes; an unreadable one would silently leave nothing out.
  const own = fs.readFileSync(path.join(import.meta.dirname, 'test-seconds.json'), 'utf8');
  const entries = Object.entries(JSON.parse(own));
  assert.ok(entries.length > 100 && entries.every(([file, s]) => /^test\/.+\.test\.mjs$/.test(file) && s >= 2), 'the checked-in table');
});
