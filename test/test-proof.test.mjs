// DH-54: the review of a build is given what the change removed from the tests (components/workflows/.shared/test-changes.mjs).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { isTestPath, testChanges } from '../components/workflows/.shared/test-changes.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(ROOT, 'components/workflows/.shared/test-changes.mjs');
// One file's part of a `git diff -U0`: removed and added lines at one place.
const hunk = (file, removed, added, at = 10) => [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -${at},${removed.length} +${at},${added.length} @@`, ...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join('\n');
const kinds = (diff) => testChanges(diff).map((x) => `${x.id} ${x.kind} ${x.path}:${x.line}`);

test('test files are recognised by folder and by name, in several languages', () => {
  for (const p of ['test/a.test.mjs', 'src/a.spec.ts', 'tests/unit/a.py', 'pkg/a_test.go', 'app/__tests__/a.jsx', 'lib/test_a.py', 'spec/a_spec.rb']) assert.equal(isTestPath(p), true, p);
  for (const p of ['src/a.mjs', 'docs/testing.md', 'src/latest.js', 'contest/a.js']) assert.equal(isTestPath(p), false, p);
});

test('a removed test, a new skip, fewer assertions and a deleted test file are each listed with an id, a path and a line', () => {
  const diff = [
    hunk('test/a.test.mjs', ["test('refuses an empty name', () => {", '  assert.throws(() => make(\'\'));', '});'], []),
    hunk('test/b.test.mjs', ["test('sorts by date', () => {"], ["test.skip('sorts by date', () => {"], 4),
    hunk('test/c.test.mjs', ['  assert.equal(total, 3);', '  assert.deepEqual(rows, expected);'], ['  assert.ok(total);'], 7),
    ['diff --git a/test/d.test.mjs b/test/d.test.mjs', 'deleted file mode 100644', '--- a/test/d.test.mjs', '+++ /dev/null', '@@ -1,2 +0,0 @@', "-test('x', () => {});", '-// end'].join('\n'),
    hunk('src/a.mjs', ['assert(ok);'], []),
  ].join('\n');
  assert.deepEqual(kinds(diff), [
    'T1 removed-test test/a.test.mjs:10',
    'T2 fewer-assertions test/a.test.mjs:11',
    'T3 new-skip test/b.test.mjs:4',
    'T4 fewer-assertions test/c.test.mjs:7',
    'T5 deleted-file test/d.test.mjs:1',
  ]);
  assert.match(testChanges(diff)[3].text, /^2 assertion lines removed and 1 added; the first removed: assert\.equal\(total, 3\);$/);
});

test('a moved or reworded test body, an added test and a change outside the tests list nothing', () => {
  const moved = hunk('test/a.test.mjs', ["test('keeps the order', () => {", '  assert.equal(a, 1);'], ["test('keeps the order', async () => {", '  assert.equal(a, 1);', '  assert.equal(b, 2);']);
  const added = hunk('test/b.test.mjs', [], ["test('new case', () => {", '  assert.ok(x);', '});']);
  const content = hunk('test/c.test.mjs', ['-- a/test/x.test.mjs: a removed line that then reads like a file header', "const s = 'x';"], ["const s = 'y';"]);
  assert.deepEqual(kinds([moved, added, content, hunk('src/a.mjs', ["it.skip('x')"], [])].join('\n')), []);
});

test('a test moved to another file of the change, as in a split, lists nothing', () => {
  const body = ["test('resumes after a crash', () => {", '  assert.equal(state, 1);', "  test.skip('later');", '});'];
  assert.deepEqual(kinds([hunk('test/a.test.mjs', body, []), hunk('test/a-2.test.mjs', [], body, 1)].join('\n')), []);
});

test('review-head writes the list before every review round, and the review prompt makes each entry a blocker unless justified', () => {
  const yaml = fs.readFileSync(path.join(ROOT, 'components/workflows/hornbook-task/hornbook-task.yaml'), 'utf8').replace(/\r\n/g, '\n');
  const node = (id) => yaml.slice(yaml.indexOf(`        - id: ${id}\n`), yaml.indexOf('        - id: ', yaml.indexOf(`        - id: ${id}\n`) + 1));
  assert.match(node('review-head'), /\n {12}node \.archon\/workflows\/hornbook\/\.shared\/test-changes\.mjs "\$ARTIFACTS_DIR" \|\| true\n/);
  const paragraph = node('review').split(/\n\s*\n/).filter((p) => p.includes('test-changes.json'));
  assert.equal(paragraph.length, 1);
  assert.match(paragraph[0].replace(/\s+/g, ' '), /Check every entry in the diff\. An entry is a blocker, cited by its id, unless .* then name the id in advice/);
});

test('a renamed test file is followed, and tests named by function are read too', () => {
  const renamed = ['diff --git a/test/old.test.mjs b/test/new.test.mjs', 'similarity index 90%', 'rename from test/old.test.mjs', 'rename to test/new.test.mjs', '--- a/test/old.test.mjs', '+++ b/test/new.test.mjs', '@@ -3,1 +3,0 @@', "-it('rejects a second claim', () => {"].join('\n');
  const python = hunk('tests/test_pay.py', ['def test_refund_is_capped():', '    assert refund(5) == 5'], ['@pytest.mark.skip', 'def test_refund():', '    pass']);
  assert.deepEqual(kinds([renamed, python].join('\n')), [
    'T1 removed-test test/new.test.mjs:3',
    'T2 removed-test tests/test_pay.py:10',
    'T3 new-skip tests/test_pay.py:10',
    'T4 fewer-assertions tests/test_pay.py:11',
  ]);
});

test('the command writes test-changes.json for the range since the integration branch, and says so when it cannot read one', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'test-proof-'));
  const out = path.join(dir, 'artifacts');
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(out);
  fs.mkdirSync(path.join(repo, 'test'), { recursive: true });
  const git = (...args) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'test/a.test.mjs'), "test('one', () => {\n  assert.equal(1, 1);\n});\ntest('two', () => {\n  assert.equal(2, 2);\n});\n");
  git('add', '.');
  git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const base = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'test/a.test.mjs'), "test('one', () => {\n  assert.equal(1, 1);\n});\n");
  git('commit', '-qam', 'change');
  // A script path with a link in it, such as a linked workspace folder, still runs the script.
  const link = path.join(dir, 'shared');
  fs.symlinkSync(path.dirname(SCRIPT), link, 'junction');
  const run = (env) => spawnSync(process.execPath, [path.join(link, 'test-changes.mjs'), out], { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true });
  const r = run({ HB_INTEGRATION_BRANCH: 'main' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^test changes: 2 to justify or repair, in .*test-changes\.json\nT1 removed-test test\/a\.test\.mjs:4 test\('two', \(\) => \{\nT2 fewer-assertions test\/a\.test\.mjs:5 /);
  const saved = JSON.parse(fs.readFileSync(path.join(out, 'test-changes.json'), 'utf8'));
  assert.deepEqual([saved.v, saved.base, saved.head, saved.findings.map((x) => x.id)], [1, base, git('rev-parse', 'HEAD'), ['T1', 'T2']]);
  // An unreadable range leaves no file from an earlier round behind, and never fails the step.
  const none = run({ HB_INTEGRATION_BRANCH: 'gone' });
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /^test changes: not read \(/);
  assert.equal(fs.existsSync(path.join(out, 'test-changes.json')), false);
});
