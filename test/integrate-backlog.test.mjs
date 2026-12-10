// The backlog side of hornbook-integrate: the read-only integration-check, and verify receipts through record-batch.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixtures, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const ID = 'DH-1';
const check = (p, base, head) => task(p.project, ['integration-check', ID, '--base', base, '--head', head, '--json']);

// A no-fast-forward merge of the reviewed head into origin/main, made in a detached worktree and not pushed.
function merge(p, { extra = false } = {}) {
  const wt = path.join(tmp(), 'wt');
  git(p.project, 'fetch', '-q', 'origin');
  const base = git(p.project, 'rev-parse', 'origin/main');
  git(p.project, 'worktree', 'add', '-q', '--detach', wt, base);
  git(wt, 'merge', '-q', '--no-ff', '--no-edit', 'origin/hb/task/DH-1');
  if (extra) {
    fs.writeFileSync(path.join(wt, 'extra.txt'), 'not reviewed\n');
    git(wt, 'add', 'extra.txt');
    git(wt, 'commit', '-qm', 'extra');
  }
  return { wt, base, head: git(wt, 'rev-parse', 'HEAD') };
}

test('integration-check passes an unchanged patch and names what a differing one lacks until it is covered', () => {
  const p = fixtures.at('VERIFY');
  const reviewedHead = git(p.project, 'rev-parse', 'origin/hb/task/DH-1');
  const same = merge(p);
  const ok = check(p, same.base, same.head);
  assert.deepEqual([ok.ok, ok.problems, ok.samePatch, ok.reviewedHead, ok.stage], [true, [], true, reviewedHead, 'VERIFY']);
  assert.equal(ok.batchBaseline, task(p.project, ['status', ID, '--json']).batchBaseline);

  const diff = merge(p, { extra: true });
  const missing = check(p, diff.base, diff.head);
  assert.deepEqual([missing.ok, missing.samePatch], [false, false]);
  assert.match(missing.problems.join(), new RegExp(`differs.*${diff.head}.*hb task record DH-1 recheck --file`));
  const t = tmp();
  // A recheck by an implementer does not cover it.
  task(p.project, ['record', ID, 'recheck', '--file', writeJsonFile(t, 'i.json', { subject: 'code', head: diff.head, findings: [] })], { as: 'codex:w1' });
  assert.match(check(p, diff.base, diff.head).problems.join(), /differs from the reviewed one/);
  // A non-implementer's recheck covers it once its material findings are adjudicated.
  task(p.project, ['record', ID, 'recheck', '--file', writeJsonFile(t, 'r.json', { subject: 'code', head: diff.head, findings: [{ id: 'F1', severity: 'blocker', text: 'extra file' }] })], { as: 'claude:reviewer' });
  const open = check(p, diff.base, diff.head);
  assert.equal(open.ok, false);
  assert.match(open.problems.join(), /unadjudicated material findings in the integration recheck: .*#F1/);
  assert.match(open.problems.join(), /hb run hornbook-adjudicate --task DH-1 --subject code --as <coordinator>/);
  const recheck = task(p.project, ['history', '--task', ID, '--json']).history.filter((h) => h.type === 'recheck').at(-1).receipt;
  task(p.project, ['record', ID, 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: [{ receipt: recheck, finding: 'F1', disposition: 'accepted', note: 'intended' }] })], { as: 'claude:coord' });
  assert.match(check(p, diff.base, diff.head).problems.join(), /accepted integration findings need independent repair evidence/);
  fs.writeFileSync(path.join(diff.wt, 'extra.txt'), 'repaired\n');
  git(diff.wt, 'add', 'extra.txt');
  git(diff.wt, 'commit', '-qm', 'repair finding');
  const repaired = git(diff.wt, 'rev-parse', 'HEAD');
  task(p.project, ['record', ID, 'recheck', '--file', writeJsonFile(t, 'repair.json', { subject: 'code', head: repaired, findings: [], coverage: [{ receipt: recheck, finding: 'F1', result: 'resolved' }] })], { as: 'claude:reviewer' });
  assert.deepEqual(check(p, diff.base, repaired), { ...check(p, diff.base, repaired), ok: true, problems: [] });
  task(p.project, ['record', ID, 'recheck', '--file', writeJsonFile(t, 'new.json', { subject: 'code', head: repaired, policy: 'defects-only-v1', findings: [{ id: 'B', severity: 'blocker', text: 'extra.txt:1 breaks the candidate' }], advice: [{ id: 'A', text: 'Consider simplifying' }] })], { as: 'claude:reviewer' });
  const findings = task(p.project, ['findings', ID, '--subject', 'code', '--json']);
  const blocker = findings.findings.find((f) => f.finding === 'B');
  assert.equal(blocker.head, repaired);
  assert.ok(blocker.receipt && blocker.hash);
  assert.equal(findings.findings.some((f) => f.finding === 'A'), false);
  assert.equal(findings.advice.find((f) => f.id === 'A').receipt, blocker.receipt);
  assert.match(check(p, diff.base, repaired).problems.join(), /#B/);
  fs.writeFileSync(path.join(diff.wt, 'extra.txt'), 'descendant\n');
  git(diff.wt, 'add', 'extra.txt');
  git(diff.wt, 'commit', '-qm', 'descendant candidate');
  const descendant = git(diff.wt, 'rev-parse', 'HEAD');
  task(p.project, ['record', ID, 'recheck', '--file', writeJsonFile(t, 'clean.json', { subject: 'code', head: descendant, policy: 'defects-only-v1', findings: [], advice: [] })], { as: 'claude:reviewer' });
  const ancestorRefusal = check(p, diff.base, descendant).problems.join();
  assert.match(ancestorRefusal, /#B/);
  assert.match(ancestorRefusal, /hb run hornbook-adjudicate --task DH-1 --subject code --as <coordinator>/);
  task(p.project, ['record', ID, 'recheck', '--file', writeJsonFile(t, 'covered.json', { subject: 'code', head: descendant, findings: [], coverage: [{ receipt: blocker.receipt, finding: 'B', result: 'resolved' }] })], { as: 'claude:reviewer' });
  assert.doesNotMatch(check(p, diff.base, descendant).problems.join(), /#B/);
  assert.match(check(p, diff.base, repaired).problems.join(), /#B/);
  task(p.project, ['record', ID, 'adjudication', '--file', writeJsonFile(t, 'reject.json', { subject: 'code', dispositions: [{ receipt: blocker.receipt, finding: 'B', disposition: 'rejected', note: 'not a defect' }] })], { as: 'claude:coord' });
  assert.deepEqual(check(p, diff.base, repaired).problems, []);
  const receipt = { task: ID, type: 'verify', node: 'host', run: 'candidate', role: 'coordinator', actor: { kind: 'agent', id: 'claude:coord', host: 'claude', model: 'unknown', session: 'candidate' }, integration: 'main', integrated: repaired, reviewedHead, range: { base: diff.base, head: repaired }, checks: [{ name: 'test', command: 'x', exitCode: 0, durationMs: 1, outputSha256: 'a'.repeat(64) }] };
  task(p.project, ['record-batch', '--file', writeJsonFile(t, 'verify.json', { message: 'Verify candidate', receipts: [receipt] })], { as: 'claude:coord' });
  git(diff.wt, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(p.project, 'fetch', '-q', 'origin');
  assert.equal(task(p.project, ['status', ID, '--json']).stage, 'ACCEPTANCE');
  // The range must start at an ancestor of its head; the check stays read only and the task stays at VERIFY.
  assert.deepEqual(check(p, diff.head, same.head).problems.slice(0, 1), ['the compared range base is not an ancestor of its head']);
  assert.equal(task(p.project, ['status', ID, '--json']).stage, 'ACCEPTANCE');
  assert.match(task(p.project, ['integration-check', ID, '--base', 'main', '--head', diff.head], { fail: true }), /--base must be a full commit id/);
});

test('target release merges preserve the reviewed patch as the target advances', () => {
  const p = fixtures.at('VERIFY');
  fs.writeFileSync(path.join(p.project, 'release.txt'), 'release\n');
  git(p.project, 'add', 'release.txt');
  git(p.project, 'commit', '-qm', 'release');
  git(p.project, 'push', '-q', 'origin', 'HEAD:main');
  git(p.project, 'fetch', '-q', 'origin');
  const wt = path.join(tmp(), 'task');
  git(p.project, 'worktree', 'add', '-q', '--detach', wt, 'origin/hb/task/DH-1');
  git(wt, 'merge', '-q', '--no-ff', '--no-edit', 'origin/main');
  const reviewed = git(wt, 'rev-parse', 'HEAD');
  git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  git(p.project, 'fetch', '-q', 'origin');
  task(p.project, ['record', ID, 'recheck', '--file', writeJsonFile(tmp(), 'branch.json', { subject: 'code', head: reviewed, findings: [] })], { as: 'claude:reviewer' });
  const first = merge(p);
  assert.deepEqual([check(p, first.base, first.head).ok, check(p, first.base, first.head).samePatch], [true, true]);
  fs.writeFileSync(path.join(p.project, 'release2.txt'), 'release two\n');
  git(p.project, 'add', 'release2.txt');
  git(p.project, 'commit', '-qm', 'release two');
  git(p.project, 'push', '-q', 'origin', 'HEAD:main');
  const second = merge(p);
  const result = check(p, second.base, second.head);
  assert.deepEqual([result.ok, result.samePatch, result.problems], [true, true, []]);
  const extra = merge(p, { extra: true });
  const differing = check(p, extra.base, extra.head);
  assert.deepEqual([differing.ok, differing.samePatch], [false, false]);
  assert.ok(differing.problems.join().includes(extra.head));
  assert.match(differing.problems.join(), /hb task record DH-1 recheck --file/);
});

test('integration-check refuses a task that has not passed VERIFY', () => {
  const p = fixtures.at('REVIEW');
  const head = git(p.project, 'rev-parse', 'origin/hb/task/DH-1');
  const r = check(p, git(p.project, 'rev-parse', 'origin/main'), head);
  assert.deepEqual([r.ok, r.problems], [false, ['DH-1 has not passed VERIFY']]);
});

test('record-batch writes a verify receipt once per run and node, named by the recording actor, and the gate then reads it', () => {
  const p = fixtures.at('VERIFY');
  const { base, head, wt } = merge(p);
  const reviewedHead = git(p.project, 'rev-parse', 'origin/hb/task/DH-1');
  const receipt = (actor) => ({
    task: ID, type: 'verify', node: 'host', run: 'run-1', role: 'coordinator', actor: { kind: 'agent', id: actor, host: actor.split(':')[0], model: 'unknown', session: 'run-1' },
    integration: 'main', integrated: head, reviewedHead, range: { base, head }, checks: [{ name: 'test', command: 'x', exitCode: 0, durationMs: 1, outputSha256: 'a'.repeat(64) }],
  });
  const t = tmp();
  const file = (actor) => writeJsonFile(t, `${actor.replace(':', '-')}.json`, { message: 'Record integrate', receipts: [receipt(actor)] });
  assert.match(task(p.project, ['record-batch', '--file', file('claude:other')], { as: 'claude:coord', fail: true }), /verify receipt for host must name actor claude:coord/);
  // Before the update the candidate is not reachable from main, so the gate holds the task at VERIFY.
  task(p.project, ['record-batch', '--file', file('claude:coord'), '--json'], { as: 'claude:coord' });
  const status = task(p.project, ['status', ID, '--json']);
  assert.equal(status.stage, 'VERIFY');
  assert.match(status.gates.find((g) => g.into === 'ACCEPTANCE').reasons.join(), new RegExp(`${head} is not reachable from main`));
  git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(p.project, 'fetch', '-q', 'origin');
  assert.equal(task(p.project, ['status', ID, '--json']).stage, 'ACCEPTANCE');
  assert.equal(task(p.project, ['record-batch', '--file', file('claude:coord'), '--json'], { as: 'claude:coord' }).unchanged, true);
  assert.equal(task(p.project, ['history', '--task', ID, '--json']).history.filter((h) => h.type === 'verify').length, 1);
});

test('record-batch refuses a batch whose checked facts moved, in the same write, and records nothing', () => {
  const p = fixtures.at('VERIFY');
  const { base, head } = merge(p);
  const status = task(p.project, ['status', ID, '--json']);
  const receipt = {
    task: ID, type: 'verify', node: 'host', run: 'run-1', role: 'coordinator', actor: { kind: 'agent', id: 'claude:coord', host: 'claude', model: 'unknown', session: 'run-1' },
    integration: 'main', integrated: head, reviewedHead: status.reviewedHead, range: { base, head }, checks: [{ name: 'test', command: 'x', exitCode: 0, durationMs: 1, outputSha256: 'a'.repeat(64) }],
  };
  const t = tmp();
  const batch = (expect) => writeJsonFile(t, `${expect.reviewedHead.slice(0, 8)}.json`, { message: 'Record integrate', expect: { [ID]: expect }, receipts: [receipt] });
  assert.match(task(p.project, ['record-batch', '--file', batch({ version: status.version, reviewedHead: 'f'.repeat(40) }), '--as', 'claude:coord'], { as: 'claude:coord', fail: true }), /changed since it was checked: reviewedHead/);
  assert.equal(task(p.project, ['history', '--task', ID, '--json']).history.filter((h) => h.type === 'verify').length, 0);
  task(p.project, ['record-batch', '--file', batch({ version: status.version, reviewedHead: status.reviewedHead }), '--json'], { as: 'claude:coord' });
  assert.equal(task(p.project, ['history', '--task', ID, '--json']).history.filter((h) => h.type === 'verify').length, 1);
});

test('a verify receipt that names an old reviewed head keeps the task out of ACCEPTANCE, even once the candidate is on main', () => {
  const p = fixtures.at('VERIFY');
  const { base, head, wt } = merge(p);
  const reviewedHead = git(p.project, 'rev-parse', 'origin/hb/task/DH-1');
  // origin/main is an old commit of this batch, not the last reviewed task-branch head.
  const receipt = {
    task: ID, type: 'verify', node: 'host', run: 'run-stale', role: 'coordinator', actor: { kind: 'agent', id: 'claude:coord', host: 'claude', model: 'unknown', session: 'run-stale' },
    integration: 'main', integrated: head, reviewedHead: base, range: { base, head }, checks: [{ name: 'test', command: 'x', exitCode: 0, durationMs: 1, outputSha256: 'a'.repeat(64) }],
  };
  task(p.project, ['record-batch', '--file', writeJsonFile(tmp(), 'stale.json', { message: 'Record integrate', receipts: [receipt] }), '--json'], { as: 'claude:coord' });
  git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(p.project, 'fetch', '-q', 'origin');
  const status = task(p.project, ['status', ID, '--json']);
  assert.equal(status.stage, 'VERIFY');
  assert.match(status.gates.find((g) => g.into === 'ACCEPTANCE').reasons.join(), new RegExp(`verify must name the last reviewed task-branch head ${reviewedHead.slice(0, 12)}, not ${base.slice(0, 12)}`));
});

// A patch that git cannot compute is a named blocking reason, not a difference, and two failures are not "the same patch".
test('integration-check blocks by name when the integrated patch cannot be computed', () => {
  const p = fixtures.at('VERIFY');
  const reviewedHead = git(p.project, 'rev-parse', 'origin/hb/task/DH-1');
  const unknown = 'f'.repeat(40);
  const res = check(p, unknown, reviewedHead);
  assert.equal(res.ok, false);
  assert.ok(res.problems.some((x) => /cannot compute the patch of the integrated range/.test(x)), res.problems.join('; '));
  // The reason carries git's own error text (DH-1713).
  assert.ok(res.problems.some((x) => /cannot compute the patch of the integrated range.*bad object ffffffffffff/.test(x)), res.problems.join('; '));
  assert.equal(res.samePatch, false);
});

test('rangeReasons: an uncomputable patch blocks on each side and on both, and is never read as a matching or differing patch', async () => {
  const { rangeReasons } = await import('../components/backlog/lib/state.mjs');
  const id = (patches) => (a, b) => (patches[`${a}..${b}`] === undefined ? 'x' : patches[`${a}..${b}`]);
  const ctx = (patches, base = null) => ({
    id: 'DH-1', ask: () => ({ isAncestor: () => true, mergeBase: () => base, patchId: id(patches), contextPatchId: id(patches) }),
    batchBaseline: 'B', reviewedHead: 'R', codeRechecks: [], implementers: new Set(), codeAdjudications: [],
  });
  const range = { base: 'T', head: 'C' };
  assert.deepEqual(rangeReasons(ctx({ 'M..R': 'p', 'T..C': 'p' }, 'M'), { reviewedHead: 'R', range }), { reasons: [], open: [], samePatch: true });
  const reviewedFails = rangeReasons(ctx({ 'B..R': null }), { reviewedHead: 'R', range });
  assert.ok(reviewedFails.reasons.some((x) => /cannot compute the patch of the reviewed range B\.\.R/.test(x)));
  assert.equal(reviewedFails.samePatch, false);
  const integratedFails = rangeReasons(ctx({ 'T..C': null }), { reviewedHead: 'R', range });
  assert.ok(integratedFails.reasons.some((x) => /cannot compute the patch of the integrated range/.test(x)));
  const both = rangeReasons(ctx({ 'B..R': null, 'T..C': null }), { reviewedHead: 'R', range });
  assert.equal(both.reasons.filter((x) => /cannot compute the patch/.test(x)).length, 2);
  assert.equal(both.reasons.some((x) => /differs/.test(x)), false);
  assert.equal(both.samePatch, false);
  assert.deepEqual(rangeReasons(ctx({ 'B..R': 'p', 'T..C': 'p' }), { reviewedHead: 'R', range }), { reasons: [], open: [], samePatch: true });
  assert.ok(rangeReasons(ctx({ 'B..R': 'p', 'T..C': 'q' }), { reviewedHead: 'R', range }).reasons.some((x) => /differs from the reviewed one/.test(x)));
});

test('integration fence is a launch-specific child with the same ledger tree and does not update the ref', () => {
  const p = fixtures.at('VERIFY');
  const base = git(p.project, 'rev-parse', 'origin/hb/backlog');
  const fence = task(p.project, ['integration-fence', '--base', base, '--attempt', '1234567890abcdef', '--json']).fence;
  assert.equal(git(p.project, 'rev-parse', `${fence}^`), base);
  assert.equal(git(p.project, 'rev-parse', `${fence}^{tree}`), git(p.project, 'rev-parse', `${base}^{tree}`));
  assert.equal(git(p.remote, 'rev-parse', 'refs/heads/hb/backlog'), base);
  const other = task(p.project, ['integration-fence', '--base', base, '--attempt', 'abcdef1234567890', '--json']).fence;
  assert.notEqual(fence, other);
});

test('reconciliation needs the launch fence as well as the candidate and tolerates a later ledger advance', async () => {
  const { fenceProof } = await import('../src/integrate.mjs');
  const p = fixtures.at('VERIFY');
  const ledger = git(p.project, 'rev-parse', 'origin/hb/backlog');
  const attempt = '1234567890abcdef';
  const fence = task(p.project, ['integration-fence', '--base', ledger, '--attempt', attempt, '--json']).fence;
  const candidate = git(p.project, 'rev-parse', 'origin/main');
  const j = { target: 'previous', intent: { ledger, fence, attempt } };
  assert.equal(fenceProof(p.project, j, 'run', candidate, candidate, ledger), null);
  assert.equal(fenceProof(p.project, j, 'run', candidate, 'other', fence), null);
  const advanced = task(p.project, ['integration-fence', '--base', fence, '--attempt', 'abcdef1234567890', '--json']).fence;
  assert.deepEqual(fenceProof(p.project, j, 'run', candidate, candidate, advanced), { run: 'run', fence, from: 'previous', to: candidate });
});

test('a stale ledger lease rejects both refs in an atomic push', () => {
  const p = fixtures.at('VERIFY');
  const { base, head } = merge(p);
  const ledger = git(p.project, 'rev-parse', 'origin/hb/backlog');
  const fence = task(p.project, ['integration-fence', '--base', ledger, '--attempt', '1234567890abcdef', '--json']).fence;
  const concurrent = task(p.project, ['integration-fence', '--base', ledger, '--attempt', 'abcdef1234567890', '--json']).fence;
  git(p.project, 'push', '-q', 'origin', `${concurrent}:refs/heads/hb/backlog`);
  assert.throws(() => git(p.project, 'push', '--atomic', 'origin', `--force-with-lease=refs/heads/main:${base}`, `--force-with-lease=refs/heads/hb/backlog:${ledger}`, `${head}:refs/heads/main`, `${fence}:refs/heads/hb/backlog`));
  assert.equal(git(p.remote, 'rev-parse', 'refs/heads/main'), base);
  assert.equal(git(p.remote, 'rev-parse', 'refs/heads/hb/backlog'), concurrent);
});
