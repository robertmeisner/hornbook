// DH-2359: a task at ACCEPTANCE whose unticked after-landing line names a waiting period is not offered for acceptance
// before that period has passed since its verify receipt: next-step, hb start and the backlog brief show the wait.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { advance, makeReady, run, setup, task, taskPath } from './backlog-helpers.mjs';

const OWNER = 'human:robert';
const DAY = 86400e3;
const TIMED = 'after-landing: compare seven days of metrics before the release with the first seven-day window after it';
// DH-1 waits on a timed line; DH-2's after-landing line names no period. A ticked line cannot reach a task at ACCEPTANCE
// through hb (save sets the ticks from the owner's acceptance in the ledger), so the helper's case covers it.
const LINES = { 'DH-1': `- [ ] #2 ${TIMED}`, 'DH-2': '- [ ] #2 after-landing: walk the export page on staging' };

// One project, read only by every case: the three tasks brought to ACCEPTANCE, and each one's verify receipt time.
const { project } = setup(2);
const verifyAt = {};
for (const [id, line] of Object.entries(LINES)) {
  const file = taskPath(project, id);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('- [ ] #1 It works', `- [ ] #1 It works\n${line}`));
  task(project, ['save', id, '--json'], { as: 'claude:coord' });
  makeReady(project, id);
  task(project, ['claim', id], { as: `codex:w-${id}` });
  advance(project, id, 'ACCEPTANCE');
  verifyAt[id] = Date.parse(task(project, ['history', '--task', id, '--json']).history.filter((r) => r.type === 'verify').at(-1).at);
}
const at = (id, days) => new Date(verifyAt[id] + days * DAY).toISOString();
const nextStep = (id, now) => task(project, ['next-step', id, '--json', '--now', now], { as: OWNER }).steps[0];

test('the helper reads the longest period of an unticked after-landing line and ignores the rest', async () => {
  const { afterLandingWait, periodOf } = await import('../components/backlog/lib/after-landing-wait.mjs');
  // DH-2848: only words that set a time after the landing name a wait.
  for (const [text, period, days] of [
    ['read the log after 24 hours', '24 hours', 1],
    ['after at least one day the count is lower', 'one day', 1],
    ['two days later the page still loads', 'two days', 2],
    ['an hour after the landing the queue is empty', 'an hour', 1 / 24],
    ['no later than two days after the landing', 'two days', 2],
    ['the first seven-day window after it', 'seven days', 7],
    ['the logs of the next two days', 'two days', 2],
    ['within the first week', 'one week', 7],
    ["the next day's first pump cycle", 'one day', 1],
    ['in the run logs of the first two days on the new release', 'two days', 2],
    ['after 24 hours, finds one task of the first week', '24 hours', 1],
    ['after 24 hours, and again in the first week', 'one week', 7],
  ]) assert.deepEqual(periodOf(text), { period, ms: days * DAY }, text);
  for (const text of [
    'on the weekend', 'a 48-hour soak, then a week', 'fourteen days', 'is at least two minutes shorter', 'ends in under an hour',
    'within two minutes after the start', 'ready within 4 minutes after the landing', 'for the seven days before the release',
    '1.5 hours after the landing', '1.5 days later', 'after 1.5 hours', 'with the pool on for a week',
    'finds one task of the first week by a word of its title', // DH-2937: the week is data here
  ]) assert.equal(periodOf(text), null, text);
  const items = (text, checked = false) => ({ acceptance: [{ checked, text }], dod: [{ checked: false, text: 'after-landing: two hours later' }] });
  assert.deepEqual(afterLandingWait(items(TIMED), '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z'), { line: '#1', period: 'seven days', until: '2026-12-08T00:00:00.000Z' });
  // The ticked line leaves the DoD line, whose two hours have passed by then.
  assert.equal(afterLandingWait(items(TIMED, true), '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z'), null);
  assert.deepEqual(afterLandingWait(items(TIMED, true), '2026-12-01T00:00:00Z', '2026-12-01T01:00:00Z'), { line: 'DoD #1', period: 'two hours', until: '2026-12-01T02:00:00.000Z' });
  assert.equal(afterLandingWait(items(`see ${TIMED}`), '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z'), null);
  assert.equal(afterLandingWait(items(TIMED), null, '2026-12-02T00:00:00Z'), null);
});

test('a timed after-landing line holds the accept step', () => {
  const step = nextStep('DH-1', at('DH-1', 1));
  const text = step.lines.join('\n');
  assert.equal(step.mine, false);
  assert.match(text, /#2/);
  assert.match(text, /seven days/);
  assert.ok(text.includes(at('DH-1', 7)), text);
  assert.doesNotMatch(text, /hb task accept/);
});

// The ticked line is the helper case's: a ticked timed line waits for nothing.
test('an ended, ticked or untimed after-landing line keeps the accept step', () => {
  for (const [id, days] of [['DH-1', 8], ['DH-2', 1]]) {
    const step = nextStep(id, at(id, days));
    assert.equal(step.mine, true, id);
    assert.ok(step.lines.some((l) => l.startsWith(`hb task accept ${id} `)), `${id}: ${step.lines.join('\n')}`);
  }
});

test('the backlog brief lists the task as waiting', () => {
  const now = at('DH-1', 1);
  const b = task(project, ['brief', '--json', '--no-fetch', '--now', now]);
  const action = b.next.find((n) => n.id === 'DH-1').action;
  assert.match(action, /^waits: /);
  assert.ok(action.includes(at('DH-1', 7)), action);
  assert.deepEqual(b.decisions.filter((d) => d.task === 'DH-1' && d.kind === 'acceptance'), []);
  assert.deepEqual(b.waiting.filter((w) => w.task === 'DH-1'), [{ task: 'DH-1', line: '#2', period: 'seven days', until: at('DH-1', 7) }]);
  // The other still waits for acceptance; the text names the wait in a section of its own and on a short line.
  assert.ok(b.decisions.some((d) => d.task === 'DH-2' && d.kind === 'acceptance'));
  assert.match(b.text, new RegExp(`\\nwaiting\\n {2}DH-1 after-landing #2 names seven days; it can be made after ${at('DH-1', 7).replace(/\./g, '\\.')}`));
  assert.match(b.short, /\nwaiting: 1 — DH-1 until /);
});

test('hb start does not offer a waiting task to accept', () => {
  const r = run(project, ['start', '--json', '--now', at('DH-1', 1)], { as: OWNER });
  assert.equal(r.status, 0, r.stderr);
  const s = JSON.parse(r.stdout);
  assert.notEqual(s.next?.task, 'DH-1');
  assert.ok(!s.also.some((a) => a.task === 'DH-1'), JSON.stringify(s.also));
});

// DH-2984: the marker also counts right behind the line's own `Check:`; anywhere else in a line it is prose.
const WALK = 'The export opens. Check: after-landing: walk it on staging';
const PROSE = 'The guide says that a line with after-landing: waits, and that its author writes the marker first.';
const QUOTED = 'The marker counts behind `Check:` too. Check: `npm test` has a line `The page opens. Check: after-landing: look at it`.';

test('the marker counts at the start of a line and right behind its Check:, and nowhere else (DH-2984)', async () => {
  const { afterLandingWait, openCheck } = await import('../components/backlog/lib/after-landing-wait.mjs');
  const [since, soon, late] = ['2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z', '2026-12-09T00:00:00Z'];
  const items = (...texts) => ({ acceptance: texts.map((text) => ({ checked: false, text })) });
  const timed = 'The export opens. Check: after-landing: after seven days walk it on staging';
  assert.deepEqual(afterLandingWait(items(PROSE, timed), since, soon), { line: '#2', period: 'seven days', until: '2026-12-08T00:00:00.000Z' });
  for (const text of [PROSE, QUOTED]) assert.equal(afterLandingWait(items(`${text} After seven days it is read.`), since, soon), null, text);
  // The open check: a timed wait that still runs, else the first marked line that is not ticked, its time passed or none set (DH-2991).
  assert.deepEqual(openCheck(items(PROSE, QUOTED, WALK, timed), since, soon), { line: '#4', period: 'seven days', until: '2026-12-08T00:00:00.000Z' });
  assert.deepEqual(openCheck(items(PROSE, QUOTED, timed, WALK), since, late), { line: '#3', text: 'after seven days walk it on staging' });
  assert.deepEqual(openCheck(items(PROSE, QUOTED, timed), since, late), { line: '#3', text: 'after seven days walk it on staging' }, 'a time that has passed leaves the check to make');
  assert.deepEqual(openCheck({ acceptance: [{ checked: true, text: WALK }], dod: [{ checked: false, text: 'after-landing: read\n  the log' }] }, null, late), { line: 'DoD #1', text: 'read the log' });
});

test('a time before the line\'s own Check: describes the product and sets no wait (DH-2990)', async () => {
  const { openCheck } = await import('../components/backlog/lib/after-landing-wait.mjs');
  const acceptance = [{ checked: false, text: 'A login link ends after 24 hours. Check: after-landing: open staging' }];
  assert.deepEqual(openCheck({ acceptance }, '2026-12-01T00:00:00Z', '2026-12-01T01:00:00Z'), { line: '#1', text: 'open staging' });
});

test('hb task report keeps a running wait apart from what needs somebody, and names a check without a time or whose time has passed (DH-2984, DH-2991)', () => {
  const report = (days, ...more) => task(project, ['report', ...more, '--no-fetch', '--now', at('DH-1', days)]);
  const mine = (items) => (items ?? []).filter((i) => i.id === 'DH-1').map(({ since, ...item }) => item);
  const ordinary = { id: 'DH-1', outcome: 'Acceptance', result: 'Task 1', waitsOn: OWNER, person: true };
  const [early, late] = [report(1, '--json'), report(8, '--json')];
  assert.deepEqual(mine(early.needsYou), [], 'nobody is asked while the wait runs');
  assert.deepEqual(mine(early.waiting), [{ id: 'DH-1', outcome: 'Acceptance', result: 'Task 1', line: '#2', until: at('DH-1', 7) }]);
  assert.deepEqual([mine(late.needsYou), mine(late.waiting)], [[{ ...ordinary, check: { line: '#2', text: TIMED.slice('after-landing: '.length) } }], []]);
  // DH-2 waits for a check without a time: it stays with its owner and names the check.
  const { since, ...second } = early.needsYou.find((i) => i.id === 'DH-2');
  assert.deepEqual(second, { ...ordinary, id: 'DH-2', result: 'Task 2', check: { line: '#2', text: 'walk the export page on staging' } });
  const text = run(project, ['report', '--no-fetch', '--now', at('DH-1', 1)]).stdout;
  assert.match(text, /^waiting DH-1 Acceptance: Task 1 \(waits until \d{4}-\d\d-\d\d \d\d:\d\d UTC for its check after landing \(#2\)\)$/m);
  assert.match(text, /^needs DH-2 Acceptance: Task 2 \(waits for its check after landing \(#2\): walk the export page on staging\)$/m);
});
