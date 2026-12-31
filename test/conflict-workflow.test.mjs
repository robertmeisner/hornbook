// DH-1360: hornbook-conflict merges origin/<integration> into a task branch in the run's worktree. The prepare gate
// merges and lists the conflicted files, the resolve agent step runs only on a conflict, and the finish gate refuses a
// resolution that leaves markers, changes a file not conflicted, carried nor changed by the task or fails the check
// command; otherwise it commits the two-parent merge. Offline: origin is a local bare repository; the "agent" is the test writing files.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gitStandIn } from './git-stand-in.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.join(import.meta.dirname, '..');
const GATE = path.join(root, 'components/workflows/.shared/gate.mjs');
const YAML = path.join(root, 'components/workflows/hornbook-conflict/hornbook-conflict.yaml');
const SHARED = '.archon/workflows/hornbook/.shared';
const ID = { name: 't', email: 't@t' };
// The run worktree's release files, untracked as a run's generated folders are; each branch's tracked ledger lists them.
// The afterFix check fails, naming the file, only on a tree whose a.txt or moved.txt holds BROKEN; the quick tier must
// not be used when an afterFix tier exists, so it always fails. It also fails when out.test.txt exists and does not pin
// out.txt's text, as a task test pinning exact output does (DH-1508). When .hornbook/suite-fails names a test file, the afterFix
// check also fails naming that file in its HB_TEST_RESULTS, as a suite with one load-sensitive test does (DH-1510),
// after it wrote .hornbook/suite-plan, when that file exists, as its plan (DH-2676).
// Each run appends one line to .hornbook/count when that file exists, so a test counts the check's runs (DH-1776).
const TIERS = JSON.stringify({
  quick: { quick: 'node -e "process.exit(1)"' }, full: { test: 'node -e "process.exit(1)"' },
  afterFix: { changed: `node -e "const fs=require('fs');if(fs.existsSync('.hornbook/count'))fs.appendFileSync('.hornbook/count','run\\n');const b=['a.txt','moved.txt'].filter(f=>{try{return /BROKEN/.test(fs.readFileSync(f,'utf8'))}catch{return false}});if(b.length){console.error('BROKEN in '+b);process.exit(1)}try{if(fs.readFileSync('out.test.txt','utf8')!==fs.readFileSync('out.txt','utf8')){console.error('out.test.txt pins another output');process.exit(1)}}catch{}let t;try{t=fs.readFileSync('.hornbook/suite-fails','utf8').trim()}catch{}if(t){try{fs.copyFileSync('.hornbook/suite-plan',process.env.HB_TEST_RESULTS+'.expected')}catch{}fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id:t,status:'failed'}]));console.error('suite fails '+t);process.exit(1)}"` },
  singleTest: ['node', '{test}'],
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
function build(first = 'a.txt') {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-conflict-'));
  const seed = path.join(dir, 'seed');
  fs.mkdirSync(seed);
  const write = (f, t) => fs.writeFileSync(path.join(seed, f), t);
  const commit = (m) => { gitIn(seed, 'add', '-A'); gitIn(seed, 'commit', '-qm', m); return gitIn(seed, 'rev-parse', 'HEAD'); };
  gitIn(seed, 'init', '-q', '-b', 'main');
  for (const f of [first, 'b.txt', 'c.txt']) write(f, `${f} one\n${f} two\n`);
  fs.mkdirSync(path.join(seed, '.hornbook'));
  write('.hornbook/ledger.json', ledgerText('rel-A'));
  commit('base');
  gitIn(seed, 'checkout', '-q', '-b', 'hb/task/DH-1');
  write(first, 'a.txt task\na.txt two\n');
  write('b.txt', 'b.txt task\nb.txt two\n');
  commit('DH-1 work');
  gitIn(seed, 'checkout', '-q', '-b', 'hb/task/DH-2', 'main');
  write('t.txt', 'task\n');
  commit('DH-2 work');
  gitIn(seed, 'checkout', '-q', 'main');
  write(first, 'a.txt main\na.txt two\n');
  write('b.txt', 'b.txt main\nb.txt two\n');
  write('c.txt', 'c.txt main\nc.txt two\n');
  write('.hornbook/ledger.json', ledgerText('rel-B'));
  commit('main work');
  const origin = path.join(dir, 'origin.git');
  gitIn(dir, 'clone', '-q', '--bare', seed, origin);
  return { origin };
}

const template = build();

// DH-1494 (issue #120): origin where main moves most of a block of a.txt into new moved.txt while hb/task/DH-3 fixes
// the block's BROKEN line in a.txt. git reports only a.txt as conflicted; moved.txt merges cleanly with the old line.
function buildMoved(indent) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-conflict-moved-'));
  const seed = path.join(dir, 'seed');
  fs.mkdirSync(seed);
  const write = (f, t) => fs.writeFileSync(path.join(seed, f), t);
  const commit = (m) => { gitIn(seed, 'add', '-A'); gitIn(seed, 'commit', '-qm', m); };
  const braces = indent ? ' {\n\n}\n];\n'.repeat(2) : '';
  const block = (fourth) => braces + [1, 2, 3, 4, 5, 6, 7, 8].map((i) => `block line ${i}${i === 4 ? ` ${fourth}` : ''}\n`).join('');
  gitIn(seed, 'init', '-q', '-b', 'main');
  write('a.txt', `head one\nhead two\n${block('BROKEN')}tail one\n`);
  fs.mkdirSync(path.join(seed, '.hornbook'));
  write('.hornbook/ledger.json', ledgerText('rel-B'));
  commit('base');
  gitIn(seed, 'checkout', '-q', '-b', 'hb/task/DH-3');
  write('a.txt', `head one\nhead two\n${block('fixed')}tail one\n`);
  commit('DH-3 work');
  gitIn(seed, 'checkout', '-q', 'main');
  write('a.txt', 'head one\nhead two\nsee moved.txt\ntail one\n');
  write('moved.txt', `moved header\n${block('BROKEN').replace(/^./gm, indent + '$&')}`);
  if (indent) write('other.txt', `unrelated text\n${braces}`);
  commit('main moves the block');
  const origin = path.join(dir, 'origin.git');
  gitIn(dir, 'clone', '-q', '--bare', seed, origin);
  return { origin };
}

// DH-1508 (DH-1488 causes B and C): origin where main fixes block line 4 of a.txt in place and changes out.txt, while
// hb/task/DH-4 moves the block into its new moved.txt and hb/task/DH-5 rewrites line 4 and adds out.test.txt pinning the
// old out.txt. Either way git reports only a.txt as conflicted; moved.txt and out.test.txt merge cleanly, stale.
function buildTaskSide() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-conflict-task-side-'));
  const seed = path.join(dir, 'seed');
  fs.mkdirSync(seed);
  const write = (f, t) => fs.writeFileSync(path.join(seed, f), t);
  const commit = (m) => { gitIn(seed, 'add', '-A'); gitIn(seed, 'commit', '-qm', m); };
  const block = (fourth) => [1, 2, 3, 4, 5, 6, 7, 8].map((i) => `block line ${i}${i === 4 ? ` ${fourth}` : ''}\n`).join('');
  gitIn(seed, 'init', '-q', '-b', 'main');
  write('a.txt', `head one\nhead two\n${block('BROKEN')}tail one\n`);
  write('out.txt', 'old output\n');
  fs.mkdirSync(path.join(seed, '.hornbook'));
  write('.hornbook/ledger.json', ledgerText('rel-B'));
  commit('base');
  gitIn(seed, 'checkout', '-q', '-b', 'hb/task/DH-4');
  write('a.txt', 'head one\nhead two\nsee moved.txt\ntail one\n');
  write('moved.txt', `moved header\n${block('BROKEN')}`);
  commit('DH-4 moves the block');
  gitIn(seed, 'checkout', '-q', '-b', 'hb/task/DH-5', 'main');
  write('a.txt', `head one\nhead two\n${block('BROKEN task')}tail one\n`);
  write('out.test.txt', 'old output\n');
  commit('DH-5 work and its test');
  gitIn(seed, 'checkout', '-q', 'main');
  write('a.txt', `head one\nhead two\n${block('fixed')}tail one\n`);
  write('out.txt', 'new output\n');
  commit('main fixes the block and changes the output');
  const origin = path.join(dir, 'origin.git');
  gitIn(dir, 'clone', '-q', '--bare', seed, origin);
  return { origin };
}

const taskSideTemplate = buildTaskSide();

// The run's worktree: a clone of origin on the task branch, with the gate's shared files and the state folder's
// ref-lock helper excluded from git, as a run's generated folders are.
function run(task, origin = template.origin) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-conflict-run-'));
  const repo = path.join(dir, 'repo');
  gitIn(dir, 'clone', '-q', origin, repo);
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
  return { repo, out, head, main, env, gate, git, write, handoff, prepare: () => gate('conflict-prepare', out, task), first: () => gate('conflict-finish', out, '--first'), finish: () => gate('conflict-finish', out) };
}

const parents = (r) => r.git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1);
const MARKER = /^(<{7}|={7}|>{7})( |$)/m;
// One node of the shipped workflow, from its `- id:` line to the next node's.
const nodeOf = (yaml, id) => yaml.slice(yaml.indexOf(`- id: ${id}`)).split(/\n  - id: /)[0];

test('the workflow runs the resolve step only when prepare reports a conflict', () => {
  const yaml = fs.readFileSync(YAML, 'utf8');
  const resolve = nodeOf(yaml, 'resolve');
  assert.match(resolve, /when: "\$prepare\.output == 'conflict'"/);
  assert.match(yaml, /node "\$gate" conflict-prepare "\$ARTIFACTS_DIR" "\$ARGUMENTS"/);
  assert.match(yaml.slice(yaml.indexOf('- id: final-gate')), /trigger_rule: all_done[\s\S]*gate\.mjs conflict-finish "\$ARTIFACTS_DIR"[\s\S]*gate\.mjs commits "\$ARTIFACTS_DIR"/);
  assert.match(resolve, /carried/, 'the resolve prompt names the carried files (DH-1494)');
  assert.match(resolve, /taskChanged/, 'the resolve prompt names the files the task changed (DH-1508)');
});

// DH-1509 found that a resolver that never ran the tests reading a merged doc broke one; DH-1514 bounds that check:
// the resolver runs only the covering test files, one at a time, never a suite-sized tier (the finish gate runs those
// under the heavy-check slot), and repairs a failure at most 3 rounds before it hands off.
test('the resolve prompt runs the covering test files one at a time, never a tier, and repairs at most 3 rounds', () => {
  const yaml = fs.readFileSync(YAML, 'utf8');
  const resolve = nodeOf(yaml, 'resolve');
  assert.match(resolve, /run, one file at a time, the test files that cover each file you changed, including the tests that read their text/);
  assert.match(resolve, /Never run a whole check tier, a configured check command, `npm test` or `node --test` without a file/);
  assert.doesNotMatch(resolve, /check-tiers\.json|checks\.json|"afterFix"|"quick"|HB_CHANGED_BASE/);
  assert.doesNotMatch(resolve, /until it passes|run the checks the finish gate runs/);
  assert.match(resolve, /at most 3 repair rounds/);
  assert.match(resolve, /after 3 rounds[^\n]*name the check and the file in your answer/);
});

// DH-1364: the release check moves from the final gate's `verify` (which names the run's release, the stale branch's) to
// conflict-finish, which checks the merged tree against the release origin/<integration> holds. The marker line tells
// hb run's preflight that a behind branch's own workflow carries that check.
test('the final gate checks the release only through conflict-finish; provenance still verifies the run release', () => {
  const yaml = fs.readFileSync(YAML, 'utf8');
  assert.match(yaml, /^\s*# hb:conflict-merged-release-check$/m);
  const provenance = yaml.slice(yaml.indexOf('- id: provenance'), yaml.indexOf('- id: prepare'));
  // DH-1701: a worktree on the run release verifies it there; one behind verifies it at the integration head, with that head's scripts.
  assert.match(provenance, /if \[ "\$held" = "\{\{releaseId\}\}" \]; then\n\s*node \.archon\/workflows\/hornbook\/\.shared\/gate\.mjs verify \{\{releaseId\}\} \{\{coreDigest\}\}\n/);
  assert.match(provenance, /node "\$ARTIFACTS_DIR\/release-gate\/\.archon\/workflows\/hornbook\/\.shared\/gate\.mjs" verify \{\{releaseId\}\} \{\{coreDigest\}\} "\$head"/);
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

test('a repair leaving conflict markers in żółw.txt is refused by name', () => {
  const r = run('DH-1', build('żółw.txt').origin);
  r.git('config', 'core.quotePath', 'true');
  assert.equal(r.prepare().stdout.trim(), 'conflict');
  r.write('b.txt', 'b.txt main\nb.txt two\n');
  const fin = r.finish();
  assert.equal(fin.status, 1, fin.stdout);
  assert.match(fin.stderr, /conflict markers remain in żółw\.txt/);
  assert.equal(r.git('rev-parse', 'HEAD'), r.head);
});

for (const [name, act, reason, more] of [
  ['leaves conflict markers', (r) => r.write('b.txt', 'b.txt main\nb.txt two\n'), /conflict markers.*a\.txt/],
  ['edits a file git did not report as conflicted', (r) => {
    r.write('a.txt', 'a.txt task\na.txt main\na.txt two\n');
    r.write('b.txt', 'b.txt main\nb.txt two\n');
    r.write('c.txt', 'c.txt changed by the agent\n');
  }, /not conflicted, carried nor changed by the task: c\.txt/, (handoff) => assert.deepEqual(handoff.taskChanged, ['a.txt', 'b.txt'])],
  ['fails the check command', (r) => {
    r.write('a.txt', 'a.txt BROKEN\na.txt two\n');
    r.write('b.txt', 'b.txt main\nb.txt two\n');
  }, /check changed failed/, (handoff) => {
    // DH-1494: the hand-off names the failed check and carries the end of its output.
    assert.deepEqual(handoff.carried, []);
    assert.equal(handoff.check.name, 'changed');
    assert.match(handoff.check.command, /BROKEN/);
    assert.match(handoff.check.log, /conflict-check-changed\.log$/);
    assert.match(handoff.output, /BROKEN in a\.txt/);
    assert.ok(handoff.output.trimEnd().split('\n').length <= 40);
  }],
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
    more?.(handoff);
  });
}

// DH-1510: a check that fails in the suite reruns each failing test file alone through singleTest; it counts as passed
// only when every one passes alone. The fixture file, under the excluded .hornbook/, writes its own result.
const ALONE = '.hornbook/alone.test.cjs';
function failInSuite(r, passesAlone) {
  r.write('.hornbook/suite-fails', ALONE);
  r.write(ALONE, `const ok=${passesAlone};require('fs').writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id:${JSON.stringify(ALONE)},status:ok?'passed':'failed'}]));process.exit(ok?0:1);\n`);
}
const checksOf = (r) => JSON.parse(fs.readFileSync(path.join(r.out, 'conflict-checks.json'), 'utf8'));

test('a check that fails on one file and passes when that file runs alone', () => {
  const r = run('DH-2');
  assert.equal(r.prepare().stdout.trim(), 'clean');
  failInSuite(r, true);
  const fin = r.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.match(fin.stdout, /recovered changed: .*alone\.test\.cjs/);
  assert.deepEqual(parents(r), [r.head, r.main]);
  const [check] = checksOf(r);
  assert.equal(check.exitCode, 0);
  assert.equal(check.suiteExitCode, 1);
  assert.deepEqual(check.loadSensitive.map((x) => x.id), [ALONE]);
  assert.ok(fs.existsSync(check.loadSensitive[0].log));
  assert.equal(typeof check.loadSensitive[0].durationMs, 'number');
});

test('a planned test without a result keeps the check failed and is named; a plan an earlier round left does not count (DH-2676)', () => {
  const r = run('DH-2');
  assert.equal(r.prepare().stdout.trim(), 'clean');
  failInSuite(r, true);
  r.write('.hornbook/suite-plan', JSON.stringify([ALONE, 'lost.test.cjs']));
  const check = r.first();
  assert.equal(check.status, 0, check.stderr);
  assert.ok(fs.existsSync(path.join(r.out, 'conflict-build.json')), check.stdout);
  assert.match(buildOf(r).reason, /check changed failed .*1 planned test has no result: lost\.test\.cjs/);
  assert.equal(checksOf(r)[0].exitCode, 1);
  const [plan] = fs.readdirSync(r.out).filter((f) => f.endsWith('.expected'));
  const later = run('DH-2');
  assert.equal(later.prepare().stdout.trim(), 'clean');
  failInSuite(later, true);
  fs.copyFileSync(path.join(r.out, plan), path.join(later.out, plan));
  const fin = later.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.match(fin.stdout, /recovered changed: /);
});

test('a file that fails again alone refuses the check, commits nothing and hands off', () => {
  const r = run('DH-2');
  assert.equal(r.prepare().stdout.trim(), 'clean');
  failInSuite(r, false);
  const fin = r.finish();
  assert.equal(fin.status, 1, fin.stdout);
  assert.match(fin.stderr, /check changed failed/);
  assert.equal(r.git('rev-parse', 'HEAD'), r.head, 'nothing was committed');
  assert.equal(r.handoff().check.name, 'changed');
  const [check] = checksOf(r);
  assert.equal(check.exitCode, 1);
  assert.equal(check.loadSensitive, undefined);
});

// DH-1776: the check step runs `conflict-finish --first`; a resolver's merge that fails only a check stays in progress for
// one repair step, and the final gate's plain `conflict-finish` judges what the repair left.
const repairOf = (r) => JSON.parse(fs.readFileSync(path.join(r.out, 'conflict-check-repair.json'), 'utf8'));
const resolveBoth = (r, a = 'a.txt task\na.txt main\na.txt two\n') => { r.write('a.txt', a); r.write('b.txt', 'b.txt main\nb.txt task\nb.txt two\n'); };

test('the workflow checks the merge in a check gate, repairs a failed check once in a fresh step, and the final gate judges it', () => {
  const yaml = fs.readFileSync(YAML, 'utf8');
  const check = nodeOf(yaml, 'check');
  assert.match(check, /^- id: check # hb:gate$/m);
  assert.match(check, /depends_on: \[prepare, resolve\]\n\s*trigger_rule: all_done/);
  assert.match(check, /gate\.mjs conflict-finish "\$ARTIFACTS_DIR" --first/);
  const repair = nodeOf(yaml, 'repair');
  assert.match(repair, /depends_on: \[check\]\n\s*when: "\$check\.output == 'repair'"\n\s*context: fresh/);
  assert.match(repair, /conflict\.json/);
  assert.match(repair, /conflict-check-repair\.json/);
  assert.match(repair, /one file at a time/);
  assert.match(repair, /Never run a whole check tier/);
  assert.match(repair, /at most 3 repair rounds/);
  assert.match(nodeOf(yaml, 'final-gate'), /depends_on: \[check, repair\]\n\s*trigger_rule: all_done/);
});

test('repair: a resolution that fails a check stays in progress, and the repaired merge is committed', () => {
  const r = run('DH-1');
  assert.equal(r.prepare().stdout.trim(), 'conflict');
  resolveBoth(r, 'a.txt BROKEN\na.txt two\n');
  const check = r.first();
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.stdout, 'repair\n');
  assert.equal(r.git('rev-parse', 'HEAD'), r.head, 'nothing was committed');
  assert.equal(r.git('rev-parse', 'MERGE_HEAD'), r.main, 'the merge is still in progress');
  assert.equal(fs.existsSync(path.join(r.out, 'conflict-handoff.json')), false);
  const repair = repairOf(r);
  assert.equal(repair.check.name, 'changed');
  assert.match(repair.output, /BROKEN in a\.txt/);
  assert.match(fs.readFileSync(path.join(r.out, repair.check.log), 'utf8'), /BROKEN in a\.txt/, 'the first check log keeps its own name');
  assert.match(repair.reason, new RegExp(`check changed failed.*${repair.check.log}`));
  resolveBoth(r);
  const fin = r.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.deepEqual(parents(r), [r.head, r.main]);
  assert.equal(r.git('show', 'HEAD:a.txt'), 'a.txt task\na.txt main\na.txt two');
  assert.equal(r.git('status', '--porcelain'), '');
  assert.equal(r.gate('commits', r.out).status, 0);
});

// DH-1789: a repaired merge that still fails a check (an exit code in time) is committed for a build, not handed off.
const buildOf = (r) => JSON.parse(fs.readFileSync(path.join(r.out, 'conflict-build.json'), 'utf8'));

test('repair: a failure the repair leaves is committed for a build naming both failures, the first as earlier', () => {
  const r = run('DH-1');
  assert.equal(r.prepare().stdout.trim(), 'conflict');
  resolveBoth(r);
  failInSuite(r, false);
  const check = r.first();
  assert.equal(check.stdout, 'repair\n', check.stderr);
  assert.deepEqual(repairOf(r).tests, [ALONE], 'the failing test files the check results name');
  const fin = r.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.deepEqual(parents(r), [r.head, r.main], 'the repaired merge is committed');
  assert.equal(fs.existsSync(path.join(r.out, 'conflict-handoff.json')), false);
  const build = buildOf(r);
  assert.equal(build.check.name, 'changed');
  assert.match(build.reason, /check changed failed/);
  assert.match(build.output, /suite fails/);
  assert.deepEqual(build.tests, [ALONE]);
  assert.equal(build.earlier.check.name, 'changed');
  assert.match(build.earlier.reason, /check changed failed/);
  assert.match(build.earlier.output, /suite fails/);
  assert.deepEqual(build.earlier.tests, [ALONE]);
  assert.match(build.next, /hb run hornbook-task --task DH-1/);
  assert.equal(r.git('status', '--porcelain'), '');
  assert.equal(r.gate('commits', r.out).status, 0);
});

test('a resolution that passes at once is committed by the check step, with the check run once', () => {
  const r = run('DH-1');
  assert.equal(r.prepare().stdout.trim(), 'conflict');
  resolveBoth(r);
  r.write('.hornbook/count', '');
  const check = r.first();
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.stdout, 'merged\n');
  assert.deepEqual(parents(r), [r.head, r.main]);
  const fin = r.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.deepEqual(parents(r), [r.head, r.main]);
  assert.equal(fs.readFileSync(path.join(r.repo, '.hornbook/count'), 'utf8'), 'run\n');
  assert.equal(fs.existsSync(path.join(r.out, 'conflict-check-repair.json')), false);
});

// DH-1853: a clean merge has no repair step; its failed check (an exit code in time) is kept for a build at the check step.
test('a clean merge whose check fails is committed for a build by the check step, and the final gate accepts it', () => {
  const r = run('DH-2');
  assert.equal(r.prepare().stdout.trim(), 'clean');
  failInSuite(r, false);
  const check = r.first();
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.stdout, 'merged\n');
  assert.equal(fs.existsSync(path.join(r.out, 'conflict-check-repair.json')), false);
  assert.equal(fs.existsSync(path.join(r.out, 'conflict-handoff.json')), false);
  assert.deepEqual(parents(r), [r.head, r.main]);
  const build = buildOf(r);
  assert.match(build.reason, /check changed failed/);
  assert.deepEqual(build.tests, [ALONE]);
  assert.equal(build.earlier, undefined);
  const fin = r.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.deepEqual(parents(r), [r.head, r.main]);
});

// DH-1494 (issue #120): the integration side moved the conflicted block into moved.txt; the resolver carries the task's
// fix into it, and the finish gate accepts the carried file while the check sees no old text.
for (const indent of ['', '  ']) {
  const movedTemplate = buildMoved(indent);
  test(`carried: a block moved${indent ? ' with new indentation' : ''} is listed and its repair committed`, () => {
    const r = run('DH-3', movedTemplate.origin);
    assert.equal(r.prepare().stdout.trim(), 'conflict');
    const c = JSON.parse(fs.readFileSync(path.join(r.out, 'conflict.json'), 'utf8'));
    assert.deepEqual(c.conflicted, ['a.txt']);
    assert.ok(!c.carried.includes('other.txt'));
    assert.deepEqual(c.carried, ['moved.txt']);
    assert.match(r.git('show', 'HEAD:a.txt'), /line 4 fixed/);
    r.write('a.txt', 'head one\nhead two\nsee moved.txt\ntail one\n');
    r.write('moved.txt', fs.readFileSync(path.join(r.repo, 'moved.txt'), 'utf8').replace('line 4 BROKEN', 'line 4 fixed'));
    const fin = r.finish();
    assert.equal(fin.status, 0, fin.stderr + fin.stdout);
    assert.match(fin.stdout, /pass changed/);
    assert.deepEqual(parents(r), [r.head, r.main]);
    assert.match(r.git('show', 'HEAD:moved.txt'), /block line 4 fixed/);
    assert.doesNotMatch(r.git('show', 'HEAD:moved.txt'), /BROKEN/);
    assert.equal(r.git('status', '--porcelain'), '');
  });
}

// DH-1508 cause B: the task moved the block into moved.txt and main fixed it in place; the resolver carries main's fix
// into the task's moved text, and the finish gate accepts the file the task changed.
test('task moved the block: the task\'s new file is listed in taskChanged, and a resolution editing it is committed', () => {
  const r = run('DH-4', taskSideTemplate.origin);
  assert.equal(r.prepare().stdout.trim(), 'conflict');
  r.write('a.txt', 'head one\nhead two\nsee moved.txt\ntail one\n');
  r.write('moved.txt', fs.readFileSync(path.join(r.repo, 'moved.txt'), 'utf8').replace('line 4 BROKEN', 'line 4 fixed'));
  const fin = r.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.deepEqual(parents(r), [r.head, r.main]);
  assert.match(r.git('show', 'HEAD:moved.txt'), /block line 4 fixed/);
  assert.equal(r.git('status', '--porcelain'), '');
  const c = JSON.parse(fs.readFileSync(path.join(r.out, 'conflict.json'), 'utf8'));
  assert.deepEqual(c.conflicted, ['a.txt']);
  assert.deepEqual(c.carried, []);
  assert.deepEqual(c.taskChanged, ['a.txt', 'moved.txt']);
});

// DH-1508 cause C: main changed out.txt, which the task's cleanly merged out.test.txt pins; the resolver updates the pin.
test('task test pins changed output: the resolver\'s edit to the task\'s clean-merged test is committed', () => {
  const r = run('DH-5', taskSideTemplate.origin);
  assert.equal(r.prepare().stdout.trim(), 'conflict');
  assert.equal(fs.readFileSync(path.join(r.repo, 'out.test.txt'), 'utf8'), 'old output\n', 'git merged the stale pin cleanly');
  r.write('a.txt', fs.readFileSync(path.join(r.repo, 'a.txt'), 'utf8').replace(/<{7}[^]*>{7}[^\n]*\n/, 'block line 4 fixed task\n'));
  r.write('out.test.txt', 'new output\n');
  const fin = r.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.deepEqual(parents(r), [r.head, r.main]);
  assert.equal(r.git('show', 'HEAD:out.test.txt'), 'new output');
  assert.equal(r.git('status', '--porcelain'), '');
  const c = JSON.parse(fs.readFileSync(path.join(r.out, 'conflict.json'), 'utf8'));
  assert.deepEqual(c.conflicted, ['a.txt']);
  assert.deepEqual(c.taskChanged, ['a.txt', 'out.test.txt']);
});

// DH-1508: out.txt only main changed, so it is neither conflicted, carried nor changed by the task.
test('other file: an edit to a file outside conflicted, carried and taskChanged is refused with a hand-off', () => {
  const r = run('DH-4', taskSideTemplate.origin);
  assert.equal(r.prepare().stdout.trim(), 'conflict');
  r.write('a.txt', 'head one\nhead two\nsee moved.txt\ntail one\n');
  r.write('moved.txt', fs.readFileSync(path.join(r.repo, 'moved.txt'), 'utf8').replace('line 4 BROKEN', 'line 4 fixed'));
  r.write('out.txt', 'output changed by the agent\n');
  const fin = r.finish();
  assert.equal(fin.status, 1, fin.stdout);
  assert.match(fin.stderr, /not conflicted, carried nor changed by the task: out\.txt$/m);
  assert.equal(r.git('rev-parse', 'HEAD'), r.head, 'nothing was committed');
  const handoff = r.handoff();
  assert.match(handoff.reason, /out\.txt$/);
  assert.deepEqual(handoff.taskChanged, ['a.txt', 'moved.txt']);
  assert.match(handoff.next, /coordinator/);
});

test('prepare refuses a task branch that already holds origin/main', () => {
  const r = run('DH-2');
  r.git('merge', '-q', '--no-edit', 'origin/main');
  fs.writeFileSync(path.join(r.out, 'provenance.json'), JSON.stringify({ baseline: r.git('rev-parse', 'HEAD'), workflow: 'hornbook-conflict' }));
  const prep = r.prepare();
  assert.equal(prep.status, 1);
  assert.match(prep.stderr, /already holds origin\/main; nothing to merge/);
});

// DH-1785: origin where main changes two words of doc.md's one-line paragraph and a.txt, while hb/task/DH-6 changes
// another word of it, hb/task/DH-7 does that and changes a.txt too, and hb/task/DH-8 changes the word main changed.
function buildDocs() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-conflict-docs-'));
  const seed = path.join(dir, 'seed');
  fs.mkdirSync(seed);
  const write = (f, t) => fs.writeFileSync(path.join(seed, f), t);
  const commit = (m) => { gitIn(seed, 'add', '-A'); gitIn(seed, 'commit', '-qm', m); };
  const doc = (first, middle, last) => `# Doc\n\nThe ${first} word and the ${middle} word and the ${last} word of one paragraph.\n`;
  gitIn(seed, 'init', '-q', '-b', 'main');
  write('doc.md', doc('first', 'middle', 'last'));
  write('a.txt', 'a one\n');
  fs.mkdirSync(path.join(seed, '.hornbook'));
  write('.hornbook/ledger.json', ledgerText('rel-B'));
  commit('base');
  for (const [task, d, a] of [['DH-6', doc('FIRST', 'middle', 'last')], ['DH-7', doc('FIRST', 'middle', 'last'), 'a task\n'], ['DH-8', doc('first', 'TASK', 'last')]]) {
    gitIn(seed, 'checkout', '-q', '-b', `hb/task/${task}`, 'main');
    write('doc.md', d);
    if (a) write('a.txt', a);
    commit(`${task} work`);
  }
  gitIn(seed, 'checkout', '-q', 'main');
  write('doc.md', doc('first', 'MAIN', 'LAST'));
  write('a.txt', 'a main\n');
  commit('main work');
  const origin = path.join(dir, 'origin.git');
  gitIn(dir, 'clone', '-q', '--bare', seed, origin);
  return { origin, merged: doc('FIRST', 'MAIN', 'LAST') };
}

const docsTemplate = buildDocs();
const conflictOf = (r) => JSON.parse(fs.readFileSync(path.join(r.out, 'conflict.json'), 'utf8'));
const docText = (r) => fs.readFileSync(path.join(r.repo, 'doc.md'), 'utf8');

test('docs only: a documentation conflict of different words is merged word by word and committed with no agent', () => {
  const r = run('DH-6', docsTemplate.origin);
  const prep = r.prepare();
  assert.equal(prep.status, 0, prep.stderr);
  assert.equal(prep.stdout.trim(), 'clean', 'nothing is left for the resolve step');
  assert.match(prep.stderr, /merged word by word: doc\.md/);
  const c = conflictOf(r);
  assert.deepEqual(c.wordMerged, ['doc.md']);
  assert.deepEqual(c.conflicted, ['doc.md'], 'the finish gate still allows the file git left conflicted');
  const fin = r.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.deepEqual(parents(r), [r.head, r.main]);
  const merged = r.git('show', 'HEAD:doc.md');
  assert.equal(`${merged}\n`, docsTemplate.merged, 'both sides\' words are kept');
  assert.doesNotMatch(merged, MARKER);
  assert.equal(r.git('status', '--porcelain'), '');
});

test('docs and code: the documentation conflict is word-merged and only the code file is left for the agent', () => {
  const r = run('DH-7', docsTemplate.origin);
  const prep = r.prepare();
  assert.equal(prep.status, 0, prep.stderr);
  assert.equal(prep.stdout.trim(), 'conflict');
  assert.doesNotMatch(docText(r), MARKER);
  const c = conflictOf(r);
  assert.deepEqual(c.wordMerged, ['doc.md']);
  assert.deepEqual(c.conflicted, ['a.txt', 'doc.md']);
  assert.match(fs.readFileSync(path.join(r.repo, 'a.txt'), 'utf8'), MARKER, 'a.txt is left for the agent');
  // The fake agent resolves a.txt only.
  r.write('a.txt', 'a task\na main\n');
  const fin = r.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.deepEqual(parents(r), [r.head, r.main]);
  assert.equal(`${r.git('show', 'HEAD:doc.md')}\n`, docsTemplate.merged);
  assert.equal(r.git('show', 'HEAD:a.txt'), 'a task\na main');
});

test('docs, same words: a documentation block both sides changed in the same words is left to the agent', () => {
  const r = run('DH-8', docsTemplate.origin);
  const prep = r.prepare();
  assert.equal(prep.status, 0, prep.stderr);
  assert.equal(prep.stdout.trim(), 'conflict');
  assert.match(docText(r), MARKER);
  const c = conflictOf(r);
  assert.deepEqual(c.conflicted, ['doc.md']);
  assert.ok(!(c.wordMerged ?? []).includes('doc.md'));
});

test('docs, git breaks off: a documentation conflict git cannot show is left to the agent, not committed empty', { skip: process.platform === 'win32' }, () => {
  const r = run('DH-6', docsTemplate.origin);
  r.env.PATH = gitStandIn('case " $* " in *" merge-file --object-id "*) kill -KILL $$ ;; esac');
  const prep = r.prepare();
  assert.equal(prep.status, 0, prep.stderr);
  assert.equal(prep.stdout.trim(), 'conflict');
  assert.deepEqual(conflictOf(r).wordMerged, []);
  assert.match(docText(r), MARKER);
});

// DH-2839: origin where main and hb/task/DH-9 each add an import at one place of lib.mjs, and where main and
// hb/task/DH-10 change different words of one line of hb's lock file.
function buildCode() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-conflict-code-'));
  const seed = path.join(dir, 'seed');
  fs.mkdirSync(path.join(seed, '.hornbook'), { recursive: true });
  const write = (f, t) => fs.writeFileSync(path.join(seed, f), t);
  const commit = (m) => { gitIn(seed, 'add', '-A'); gitIn(seed, 'commit', '-qm', m); };
  const code = (imports) => `import fs from 'node:fs';\n${imports}\nexport const read = fs.readFileSync;\n`;
  const lock = (a, b) => `{ "one": "${a}", "two": "${b}" }\n`;
  const [ours, theirs] = ["import os from 'node:os';\n", "import path from 'node:path';\n"];
  gitIn(seed, 'init', '-q', '-b', 'main');
  write('lib.mjs', code(''));
  write('hornbook.lock.json', lock('1', '1'));
  write('.hornbook/ledger.json', ledgerText('rel-B'));
  commit('base');
  gitIn(seed, 'checkout', '-q', '-b', 'hb/task/DH-9');
  write('lib.mjs', code(ours));
  commit('DH-9 work');
  gitIn(seed, 'checkout', '-q', '-b', 'hb/task/DH-10', 'main');
  write('hornbook.lock.json', lock('2', '1'));
  commit('DH-10 work');
  gitIn(seed, 'checkout', '-q', 'main');
  write('lib.mjs', code(theirs));
  write('hornbook.lock.json', lock('1', '2'));
  commit('main work');
  const origin = path.join(dir, 'origin.git');
  gitIn(dir, 'clone', '-q', '--bare', seed, origin);
  return { origin, merged: code(ours + theirs) };
}

test('code: imports both sides added are merged and committed with no agent; hb\'s own lock file is left to the agent', () => {
  const code = buildCode();
  const r = run('DH-9', code.origin);
  const prep = r.prepare();
  assert.equal(prep.status, 0, prep.stderr);
  assert.equal(prep.stdout.trim(), 'clean', 'nothing is left for the resolve step');
  assert.deepEqual(conflictOf(r).wordMerged, ['lib.mjs']);
  const fin = r.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.deepEqual(parents(r), [r.head, r.main]);
  assert.equal(`${r.git('show', 'HEAD:lib.mjs')}\n`, code.merged);
  const l = run('DH-10', code.origin);
  assert.equal(l.prepare().stdout.trim(), 'conflict');
  assert.deepEqual([conflictOf(l).conflicted, conflictOf(l).wordMerged], [['hornbook.lock.json'], []]);
  assert.match(fs.readFileSync(path.join(l.repo, 'hornbook.lock.json'), 'utf8'), MARKER);
});

// DH-2771: git refuses with one line of more than 5,000 characters that ends in its reason.
test('a merge or commit git refuses with a very long line is explained in a short one', { skip: process.platform === 'win32' }, () => {
  const r = run('DH-2');
  const refusing = (command) => gitStandIn(`case " $* " in *" --abort "*) ;; *" ${command} "*) printf '%05000d stub: ${command} refused for the test\\n' 0 >&2; exit 1 ;; esac`);
  const { PATH } = r.env;
  r.env.PATH = refusing('merge');
  const merge = r.prepare();
  assert.ok(merge.stderr.length < 2000, `the message of the merge has ${merge.stderr.length} characters`);
  assert.equal(merge.status, 1);
  assert.match(merge.stderr, /GATE FAILED: merging origin\/main failed with no conflicted file: .*stub: merge refused for the test\n$/);
  r.env.PATH = PATH;
  assert.equal(r.prepare().stdout.trim(), 'clean');
  r.env.PATH = refusing('commit');
  const commit = r.finish();
  assert.ok(commit.stderr.length < 2000, `the message of the commit has ${commit.stderr.length} characters`);
  assert.equal(commit.status, 1);
  assert.match(commit.stderr, /GATE FAILED: coordinator: cannot commit the merge: .*stub: commit refused for the test\n$/);
  const { reason } = r.handoff();
  assert.ok(reason.length < 2000, `the reason in the hand-off has ${reason.length} characters`);
  assert.match(reason, /stub: commit refused for the test$/);
});

// A passed run reaches hb/task/<id> only with the host launch proof `hb run` recorded for this task, run branch and route,
// as a build's delivery does; a run started outside hb run has none, so nothing is pushed (DH-1360 review B1).
test('delivery of a passed run refuses a missing, mismatched or rerouted host launch proof', async () => {
  const { conflictDelivery } = await import('../src/verdict-recording.mjs');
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

// DH-1789: a passed run that committed a repaired merge still failing a check is delivered as any passed run, and its
// recorded result names the build that comes next; DH-3149: it is handed to the ledger as one record. The task script is a
// fake answering the claim of hb/task/DH-1, which keeps what record-batch gets and refuses it while refuse.txt is there;
// what the real ledger does with it is in test/next-step.test.mjs.
test('delivery of a passed run that left conflict-build.json pushes the merge, records the failed check and names the build that comes next', async () => {
  const { conflictDelivery } = await import('../src/verdict-recording.mjs');
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-conflict-build-'));
  const origin = path.join(dir, 'origin.git');
  const project = path.join(dir, 'project');
  gitIn(dir, 'init', '-q', '--bare', origin);
  gitIn(dir, 'clone', '-q', origin, project);
  fs.writeFileSync(path.join(project, 'a.txt'), 'task\n');
  gitIn(project, 'add', '-A');
  gitIn(project, 'commit', '-qm', 'task');
  gitIn(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  const branch = 'hb/hornbook-conflict-1';
  gitIn(project, 'checkout', '-q', '-b', branch);
  fs.writeFileSync(path.join(project, 'a.txt'), 'merged\n');
  gitIn(project, 'commit', '-qam', 'merge');
  const head = gitIn(project, 'rev-parse', 'HEAD');
  const run = '00000000-0000-4000-8000-000000000002';
  fs.mkdirSync(path.join(project, '.hornbook/bin'), { recursive: true });
  fs.writeFileSync(path.join(project, '.hornbook/runs.jsonl'), `${JSON.stringify({ run, workflow: 'hornbook-conflict', deliveryLaunch: { task: 'DH-1', branch } })}\n`);
  fs.writeFileSync(path.join(project, '.hornbook/bin/task.mjs'), `import fs from 'node:fs';
const [cmd, , file, , as] = process.argv.slice(2);
if (cmd === 'record-batch' && fs.existsSync('refuse.txt')) { process.stderr.write('task: record-batch does not write repair-owed receipts\\n'); process.exit(1); }
if (cmd === 'record-batch') fs.appendFileSync('batches.jsonl', JSON.stringify({ as, ...JSON.parse(fs.readFileSync(file, 'utf8')) }) + '\\n');
process.stdout.write(JSON.stringify({ id: 'DH-1', stage: 'REVIEW', claim: { branch: 'hb/task/DH-1', actor: { id: 'claude:builder' } } }));\n`);
  const artifacts = path.join(dir, 'artifacts');
  fs.mkdirSync(artifacts);
  const record = { run, verdict: 'passed', artifacts, provenance: { task: 'DH-1', branch } };
  const batches = () => fs.existsSync(path.join(project, 'batches.jsonl')) ? fs.readFileSync(path.join(project, 'batches.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const plain = conflictDelivery(project, record, 'DH-1', 'claude:coord');
  assert.equal(plain.delivery.outcome, 'pushed', JSON.stringify(plain.delivery));
  assert.equal(plain.build, undefined, 'a run that left no conflict-build.json names no build');
  assert.deepEqual(batches(), [], 'and records nothing');
  fs.writeFileSync(path.join(artifacts, 'conflict-build.json'), JSON.stringify({ reason: 'check changed failed on the merged tree', check: { name: 'changed', command: 'x', log: 'conflict-check-changed.log' }, output: 'suite fails', tests: ['test/a.test.mjs', 'test/b.test.mjs'] }));
  gitIn(dir, '--git-dir', origin, 'update-ref', 'refs/heads/hb/task/DH-1', gitIn(project, 'rev-parse', 'HEAD^'));
  const out = conflictDelivery(project, record, 'DH-1', 'claude:coord');
  assert.equal(out.delivery.outcome, 'pushed', JSON.stringify(out.delivery));
  assert.equal(gitIn(dir, '--git-dir', origin, 'rev-parse', 'refs/heads/hb/task/DH-1'), head, 'hb/task/DH-1 holds the merge');
  assert.deepEqual(out.build, { check: 'changed', next: 'hb run hornbook-task --task DH-1 --as claude:builder' });
  // Recorded again by somebody else, the run hands over the same one record of the same merge.
  assert.equal(conflictDelivery(project, record, 'DH-1', 'human:pat').delivery.outcome, 'unchanged');
  assert.deepEqual(batches().map(({ as, receipts }) => [as, ...receipts.map(({ actor, ...r }) => [actor.id, r])]), ['claude:coord', 'human:pat'].map((as) => [as, [as,
    { task: 'DH-1', run, type: 'repair-owed', node: 'run', role: 'coordinator', head, check: 'changed', tests: ['test/a.test.mjs', 'test/b.test.mjs'] }]]));
  // A ledger that refuses the record is reported as for a build, with the build and the upgrade as the way on.
  fs.writeFileSync(path.join(project, 'refuse.txt'), '');
  const { refused, delivery, build } = conflictDelivery(project, record, 'DH-1', 'claude:coord');
  for (const part of ['record-batch does not write repair-owed receipts', 'the check changed', build.next, 'hb upgrade', `hb run --check ${run} --as claude:coord`]) assert.ok(refused.includes(part), `${part} missing: ${refused}`);
  assert.equal(delivery.outcome, 'unchanged');
});

// DH-1701: hb runs the active release's rendered hornbook-conflict on a task branch one release behind, so its provenance
// node cannot trust the worktree's older gate scripts. Each branch here tracks a whole release: the .shared folder (the
// real gate scripts), the conflict workflow, identity.json, active.json and a ledger naming every file. The task branch
// stays on rel-A and its own gate.mjs only exits 1; origin/main moves to `mainRelease`.
const SOURCE_SHARED = path.join(root, 'components/workflows/.shared');
const listFiles = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? listFiles(path.join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`]);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function buildReleases(mainRelease) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb rel-'));
  const seed = path.join(dir, 'seed');
  fs.mkdirSync(seed);
  const write = (f, t) => { fs.mkdirSync(path.dirname(path.join(seed, f)), { recursive: true }); fs.writeFileSync(path.join(seed, f), t); };
  const commit = (m) => { gitIn(seed, 'add', '-A'); gitIn(seed, 'commit', '-qm', m); return gitIn(seed, 'rev-parse', 'HEAD'); };
  // The release files of `release`, and the core digest its build would render into the workflow.
  const harness = (release) => {
    for (const f of listFiles(SOURCE_SHARED)) write(`${SHARED}/${f}`, fs.readFileSync(path.join(SOURCE_SHARED, f)));
    write(`${SHARED}/identity.json`, JSON.stringify({ release, lockFingerprint: `fp-${release}`, provider: 'codex', model: 'm', effort: 'medium' }));
    write('.archon/workflows/hornbook/hornbook-conflict/hornbook-conflict.yaml', fs.readFileSync(YAML));
    write('.hornbook/bin/lib/ref-lock.mjs', fs.readFileSync(REF_LOCK));
    write('.hornbook/active.json', JSON.stringify({ release, lockFingerprint: `fp-${release}`, builder: { version: release } }));
    const files = [...listFiles(path.join(seed, '.archon/workflows/hornbook')).map((f) => `.archon/workflows/hornbook/${f}`), ...listFiles(path.join(seed, '.hornbook/bin')).map((f) => `.hornbook/bin/${f}`)];
    write('.hornbook/ledger.json', `${JSON.stringify({ release, files: Object.fromEntries(files.map((f) => [f, hash(fs.readFileSync(path.join(seed, f)))])) })}\n`);
    const core = files.filter((f) => f.startsWith(`${SHARED}/`) ? f !== `${SHARED}/jev.json` : f.startsWith('.hornbook/')).map((f) => [f.replace(/^\.hornbook\//, '.harness/'), f]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    return sha256(core.map(([name, f]) => `${name}\0${hash(fs.readFileSync(path.join(seed, f)))}\n`).join(''));
  };
  gitIn(seed, 'init', '-q', '-b', 'main');
  write('a.txt', 'a one\n');
  harness('rel-A');
  commit('base on rel-A');
  gitIn(seed, 'checkout', '-q', '-b', 'hb/task/DH-6');
  write('t.txt', 'task\n');
  write(`${SHARED}/gate.mjs`, 'process.exit(1);\n');
  commit('DH-6 work; its own gate only fails');
  gitIn(seed, 'checkout', '-q', 'main');
  write('c.txt', 'main\n');
  const digest = harness(mainRelease);
  const main = commit(`main on ${mainRelease}`);
  const origin = path.join(dir, 'origin.git');
  gitIn(dir, 'clone', '-q', '--bare', seed, origin);
  return { dir, origin, digest, main };
}

// A node's bash block as the build renders it for release rel-B with `digest`, run in `repo` as Archon runs it.
function node(id, repo, out, digest, prelude = '') {
  const yaml = fs.readFileSync(YAML, 'utf8');
  const block = yaml.slice(yaml.indexOf(`- id: ${id}`)).split(/\n  - id: /)[0];
  const lines = block.slice(block.indexOf('bash: |\n') + 'bash: |\n'.length).split('\n');
  const script = lines.filter((l) => l.startsWith('      ') || !l.trim()).map((l) => l.slice(6)).join('\n')
    .replaceAll('{{releaseId}}', 'rel-B').replaceAll('{{coreDigest}}', digest);
  const env = { ...process.env, ARTIFACTS_DIR: out, WORKFLOW_ID: 'run', ARGUMENTS: 'DH-6', HB_INTEGRATION_BRANCH: 'main', HB_HEAVY_CHECKS: '0' };
  delete env.HB_WORKFLOW_REFS;
  return spawnSync('bash', ['-c', prelude + script], { cwd: repo, encoding: 'utf8', env, windowsHide: true });
}

function behindRun(mainRelease) {
  const fixture = buildReleases(mainRelease);
  const repo = path.join(fixture.dir, 'repo');
  gitIn(fixture.dir, 'clone', '-q', fixture.origin, repo);
  gitIn(repo, 'checkout', '-q', '-b', 'hb/hornbook-conflict-1', 'origin/hb/task/DH-6');
  const out = path.join(fixture.dir, 'artifacts');
  fs.mkdirSync(out);
  return { ...fixture, repo, out, head: gitIn(repo, 'rev-parse', 'HEAD'), run: (id, prelude) => node(id, repo, out, fixture.digest, prelude) };
}

test('provenance on a branch one release behind checks and records the release origin/main holds, not the worktree\'s', () => {
  const r = behindRun('rel-B');
  const status = () => gitIn(r.repo, 'status', '--porcelain');
  const before = status();
  const failed = r.run('provenance', 'tar() { return 42; }\n');
  assert.equal(failed.status, 42, failed.stderr);
  assert.equal(fs.existsSync(path.join(r.out, 'provenance.json')), false);
  assert.equal(gitIn(r.repo, 'rev-parse', 'HEAD'), r.head);
  assert.equal(status(), before);

  // Reproduce Git Bash tar rejecting a native destination on WSL. Native runs use real tar directly.
  const probe = /microsoft/i.test(os.release()) ? `
tar() {
  [[ $# == 1 && $1 == -x ]] || { echo "unexpected tar destination: $*" >&2; return 2; }
  [[ "$PWD" == "$ARTIFACTS_DIR/release-gate" ]] || { echo "wrong extraction directory" >&2; return 2; }
  command tar "$@"
}
` : '';
  const res = r.run('provenance', probe);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const record = JSON.parse(fs.readFileSync(path.join(r.out, 'provenance.json'), 'utf8'));
  assert.equal(record.release, 'rel-B');
  assert.equal(record.integrationHead, r.main);
  assert.equal(record.baseline, r.head);
  assert.equal(record.workflow, 'hornbook-conflict');
});

test('provenance on a branch one release behind refuses when origin/main holds another release, writing nothing', () => {
  const r = behindRun('rel-C');
  const res = r.run('provenance');
  assert.notEqual(res.status, 0, res.stdout);
  assert.match(res.stderr, /holds rel-C, workflow expects rel-B/);
  assert.equal(fs.existsSync(path.join(r.out, 'provenance.json')), false);
});

test('prepare merges the integration head provenance recorded, not a newer tip of origin/main', () => {
  const r = behindRun('rel-B');
  assert.equal(r.run('provenance').status, 0);
  const seed = path.join(r.dir, 'seed');
  fs.writeFileSync(path.join(seed, 'later.txt'), 'later\n');
  gitIn(seed, 'add', '-A');
  gitIn(seed, 'commit', '-qm', 'main moves on');
  gitIn(seed, 'push', '-q', r.origin, 'main');
  const prep = r.run('prepare');
  assert.equal(prep.status, 0, prep.stderr);
  assert.equal(prep.stdout.trim(), 'clean');
  const conflict = JSON.parse(fs.readFileSync(path.join(r.out, 'conflict.json'), 'utf8'));
  assert.equal(gitIn(r.repo, 'rev-parse', 'origin/main'), gitIn(seed, 'rev-parse', 'HEAD'), 'prepare fetched the newer tip');
  assert.equal(conflict.theirs, r.main);
});
