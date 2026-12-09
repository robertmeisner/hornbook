// DH-1548: hb task evidence keeps chosen text files with a task on the ledger, under evidence/<id>/<sha256>, so a decision
// can cite them after the scratch copy is gone; oversized, invalid, sensitive or unauthorised adds write nothing.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { readsOnly } from '../src/session.mjs';
import { fixtures, ledgerTip, run, task, tmp } from './backlog-helpers.mjs';

const dir = tmp();
let n = 0;
// A file of these bytes in this file's own folder.
const put = (content, name = `e${n++}.txt`) => { const f = path.join(dir, name); fs.writeFileSync(f, content); return f; };
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
// A refusal: exit 1, and the ledger tip unchanged.
function refused(p, args, as = 'claude:coord') {
  const before = ledgerTip(p.remote);
  const res = run(p.project, args, { as });
  assert.equal(res.status, 1, `expected a refusal of ${args.join(' ')}; got ${res.status}: ${res.stdout}${res.stderr}`);
  assert.equal(ledgerTip(p.remote), before, 'a refused add moved the ledger');
  return res;
}

test('retained evidence reads back after its source is removed', () => {
  const p = fixtures.claimed();
  const bytes = Buffer.from('rerun of test/x.test.mjs\nété: 12 passed\r\nno trailing newline');
  const file = put(bytes, 'rerun.log');
  const digest = sha(bytes);
  const added = task(p.project, ['evidence', 'DH-1', '--file', file], { as: 'claude:coord' });
  assert.match(added, new RegExp(`evidence/DH-1/${digest}`));
  fs.rmSync(file);
  const shown = run(p.project, ['evidence', 'DH-1', '--show', digest]);
  assert.equal(shown.status, 0, shown.stderr);
  assert.ok(Buffer.from(shown.stdout, 'utf8').equals(bytes), 'show prints the exact bytes');
  const { evidence } = task(p.project, ['evidence', 'DH-1', '--json']);
  assert.equal(evidence.length, 1);
  assert.deepEqual({ ...evidence[0], date: typeof evidence[0].date }, { reference: `evidence/DH-1/${digest}`, name: 'rerun.log', bytes: bytes.length, sha256: digest, actor: 'claude:coord', date: 'string' });
  // A digest the task has not retained is refused.
  assert.equal(run(p.project, ['evidence', 'DH-1', '--show', 'a'.repeat(64)]).status, 1);
  // DoD #4: the ledger holding the receipt and blob verifies.
  const verified = task(p.project, ['verify', '--json']);
  assert.deepEqual(verified.problems, []);
  assert.ok(!verified.warnings.some((w) => /evidence/.test(w)), verified.warnings.join('\n'));
});

test('oversized evidence is refused', () => {
  const p = fixtures.claimed();
  const big = refused(p, ['evidence', 'DH-1', '--file', put('a'.repeat(257 * 1024), 'big.txt')]);
  assert.match(big.stderr, /big\.txt/);
  assert.match(big.stderr, /256 KiB/);
  const files = Array.from({ length: 5 }, (_, i) => put(`${i}`.repeat(250 * 1024), `part${i}.txt`));
  const call = refused(p, ['evidence', 'DH-1', ...files.flatMap((f) => ['--file', f])]);
  assert.match(call.stderr, /1 MiB/);
  assert.match(call.stderr, /part\d\.txt/);
});

test('invalid evidence is refused', () => {
  const p = fixtures.claimed();
  const target = put('fine\n', 'target.txt');
  const link = path.join(dir, 'link.txt');
  fs.symlinkSync(target, link);
  const folder = path.join(dir, 'folder');
  fs.mkdirSync(folder);
  const cases = [path.join(dir, 'missing.txt'), folder, link, put(Buffer.from([0x61, 0xff, 0xfe, 0x0a]), 'latin.txt')];
  for (const file of cases) {
    const res = refused(p, ['evidence', 'DH-1', '--file', file]);
    assert.match(res.stderr, new RegExp(path.basename(file).replace('.', '\\.')), res.stderr);
  }
});

test('sensitive evidence is refused without its value', () => {
  const p = fixtures.claimed();
  const token = `gh${'p'}_${'Q7'.repeat(18)}`;
  const res = refused(p, ['evidence', 'DH-1', '--file', put(`first line\nsecond line\nauth uses ${token} here\n`, 'secret.log')]);
  assert.match(res.stderr, /secret\.log/);
  assert.match(res.stderr, /line 3/);
  assert.match(res.stderr, /credential/);
  assert.ok(!`${res.stdout}${res.stderr}`.includes(token), 'the refusal printed the token');
});

test("only the task's coordinator, PO, owner or their delegate may add", () => {
  const p = fixtures.claimed();
  const file = put('a rerun log\n', 'payload.txt');
  // codex:w1 holds the claim, so it is the implementer and nothing else.
  const res = refused(p, ['evidence', 'DH-1', '--file', file], 'codex:w1');
  assert.match(res.stderr, /codex:w1/);
  const payload = put(JSON.stringify({ files: [{ name: 'payload.txt', bytes: 12, sha256: sha('a rerun log\n') }] }), 'payload.json');
  const record = refused(p, ['record', 'DH-1', 'evidence', '--file', payload]);
  assert.match(record.stderr, /hb task evidence/);
});

test('evidence list and show are reads for an unoriented session; an add is a write', () => {
  assert.equal(readsOnly('task', ['evidence', 'DH-1']), true);
  assert.equal(readsOnly('task', ['evidence', 'DH-1', '--json']), true);
  assert.equal(readsOnly('task', ['evidence', 'DH-1', '--show', 'a'.repeat(64)]), true);
  assert.equal(readsOnly('task', ['evidence', 'DH-1', '--file', 'x.log']), false);
});
