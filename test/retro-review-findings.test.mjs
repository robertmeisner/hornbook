// DH-2927: hornbook-retro's evidence step reads the blockers of the period's reviews from the receipts at the ledger commit.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const SCRIPT = path.resolve(import.meta.dirname, '../components/workflows/.shared/retro-evidence.mjs');
const project = path.join(TEST_TMP, 'project');
const git = (...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

// One history row and its receipt file; `body` is the receipt's findings, or its raw text for a damaged one.
const row = (task, at, body, type = 'review') => {
  const receipt = `receipts/${task}/${type}.json`;
  fs.mkdirSync(path.join(project, path.dirname(receipt)), { recursive: true });
  fs.writeFileSync(path.join(project, receipt), typeof body === 'string' ? body : JSON.stringify({ at, findings: body }));
  return { task, type, at, outcome: 'changes', receipt };
};
const finding = (text, severity = 'blocker') => ({ id: 'M1', severity, text });
const minute = (i) => new Date(Date.parse('2026-11-10T00:00:00Z') + i * 60000).toISOString();

fs.mkdirSync(project);
git('init', '-q');
// 61 blockers in 60 reviews of the week ending 2026-11-14, oldest first. "é" is two bytes, so sizes in bytes and characters differ.
const LONG = 'é'.repeat(400);
const inside = Array.from({ length: 60 }, (_, i) => row(`DH-${i + 1}`, minute(i),
  i === 59 ? [finding(LONG), finding('lower', 'should'), finding('second')] : [finding(`é fault ${i + 1}`)]));
const before = row('DH-70', '2026-11-07T23:59:59.000Z', [finding('too early')]);
const taskText = row('DH-71', minute(70), [finding('a task text')], 'grill');
const calm = row('DH-72', minute(72), [finding('advice', 'should')]);
const damaged = row('DH-73', minute(73), '{"findings": [');
const noList = row('DH-74', minute(74), '{}');
git('add', '.');
git('commit', '-qm', 'ledger');
const ledger = git('rev-parse', 'HEAD');

// Stands in for hb: it answers `task history` from the file beside it and no other command.
const STUB = path.join(TEST_TMP, 'hb-history.mjs');
fs.writeFileSync(STUB, `import fs from 'node:fs';
if (process.argv[2] !== 'task' || process.argv[3] !== 'history') process.exit(1);
process.stdout.write(fs.readFileSync(new URL('history.json', import.meta.url)));
`);

function gather(history) {
  const file = path.join(TEST_TMP, 'history.json');
  fs.rmSync(file, { force: true });
  if (history) fs.writeFileSync(file, JSON.stringify(history));
  const out = fs.mkdtempSync(path.join(TEST_TMP, 'out-'));
  const r = spawnSync(process.execPath, [SCRIPT, 'gather', out, '--end', '2026-11-14', '--days', '7', '--project', project],
    { encoding: 'utf8', env: { ...process.env, HB_CLI: STUB }, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return { stdout: r.stdout, ...JSON.parse(fs.readFileSync(path.join(out, 'evidence.json'), 'utf8')) };
}

test('the current period counts every blocker of its reviews and lists the newest 60 with task, date and 300 characters', () => {
  const { current, previous, sources, definitions } = gather({ ledger, history: [before, ...inside, taskText, calm] });
  const { total, newest } = current.reviewBlockers;
  assert.equal(total, 61);
  assert.equal(newest.length, 60);
  assert.deepEqual(newest.slice(0, 3), [
    { task: 'DH-60', at: minute(59), text: LONG.slice(0, 300) }, { task: 'DH-60', at: minute(59), text: 'second' },
    { task: 'DH-59', at: minute(58), text: 'é fault 59' },
  ]);
  assert.equal(newest.at(-1).task, 'DH-2', 'the oldest is counted and not listed');
  assert.equal('reviewBlockers' in previous, false);
  assert.equal(sources.reviewReceipts.read, true);
  assert.ok(definitions.reviewBlockers);
});

test('reviews that cannot be read leave the field null and name why, and the step still ends well', () => {
  const gone = '0'.repeat(40);
  const cases = [
    ['a ledger commit that is missing', { ledger: gone, history: inside }, new RegExp(`${inside[0].receipt}.*${gone}`)],
    ['a missing receipt', { ledger, history: [inside[0], { ...calm, receipt: 'receipts/none.json' }] }, /receipts\/none\.json/],
    ['a damaged receipt', { ledger, history: [inside[0], damaged] }, new RegExp(damaged.receipt)],
    ['a receipt without a list of findings', { ledger, history: [noList] }, new RegExp(noList.receipt)],
  ];
  for (const [name, history, why] of cases) {
    const { current, sources, stdout } = gather(history);
    assert.equal(current.reviewBlockers, null, name);
    assert.equal(sources.reviewReceipts.read, false, name);
    assert.match(sources.reviewReceipts.error, why, name);
    assert.match(stdout, /not read:.*reviewReceipts/, name);
  }
  const unread = gather(null);
  assert.equal(unread.current.reviewBlockers, null);
  assert.equal(unread.sources.taskHistory.read, false);
  assert.ok(unread.sources.taskHistory.error);
});

test('a period without a blocker reads as none, with or without a review', () => {
  for (const history of [[calm], [before]]) assert.deepEqual(gather({ ledger, history }).current.reviewBlockers, { total: 0, newest: [] });
  // Without a review in the period no Git runs, so a ledger commit that is missing does not matter.
  assert.deepEqual(gather({ ledger: '0'.repeat(40), history: [before] }).current.reviewBlockers, { total: 0, newest: [] });
});
