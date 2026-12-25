// DH-2923: npm test -- <files> --case=<text> runs only the cases whose name holds the text, says that this was a part, and
// fails when no case ran. Each run happens in a folder of its own, never on this repository's tests.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import nodeTest from 'node:test';
import { argumentProblem } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

// As in suite-files.test.mjs: Bun's test runner does not replace the one these cases start (DH-1910).
const UNDER_BUN = process.versions.bun ? "under Bun: this file tests Node's test runner (node --test), which Bun's runner does not replace" : '';
if (UNDER_BUN) nodeTest(UNDER_BUN, { skip: UNDER_BUN }, () => {});
const test = UNDER_BUN ? () => {} : nodeTest;

// Every case records its own name in ran.txt. The names after the first differ from it only where a pattern would not care.
const ONE = 'test/one.test.mjs';
const TWO = 'test/two.test.mjs';
const LITERAL = '/reads/ [a].b (c|d)* $1 \\w';
const dir = fs.mkdtempSync(path.join(TEST_TMP, 'case-'));
const HEAD = `import fs from 'node:fs';\nimport test, { describe } from 'node:test';\nconst ran = (t) => fs.appendFileSync('ran.txt', t.name + '\\n');\n`;
fs.mkdirSync(path.join(dir, 'test'));
fs.writeFileSync(path.join(dir, ONE), `${HEAD}
for (const name of ${JSON.stringify([LITERAL, 'reads a.b', 'reads axb c', 'plain'])}) test(name, ran);
test('breaks', (t) => { ran(t); throw new Error('expected failure'); });
test('left out for now', { skip: 'not here' }, ran);
describe('group', () => { test('first', ran); test('second', ran); });
`);
fs.writeFileSync(path.join(dir, TWO), `${HEAD}test('only in two', ran);\n`);
fs.writeFileSync(path.join(dir, 'test/unloadable.test.mjs'), "import './missing.mjs';\n");

function run(args, extra = {}) {
  const env = { ...process.env, HB_TEST_TMP: path.join(dir, 'root'), ...extra };
  for (const key of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', ...('HB_TEST_RESULTS' in extra ? [] : ['HB_TEST_RESULTS'])]) delete env[key];
  fs.rmSync(path.join(dir, 'ran.txt'), { force: true });
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, 'run-suite.mjs'), ...args], { cwd: dir, encoding: 'utf8', env, windowsHide: true });
  let ran = [];
  try { ran = fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8').trim().split('\n').sort(); } catch {}
  return { status: r.status, out: r.stdout + r.stderr, last: r.stdout.trimEnd().split('\n').pop(), stderr: r.stderr, ran };
}

test('only the named case runs, also when one of two files holds it, and the last line says that this was a part', () => {
  const r = run([ONE, TWO, '--case=only in']);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.ran, ['only in two']);
  assert.match(r.last, /^1 case ran .*"only in".* not been checked as a whole.*npm test -- test\/one\.test\.mjs test\/two\.test\.mjs$/);
});

test('the name of a group selects its cases, and the group itself is not counted', () => {
  const r = run([ONE, '--case=group']);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.ran, ['first', 'second']);
  assert.match(r.last, /^2 cases ran /);
});

test('the text is taken literally: brackets, dots, slashes and other pattern characters find exactly the case with that text', () => {
  const r = run([`--case=${LITERAL}`, ONE]);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.ran, [LITERAL]);
  const dot = run([ONE, '--case=a.b']);
  assert.deepEqual(dot.ran, ['reads a.b'], dot.out);
});

test('a text that no case holds fails and says so', () => {
  const r = run([ONE, TWO, '--case=plian']);
  assert.equal(r.status, 1, r.out);
  assert.deepEqual(r.ran, []);
  assert.match(r.stderr, /^no case holds this text: "plian" /m);
});

test('a run whose only match is skipped, or whose file does not load, fails too and gives that reason', () => {
  const skipped = run([ONE, '--case=left out']);
  assert.equal(skipped.status, 1, skipped.out);
  assert.match(skipped.stderr, /^no case ran: .*"left out".* skipped/m);
  const broken = run(['test/unloadable.test.mjs', '--case=plain']);
  assert.equal(broken.status, 1, broken.out);
  assert.match(broken.stderr, /^no case ran: .*failed/m);
  assert.doesNotMatch(broken.out, /no case holds this text/);
});

test('a failing case fails the run, and the run leaves an earlier result and its times as they were', () => {
  const results = path.join(dir, 'out', 'results.json');
  fs.mkdirSync(path.dirname(results));
  fs.writeFileSync(results, 'earlier');
  const r = run([ONE, '--case=breaks'], { HB_TEST_RESULTS: results });
  assert.equal(r.status, 1, r.out);
  assert.deepEqual(r.ran, ['breaks']);
  assert.match(r.last, /^1 case ran /);
  assert.deepEqual(fs.readdirSync(path.dirname(results)), ['results.json']);
  assert.equal(fs.readFileSync(results, 'utf8'), 'earlier');
  assert.ok(!fs.existsSync(path.join(dir, 'root/test-durations')));
});

test('the option goes with named files only, once and with a text, and lets no other option through', () => {
  const one = path.join(dir, ONE);
  assert.equal(argumentProblem([one, '--case=x']), null);
  assert.equal(argumentProblem([one, '--case=--quick']), null, 'the text is not read as an option');
  const refused = [['--case=x'], [one, '--case='], [one, '--case=x', '--case=y'], [one, '--case', 'x'], [one, '--case=x', '--watch'],
    [one, '--case=x', '--test-name-pattern=x'], ['--quick', '--case=x'], ['--case=x', '--changed'], ['--part=1/2', '--case=x'], [one, '--case=x', 'typo.test.mjs']];
  for (const args of refused) assert.match(argumentProblem(args) ?? 'let through', /^npm test (?:did not run|takes test files only): /, args.join(' '));
  const r = run(['--case=plain']);
  assert.equal(r.status, 2, r.out);
  assert.match(r.stderr, /--case=<text> .*named test files/);
  assert.deepEqual(r.ran, []);
});
