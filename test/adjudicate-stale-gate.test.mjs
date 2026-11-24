// DH-129: the adjudication final gate reloads the ledger and refuses a run whose task paused or whose version or
// open findings changed while it proposed. Confirmation keeps its own authoritative recheck for later changes.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import { clone, commitOnTaskBranch, fixtures, git, refine, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const status = (p, id = 'DH-1') => task(p, ['status', id, '--json']);
const history = (p, id = 'DH-1') => task(p, ['history', '--task', id, '--json']).history;
const gateRun = (p, args, input) => spawnSync(process.execPath, [GATE, ...args], { cwd: p, encoding: 'utf8', input, windowsHide: true });
const final = (p, prop) => gateRun(p, ['check-adjudication', prop.art]);
// The final gate knows no route and one subject: both save nodes write proposal.json and final-gate reads it.
const accept = (f) => ({ disposition: 'accepted', reason: 'the finding is right', evidence: [`evidence/${f.receipt}`] });

function grill(p, findings, as = 'claude:reviewer') {
  task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings })], { as, env: { HB_SESSION: `s-${as}` } });
  return history(p).filter((r) => r.type === 'grill').at(-1).receipt;
}

// The in-run part of the workflow without a provider: load-findings, then the proposer's output through save-adjudication.
function propose(p, subject, run, decide = accept, id = 'DH-1') {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-adj-'));
  const art = path.join(root, 'artifacts/runs', run);
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run }));
  const load = gateRun(p, ['load-findings', art, id, subject]);
  if (load.status !== 0) return { load };
  const selection = JSON.parse(fs.readFileSync(path.join(art, 'selection.json'), 'utf8'));
  const res = gateRun(p, ['save-adjudication', art], JSON.stringify({ findings: selection.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, ...decide(f) })) }));
  const file = path.join(art, 'proposal.json');
  const bytes = fs.existsSync(file) ? fs.readFileSync(file) : null;
  return { run, root, art, selection, res, file, bytes, digest: bytes && sha(bytes) };
}

const confirm = (p, prop, as = 'claude:coord', { subject = 'task', fail = false } = {}) => task(p, ['adjudicate', 'DH-1', '--run', prop.run, '--subject', subject, '--proposal', prop.file, '--digest', prop.digest, '--artifacts', prop.art, '--json'], { as, fail });

// Claims DH-1 after a task adjudication and PO approval, commits once and records a batch review.
function toReview(p, findings) {
  const prop = propose(p, 'task', 'ready-run');
  confirm(p, prop);
  task(p, ['ready', 'DH-1', '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
  task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
  const base = status(p).batchBaseline;
  const head = commitOnTaskBranch(p, 'DH-1');
  task(p, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base, head, findings })], { as: 'claude:reviewer' });
  return head;
}

// A receipt blob edited in place on a disposable clone's ledger: same receipt path, a different source hash.
let edits = 0;
function editReceipt(p, receipt) {
  const c = clone(p.root, p.remote, `edit-${++edits}`);
  git(c, 'fetch', '-q', 'origin');
  git(c, 'checkout', '-q', '-B', 'hb/backlog', 'origin/hb/backlog');
  const file = path.join(c, receipt);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.findings[0].text += ' (edited)';
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  git(c, 'add', receipt);
  git(c, 'commit', '-qm', 'edit the source receipt');
  git(c, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
}

const failed = (r) => {
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /GATE FAILED: /, r.stderr);
  return r.stderr;
};

describe('adjudication final gate', () => {
  test('a finding recorded while proposing fails with its receipt and id, and confirmation still refuses later', () => {
    const { project: p } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const prop = propose(p, 'task', 'run-1');
    assert.equal(prop.res.status, 0, prop.res.stderr);
    assert.equal(final(p, prop).status, 0, 'an unchanged selection passes');
    const receipt = grill(p, [{ id: 'F2', severity: 'blocker', text: 'b' }]);
    const err = failed(final(p, prop));
    assert.ok(err.includes(`added ${receipt}#F2`), err);
    assert.match(err, /run hornbook-adjudicate again/i);
    // The confirmation rereads the ledger, so it stays the authority after the final gate.
    assert.match(confirm(p, prop, 'claude:coord', { fail: true }), /stale/);
  });

  test('a removed finding fails naming it', () => {
    const { project: p } = fixtures.tasks(1);
    const receipt = grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }, { id: 'F2', severity: 'blocker', text: 'b' }]);
    const prop = propose(p, 'task', 'run-1');
    assert.equal(prop.res.status, 0, prop.res.stderr);
    task(p, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'a.json', { subject: 'task', dispositions: [{ receipt, finding: 'F2', disposition: 'rejected', note: 'n/a' }] })], { as: 'claude:coord' });
    const err = failed(final(p, prop));
    assert.ok(err.includes(`removed ${receipt}#F2`), err);
    assert.match(err, /run hornbook-adjudicate again/i);
  });

  test('a changed source hash fails naming it', () => {
    const fx = fixtures.tasks(1);
    const receipt = grill(fx.project, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const prop = propose(fx.project, 'task', 'run-1');
    assert.equal(prop.res.status, 0, prop.res.stderr);
    editReceipt(fx, receipt);
    const err = failed(final(fx.project, prop));
    assert.ok(err.includes(`changed source hash ${receipt}#F1`), err);
    assert.match(err, /run hornbook-adjudicate again/i);
  });

  test('a changed task version fails with retry guidance', () => {
    const { project: p } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const prop = propose(p, 'task', 'run-1');
    assert.equal(prop.res.status, 0, prop.res.stderr);
    refine(p, 'DH-1', 'claude:coord', { description: 'Rewritten while the run was proposing.' });
    const err = failed(final(p, prop));
    assert.match(err, /task version/);
    assert.match(err, /run hornbook-adjudicate again/i);
  });

  test('a paused task fails with resume guidance', () => {
    const { project: p } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const prop = propose(p, 'task', 'run-1');
    assert.equal(prop.res.status, 0, prop.res.stderr);
    task(p, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    const err = failed(final(p, prop));
    assert.match(err, /DH-1 is paused/);
    assert.match(err, /Resume the task and run hornbook-adjudicate again/);
  });

  test('a fetch or findings read failure fails the gate clearly', () => {
    const fx = fixtures.tasks(1);
    const p = fx.project;
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const prop = propose(p, 'task', 'run-1');
    assert.equal(prop.res.status, 0, prop.res.stderr);
    const url = git(p, 'remote', 'get-url', 'origin');
    try {
      git(p, 'remote', 'set-url', 'origin', path.join(fx.root, 'missing'));
      assert.match(failed(final(p, prop)), /GATE FAILED: cannot fetch/);
    } finally {
      git(p, 'remote', 'set-url', 'origin', url);
    }
    // A fetch that succeeds but leaves no ledger to read is a read failure, not a pass.
    git(fx.remote, 'update-ref', '-d', 'refs/heads/hb/backlog');
    git(p, 'update-ref', '-d', 'refs/remotes/origin/hb/backlog');
    assert.match(failed(final(p, prop)), /GATE FAILED: cannot load findings for DH-1/);
  });

  test('unchanged findings after an unrelated ledger write pass for both subjects', () => {
    const { project: p } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const prop = propose(p, 'task', 'task-run');
    assert.equal(prop.res.status, 0, prop.res.stderr);
    task(p, ['new', 'Unrelated task'], { as: 'claude:coord' });
    assert.equal(final(p, prop).status, 0, 'the task subject passes after an unrelated write');
    // The code subject goes through the same final gate.
    const p2 = fixtures.tasks(1).project;
    grill(p2, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const head = toReview(p2, [{ id: 'R1', severity: 'blocker', text: 'breaks' }]);
    const code = propose(p2, 'code', 'code-run', () => ({ disposition: 'rejected', reason: 'x.txt is fine', evidence: [`${head}:src/x.txt:1`] }));
    assert.equal(code.res.status, 0, code.res.stderr);
    assert.equal(final(p2, code).status, 0, 'an unchanged code selection passes');
    task(p2, ['new', 'Another unrelated task'], { as: 'claude:coord' });
    assert.equal(final(p2, code).status, 0, 'the code subject passes after an unrelated write');
    task(p2, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r2.json', { base: status(p2).batchBaseline, head, findings: [{ id: 'R1', severity: 'blocker', text: 'breaks' }, { id: 'R2', severity: 'blocker', text: 'also breaks' }] })], { as: 'claude:reviewer' });
    assert.ok(failed(final(p2, code)).includes('#R2'), 'a new code finding fails the same gate');
  });
});
