// A reviewer's exact words (`replace` on a finding of a task's check) go into the card with `hb task edit --apply`, and a
// version that differs from the checked one by nothing else needs no second check (DH-2868).
import assert from 'node:assert/strict';
import test from 'node:test';
import { sectionHashes } from '../components/backlog/lib/format.mjs';
import { fixtures, gate, ledgerTip, run, stageOf, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
// Every read follows a write of this file at once, so none may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';

const COORD = { as: 'claude:coord', env: { HB_SESSION: 's-coord' } };
const history = (project) => task(project, ['history', '--task', 'DH-1', '--json']).history;
const show = (project) => task(project, ['show', 'DH-1', '--json']);
const version = (project) => task(project, ['status', 'DH-1', '--json']).version;
const reasons = (project) => gate(project, 'DH-1', 'READY').reasons.join('\n');
const found = (project) => task(project, ['findings', 'DH-1', '--subject', 'task', '--json']);
const offered = (project) => (found(project).exactWords?.findings ?? []).map((f) => f.finding);
const file = (data) => writeJsonFile(tmp(), 'data.json', data);
const record = (project, type, data, who = {}) => run(project, ['record', 'DH-1', type, '--file', file(data)], { as: 'codex:rev', env: { HB_SESSION: 's-rev' }, ...who });
// Records a check of the current text and returns the reference of its first finding.
const check = (project, findings, { type = 'recheck', who, ...fields } = {}) => {
  const before = new Set(history(project).map((r) => r.receipt));
  const res = record(project, type, { ...(type === 'recheck' && { subject: 'task' }), findings, ...fields }, who);
  assert.equal(res.status, 0, res.stderr);
  return `${history(project).find((r) => r.type === type && !before.has(r.receipt)).receipt}#${findings[0].id}`;
};
const grill = (project, ...findings) => check(project, findings, { type: 'grill' });
const second = { who: { as: 'codex:rev2', env: { HB_SESSION: 's-rev2' } } };
const words = (id, from, to, more = {}) => ({ id, severity: 'blocker', text: `${id} is open`, replace: [{ old: from, new: to }], ...more });
const more = (id = 'F1') => words(id, 'The change.', 'The change. And more.', { section: 'scope' });
const apply = (project, refs, args = []) => run(project, ['edit', 'DH-1', '--apply', refs, ...args], COORD);
const applied = (project, refs) => { const res = apply(project, refs); assert.equal(res.status, 0, res.stderr); };
const edit = (project, data) => task(project, ['edit', 'DH-1', '--file', file(data)], COORD);
const approve = (project) => run(project, ['ready', 'DH-1', '--channel', 'chat: approved'], { as: 'human:robert' });
const approved = (project) => { const res = approve(project); assert.equal(res.status, 0, res.stderr); assert.equal(stageOf(project, 'DH-1'), 'READY'); return res; };
const unchecked = (project, label) => { const res = approve(project); assert.notEqual(res.status, 0, label); assert.match(res.stderr, /has no recheck; unadjudicated material findings: \S+#F1/, label); };

test('a version that differs only by the words of the reviewer needs no second check', () => {
  const { project } = fixtures.tasks(1);
  grill(project, words('B1', 'The change.', 'The change, and its page.', { section: 'scope' }), words('A1', 'It works', 'It works\nThe page says how', { severity: 'should' }), { id: 'A2', severity: 'should', text: 'think of a better title' });
  const text = task(project, ['findings', 'DH-1', '--subject', 'task']);
  const [, command, list] = text.match(/hb task (edit DH-1 --apply )"([^"]+)" --as /);
  assert.equal(list, found(project).exactWords.findings.map((f) => `${f.receipt}#${f.finding}`).join(','));
  task(project, [...command.trim().split(' '), list], COORD);
  const card = show(project);
  assert.equal(card.sections.scope, 'The change, and its page.');
  assert.deepEqual(card.sections.acceptance.map((x) => x.text), ['It works', 'The page says how']);
  const now = found(project);
  assert.deepEqual([now.findings, now.advice.map((f) => f.id), now.exactWords], [[], ['A2'], null]);
  assert.doesNotMatch(approved(project).stderr, /no independent reviewer has read/);
});

test('any other word asks for the second check again', () => {
  const { project } = fixtures.tasks(1);
  applied(project, grill(project, more()));
  edit(project, { scope: 'The change. And more. Even this.' });
  unchecked(project);
  assert.deepEqual(offered(project), []);
});

test('a record is believed only when the words give the text again', () => {
  const right = { scope: 'The change. And more.' };
  // The first row is the control: the same record beside the right text counts, whoever wrote it.
  for (const [label, changes, findings, believed, before] of [
    ['the right sentence', right, (ref) => [ref], true],
    ['another sentence', { scope: 'The change. And less.' }, (ref) => [ref]],
    ['a changed path beside it', { ...right, paths: ['src/other'] }, (ref) => [ref]],
    ['an empty list', right, () => []],
    ['the finding twice in one record', { scope: 'The change. And more. And more.' }, (ref) => [ref, ref]],
    ['a check of an earlier text', right, (ref) => [ref], false, { description: 'Do DH-1 now.' }],
  ]) {
    const { project } = fixtures.tasks(1);
    const ref = grill(project, more());
    if (before) edit(project, before);
    const from = version(project);
    edit(project, changes);
    assert.equal(record(project, 'draft', { exactWords: { from, findings: findings(ref) } }, COORD).status, 0, label);
    if (believed) approved(project); else unchecked(project, label);
  }
  const { project } = fixtures.tasks(1);
  const ref = grill(project, more());
  applied(project, `${ref},${ref}`);
  assert.equal(show(project).sections.scope, 'The change. And more.');
  const from = version(project);
  assert.match(apply(project, ref).stderr, /no exact words/);
  edit(project, { scope: 'The change. And more. And more.' });
  assert.equal(record(project, 'draft', { exactWords: { from, findings: [ref] } }, COORD).status, 0);
  unchecked(project, 'the finding a second time in a later record');
});

test('words of the drafter are no reviewer words', () => {
  const { project } = fixtures.tasks(1);
  const refused = (ref) => {
    assert.deepEqual(offered(project), []);
    const res = apply(project, ref);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /#D1 has no exact words/);
  };
  refused(check(project, [words('D1', 'The change.', 'The change, my way.')], { type: 'grill', who: COORD }));
  // Nor when a reviewer's own hands put the first words in, which makes the reviewer the drafter of that version alone.
  const ref = grill(project, more());
  assert.equal(run(project, ['edit', 'DH-1', '--apply', ref], { as: 'codex:rev', env: { HB_SESSION: 's-rev' } }).status, 0);
  refused(check(project, [words('D1', 'And more.', 'And all I want.')], { who: COORD }));
});

test('words that do not stand once, or an outdated check, write nothing', () => {
  const p = fixtures.tasks(1);
  const { project } = p;
  const ref = grill(project, more(), { id: 'F2', severity: 'should', text: 'no words here' });
  let tip = ledgerTip(p.remote);
  const nothing = (res, reason, label) => {
    assert.notEqual(res.status, 0, label);
    assert.match(res.stderr, reason, label);
    assert.equal(ledgerTip(p.remote), tip, label);
  };
  for (const [label, finding, reason] of [
    ['words standing nowhere', words('X1', 'The chance.', 'x'), /X1.*stand 0 times/],
    ['words standing several times', words('X1', 'e', 'x'), /X1.*stand \d+ times/],
    ['words of another section', words('X1', 'It works', 'x', { section: 'scope' }), /X1.*stand 0 times/],
    ['words the pair before it took away', { ...words('X1', 'The change.', 'All.'), replace: [{ old: 'The change.', new: 'All.' }, { old: 'The change.', new: 'x' }] }, /X1.*pair 2.*stand 0 times/],
    ['a pair without new', { ...words('X1'), replace: [{ old: 'The change.' }] }, /X1.*"old" and "new"/],
    ['a blank old', words('X1', ' ', 'x'), /X1.*blank/],
    ['a blank list item', words('X1', 'It works', ''), /X1.*blank item/],
    ['section marker text', words('X1', 'The change.', 'All. <!-- AC:BEGIN -->'), /X1.*section marker/],
  ]) nothing(record(project, 'recheck', { subject: 'task', findings: [finding] }), reason, label);
  const receipt = ref.split('#')[0];
  nothing(apply(project, `${ref},${receipt}#F2`), /#F2 has no exact words/, 'a finding without words');
  nothing(apply(project, `${ref},${receipt}#F9`), /#F9 has no exact words/, 'an unknown finding');
  nothing(apply(project, ref, ['--file', file({ scope: 'x' })]), /--file or --apply/, 'a file as well');
  nothing(apply(project, ref, ['--expect-version', 'f'.repeat(64)]), /not the expected/, 'another version');
  edit(project, { description: 'Do DH-1 now.' });
  tip = ledgerTip(p.remote);
  assert.deepEqual(offered(project), []);
  nothing(apply(project, ref), /#F1 has no exact words/, 'a check of an earlier text');
});

test('only words that fit together and still count are offered', () => {
  const { project } = fixtures.tasks(1);
  const ref = grill(project, words('F1', 'The change.', 'One change.'), words('F2', 'The change.', 'A change.'));
  const receipt = ref.split('#')[0];
  assert.deepEqual(offered(project), ['F1']);
  assert.match(apply(project, `${ref},${receipt}#F2`).stderr, /#F2.*stand 0 times/);
  task(project, ['record', 'DH-1', 'adjudication', '--file', file({ subject: 'task', dispositions: [{ receipt, finding: 'F1', disposition: 'rejected', note: 'no' }] })], COORD);
  assert.deepEqual(offered(project), ['F2']);
  assert.match(apply(project, ref).stderr, /#F1 has no exact words.*rejected/);
  applied(project, `${receipt}#F2`);
  approved(project);
});

test('words of two reviewers of one version, put in one after the other', () => {
  const { project } = fixtures.tasks(1);
  const taskVersion = version(project);
  applied(project, grill(project, more()));
  const ref = check(project, [words('G1', 'It works', 'It works well')], { taskVersion, ...second });
  assert.deepEqual(offered(project), ['G1']);
  applied(project, ref);
  approved(project);
});

test('words of a check of the text that already holds a reviewer\'s words', () => {
  const { project } = fixtures.tasks(1);
  applied(project, grill(project, more()));
  const ref = check(project, [words('G1', 'And more.', 'And enough.')], second);
  assert.deepEqual(offered(project), ['G1']);
  applied(project, ref);
  assert.equal(show(project).sections.scope, 'The change. And enough.');
  approved(project);
});

test('a path correction before and after keeps the proof', () => {
  const { project } = fixtures.tasks(1);
  const ref = grill(project, more());
  task(project, ['paths', 'DH-1', 'src/before'], COORD);
  assert.deepEqual(offered(project), ['F1']);
  applied(project, ref);
  task(project, ['paths', 'DH-1', 'src/after'], COORD);
  assert.doesNotMatch(approved(project).stderr, /no independent reviewer has read/);
});

test('a settled blocker stays settled, and an accepted one is done', () => {
  // One reviewer's result of a refinement round, as the workflow records it.
  const round = (project, n, findings, extra = {}) => task(project, ['record-batch', '--file', file({ receipts: [{
    type: n === 1 ? 'grill' : 'recheck', ...(n > 1 && { subject: 'task' }), task: 'DH-1', run: 'run-1', node: `grill-risk-r${n}`, role: 'reviewer', round: n,
    actor: { kind: 'agent', id: `archon:run-1:grill-risk-r${n}`, host: 'archon', model: 'unknown', session: 'run-1' }, taskVersion: version(project), findings, ...extra,
  }] })], COORD);
  const blocker = (more) => ({ id: 'S1', severity: 'blocker', text: 'S1 is open', ...more });
  // The round settled S1 for the starting version itself, or, once another section was edited, through the unchanged
  // section S1 cites. Both stay so when the words change that section.
  for (const later of [false, true]) {
    const { project } = fixtures.tasks(1);
    round(project, 1, [blocker(later && { section: 'scope' })]);
    edit(project, { description: 'Do DH-1 again.' });
    round(project, 2, [], { rechecked: ['run:run-1:grill-risk-r1#S1'], ...(later && { sections: sectionHashes({ sections: show(project).sections, meta: {} }) }) });
    if (later) edit(project, { description: 'Do DH-1 once more.' });
    const ref = check(project, [more()]);
    assert.deepEqual(found(project).findings.map((f) => f.finding), ['F1']);
    applied(project, ref);
    assert.deepEqual(found(project).findings, [], `an edit of another section between them: ${later}`);
    approved(project);
  }

  const { project } = fixtures.tasks(1);
  const ref = grill(project, more());
  task(project, ['record', 'DH-1', 'adjudication', '--file', file({ subject: 'task', dispositions: [{ receipt: ref.split('#')[0], finding: 'F1', disposition: 'accepted', note: 'yes' }] })], COORD);
  const target = () => task(project, ['recheck-target', 'DH-1', '--subject', 'task', '--json']);
  assert.equal(target().work, true);
  assert.deepEqual(offered(project), ['F1']);
  applied(project, ref);
  const { work, findings, uncovered } = target();
  assert.deepEqual({ work, findings, uncovered }, { work: false, findings: [], uncovered: false });
  assert.doesNotMatch(reasons(project), /recheck|finding/);
  approved(project);
});
