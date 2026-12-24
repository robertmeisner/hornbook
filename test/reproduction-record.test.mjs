// DH-2694: the implement loop's stop check reads the form of `reproduction.json`, so a builder repairs a missing or unusable
// failure proof in the same session. Whether the proof is convincing stays with the reviewer. An empty record and every record
// that must pass go through the real stop check; the other wrong forms call its module in process. One repository, built once.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const GATE = path.resolve('components/workflows/.shared/gate.mjs');
const repo = path.join(TEST_TMP, 'repo');
fs.mkdirSync(repo);
const write = (dir, rel, data) => {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
};
const git = (...args) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
// One commit on `from` that writes each named file; returns its SHA.
const commit = (from, ...files) => {
  git('checkout', '-q', '--detach', from);
  for (const file of files) write(repo, file, `${file} on ${from}\n`);
  git('add', '.');
  git('commit', '-qm', files.join(' '));
  return git('rev-parse', 'HEAD');
};
// The merge of two commits; returns its SHA.
const merge = (into, from) => {
  git('checkout', '-q', '--detach', into);
  git('merge', '-q', '--no-ff', '--no-edit', from);
  return git('rev-parse', 'HEAD');
};

git('init', '-q');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.invalid');
fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n');
write(repo, '.archon/workflows/hornbook/.shared/checks.json', { test: 'node -e "process.exit(0)"' });
write(repo, 'README.md', 'start\n');
git('add', '.');
git('commit', '-qm', 'claim baseline');
const claim = git('rev-parse', 'HEAD');
const red = commit(claim, 'test/a.test.mjs');
const fixed = commit(red, 'src/a.mjs');
const both = commit(claim, 'test/a.test.mjs', 'src/a.mjs');
// The integration branch moves on, with a test of its own, and comes into the task branch after the claim.
const integration = commit(claim, 'src/b.mjs', 'test/b.test.mjs');
const merged = merge(claim, integration);

const good = { commit: red, tests: ['test/a.test.mjs'], command: 'node --test test/a.test.mjs', red: 'not ok 1 - a', green: 'ok 1 - a' };

// One complete report through the stop check. `base` is the commit the run started on, `main` the integration branch.
let runs = 0;
function stopCheck(record, { head = fixed, base = claim, main = claim, workflow = 'hornbook-task', files = {}, env = {} } = {}) {
  const out = path.join(TEST_TMP, `out-${++runs}`);
  git('checkout', '-q', '--detach', head);
  git('update-ref', 'refs/remotes/origin/main', main);
  write(out, 'provenance.json', { workflow, baseline: base, claimBaseline: claim, task: 'A task' });
  write(out, 'implement-status.json', { complete: true, remaining: [] });
  if (record !== undefined) write(out, 'reproduction.json', record);
  for (const [name, data] of Object.entries(files)) write(out, name, data);
  const r = spawnSync(process.execPath, [GATE, 'implement-complete', out], { cwd: repo, encoding: 'utf8', env: { ...process.env, HB_INTEGRATION_BRANCH: 'main', ...env }, windowsHide: true });
  return { status: r.status, stderr: r.stderr, checks: JSON.parse(fs.readFileSync(path.join(out, 'implement-diagnostic.json'), 'utf8')).checks, ran: fs.existsSync(path.join(out, 'checks.json')) };
}

const WAY_OUT = /scratch worktree at the claim baseline.*"not a defect: <reason>".*"no test can reach it: <reason>"/;

test('a wrong record sends the builder back before any check runs', async (t) => {
  const empty = stopCheck({});
  assert.equal(empty.status, 1, 'the stop check refuses an empty record');
  assert.match(empty.stderr, /reproduction\.json is empty/);
  assert.match(empty.stderr, WAY_OUT);
  assert.equal(empty.checks, 'not-run');
  assert.equal(empty.ran, false, 'no check started');

  // Imported here, so that on a stop check without the module this case fails at the acceptance above.
  const { reproductionFault } = await import('../components/workflows/.shared/reproduction.mjs');
  const cwd = process.cwd();
  t.after(() => process.chdir(cwd));
  process.chdir(repo);
  for (const [name, record, fault] of [
    ['no file', undefined, /reproduction\.json is missing/],
    ['no JSON', '{', /reproduction\.json is not valid JSON/],
    ['a list', [good], /reproduction\.json is not a JSON object/],
    ['a none without a fixed beginning', { none: 'test and repair are in one commit' }, /`none` does not begin with/],
    ['a none beginning without a reason', { none: 'not a defect: ' }, /`none` does not begin with/],
    ['a none beside other fields', { none: 'not a defect: a report', commit: red }, /lacks `command`, `red`, `green`, `tests`.*`none` stands alone/],
    ['a blank field', { ...good, red: ' ' }, /lacks `red`/],
    ['tests as one text', { ...good, tests: 'test/a.test.mjs' }, /`tests` is not a list of paths/],
    ['a name for a commit', { ...good, commit: 'HEAD' }, /`commit` is not a SHA/],
    ['a commit that does not exist', { ...good, commit: '1'.repeat(40) }, /commit 1111111 does not exist/],
    ['the claim baseline', { ...good, commit: claim }, /is the claim baseline/],
    ['a commit that also holds the repair', { ...good, commit: both }, /also changes src\/a\.mjs/],
    ['a commit without the listed test', { ...good, tests: ['test/other.test.mjs'] }, /changes none of the listed tests/],
  ]) {
    const out = path.join(TEST_TMP, `out-${++runs}`);
    fs.mkdirSync(out);
    if (record !== undefined) write(out, 'reproduction.json', record);
    const message = reproductionFault(out, claim, 'origin/main') ?? 'accepted';
    assert.match(message, fault, name);
    assert.match(message, WAY_OUT, `${name}: names the way out`);
  }
});

test('a right record passes, and so does a change that needs none', () => {
  const afterMerge = commit(merged, 'test/a.test.mjs');
  const helper = commit(claim, 'test/a.test.mjs', 'tools/helper.mjs');
  const unrelated = git('commit-tree', '-m', 'unrelated', `${claim}^{tree}`);
  const release = {
    '.archon/workflows/hornbook/.shared/identity.json': { release: 'r1' },
    '.harness/releases/r1/release.json': { id: 'r1', checks: 'none' },
    '.harness/releases/r1/archon/hornbook/.shared/checks-declaration.json': { checks: 'none', file: 'hornbook.json', line: 'checks: none' },
  };
  const accepted = (name, checks, ...args) => {
    const r = stopCheck(...args);
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.equal(r.checks, checks, name);
  };
  for (const [name, record, options] of [
    ['a commit that holds only the test', good],
    ['the same after an integration merge that followed the claim', { ...good, commit: afterMerge }, { head: commit(afterMerge, 'src/a.mjs'), base: merged, main: integration }],
    ['a listed helper outside the test folders, with backslashes', { ...good, commit: helper, tests: ['test\\a.test.mjs', 'tools\\helper.mjs'] }],
    ['work that repairs no defect', { none: 'not a defect: a new report' }],
    ['a defect no test can reach, in other letter case', { none: 'No test can reach it: only the real printer shows it' }],
    ['a change without test code', undefined, { head: commit(claim, 'src/a.mjs') }],
    ['a change of texts in test-like places', undefined, { head: commit(claim, 'specs/plan.md', 'docs/product-spec.md') }],
    ['a change of documents and pictures in test-like places', undefined, { head: commit(claim, 'specs/plan.docx', 'specs/plan.pdf', 'specs/paper.tex', 'specs/flow.svg', 'test/screen.PNG', 'specs/photo.jpeg') }],
    ['test files that came in with the integration branch', undefined, { head: commit(merged, 'src/a.mjs'), base: merged, main: integration }],
    ['a range base that Git cannot resolve', {}, { main: unrelated }],
    ['the try after a coordinator answer', {}, { files: { 'implement-stop.json': { coordinatorItems: ['coordinator: decide'], remaining: ['coordinator: decide'] } } }],
    ['a resumed run', {}, { env: { HB_RESUME_ATTEMPT: '1' } }],
    ['another workflow with the same stop check', {}, { workflow: 'my-build' }],
  ]) accepted(name, 'passed', record, options);
  for (const [file, data] of Object.entries(release)) write(repo, file, data);
  accepted('a project that declares checks: none', 'not-applicable', {});
});

test('a task started on the reviewed branch of another task answers for its own change only', async (t) => {
  const { reproductionFault } = await import('../components/workflows/.shared/reproduction.mjs');
  const cwd = process.cwd();
  t.after(() => process.chdir(cwd));
  process.chdir(repo);
  const out = path.join(TEST_TMP, `out-${++runs}`);
  fs.mkdirSync(out);
  const fault = (head, start, main) => {
    git('checkout', '-q', '--detach', head);
    git('update-ref', 'refs/remotes/origin/main', main);
    return reproductionFault(out, start, 'origin/main');
  };
  // `fixed` is the head of the first task, tests included; the second task changes a text on top of it.
  const text = commit(fixed, 'docs/guide.md');
  assert.equal(fault(text, fixed, claim), null, 'the tests of the first task ask for no record');
  assert.match(fault(commit(text, 'test/c.test.mjs'), fixed, claim), /reproduction\.json is missing/, 'a test of its own still does');

  // The first task lands as one squashed commit beside another test, and the integration branch comes into the second.
  const squashed = git('commit-tree', '-p', integration, '-m', 'first task, squashed', `${merge(integration, fixed)}^{tree}`);
  assert.equal(fault(merge(text, squashed), fixed, squashed), null, 'nothing of the integration branch counts either');
});
