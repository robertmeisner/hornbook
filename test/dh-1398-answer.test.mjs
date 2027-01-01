// DH-1407 (split from DH-1398): `hb task answer` ticks one Open Questions line with its decision, and a split child
// carries the parent's answered questions in its Implementation Notes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { childTask } from '../components/backlog/lib/split.mjs';
import { parseTask } from '../components/backlog/lib/format.mjs';
import { fixtures, ledgerTip, run, task, taskPath } from './backlog-helpers.mjs';

const NOW = '2026-12-03T09:00:00.000Z';
const QUESTIONS = '\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n- [ ] Which store?\n- [ ] Which port?\n<!-- SECTION:HB_QUESTIONS:END -->\n';

// Adds two open questions to DH-1 and saves them; Open Questions is not normative, so the version stays.
function withQuestions(p) {
  const file = taskPath(p.project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\n*$/, '\n') + QUESTIONS);
  task(p.project, ['save', 'DH-1'], { as: 'claude:coord' });
  return p;
}
const questions = (project) => task(project, ['show', 'DH-1', '--json']).sections.questions.split('\n').filter(Boolean);
const answer = (project, n, as, extra = []) => run(project, ['answer', 'DH-1', '--question', String(n), '--decision', 'x', '--now', NOW, ...extra], { as });

test('answer ticks only the asked question with its decision, and refuses a repeat, an unknown number and an outside actor, writing nothing', () => {
  const p = withQuestions(fixtures.tasks(1));
  const res = answer(p.project, 2, 'claude:coord');
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(questions(p.project), ['- [ ] Which store?', '- [x] Which port? - decision (claude:coord, 2026-12-03): x']);
  const tip = ledgerTip(p.remote);
  for (const [n, as, why] of [[2, 'claude:coord', /question 2 of DH-1 is already answered/], [3, 'claude:coord', /DH-1 has no question 3/], [1, 'codex:w1', /codex:w1 may not answer DH-1's questions/]]) {
    const r = answer(p.project, n, as);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, why);
  }
  assert.equal(ledgerTip(p.remote), tip);
  assert.equal(questions(p.project)[0], '- [ ] Which store?');
});

test('a person\'s decision adds their words to the line, and an actor who is not the coordinator may not record them', () => {
  const p = withQuestions(fixtures.tasks(1));
  const said = ['--person', 'human:robert', '--words', 'use 8080 as on /shop/cart', '--source', 'chat 2026-12-03'];
  const tip = ledgerTip(p.remote);
  const refused = answer(p.project, 2, 'human:robert', said);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /limit \(a\)/);
  assert.equal(ledgerTip(p.remote), tip);
  const res = answer(p.project, 2, 'claude:coord', said);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /^note: hb saved --words as: use 8080 as on <path>$/m);
  assert.equal(questions(p.project)[1], '- [x] Which port? - decision (claude:coord, 2026-12-03): x; human:robert said "use 8080 as on <path>" (chat 2026-12-03)');
  const second = run(p.project, ['answer', 'DH-1', '--question', '1', '--decision', 'ask noreply@example.com/shop/cart'], { as: 'claude:coord' });
  assert.equal(second.status, 0, second.stderr);
  assert.match(questions(p.project)[0], /ask <email><path>$/);
  assert.match(second.stderr, /^note: hb saved --decision as: ask <email><path>$/m);
});

test('answer refuses a paused task and writes nothing', () => {
  const p = withQuestions(fixtures.tasks(1));
  task(p.project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
  const tip = ledgerTip(p.remote);
  const r = answer(p.project, 1, 'claude:coord');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /DH-1 is paused/);
  assert.equal(ledgerTip(p.remote), tip);
});

test('on a READY task the version, stage and READY approval stay, and the file parses with the unchanged parser', () => {
  const p = withQuestions(fixtures.ready());
  const status = () => task(p.project, ['status', 'DH-1', '--json']);
  const approvals = () => task(p.project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'po-decision' || r.type === 'ready').map((r) => r.receipt);
  const before = status();
  const approved = approvals();
  assert.equal(before.stage, 'READY');
  assert.ok(approved.length);
  const res = answer(p.project, 1, 'claude:coord');
  assert.equal(res.status, 0, res.stderr);
  const after = status();
  assert.deepEqual([after.version, after.stage, approvals()], [before.version, before.stage, approved]);
  const parsed = parseTask(fs.readFileSync(taskPath(p.project, 'DH-1'), 'utf8'));
  assert.deepEqual(parsed.sections.questions.split('\n').filter(Boolean), ['- [x] Which store? - decision (claude:coord, 2026-12-03): x', '- [ ] Which port?']);
});

const DRAFT = `---
id: DH-9.1
title: Child
status: REFINING
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Do it.
<!-- SECTION:DESCRIPTION:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Draft note.
<!-- SECTION:NOTES:END -->
`;
const parent = (lines) => `---\nid: DH-9\ntitle: Parent\n---\n\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n${lines.join('\n')}\n<!-- SECTION:HB_QUESTIONS:END -->\n`;
const childNotes = (parentRaw) => parseTask(childTask(DRAFT, { id: 'DH-10', parent: 'DH-9', ordinal: 10, ids: ['DH-10'], parentRaw }).text).sections.notes;

test('childTask copies each answered parent question with its decision into the child\'s notes, and nothing when none is answered', () => {
  const answered = '- [x] Which port? - decision (claude:coord, 2026-12-03): 8080';
  assert.equal(childNotes(parent(['- [ ] Which store?', answered])), `Draft note.\n- Answered on parent DH-9: Which port? - decision (claude:coord, 2026-12-03): 8080`);
  assert.equal(childNotes(parent(['- [ ] Which store?'])), 'Draft note.');
});
