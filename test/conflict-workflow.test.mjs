// DH-1360: hornbook-conflict merges origin/<integration> into a task branch in the run's worktree. The prepare gate
// merges and lists the conflicted files, the resolve agent step runs only on a conflict, and the finish gate refuses a
// resolution that leaves markers, changes a file git did not report as conflicted or fails the check command; otherwise
// it commits the two-parent merge. Offline: origin is a local bare repository; the "agent" is the test writing files.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const root = path.join(import.meta.dirname, '..');
const GATE = path.join(root, 'components/workflows/.shared/gate.mjs');
const YAML = path.join(root, 'components/workflows/hornbook-conflict/hornbook-conflict.yaml');
const SHARED = '.archon/workflows/hornbook/.shared';
const ID = { name: 't', email: 't@t' };
// The run worktree's release files, untracked as a run's generated folders are; each branch's tracked ledger lists them.
// The afterFix check fails only on a resolution that writes BROKEN into a.txt; the quick tier must not be used when an
// afterFix tier exists, so it always fails.
const TIERS = JSON.stringify({
  quick: { quick: 'node -e "process.exit(1)"' }, full: { test: 'node -e "process.exit(1)"' },
  afterFix: { changed: `node -e "process.exit(/BROKEN/.test(require('fs').readFileSync('a.txt','utf8'))?1:0)"` }, singleTest: ['node', '{test}'],
});
const REF_LOCK = path.join(root, 'components/backlog/lib/ref-lock.mjs');
// The gate's own file hash: latin1 text, LF line ends.
const hash = (bytes) => createHash('sha256').update(Buffer.from(bytes).toString('latin1').replace(/\r\n/g, '\n')).digest('hex');
const RELEASE_FILES = { [`${SHARED}/check-tiers.json`]: hash(TIERS), '.hornbook/bin/lib/ref-lock.mjs': hash(fs.readFileSync(REF_LOCK)) };
const ledgerText = (release) => `${JSON.stringify({ release, files: RELEASE_FILES })}\n`;

function gitIn(dir, ...a) {
  const r = spawnSync('git', ['-c', `user.name=${ID.name}`, '-c', `user.email=${ID.email}`, ...a], { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// origin holds main and two task branches cut from one base: hb/task/DH-1 changes a.txt and b.txt as main does
// (a conflict), hb/task/DH-2 adds t.txt only (a clean merge). main also changes c.txt, which no task touches. The base
// tracks a ledger naming harness rel-A and main moves it to rel-B, the active release, so both task branches are one
// release behind.
function build() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-conflict-'));
  const seed = path.join(dir, 'seed');
  fs.mkdirSync(seed);
  const write = (f, t) => fs.writeFileSync(path.join(seed, f), t);
  const commit = (m) => { gitIn(seed, 'add', '-A'); gitIn(seed, 'commit', '-qm', m); return gitIn(seed, 'rev-parse', 'HEAD'); };
  gitIn(seed, 'init', '-q', '-b', 'main');
  for (const f of ['a.txt', 'b.txt', 'c.txt']) write(f, `${f} one\n${f} two\n`);
  fs.mkdirSync(path.join(seed, '.hornbook'));
  write('.hornbook/ledger.json', ledgerText('rel-A'));
  commit('base');
  gitIn(seed, 'checkout', '-q', '-b', 'hb/task/DH-1');
  write('a.txt', 'a.txt task\na.txt two\n');
  write('b.txt', 'b.txt task\nb.txt two\n');
  commit('DH-1 work');
  gitIn(seed, 'checkout', '-q', '-b', 'hb/task/DH-2', 'main');
  write('t.txt', 'task\n');
  commit('DH-2 work');
  gitIn(seed, 'checkout', '-q', 'main');
  write('a.txt', 'a.txt main\na.txt two\n');
  write('b.txt', 'b.txt main\nb.txt two\n');
  write('c.txt', 'c.txt main\nc.txt two\n');
  write('.hornbook/ledger.json', ledgerText('rel-B'));
  commit('main work');
  const origin = path.join(dir, 'origin.git');
  gitIn(dir, 'clone', '-q', '--bare', seed, origin);
  return { origin };
}

const template = build();

// The run's worktree: a clone of origin on the task branch, with the gate's shared files and the state folder's
// ref-lock helper excluded from git, as a run's generated folders are.
function run(task) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-conflict-run-'));
  const repo = path.join(dir, 'repo');
  gitIn(dir, 'clone', '-q', template.origin, repo);
  gitIn(repo, 'checkout', '-q', '-b', 'hb/hornbook-conflict-1', `origin/hb/task/${task}`);
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.hornbook/\n');
  fs.mkdirSync(path.join(repo, SHARED), { recursive: true });
  fs.writeFileSync(path.join(repo, SHARED, 'check-tiers.json'), TIERS);
  fs.mkdirSync(path.join(repo, '.hornbook/bin/lib'), { recursive: true });
  fs.copyFileSync(REF_LOCK, path.join(repo, '.hornbook/bin/lib/ref-lock.mjs'));
  const out = path.join(dir, 'artifacts');
  fs.mkdirSync(out);
  const head = gitIn(repo, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(out, 'provenance.json'), JSON.stringify({ baseline: head, workflow: 'hornbook-conflict', task }));
  const env = { ...process.env, HB_INTEGRATION_BRANCH: 'main', WORKFLOW_ID: 'run', HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' };
  for (const k of ['HB_WORKFLOW_REFS', 'HB_FULL_PASS_HEAD', 'HB_CHANGED_BASE', 'HB_QUICK_PASS_TREE', 'ARCHON_NODE_EXECUTION']) delete env[k];
  const gate = (...a) => spawnSync(process.execPath, [GATE, ...a], { cwd: repo, encoding: 'utf8', env, windowsHide: true });
  const git = (...a) => gitIn(repo, ...a);
  const write = (f, t) => fs.writeFileSync(path.join(repo, f), t);
  const main = git('rev-parse', 'origin/main');
  const handoff = () => JSON.parse(fs.readFileSync(path.join(out, 'conflict-handoff.json'), 'utf8'));
  return { repo, out, head, main, gate, git, write, handoff, prepare: () => gate('conflict-prepare', out, task), finish: () => gate('conflict-finish', out) };
}

const parents = (r) => r.git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1);
const MARKER = /^(<{7}|={7}|>{7})( |$)/m;

test('the workflow runs the resolve step only when prepare reports a conflict', () => {
  const yaml = fs.readFileSync(YAML, 'utf8');
  const resolve = yaml.slice(yaml.indexOf('- id: resolve'), yaml.indexOf('- id: final-gate'));
  assert.match(resolve, /when: "\$prepare\.output == 'conflict'"/);
  assert.match(yaml, /gate\.mjs conflict-prepare "\$ARTIFACTS_DIR" "\$ARGUMENTS"/);
  assert.match(yaml.slice(yaml.indexOf('- id: final-gate')), /trigger_rule: all_done[\s\S]*gate\.mjs conflict-finish "\$ARTIFACTS_DIR"[\s\S]*gate\.mjs commits "\$ARTIFACTS_DIR"/);
});

// DH-1364: the release check moves from the final gate's `verify` (which names the run's release, the stale branch's) to
// conflict-finish, which checks the merged tree against the release origin/<integration> holds. The marker line tells
// hb run's preflight that a behind branch's own workflow carries that check.
test('the final gate checks the release only through conflict-finish; provenance still verifies the run release', () => {
  const yaml = fs.readFileSync(YAML, 'utf8');
  assert.match(yaml, /^\s*# hb:conflict-merged-release-check$/m);
  const provenance = yaml.slice(yaml.indexOf('- id: provenance'), yaml.indexOf('- id: prepare'));
  assert.match(provenance, /gate\.mjs verify \{\{releaseId\}\} \{\{coreDigest\}\}/);
  const finalGate = yaml.slice(yaml.indexOf('- id: final-gate'));
  assert.doesNotMatch(finalGate.slice(0, finalGate.indexOf('conflict-finish')), /gate\.mjs verify/);
});

test('a task branch one release behind is merged onto the release origin/main holds, checked on the merged tree', () => {
  const r = run('DH-2');
  assert.equal(JSON.parse(r.git('show', 'HEAD:.hornbook/ledger.json')).release, 'rel-A');
  assert.equal(r.prepare().stdout.trim(), 'clean');
  const fin = r.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.match(fin.stdout, /merged tree holds harness rel-B/);
  assert.equal(JSON.parse(r.git('show', 'HEAD:.hornbook/ledger.json')).release, 'rel-B');
  assert.deepEqual(parents(r), [r.head, r.main]);
});

test('a release file that drifts from the merged ledger is refused with a hand-off and nothing committed', () => {
  const r = run('DH-2');
  assert.equal(r.prepare().stdout.trim(), 'clean');
  fs.appendFileSync(path.join(r.repo, '.hornbook/bin/lib/ref-lock.mjs'), '// changed\n');
  const fin = r.finish();
  assert.equal(fin.status, 1, fin.stdout);
  assert.match(fin.stderr, /harness surfaces drifted: \.hornbook\/bin\/lib\/ref-lock\.mjs/);
  assert.equal(r.git('rev-parse', 'HEAD'), r.head, 'nothing was committed');
  const handoff = r.handoff();
  assert.match(handoff.reason, /drifted: \.hornbook\/bin\/lib\/ref-lock\.mjs/);
  assert.equal(handoff.theirs, r.main);
});

test('clean merge: prepare reports clean and the finish gate commits a two-parent merge with no agent step', () => {
  const r = run('DH-2');
  const prep = r.prepare();
  assert.equal(prep.status, 0, prep.stderr);
  assert.equal(prep.stdout.trim(), 'clean', 'the resolve step runs only on "conflict"');
  const fin = r.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.deepEqual(parents(r), [r.head, r.main]);
  assert.equal(r.git('status', '--porcelain'), '');
  assert.equal(fs.existsSync(path.join(r.out, 'conflict-handoff.json')), false);
  const commits = r.gate('commits', r.out);
  assert.equal(commits.status, 0, commits.stderr);
});

test('resolved: a resolution of the two conflicted files is committed as a merge of the head and origin/main', () => {
  const r = run('DH-1');
  const prep = r.prepare();
  assert.equal(prep.status, 0, prep.stderr);
  assert.equal(prep.stdout.trim(), 'conflict');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.out, 'conflict.json'), 'utf8')).conflicted, ['a.txt', 'b.txt']);
  // The fake agent keeps both sides' lines; it stages one file and leaves the other for the gate to stage.
  r.write('a.txt', 'a.txt task\na.txt main\na.txt two\n');
  r.write('b.txt', 'b.txt main\nb.txt task\nb.txt two\n');
  r.git('add', 'a.txt');
  const fin = r.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.deepEqual(parents(r), [r.head, r.main]);
  for (const f of ['a.txt', 'b.txt', 'c.txt']) assert.doesNotMatch(r.git('show', `HEAD:${f}`), MARKER, f);
  assert.equal(r.git('show', 'HEAD:c.txt'), 'c.txt main\nc.txt two');
  assert.deepEqual(r.git('show', '--remerge-diff', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort(), ['a.txt', 'b.txt']);
  assert.equal(r.git('status', '--porcelain'), '');
  // The branch-commits gate accepts this merge for hornbook-conflict only.
  const commits = r.gate('commits', r.out);
  assert.equal(commits.status, 0, commits.stderr);
  fs.writeFileSync(path.join(r.out, 'provenance.json'), JSON.stringify({ baseline: r.head, workflow: 'hornbook-task' }));
  const build = r.gate('commits', r.out);
  assert.equal(build.status, 1);
  assert.match(build.stderr, /merge commit/);
});

for (const [name, act, reason] of [
  ['leaves conflict markers', (r) => r.write('b.txt', 'b.txt main\nb.txt two\n'), /conflict markers.*a\.txt/],
  ['edits a file git did not report as conflicted', (r) => {
    r.write('a.txt', 'a.txt task\na.txt main\na.txt two\n');
    r.write('b.txt', 'b.txt main\nb.txt two\n');
    r.write('c.txt', 'c.txt changed by the agent\n');
  }, /not report(ed)? as conflicted.*c\.txt/],
  ['fails the check command', (r) => {
    r.write('a.txt', 'a.txt BROKEN\na.txt two\n');
    r.write('b.txt', 'b.txt main\nb.txt two\n');
  }, /check changed failed/],
]) {
  test(`refused: a resolution that ${name} commits nothing and writes a coordinator hand-off`, () => {
    const r = run('DH-1');
    assert.equal(r.prepare().stdout.trim(), 'conflict');
    act(r);
    const fin = r.finish();
    assert.equal(fin.status, 1, fin.stdout);
    assert.match(fin.stderr, reason);
    assert.equal(r.git('rev-parse', 'HEAD'), r.head, 'nothing was committed');
    const handoff = r.handoff();
    assert.match(handoff.reason, reason);
    assert.equal(handoff.head, r.head);
    assert.equal(handoff.theirs, r.main);
    assert.deepEqual(handoff.conflicted, ['a.txt', 'b.txt']);
    assert.match(handoff.next, /coordinator/);
  });
}

test('prepare refuses a task branch that already holds origin/main', () => {
  const r = run('DH-2');
  r.git('merge', '-q', '--no-edit', 'origin/main');
  fs.writeFileSync(path.join(r.out, 'provenance.json'), JSON.stringify({ baseline: r.git('rev-parse', 'HEAD'), workflow: 'hornbook-conflict' }));
  const prep = r.prepare();
  assert.equal(prep.status, 1);
  assert.match(prep.stderr, /already holds origin\/main; nothing to merge/);
});

// A passed run reaches hb/task/<id> only with the host launch proof `hb run` recorded for this task, run branch and route,
// as a build's delivery does; a run started outside hb run has none, so nothing is pushed (DH-1360 review B1).
test('delivery of a passed run refuses a missing, mismatched or rerouted host launch proof', async () => {
  const { conflictDelivery } = await import('../src/archon.mjs');
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'hb-conflict-deliver-'));
  gitIn(project, 'init', '-q');
  fs.mkdirSync(path.join(project, '.hornbook'));
  const run = '00000000-0000-4000-8000-000000000001';
  const branch = 'hb/hornbook-conflict-1';
  const record = { run, verdict: 'passed', provenance: { task: 'DH-1', branch } };
  const deliver = (...rows) => {
    fs.writeFileSync(path.join(project, '.hornbook/runs.jsonl'), rows.map((r) => `${JSON.stringify({ run, workflow: 'hornbook-conflict', ...r })}\n`).join(''));
    return conflictDelivery(project, record, 'DH-1').delivery;
  };
  for (const [name, rows] of [
    ['no proof', []],
    ['a proof for another branch', [{ deliveryLaunch: { task: 'DH-1', branch: 'hb/hornbook-conflict-2' } }]],
    ['a proof for another task', [{ deliveryLaunch: { task: 'DH-9', branch } }]],
    ['a proof of another workflow', [{ workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch } }]],
  ]) {
    const d = deliver(...rows);
    assert.equal(d.outcome, 'refused', name);
    assert.match(d.reason, /run branch hb\/hornbook-conflict-1: missing or mismatched host launch proof/, name);
  }
  assert.match(deliver({ deliveryLaunch: { task: 'DH-1', branch, route: 'private-key' } }).reason, /workflow route changed since the run was launched/);
  // The matching proof passes; this project has no run branch, which is the next refusal.
  assert.match(deliver({ deliveryLaunch: { task: 'DH-1', branch } }).reason, /run branch is missing/);
});
