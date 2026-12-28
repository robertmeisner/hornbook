// DH-2701: hb task record refuses a grill, recheck or review whose words no gate counts, and an old finding with such a
// word is listed as advice.
import assert from 'node:assert/strict';
import test from 'node:test';
import { commitOnTaskBranch, fixtures, git, importCommits, ledgerTip, receiptFile, run, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Cases put receipts on the remote ledger and read them at once, so no read may reuse a fetch (DH-1251).
process.env.HB_FETCH_WINDOW = '0';

const REVIEWER = 'claude:reviewer';
const finding = (id, severity) => ({ id, severity, text: `${id} loses data` });

// A claimed task at REVIEW, with one commit on its branch.
function atReview() {
  const { project, remote } = fixtures.claimed();
  const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  const head = commitOnTaskBranch(project, 'DH-1');
  const record = (type, data) => run(project, ['record', 'DH-1', type, '--file', writeJsonFile(tmp(), 'r.json', data)], { as: REVIEWER });
  const recorded = (type, data) => { const r = record(type, data); assert.equal(r.status, 0, `${JSON.stringify(data)}: ${r.stderr}`); };
  const refused = (type, data, words) => {
    const tip = ledgerTip(remote);
    const r = record(type, data);
    assert.equal(r.status, 1, `${type} ${JSON.stringify(data)}: ${r.stdout}`);
    for (const word of words) assert.ok(r.stderr.includes(word), `${word} in: ${r.stderr}`);
    assert.equal(ledgerTip(remote), tip, 'nothing was written');
    assert.equal(stageOf(project, 'DH-1'), 'REVIEW');
  };
  return { project, remote, base, head, recorded, refused };
}

test('a finding with an unknown severity is refused and nothing is recorded', () => {
  const { base, head, recorded, refused } = atReview();
  const kinds = [['review', { base, head }], ['grill', {}], ['recheck', { subject: 'task' }], ['recheck', { subject: 'code', head }]];
  for (const [type, fields] of kinds) {
    for (const word of ['major', 'Blocker']) refused(type, { ...fields, findings: [finding('K1', 'nit'), finding('F1', word)] }, ['F1', `"${word}"`, 'blocker, should or nit']);
    if (type !== 'recheck') for (const bad of [{ body: 'wrong field' }, { text: ' \t' }, { text: 42 }]) {
      refused(type, { ...fields, findings: [finding('K1', 'nit'), { id: 'F2', severity: 'should', ...bad }] }, ['F2', 'text', 'nonblank string']);
    }
  }
  // A blocker on the text of a claimed task is refused for its stage, so the task kinds take it before the claim: the
  // fixture's own grill holds one.
  for (const [type, fields] of kinds) recorded(type, { ...fields, findings: [...('head' in fields ? ['blocker'] : []), 'should', 'nit'].map((word) => finding(word, word)) });
});

test('a verdict other than approve needs something that holds the task back', () => {
  const { project, base, head, recorded, refused } = atReview();
  const review = { base, head, findings: [] };
  const should = [finding('S1', 'should')];
  for (const findings of [[], should]) refused('review', { ...review, verdict: 'changes', findings }, ['"changes"', 'as a blocker', 'approve']);
  recorded('review', { ...review, verdict: 'changes', findings: [finding('B1', 'blocker')] });
  const source = task(project, ['findings', 'DH-1', '--subject', 'code', '--json']).findings[0].receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'a.json', { subject: 'code', dispositions: [{ receipt: source, finding: 'B1', disposition: 'accepted' }] })], { as: 'claude:coord' });
  recorded('review', review);
  recorded('review', { ...review, verdict: 'Approve', findings: should });
  const newer = commitOnTaskBranch(project, 'DH-1');
  const recheck = (result) => ({ subject: 'code', head: newer, verdict: 'changes', findings: [], coverage: [{ receipt: source, finding: 'B1', result }] });
  refused('recheck', recheck('resolved'), ['"changes"', 'as a blocker', 'approve']);
  recorded('recheck', recheck('unresolved'));
});

test('an old finding with an unknown severity is listed and marked', () => {
  const { project, remote, base, head } = atReview();
  const { version } = task(project, ['status', 'DH-1', '--json']);
  const [review, grill] = [['review', { base, head, findings: [finding('C1', 'major')] }], ['grill', { taskVersion: version, findings: [finding('T1', 'major')] }]]
    .map(([type, fields], n) => receiptFile('DH-1', type, REVIEWER, n, fields, 'reviewer'));
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: Object.fromEntries([review, grill]) }]);
  assert.equal(stageOf(project, 'DH-1'), 'VERIFY');
  const findings = (subject) => String(task(project, ['findings', 'DH-1', '--subject', subject])).trim();
  assert.equal(findings('code'), `advice   ${review[0]}#C1 C1 loses data (severity "major", which no gate counts)`);
  assert.equal(findings('task'), `advice   ${grill[0]}#T1 T1 loses data (severity "major", which no gate counts)`);
  task(project, ['lesson', 'the data is copied first', '--task', 'DH-1', '--answers', `${grill[0]}#T1`], { as: 'human:robert' });
  assert.equal(findings('task'), 'no open material task findings');
  assert.deepEqual(task(project, ['status', 'DH-1', '--json']).answered.map((f) => f.id), ['T1']);
  assert.equal(stageOf(project, 'DH-1'), 'VERIFY');

  const legacy = [
    { id: 'B', severity: 'blocker', text: '  ', body: 'hidden' },
    { id: 'S', severity: 'should', text: 42 },
    { id: 'U', severity: 'major', body: 'hidden' },
  ];
  const sources = [['review', { base, head }], ['grill', { taskVersion: version }]]
    .map(([type, fields], n) => receiptFile('DH-1', type, REVIEWER, n + 2, { ...fields, findings: legacy }, 'reviewer'));
  importCommits(remote, 'refs/heads/hb/backlog', [{ files: Object.fromEntries(sources) }]);
  assert.equal(stageOf(project, 'DH-1'), 'REFINING', 'the imported task blocker reopens the READY gate');
  const { history } = task(project, ['history', 'DH-1', '--json']);
  for (const [subject, [receipt, original]] of [['code', sources[0]], ['task', sources[1]]]) {
    const plain = findings(subject);
    const result = task(project, ['findings', 'DH-1', '--subject', subject, '--json']);
    assert.ok(history.some((r) => r.receipt === receipt));
    assert.equal(git(project, 'show', `${result.ledger}:${receipt}`), original.trim());
    assert.doesNotMatch(plain + JSON.stringify(result), /hidden/);
    const [blocker] = result.findings;
    assert.deepEqual([blocker.receipt, blocker.finding, blocker.text], [receipt, 'B', '  ']);
    for (const { id } of legacy) {
      const display = id === 'B' ? blocker.displayText : result.advice.find((f) => f.receipt === receipt && f.id === id).text;
      assert.match(display, /missing.*local/i);
      assert.ok(display.includes(`${result.ledger}:${receipt}`) && display.includes(`#${id}`), display);
      if (id === 'U') assert.match(display, /severity "major", which no gate counts/);
      assert.ok(plain.includes(`${receipt}#${id} ${display}`), plain);
    }
  }
});
