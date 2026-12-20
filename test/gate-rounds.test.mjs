// The round-aware gate commands, run for real in a temporary git repository, with stdout and stderr read apart.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { parseTask, proposalProblems, setField, taskVersion } from '../components/backlog/lib/format.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const GATE = path.join(repoRoot, 'components/workflows/.shared/gate.mjs');
const page = (n) => String(n).padStart(2, '0');
const tmp = (p) => fs.mkdtempSync(path.join(TEST_TMP, p));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();

// The checks node of a hornbook-task run has the caller variables set, so every case starts without them.
function gate(cwd, args, caller = {}, input = '') {
  const env = { ...process.env, HB_HEAVY_CHECKS: '0' };
  delete env.WORKFLOW_ID;
  delete env.ARCHON_NODE_EXECUTION;
  Object.assign(env, caller);
  return spawnSync(process.execPath, [GATE, ...args], { cwd, env, input, encoding: 'utf8', windowsHide: true });
}
const as = (node, run = 'run1') => ({ WORKFLOW_ID: run, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: run, path: node }) });
const ok = (res) => { assert.equal(res.status, 0, res.stderr); return res; };
const art = (cwd) => path.join(cwd, 'art');

// One repository with one commit is built once and copied, so each case gets cheap real commits of its own.
const TEMPLATE = (() => {
  const dir = tmp('hb-gr-template-');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 't');
  git(dir, 'config', 'user.email', 't@t');
  fs.appendFileSync(path.join(dir, '.git/info/exclude'), '\nart/\n.archon/\n');
  writeJson(path.join(dir, '.archon/workflows/hornbook/.shared/checks.json'), { test: 'node -e ""' });
  writeJson(path.join(dir, '.archon/workflows/hornbook/.shared/identity.json'), { release: 'r1' });
  fs.writeFileSync(path.join(dir, 'f'), '0\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'c0');
  return dir;
})();
const repo = () => {
  const dir = tmp('hb-gr-');
  fs.cpSync(TEMPLATE, dir, { recursive: true });
  return dir;
};

test('review and fix transitions reject a changed or missing pinned task context', () => {
  const cwd = repo();
  const context = JSON.stringify({ notes: 'Baseline measured.' });
  const digest = createHash('sha256').update(context).digest('hex');
  writeJson(path.join(art(cwd), 'provenance.json'), { task: `Backlog task DH-1\n\nTask context: source "/tmp/source.json" (SHA-256 ${digest}).` });
  const file = path.join(art(cwd), 'task-context.json');
  fs.writeFileSync(file, context);
  ok(gate(cwd, ['head', 'art', '1'], as('review-head-r1')));
  writeJson(path.join(art(cwd), 'reviews/01.json'), { verdict: 'changes' });
  assert.equal(ok(gate(cwd, ['fix-route', 'art', '1'])).stdout, 'fix\n');
  fs.writeFileSync(file, 'changed');
  assert.match(gate(cwd, ['head', 'art', '2'], as('review-head-r2')).stderr, /task context artifact: digest mismatch/);
  assert.match(gate(cwd, ['fix-route', 'art', '1']).stderr, /task context artifact: digest mismatch/);
  fs.unlinkSync(file);
  assert.match(gate(cwd, ['fix-route', 'art', '1']).stderr, /cannot check task context artifact/);
  writeJson(path.join(art(cwd), 'provenance.json'), { task: 'legacy task' });
  assert.equal(ok(gate(cwd, ['fix-route', 'art', '1'])).stdout, 'fix\n');
});

const commit = (cwd, msg) => {
  fs.appendFileSync(path.join(cwd, 'f'), `${msg}\n`);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', msg);
  return git(cwd, 'rev-parse', 'HEAD');
};
const head = (cwd) => git(cwd, 'rev-parse', 'HEAD');
const capture = (cwd, n) => ok(gate(cwd, ['head', 'art', String(n)], as(`review-head-r${n}`)));
const save = (cwd, n, verdict, findings = []) => gate(cwd, ['save-review', 'art', String(n)], as(`save-review-r${n}`), JSON.stringify({ verdict, findings }));
const fixCheck = (cwd, n) => {
  const result = gate(cwd, ['fixed', 'art', String(n)], as(`fix-check-r${n}`));
  if (result.status === 0) ok(gate(cwd, ['post-fix', 'art', String(n), String(n)], as(`fix-check-r${n}`)));
  return result;
};
const roundsOk = (cwd) => gate(cwd, ['rounds-ok', 'art']);
const approved = (cwd) => gate(cwd, ['approved', 'art']);
const finding = (id, severity, text) => ({ id, severity, text });

// A stand-in Archon binary in the artifacts folder (git-excluded): it runs this Node source, so the gate's run-state
// read needs no Archon, model call or network.
let stubCount = 0;
function stubArchon(dir, source) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `archon-stub-${++stubCount}.mjs`);
  fs.writeFileSync(file, `#!/usr/bin/env node\n${source}\n`, { mode: 0o755 });
  return file;
}
const runDetail = (nodes) => `process.stdout.write(${JSON.stringify(JSON.stringify({ nodes }))});`;

test('the Archon fixture only answers the requested run under a path with spaces', () => {
  const nodes = [{ nodeId: 'review-r1', state: 'failed' }];
  const stub = stubArchon(tmp('run detail '), runDetail(nodes));
  const env = { ...process.env, WORKFLOW_ID: 'run1', HB_ARCHON: stub };
  const read = (id) => spawnSync(env.HB_ARCHON, ['workflow', 'get', id, '--verbose', '--json'],
    { env, encoding: 'utf8', windowsHide: true });
  const result = read('run1');
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { nodes });
  assert.equal(read('other').status, 1, 'reject an unrelated run');
});

// A changed round: capture the head, save a review, and return it.
function reviewed(cwd, n, verdict = 'changes', findings = []) {
  capture(cwd, n);
  ok(save(cwd, n, verdict, findings));
  return readJson(path.join(art(cwd), `reviews/${page(n)}.json`));
}

test('rounds-ok names the failed node of the round and its error through the run binary', () => {
  const cwd = repo();
  capture(cwd, 1);
  const stub = stubArchon(art(cwd), runDetail([{ nodeId: 'review-r1', state: 'failed', error: "Node 'review-r1' failed: provider reported unknown: API Error: 400 Content Exists Risk" }]));
  const res = gate(cwd, ['rounds-ok', 'art'], { WORKFLOW_ID: 'run1', HB_ARCHON: stub });
  assert.equal(res.status, 1);
  assert.equal(res.stdout, '');
  assert.match(res.stderr, /round 1 failed: review-r1 failed:/);
  assert.match(res.stderr, /Content Exists Risk/);
});

test('rounds-ok keeps its receipt message when the run states cannot be read', () => {
  const cwd = repo();
  capture(cwd, 1);
  const receipt = /GATE FAILED: round 1 failed: review-heads\/01\.json has no reviews\/01\.json$/;
  const noBinary = roundsOk(cwd);
  assert.equal(noBinary.status, 1);
  assert.match(noBinary.stderr.trimEnd(), receipt);
  for (const source of ['process.exit(1);', 'process.stdout.write(JSON.stringify({ status: "completed" }));']) {
    const res = gate(cwd, ['rounds-ok', 'art'], { WORKFLOW_ID: 'run1', HB_ARCHON: stubArchon(art(cwd), source) });
    assert.equal(res.status, 1);
    assert.match(res.stderr.trimEnd(), receipt);
  }
});

test('a fix that commits nothing fails with the findings and the summary as the last stderr line', () => {
  const cwd = repo();
  reviewed(cwd, 1, 'changes', [finding('F1', 'should', 'first\nsecond'), finding('F2', 'nit', 'third')]);
  const res = fixCheck(cwd, 1);
  assert.equal(res.status, 1);
  assert.equal(res.stdout, '');
  assert.deepEqual(res.stderr.trimEnd().split('\n'), [
    'F1 should: first\\nsecond',
    'F2 nit: third',
    `GATE FAILED: round 1: fix-r1 committed nothing; HEAD is still ${head(cwd)}; findings in reviews/01.json`,
  ]);
  assert.ok(!fs.existsSync(path.join(art(cwd), 'fixes/01.json')), 'a failed round writes no receipt');

  const check = roundsOk(cwd);
  assert.equal(check.status, 1);
  assert.equal(check.stdout, '');
  assert.match(check.stderr, /^F1 should: first\\nsecond\n/);
  assert.match(check.stderr.trimEnd(), /GATE FAILED: round 1 failed: review 1 says changes but fixes\/01\.json is missing$/);
});

test('a fix that moves HEAD writes a receipt and next round can start', () => {
  const cwd = repo();
  const review = reviewed(cwd, 1);
  const moved = commit(cwd, 'fix1');
  const res = fixCheck(cwd, 1);
  ok(res);
  assert.equal(res.stdout, `round 1: fix moved HEAD from ${review.head} to ${moved}\n`);
  assert.equal(res.stderr, '');
  assert.deepEqual(readJson(path.join(art(cwd), 'fixes/01.json')), { n: 1, reviewed: review.head, head: moved, tree: git(cwd, 'rev-parse', 'HEAD^{tree}') });
  ok(roundsOk(cwd));

  // Three changed rounds that all move HEAD reach the limit: the last receipt is at the current HEAD.
  const c = repo();
  for (const n of [1, 2, 3]) {
    reviewed(c, n);
    commit(c, `fix${n}`);
    ok(fixCheck(c, n));
  }
  ok(roundsOk(c));
  assert.equal(approved(c).status, 1, 'the latest review still says changes');
});

test('an approving review needs no fix and settles in round 1 and in round 2', () => {
  const cwd = repo();
  const review = reviewed(cwd, 1, 'approve');
  const check = roundsOk(cwd);
  ok(check);
  assert.equal(check.stdout, '');
  assert.equal(check.stderr, '');
  assert.equal(approved(cwd).stdout, `review 1 approved ${review.head}\n`);

  const second = repo();
  reviewed(second, 1);
  commit(second, 'fix1');
  ok(fixCheck(second, 1));
  const review2 = reviewed(second, 2, 'approve');
  ok(roundsOk(second));
  assert.equal(approved(second).stdout, `review 2 approved ${review2.head}\n`);
});

test('rounds-ok accepts a receipt only when it was made from the review and reaches the current HEAD', () => {
  const cwd = repo();
  const review = reviewed(cwd, 1);
  const moved = commit(cwd, 'fix1');
  const write = (data) => writeJson(path.join(art(cwd), 'fixes/01.json'), data);
  const reason = (re) => { const res = roundsOk(cwd); assert.equal(res.status, 1, res.stdout); assert.equal(res.stdout, ''); assert.match(res.stderr.trimEnd(), re); };

  write({ n: 1, reviewed: review.head, head: review.head, tree: 't' });
  reason(/round 1 failed: fixes\/01\.json did not move HEAD from [0-9a-f]{40}$/);
  write({ n: 1, reviewed: moved, head: moved, tree: 't' });
  reason(/round 1 failed: fixes\/01\.json was made from [0-9a-f]{40}, not review head [0-9a-f]{40}$/);
  write({ n: 1, reviewed: review.head, head: moved, tree: git(cwd, 'rev-parse', 'HEAD^{tree}') });
  ok(gate(cwd, ['post-fix', 'art', '1', '1'], as('fix-check-r1')));
  ok(roundsOk(cwd));

  const later = commit(cwd, 'fix2');
  reason(new RegExp(`round 1 failed: fixes/01\\.json head ${moved} is not the current HEAD ${later}$`));
  write({ n: 2, reviewed: review.head, head: moved, tree: 't' });
  reason(/round 1 failed: fixes\/01\.json names round 2, not 1$/);
});

test('head, save-review and fixed refuse a wrong caller, a bad round and a second head write', () => {
  const cwd = repo();
  const refused = (res, re) => { assert.notEqual(res.status, 0, res.stdout); assert.match(res.stderr, re); };
  refused(gate(cwd, ['head', 'art', '1'], as('review-head-r2')), /GATE FAILED: caller: node review-head-r2 is not review-head-r1/);
  refused(gate(cwd, ['head', 'art', 'x'], as('review-head-r1')), /GATE FAILED: round: x is not a positive integer/);
  assert.ok(!fs.existsSync(path.join(art(cwd), 'review-heads')), 'a refused head writes nothing');

  capture(cwd, 1);
  const before = fs.readFileSync(path.join(art(cwd), 'review-heads/01.json'), 'utf8');
  refused(gate(cwd, ['head', 'art', '1'], as('review-head-r1')), /GATE FAILED: round: review head 1 is already saved/);
  assert.equal(fs.readFileSync(path.join(art(cwd), 'review-heads/01.json'), 'utf8'), before);

  const review = JSON.stringify({ verdict: 'changes', findings: [] });
  refused(gate(cwd, ['save-review', 'art', '1'], as('save-review-r2'), review), /GATE FAILED: caller: node save-review-r2 is not save-review-r1/);
  assert.ok(!fs.existsSync(path.join(art(cwd), 'reviews')));
  refused(gate(cwd, ['fixed', 'art', '2'], as('fix-check-r1')), /GATE FAILED: caller: node fix-check-r1 is not fix-check-r2/);

  // The caller check comes before the receipt is cleared, so a wrong caller leaves it alone.
  writeJson(path.join(art(cwd), 'fixes/01.json'), { n: 1, reviewed: 'a', head: 'b', tree: 't' });
  refused(gate(cwd, ['fixed', 'art', '1'], as('fix-r1')), /GATE FAILED: caller: node fix-r1 is not fix-check-r1/);
  assert.ok(fs.existsSync(path.join(art(cwd), 'fixes/01.json')));
});

test('save-review refuses bad evidence and a bad output, writing no review', () => {
  const review = (v = 'changes', findings = []) => JSON.stringify({ verdict: v, findings });
  const refused = (dir, res, re) => {
    assert.notEqual(res.status, 0, res.stdout);
    assert.match(res.stderr, re);
    assert.ok(!fs.existsSync(path.join(art(dir), 'reviews')), 'no review is written');
  };

  const missing = repo();
  const miss = gate(missing, ['save-review', 'art', '1'], as('save-review-r1'), review());
  assert.notEqual(miss.status, 0);
  assert.match(miss.stderr, /GATE FAILED: round: review head 1 is not captured/);
  assert.ok(!fs.existsSync(path.join(art(missing), 'reviews')));

  const wrongRound = repo();
  writeJson(path.join(art(wrongRound), 'review-heads/01.json'), { n: 2, head: head(wrongRound), tree: 't' });
  refused(wrongRound, gate(wrongRound, ['save-review', 'art', '1'], as('save-review-r1'), review()), /review-heads\/01\.json names round 2, not 1/);

  const moved = repo();
  capture(moved, 1);
  commit(moved, 'later');
  refused(moved, gate(moved, ['save-review', 'art', '1'], as('save-review-r1'), review()), /round: review head 1 was captured at [0-9a-f]{40}, but HEAD is [0-9a-f]{40}/);

  const wrongTree = repo();
  capture(wrongTree, 1);
  const headFile = path.join(art(wrongTree), 'review-heads/01.json');
  writeJson(headFile, { ...readJson(headFile), tree: 'not-the-tree' });
  refused(wrongTree, gate(wrongTree, ['save-review', 'art', '1'], as('save-review-r1'), review()), /was captured at .*HEAD is/);

  const bad = repo();
  capture(bad, 1);
  for (const [text, re] of [
    [review('reject'), /the review output says reject, not approve or changes/],
    [review('changes', [{ id: 3, severity: 'should', text: 't' }]), /the review output has a malformed finding/],
    [review('changes', [{ id: 'F', severity: 'major', text: 't' }]), /the review output has a malformed finding/],
    [review('changes', [{ id: 'F', severity: 'nit', text: 4 }]), /the review output has a malformed finding/],
  ]) {
    const res = gate(bad, ['save-review', 'art', '1'], as('save-review-r1'), text);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, re);
  }
  assert.ok(!fs.existsSync(path.join(art(bad), 'reviews')));

  const good = repo();
  const r = reviewed(good, 1, 'changes', [finding('F1', 'should', 't')]);
  assert.deepEqual(Object.keys(r).sort(), ['findings', 'head', 'n', 'tree', 'verdict']);
  assert.deepEqual(r, { n: 1, head: head(good), tree: git(good, 'rev-parse', 'HEAD^{tree}'), verdict: 'changes', findings: [finding('F1', 'should', 't')] });
});

test('fixed refuses a missing or bad review and retains stale evidence', () => {
  const cwd = repo();
  writeJson(path.join(art(cwd), 'fixes/01.json'), { n: 1, reviewed: 'a', head: 'b', tree: 't' });
  const missing = fixCheck(cwd, 1);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /GATE FAILED: round: review 1 is not saved/);
  assert.deepEqual(readJson(path.join(art(cwd), 'fixes/01.json')), { n: 1, reviewed: 'a', head: 'b', tree: 't' }, 'invalid old evidence is retained on refusal');

  const writeReview = (dir, data) => { writeJson(path.join(art(dir), 'reviews/01.json'), data); };
  const refused = (dir, re) => { const res = fixCheck(dir, 1); assert.equal(res.status, 1); assert.equal(res.stdout, ''); assert.match(res.stderr, re); };

  const unreadable = repo();
  fs.mkdirSync(path.join(art(unreadable), 'reviews'), { recursive: true });
  fs.writeFileSync(path.join(art(unreadable), 'reviews/01.json'), 'not json');
  refused(unreadable, /GATE FAILED: round: reviews\/01\.json is not readable/);

  const wrong = repo();
  writeReview(wrong, { n: 2, head: head(wrong), tree: 't', verdict: 'changes', findings: [] });
  refused(wrong, /reviews\/01\.json names round 2, not 1/);

  const approve = repo();
  writeReview(approve, { n: 1, head: head(approve), tree: 't', verdict: 'approve', findings: [] });
  refused(approve, /fix-r1 committed nothing/);

  const malformed = repo();
  writeReview(malformed, { n: 1, head: head(malformed), tree: 't', verdict: 'changes', findings: [{ id: 'F', severity: 'big', text: 't' }] });
  refused(malformed, /reviews\/01\.json has a malformed finding/);

  const named = repo();
  writeReview(named, { n: 1, head: 'HEAD', tree: 't', verdict: 'changes', findings: [] });
  refused(named, /reviews\/01\.json head HEAD is not a commit/);

  // fixed reads only its own round's review, even when an earlier round is what HEAD stands at.
  const cross = repo();
  const first = reviewed(cross, 1, 'changes', [finding('A', 'should', 'round one')]);
  writeJson(path.join(art(cross), 'reviews/02.json'), { n: 2, head: head(cross), tree: 't', verdict: 'changes', findings: [finding('B', 'should', 'round two')] });
  git(cross, 'checkout', '-q', first.head);
  const res = fixCheck(cross, 1);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /^A should: round one\n/);
  assert.doesNotMatch(res.stderr, /round two/);
});

test('rounds-ok prints readable findings even when the review receipt is invalid', () => {
  const cwd = repo();
  writeJson(path.join(art(cwd), 'reviews/01.json'), { n: 1, head: head(cwd), tree: 't', verdict: 'invalid', findings: [finding('F1', 'should', 'visible\nfinding')] });
  const res = roundsOk(cwd);
  assert.equal(res.status, 1);
  assert.equal(res.stdout, '');
  assert.equal(res.stderr, 'F1 should: visible\\nfinding\nGATE FAILED: round 1 failed: reviews/01.json says invalid, not approve or changes\n');
});

test('rounds-ok prints only well-formed findings from the failing round', () => {
  const cwd = repo();
  writeJson(path.join(art(cwd), 'reviews/01.json'), { n: 1, head: head(cwd), tree: 't', verdict: 'changes', findings: [null, finding('F1', 'should', 'visible'), finding('bad', 'unknown', 'hidden')] });
  writeJson(path.join(art(cwd), 'reviews/02.json'), { n: 2, head: head(cwd), tree: 't', verdict: 'changes', findings: [finding('F2', 'should', 'later')] });
  const res = roundsOk(cwd);
  assert.equal(res.status, 1);
  assert.equal(res.stdout, '');
  assert.equal(res.stderr, 'F1 should: visible\nGATE FAILED: round 1 failed: reviews/01.json has a malformed finding\n');
});

test('rounds-ok checks every pairing and the latest receipt, and names only the first failing round', () => {
  const empty = repo();
  const pass = roundsOk(empty);
  ok(pass);
  assert.equal(pass.stdout, '');
  assert.equal(pass.stderr, '');

  const cwd = repo();
  reviewed(cwd, 1);
  commit(cwd, 'fix1');
  ok(fixCheck(cwd, 1));
  reviewed(cwd, 2, 'approve');
  ok(roundsOk(cwd));

  const write = (dir, rel, data) => writeJson(path.join(art(dir), rel), data);
  const fail = (dir, re) => { const res = roundsOk(dir); assert.equal(res.status, 1, res.stdout); assert.equal(res.stdout, ''); assert.match(res.stderr.trimEnd(), re); };

  const gap = repo();
  write(gap, 'review-heads/01.json', { n: 1, head: head(gap), tree: 't' });
  write(gap, 'reviews/01.json', { n: 1, head: head(gap), tree: 't', verdict: 'approve', findings: [] });
  write(gap, 'review-heads/03.json', { n: 3, head: head(gap), tree: 't' });
  write(gap, 'reviews/03.json', { n: 3, head: head(gap), tree: 't', verdict: 'approve', findings: [] });
  fail(gap, /GATE FAILED: round 2 failed: no review or captured head for round 2$/);

  const noHead = repo();
  write(noHead, 'reviews/01.json', { n: 1, head: head(noHead), tree: 't', verdict: 'approve', findings: [finding('F1', 'should', 't')] });
  const noHeadRes = roundsOk(noHead);
  assert.equal(noHeadRes.status, 1);
  assert.match(noHeadRes.stderr, /^F1 should: t\n/);
  assert.match(noHeadRes.stderr.trimEnd(), /GATE FAILED: round 1 failed: reviews\/01\.json has no review-heads\/01\.json$/);

  const noReview = repo();
  write(noReview, 'review-heads/01.json', { n: 1, head: head(noReview), tree: 't' });
  fail(noReview, /GATE FAILED: round 1 failed: review-heads\/01\.json has no reviews\/01\.json$/);

  const mismatch = repo();
  write(mismatch, 'review-heads/01.json', { n: 1, head: head(mismatch), tree: 't' });
  write(mismatch, 'reviews/01.json', { n: 1, head: '0'.repeat(40), tree: 't', verdict: 'approve', findings: [] });
  fail(mismatch, /GATE FAILED: round 1 failed: review-heads\/01\.json does not match reviews\/01\.json$/);

  const malformed = repo();
  write(malformed, 'reviews/01.json', { n: 1, head: head(malformed), tree: 't', verdict: 'maybe', findings: [] });
  fail(malformed, /GATE FAILED: round 1 failed: reviews\/01\.json says maybe, not approve or changes$/);

  // Two bad rounds: the findings and the summary name round 1 only.
  const both = repo();
  write(both, 'review-heads/01.json', { n: 1, head: head(both), tree: 't' });
  write(both, 'reviews/01.json', { n: 1, head: head(both), tree: 't', verdict: 'changes', findings: [finding('A', 'should', 'one')] });
  write(both, 'review-heads/02.json', { n: 2, head: '0'.repeat(40), tree: 't' });
  write(both, 'reviews/02.json', { n: 2, head: head(both), tree: 't', verdict: 'approve', findings: [] });
  const res = roundsOk(both);
  assert.equal(res.status, 1);
  assert.equal(res.stderr.match(/GATE FAILED: /g).length, 1);
  assert.match(res.stderr.trimEnd(), /GATE FAILED: round 1 failed: review 1 says changes but fixes\/01\.json is missing$/);
});

test('empty coverage survives saving a review', () => {
  const cwd = repo();
  capture(cwd, 1);
  ok(gate(cwd, ['save-review', 'art', '1'], as('save-review-r1'), JSON.stringify({ verdict: 'approve', findings: [], coverage: [] })));
  assert.deepEqual(readJson(path.join(art(cwd), 'reviews/01.json')).coverage, []);
});

const deferredFix = (cwd, n) => ok(gate(cwd, ['fixed', 'art', String(n)], as(`fix-check-r${n}`))) && ok(gate(cwd, ['post-fix', 'art', String(n), '3'], as(`fix-check-r${n}`)));
const route = (cwd, n) => gate(cwd, ['fix-route', 'art', String(n)], as(`save-review-r${n}`));

test('approval independently rejects failed, missing and malformed post-fix evidence', () => {
  const cwd = repo();
  reviewed(cwd, 1);
  commit(cwd, 'fix');
  deferredFix(cwd, 1);
  assert.equal(fs.existsSync(path.join(art(cwd), 'post-fix')), false, 'a fix before the last round writes no post-fix result');
  reviewed(cwd, 2, 'approve');
  ok(roundsOk(cwd)); // a fix whose checks have not run yet is accepted
  assert.notEqual(approved(cwd).status, 0, 'approval needs the fix\'s passing post-fix result');
  const res = ok(route(cwd, 2));
  assert.equal(res.stdout, 'skip\n', 'the checks print to stderr; stdout is the route word');
  assert.match(res.stderr, /checks key/);
  ok(approved(cwd));
  const file = path.join(art(cwd), 'post-fix/1/checks.json');
  const entries = readJson(file);
  writeJson(file, entries.map((entry) => ({ ...entry, exitCode: 1 })));
  assert.notEqual(approved(cwd).status, 0);
  assert.deepEqual(readJson(path.join(art(cwd), 'failure-source.json')), { step: 'post-fix', file: 'post-fix/1/checks.json' });
  assert.equal(gate(cwd, ['fix-route', 'art', '2']).stdout, 'fix\n');
  writeJson(file, entries.map((entry) => ({ ...entry, exitCode: null })));
  assert.match(approved(cwd).stderr, /invalid check evidence/);
  assert.match(roundsOk(cwd).stderr, /invalid check evidence/);
  fs.rmSync(file);
  assert.match(approved(cwd).stderr, /missing or malformed evidence/);
  assert.match(roundsOk(cwd).stderr, /missing or malformed evidence/);
});

test('a failing deferred check routes fix, and a review that says changes runs no checks', () => {
  const cwd = repo();
  reviewed(cwd, 1);
  commit(cwd, 'fix');
  deferredFix(cwd, 1);
  reviewed(cwd, 2, 'changes');
  assert.equal(ok(route(cwd, 2)).stdout, 'fix\n');
  assert.equal(fs.existsSync(path.join(art(cwd), 'post-fix')), false, 'changes runs no full checks');
  assert.match(gate(cwd, ['post-fix', 'art', '1', '3'], as('fix-check-r2')).stderr, /caller/);
});

function fastLaneRepo() {
  const cwd = repo();
  const context = JSON.stringify({ id: 'DH-1', derived: { fastLane: { selected: true } } });
  const digest = createHash('sha256').update(context).digest('hex');
  writeJson(path.join(art(cwd), 'provenance.json'), { task: `Backlog task DH-1\n\nTask context: source "/tmp/source.json" (SHA-256 ${digest}).` });
  fs.writeFileSync(path.join(art(cwd), 'task-context.json'), context);
  return cwd;
}

for (const outcome of ['approve', 'changes', 'failed checks']) {
  test(`fast lane allows one repair then handles ${outcome}`, () => {
    const cwd = fastLaneRepo();
    reviewed(cwd, 1, 'changes', [finding('B', 'blocker', 'Wrong result')]);
    assert.equal(ok(route(cwd, 1)).stdout, 'fix\n');
    const repair = commit(cwd, 'repair');
    deferredFix(cwd, 1);
    if (outcome === 'failed checks') writeJson(path.join(cwd, '.archon/workflows/hornbook/.shared/checks.json'), { test: 'node -e "process.exit(1)"' });
    const blocked = outcome === 'changes';
    assert.equal(reviewed(cwd, 2, blocked ? 'changes' : 'approve', blocked ? [finding('C', 'blocker', 'Still wrong')] : []).head, repair);
    const result = route(cwd, 2);
    if (outcome === 'approve') {
      assert.equal(ok(result).stdout, 'skip\n');
      ok(approved(cwd));
    } else {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /hb task fast-lane DH-1 --full --as <coordinator-or-po>/);
    }
    if (!blocked) {
      const [check] = readJson(path.join(art(cwd), 'post-fix/1/checks.json'));
      assert.equal(check.head, repair);
      assert.equal(check.exitCode, outcome === 'approve' ? 0 : 1);
    }
  });
}

test('fast lane keeps advice on the review path and refuses stale heads', () => {
  const cwd = fastLaneRepo();
  writeJson(path.join(art(cwd), 'reviews/01.json'), { verdict: 'approve', head: head(cwd), advice: [{ id: 'A1', text: 'Consider it' }] });
  assert.equal(ok(gate(cwd, ['fix-route', 'art', '1'])).stdout, 'skip\n');
  commit(cwd, 'changed after review');
  assert.match(gate(cwd, ['fix-route', 'art', '1']).stderr, /full route/);
});

// check-proposal fills the four fields a drafter left empty and keeps what it wrote (DH-729).
const FIXTURE = path.join(repoRoot, 'test/fixtures/groom-6ae7aef1');
const FORMAT = path.join(repoRoot, 'components/backlog/lib/format.mjs');
const DRAFT = { baseline: 'hb/task/DH-2', integration: 'hb/task/DH-2', environment: 'drafter env', permissions: 'drafter permissions' };
const DEFAULTS = {
  environment: "local checkout of this repository; checks run with the project's check command",
  permissions: "ordinary local implementation and the project's checks only; no network, push, publication or spend",
};
function groomProposal(fields, taskMeta = {}) {
  const cwd = tmp('hb-fill-');
  fs.mkdirSync(path.join(cwd, '.harness/bin/lib'), { recursive: true });
  fs.copyFileSync(FORMAT, path.join(cwd, '.harness/bin/lib/format.mjs'));
  fs.mkdirSync(art(cwd));
  const task = readJson(path.join(FIXTURE, 'task.json'));
  task.meta = { ...task.meta, baseline: 'hb/task/own', integration: 'hb/task/own-integration', ...taskMeta };
  writeJson(path.join(art(cwd), 'task.json'), { ...task, size: { budget: 40000 } });
  let text = fs.readFileSync(path.join(FIXTURE, 'proposal.md'), 'utf8');
  for (const [k, v] of Object.entries({ ...DRAFT, ...fields })) text = setField(text, k, v);
  fs.writeFileSync(path.join(art(cwd), 'proposal.md'), text);
  const res = gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1'));
  ok(res);
  const saved = fs.readFileSync(path.join(art(cwd), 'rounds/1/proposal.md'), 'utf8');
  return { res, cwd, meta: parseTask(saved).meta, saved, version: readJson(path.join(art(cwd), 'rounds/1/round.json')).version };
}

test('check-proposal fills an empty permissions or environment with the fixed default', () => {
  const { meta, res } = groomProposal({ permissions: '', environment: '' });
  assert.equal(meta.permissions, DEFAULTS.permissions);
  assert.equal(meta.environment, DEFAULTS.environment);
  assert.match(res.stdout, /^round 1: filled empty environment, permissions /m);
});

test('check-proposal fills an empty baseline and integration from the task itself', () => {
  const { meta } = groomProposal({ baseline: '', integration: '' });
  assert.equal(meta.baseline, 'hb/task/own');
  assert.equal(meta.integration, 'hb/task/own-integration');
});

test('check-proposal keeps every value the drafter wrote, and the filled proposal reads back and has the saved version', () => {
  const kept = groomProposal({});
  assert.deepEqual({ ...DRAFT }, Object.fromEntries(Object.keys(DRAFT).map((k) => [k, kept.meta[k]])));
  assert.doesNotMatch(kept.res.stdout, /filled empty/);
  const filled = groomProposal({ permissions: '  ', environment: '' });
  assert.deepEqual(proposalProblems(filled.saved), []);
  assert.equal(filled.version, taskVersion(parseTask(filled.saved)));
  const unfilled = groomProposal({});
  assert.notEqual(filled.version, unfilled.version);
});

test('a failing check setup leaves the deferred fix round retryable', () => {
  const cwd = repo();
  const setup = path.join(cwd, '.archon/workflows/hornbook/.shared/check-setup.json');
  reviewed(cwd, 1);
  commit(cwd, 'fix');
  deferredFix(cwd, 1);
  reviewed(cwd, 2, 'approve');
  writeJson(setup, ['node', '-e', 'process.exit(3)']);
  assert.equal(route(cwd, 2).status, 1);
  assert.ok(fs.existsSync(path.join(art(cwd), 'post-fix/1/check-setup.log')));
  writeJson(setup, ['node', '-e', '']);
  assert.equal(ok(route(cwd, 2)).stdout, 'skip\n');
  assert.equal(readJson(path.join(art(cwd), 'post-fix/1/checks.json'))[0].exitCode, 0);
  ok(approved(cwd));
});
