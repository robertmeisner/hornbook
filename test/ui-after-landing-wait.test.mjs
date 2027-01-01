// DH-2984: what the panel says of a delivered task whose check comes after the landing. While the time of the check still
// runs the task is on no list of what waits on somebody and in no count; its card, its row, its node on Links and its page
// say until when it waits. A check without a time, or whose time has passed, stands where an
// acceptance does and names itself in place of a person or an agent.
// The page server reads a real fixture ledger recorded at one fixed time; the clock of the page is the test's own.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import test, { mock } from 'node:test';
import { advance, makeReady, refine, setup, task, taskPath } from './backlog-helpers.mjs';
import { said } from './ui-fun-fixture.mjs';
import { boxFor, install, optionsFor, output, readAt, readyUrl, startUi } from './ui-page-helpers.mjs';
import { refreshProject } from '../src/ui-project.mjs';

const LANDED = Date.parse('2026-12-26T03:15:00.000Z');
const DAY = 86400000;
const UNTIL = 'waits until 2 Jan 2027, 03:15 UTC for its check after landing (#2)';
const WALK = 'waits for its check after landing (#2): walk the export page on staging';
const DUE = 'waits for its check after landing (#2): after seven days compare the numbers of the two weeks';
const TIMED = 'after-landing: after seven days compare the numbers of the two weeks';
const UNTIMED = 'after-landing: walk the export page on staging';
// Each kind of check once with a person as the owner and once with an agent.
const TASKS = { 'DH-1': ['human:robert', TIMED], 'DH-2': ['human:robert', UNTIMED], 'DH-3': ['claude:coord', TIMED], 'DH-4': ['claude:coord', UNTIMED] };

function delivered() {
  mock.timers.enable({ apis: ['Date'], now: new Date(LANDED) });
  try {
    const p = setup(4);
    for (const [id, [owner, line]] of Object.entries(TASKS)) {
      if (owner !== 'human:robert') refine(p.project, id, 'human:robert', { owner });
      const file = taskPath(p.project, id);
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('- [ ] #1 It works', `- [ ] #1 It works\n- [ ] #2 ${line}`));
      task(p.project, ['save', id, '--json'], { as: 'claude:coord' });
      makeReady(p.project, id);
      task(p.project, ['claim', id], { as: `codex:w-${id}` });
      advance(p.project, id, 'ACCEPTANCE');
    }
    return p;
  } finally { mock.timers.reset(); }
}

// The first part of `html` that begins with `opening` and names `mark` in its first tag, up to the next such part; '' without one.
const part = (html, opening, mark) => html.split(opening).slice(1).find((x) => x.slice(0, x.indexOf('>')).includes(mark)) ?? '';
const words = (inner) => said(inner.slice(inner.indexOf('>') + 1));
const card = (html, column, id) => words(part(part(html, '<section class="stage-col', `data-stage="${column}"`), '<li class="stage-card', `${column}:${id}`));
const group = (html, stage) => part(html, '<details class="stage-group"', `data-stage="${stage}"`);
const rowOf = (html, id) => words((html.split('<li class="task-row').slice(1).find((x) => x.includes(`>${id}<`)) ?? '').split('</li>')[0]);
// The things Live names first that wait for a person, each in its words.
const waiting = (html) => [...html.matchAll(/<(\w+)[^>]* data-key="waits:[\s\S]*?<\/\1>/g)].map((m) => words(m[0]));
const counted = (html) => ({
  menu: Number(/ title="(\d+) tasks? waits? for your approval or acceptance"/.exec(html)?.[1] ?? 0),
  top: Number(/>(\d+) needs? you</.exec(html)?.[1]),
});

test('a delivered task in the panel shows what it waits for', { timeout: 120000 }, async (t) => {
  const clock = { now: LANDED + DAY }, out = output();
  startUi(t, [install(delivered())], optionsFor(boxFor('after-landing'), out, { signals: new EventEmitter(), extra: { now: () => new Date(clock.now) } }));
  const url = await readyUrl(out), get = (address) => readAt(new URL(address, url).toString());
  const fact = async (id) => said(/<li class="fact-waits">([\s\S]*?)<\/li>/.exec(await get(`/p/shop/task/${id}`))?.[1] ?? '');

  await t.test('Live: one line, for the check without a time that a person makes; both counts agree', async () => {
    const html = await get('/p/shop/live'), cards = waiting(html);
    assert.equal(cards.length, 1, cards.join('\n'));
    assert.match(cards[0], /^DH-2 waits for its check after landing \(#2\): walk the export page on staging\b/);
    assert.deepEqual(counted(html), { menu: 1, top: 1 });
  });

  await t.test('the Board: a running wait stands in its stage only, and the lists name the check', async () => {
    const html = await get('/p/shop/tasks?layout=board');
    for (const [column, id, other] of [['needs-you', 'DH-2', 'DH-1'], ['with-agents', 'DH-4', 'DH-3']]) {
      assert.ok(card(html, column, id).includes(WALK), `${column}: ${card(html, column, id)}`);
      assert.doesNotMatch(card(html, column, id), /waits on|human:robert|claude:coord/, column);
      assert.equal(card(html, column, other), '', `${other} is not in ${column}`);
    }
    for (const id of ['DH-1', 'DH-3']) assert.ok(card(html, 'ACCEPTANCE', id).includes(UNTIL), card(html, 'ACCEPTANCE', id));
    for (const id of ['DH-2', 'DH-4']) assert.ok(card(html, 'ACCEPTANCE', id).includes(WALK), card(html, 'ACCEPTANCE', id));
  });

  await t.test('the List: the same', async () => {
    const html = await get('/p/shop/tasks?layout=list');
    for (const [stage, id, other] of [['needs-you', 'DH-2', 'DH-1'], ['with-agents', 'DH-4', 'DH-3']]) {
      assert.ok(rowOf(group(html, stage), id).includes(WALK), `${stage}: ${rowOf(group(html, stage), id)}`);
      assert.equal(rowOf(group(html, stage), other), '', `${other} is not in ${stage}`);
    }
    for (const id of ['DH-1', 'DH-3']) assert.ok(rowOf(group(html, 'ACCEPTANCE'), id).includes(UNTIL), rowOf(group(html, 'ACCEPTANCE'), id));
  });

  await t.test('Links and the page of the task', async () => {
    const html = await get('/p/shop/tasks?layout=links');
    const next = (id) => said(/<g class="node-next"><title>([^<]*)</.exec(part(html, '<a class="node"', `data-id="${id}"`))?.[1] ?? '');
    for (const [id, line] of [['DH-1', UNTIL], ['DH-2', WALK], ['DH-3', UNTIL], ['DH-4', WALK]]) {
      assert.equal(next(id), line, `${id} on Links`);
      assert.equal(await fact(id), line, `the page of ${id}`);
    }
  });

  await t.test('once the time has passed, the next refresh at the same revision asks for the check by name', async () => {
    clock.now = LANDED + 8 * DAY;
    let html;
    for (const end = performance.now() + 30000; performance.now() < end; await new Promise((r) => { setTimeout(r, 50); })) {
      html = await get('/p/shop/tasks?layout=board');
      if (card(html, 'needs-you', 'DH-1')) break;
    }
    for (const [column, id] of [['needs-you', 'DH-1'], ['with-agents', 'DH-3']]) {
      assert.ok(card(html, column, id).includes(DUE), `${column}: ${card(html, column, id)}`);
      assert.doesNotMatch(card(html, column, id), /waits on|human:robert|claude:coord/, column);
      assert.equal(await fact(id), DUE, `the page of ${id}`);
    }
    assert.deepEqual(counted(html), { menu: 2, top: 2 });
    const cards = waiting(await get('/p/shop/live'));
    assert.match(cards.find((c) => c.includes('DH-1')) ?? '', /^DH-1 waits for its check after landing \(#2\): after seven days compare the numbers of the two weeks\b/);
  });
});

test('a refresh reads the report again at the same revision only once the earliest wait has ended', async () => {
  const wait = (id, days) => ({ id, outcome: 'Acceptance', result: 'x', line: '#2', until: new Date(LANDED + days * DAY).toISOString() });
  const item = { id: 'DH-1', outcome: 'Acceptance', result: 'x', waitsOn: 'human:robert', person: true };
  const kept = new Map(), done = [{ id: 'DH-9' }];
  const project = { key: 'shop', ledger: 'a'.repeat(40), needsYou: [], agentQueue: [], waiting: [wait('DH-2', 9), wait('DH-1', 7)], done, reads: kept };
  const asked = [];
  const refresh = (days) => refreshProject(project, { tipOf: () => project.ledger, now: new Date(LANDED + days * DAY).toISOString(),
    read: async (_, args) => { asked.push(args); return { ledger: project.ledger, needsYou: [item], waiting: [wait('DH-2', 9)], done: [] }; },
    warm: async () => assert.fail('the same revision is not warmed again'), idle: async () => {} });
  assert.equal(await refresh(6), null);
  assert.equal(asked.length, 0, 'nothing is read while every wait runs');
  assert.equal(await refresh(7), null);
  assert.deepEqual(asked, [['report', '--now', new Date(LANDED + 7 * DAY).toISOString()]]);
  assert.deepEqual([project.needsYou, project.waiting.map((w) => w.id), project.reads === kept, project.done === done], [[item], ['DH-2'], true, true]);
  await refresh(8);
  assert.equal(asked.length, 1, 'and not at every refresh after it');
});
