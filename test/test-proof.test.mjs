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
    'T5 narrowed-assertion test/c.test.mjs:7',
    'T6 deleted-file test/d.test.mjs:1',
  ]);
  assert.match(testChanges(diff)[3].text, /^2 assertion lines removed and 1 added; the first removed: assert\.equal\(total, 3\);$/);
});

test('an assertion replaced in its hunk by a weaker one is listed with both texts, and one kept or strengthened is not', () => {
  const a = testChanges(hunk('test/a.test.mjs', ['  assert.deepEqual(rows, expected);'], ['  assert.ok(rows);']));
  assert.deepEqual(a.map((x) => `${x.id} ${x.kind} ${x.path}:${x.line}`), ['T1 narrowed-assertion test/a.test.mjs:10']);
  assert.deepEqual([a[0].removed, a[0].added], ['assert.deepEqual(rows, expected);', 'assert.ok(rows);']);
  assert.match(a[0].text, /assert\.deepEqual\(rows, expected\);.*assert\.ok\(rows\);/);
  assert.deepEqual(kinds(hunk('test/b.test.mjs', ['  assert.equal(status, 404);'], ['  assert.match(status, /4\\d\\d/);'], 3)), ['T1 narrowed-assertion test/b.test.mjs:3']);
  assert.deepEqual(kinds(hunk('test/c.test.mjs', ['  expect(run).toThrow();'], ['  expect(out).toContain(x);'])), ['T1 narrowed-assertion test/c.test.mjs:10']);
  for (const [was, now] of [['assert.equal(a, 1);', 'assert.deepEqual(a, [1]);'], ['assert.equal(a, 1);', 'assert.equal(a, 2);'], ['assert.ok(a);', 'assert.equal(a, 1);'], ['assert.ok(a);', 'assert.match(a, /x/);'], ['assert.deepEqual(a, b);', 'assert.deepEqual(a, c);']]) {
    assert.deepEqual(kinds(hunk('test/d.test.mjs', [`  ${was}`], [`  ${now}`])), [], `${was} -> ${now}`);
  }
  assert.deepEqual(kinds(hunk('src/a.mjs', ['assert.equal(a, 1);'], ['assert.ok(a);'])), []);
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
  const text = paragraph[0].replace(/\s+/g, ' ');
  assert.match(text, /Check every entry in the diff\. An entry is a blocker, cited by its id, unless .* then name the id in advice/);
  assert.match(text, /narrowed-assertion/);
  assert.match(text, /every entry .*in advice with `criterion #<n>` or a covering `<test path>:<line>`/);
  assert.match(text, /final gate refuses an entry .*not named/);
});

test('the final gate runs the test-changes check after the review is approved', () => {
  const yaml = fs.readFileSync(path.join(ROOT, 'components/workflows/hornbook-task/hornbook-task.yaml'), 'utf8').replace(/\r\n/g, '\n');
  const gate = yaml.slice(yaml.indexOf('  - id: final-gate'));
  const lines = gate.split('\n').map((l) => l.trim());
  const at = lines.indexOf('node .archon/workflows/hornbook/.shared/gate.mjs test-changes "$ARTIFACTS_DIR"');
  assert.ok(at > lines.indexOf('node .archon/workflows/hornbook/.shared/gate.mjs approved "$ARTIFACTS_DIR"') && at > 0);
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

test('a task started on the reviewed branch of another task lists only what it removed itself', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'test-proof-'));
  const out = path.join(dir, 'artifacts');
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(out);
  fs.mkdirSync(path.join(repo, 'test'), { recursive: true });
  const git = (...args) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const body = (...names) => names.map((n) => `test('${n}', () => {\n  assert.equal('${n}', '${n}');\n});\n`).join('');
  const commit = (message, files) => {
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(repo, file), text);
    git('add', '.');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const listed = (start) => {
    fs.writeFileSync(path.join(out, 'provenance.json'), JSON.stringify({ workflow: 'hornbook-task', claimBaseline: start }));
    const r = spawnSync(process.execPath, [SCRIPT, out], { cwd: repo, encoding: 'utf8', env: { ...process.env, HB_INTEGRATION_BRANCH: 'main' }, windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    const { base, findings } = JSON.parse(fs.readFileSync(path.join(out, 'test-changes.json'), 'utf8'));
    return [base, findings.filter((x) => x.kind === 'removed-test').map((x) => `${x.path} ${x.text}`)];
  };
  git('init', '-q', '-b', 'main');
  const main = commit('base', { 'test/a.test.mjs': body('one', 'three'), 'test/f.test.mjs': body('stays', 'two'), 'test/m.test.mjs': body('kept', 'gone') });
  git('update-ref', 'refs/remotes/origin/main', main);
  git('checkout', '-q', '-b', 'second');
  const start = commit('the first task removes a test', { 'test/f.test.mjs': body('stays') });
  commit('the second task removes another', { 'test/a.test.mjs': body('one') });
  assert.deepEqual(listed(start), [start, ["test/a.test.mjs test('three', () => {"]]);

  // The first task lands squashed after a removal on the integration branch, which then comes into the second task.
  git('checkout', '-q', 'main');
  commit('main removes a test', { 'test/m.test.mjs': body('kept') });
  const squashed = commit('the first task, squashed', { 'test/f.test.mjs': body('stays') });
  git('update-ref', 'refs/remotes/origin/main', squashed);
  git('checkout', '-q', 'second');
  git('merge', '-q', '--no-edit', 'main');
  assert.deepEqual(listed(start), [squashed, ["test/a.test.mjs test('three', () => {"]]);
});

test('gate.mjs test-changes passes when every entry is named in the review advice and refuses each one that is not', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'test-proof-gate-'));
  const gate = (out) => spawnSync(process.execPath, [path.join(ROOT, 'components/workflows/.shared/gate.mjs'), 'test-changes', out], { cwd: dir, encoding: 'utf8', windowsHide: true });
  const make = (name, advice) => {
    const out = path.join(dir, name);
    fs.mkdirSync(path.join(out, 'reviews'), { recursive: true });
    const finding = (id, line) => ({ id, kind: 'narrowed-assertion', path: 'test/a.test.mjs', line, text: 'x' });
    fs.writeFileSync(path.join(out, 'test-changes.json'), JSON.stringify({ v: 1, findings: [finding('T1', 4), finding('T2', 9)] }));
    fs.writeFileSync(path.join(out, 'reviews/01.json'), JSON.stringify({ n: 1, verdict: 'changes', findings: [], advice: [{ id: 'old', text: 'T1 and T2 are fine' }] }));
    fs.writeFileSync(path.join(out, 'reviews/02.json'), JSON.stringify({ n: 2, verdict: 'approve', findings: [], advice }));
    return out;
  };
  const named = [{ id: 'a1', text: 'T1: criterion #2 still requires the exact value' }, { id: 'a2', text: 'T2 is asserted at test/a.test.mjs:12 now' }];
  const ok = gate(make('named', named));
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^test changes: 2 named in the review advice$/m);
  // Only the latest review counts; an entry with no advice, and one named with neither a criterion nor a test path, are each refused.
  const bad = gate(make('unnamed', [{ id: 'a2', text: 'T2 looks fine to me' }]));
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /GATE FAILED: .*T1 .*\n?.*T2/s);
  assert.match(bad.stderr, /T1 narrowed-assertion test\/a\.test\.mjs:4/);
  assert.match(bad.stderr, /T2 narrowed-assertion test\/a\.test\.mjs:9/);
  const half = gate(make('half', named.slice(0, 1)));
  assert.equal(half.status, 1);
  assert.doesNotMatch(half.stderr, /T1 narrowed/);
  assert.match(half.stderr, /T2 narrowed-assertion/);
  const none = path.join(dir, 'empty');
  fs.mkdirSync(none);
  const nothing = gate(none);
  assert.equal(nothing.status, 0, nothing.stderr);
  assert.match(nothing.stdout, /test changes: nothing to account for/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// DH-1343 (GitHub issue #109): the review schema gives each advice item an `id`, and a reviewer may put the entry's id there.
test('gate.mjs test-changes counts an advice item whose id field names the entry, and still needs a criterion or test path', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'test-proof-gate-id-'));
  const gate = (name, advice) => {
    const out = path.join(dir, name);
    fs.mkdirSync(path.join(out, 'reviews'), { recursive: true });
    const finding = (id, line) => ({ id, kind: 'removed-test', path: 'test/a.test.mjs', line, text: 'x' });
    fs.writeFileSync(path.join(out, 'test-changes.json'), JSON.stringify({ v: 1, findings: [finding('T1', 4), finding('T2', 9)] }));
    fs.writeFileSync(path.join(out, 'reviews/01.json'), JSON.stringify({ n: 1, verdict: 'approve', findings: [], advice }));
    return spawnSync(process.execPath, [path.join(ROOT, 'components/workflows/.shared/gate.mjs'), 'test-changes', out], { cwd: dir, encoding: 'utf8', windowsHide: true });
  };
  const t2 = { id: 'a2', text: 'T2: criterion #1 requires it' };
  const ok = gate('by-id', [{ id: 'T1', text: 'the removed test test/a.test.mjs:4 moved to the split file' }, t2]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^test changes: 2 named in the review advice$/m);
  // An id alone, with neither criterion #<n> nor a test path in the text, is still refused.
  const bare = gate('bare-id', [{ id: 'T1', text: 'the removed test is fine' }, t2]);
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /T1 removed-test test\/a\.test\.mjs:4/);
  assert.doesNotMatch(bare.stderr, /T2 removed-test/);
  // An entry no item names, by id or in its text, is still refused.
  const unnamed = gate('unnamed', [{ id: 'T1', text: 'covered at test/b.test.mjs:7' }]);
  assert.equal(unnamed.status, 1);
  assert.doesNotMatch(unnamed.stderr, /T1 removed-test/);
  assert.match(unnamed.stderr, /T2 removed-test test\/a\.test\.mjs:9/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// DH-2378: a reviewer may name test changes as a range (T5–T9, T5-T9, T5 to T9); the gate reads it as naming every id in it.
test('gate.mjs test-changes counts an id inside a range of ids in the advice, and refuses one outside it', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'test-proof-gate-range-'));
  const gate = (name, ids, text) => {
    const out = path.join(dir, name);
    fs.mkdirSync(path.join(out, 'reviews'), { recursive: true });
    const findings = ids.map((n) => ({ id: `T${n}`, kind: 'removed-test', path: 'test/a.test.mjs', line: n, text: 'x' }));
    fs.writeFileSync(path.join(out, 'test-changes.json'), JSON.stringify({ v: 1, findings }));
    fs.writeFileSync(path.join(out, 'reviews/01.json'), JSON.stringify({ n: 1, verdict: 'approve', findings: [], advice: [{ id: 'A3', text }] }));
    return spawnSync(process.execPath, [path.join(ROOT, 'components/workflows/.shared/gate.mjs'), 'test-changes', out], { cwd: dir, encoding: 'utf8', windowsHide: true });
  };
  for (const [name, range] of [['en-dash', 'T5–T9'], ['hyphen', 'T5-T9'], ['to', 'T5 to T9']]) {
    const ok = gate(name, [5, 6, 7, 8, 9], `${range} moved to the split file; criterion #1 still holds`);
    assert.equal(ok.status, 0, `${range}: ${ok.stderr}`);
    assert.match(ok.stdout, /^test changes: 5 named in the review advice$/m);
  }
  const outside = gate('outside', [5, 6, 7, 8], 'T5–T7 moved to the split file; criterion #1 still holds');
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /not named in the last review's advice/);
  assert.match(outside.stderr, /T8 removed-test test\/a\.test\.mjs:8/);
  assert.doesNotMatch(outside.stderr, /T[567] removed-test/);
  fs.rmSync(dir, { recursive: true, force: true });
});
