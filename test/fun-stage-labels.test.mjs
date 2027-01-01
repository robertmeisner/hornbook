// The rules of the labels: nothing covers anything, the important ones stay, and what stands well is left alone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dice } from '../components/fun-worlds/stage/kit/ease.js';
import { labelItems, roomFor } from '../components/fun-worlds/stage/label-items.js';
import { labelWords } from '../components/fun-worlds/stage/label-words.js';
import { Labels } from '../components/fun-worlds/stage/labels.js';
import { crosses, doorOf, placeAll, touches, wishedPlace } from '../components/fun-worlds/stage/labels-place.js';

const frame = [8, 8, 1432, 892], label = (id, x, y, more = {}) => ({ id, x, y, r: 10, w: 120, h: 26, rank: 50, ...more });
const boxes = (map) => [...map.values()];

test('a crowd of labels never overlaps, never leaves the frame and keeps off the parts of the page', () => {
  const chance = dice(3), walls = [[0, 0, 450, 340], [880, 10, 1420, 70], [20, 805, 1420, 890]];
  for (let round = 0; round < 40; round++) {
    const many = Array.from({ length: 60 }, (_, i) => label(`l${i}`, 200 + chance() * 1000, 100 + chance() * 700,
      { w: 60 + chance() * 180, rank: chance() * 100 })), all = boxes(placeAll(many, { walls, frame, most: 40 }));
    assert.ok(all.length > 8);
    all.forEach((a, i) => {
      assert.ok(a[0] >= frame[0] && a[1] >= frame[1] && a[2] <= frame[2] && a[3] <= frame[3]);
      for (const w of walls) assert.ok(!touches(a, w)); for (const b of all.slice(i + 1)) assert.ok(!touches(a, b));
    });
  }
});

test('where only one label fits, the more important one gets it', () => {
  const small = [0, 0, 150, 60], got = placeAll([label('low', 75, 56, { rank: 1, r: 2 }), label('high', 75, 56, { rank: 9, r: 2 })],
    { walls: [], frame: small, reach: 0 });
  assert.deepEqual([...got.keys()], ['high']);
});

test('in a crowd the important labels stay, on a wide and on a narrow window, also behind a part of the page', () => {
  const chance = dice(5), wide = [[0, 0, 450, 340], [880, 10, 1420, 70], [20, 805, 1420, 890]], windows = [[1440, 900, wide],
    [390, 844, [[0, 0, 390, 120], [0, 560, 390, 844]]]];
  for (const [w, h, walls] of windows) for (let round = 0; round < 30; round++) {
    const spots = Array.from({ length: 70 }, (_, i) => label(`task:X-${i}`, chance() * w, chance() * h, { w: 50 + chance() * 60, rank: 150 }));
    const must = ['agent:failed', 'needs', 'landing', 'station:pointed'].map((id, i) => label(id, 30 + chance() * (w - 60), 30 + chance() * (h - 60),
      { w: 130 + i * 15, rank: 800 + i * 50, must: true })), all = [...spots, ...must], edge = [8, 8, w - 8, h - 8];
    const first = placeAll(all, { walls, frame: edge, most: roomFor(w, h) });
    for (const m of must) assert.ok(first.has(m.id), `${m.id} lost its label at ${w}`);
    const list = [...first.values()]; list.forEach((a, i) => { for (const b of [...walls, ...list.slice(i + 1)]) assert.ok(!touches(a, b)); });
    const again = placeAll(all.map((l) => ({ ...l, box: first.get(l.id) })), { walls, frame: edge, most: roomFor(w, h) });
    for (const [id, box] of first) assert.equal(again.get(id), box, `${id} moved although it stood well`);
  }
});

test('a label that stands well stays although a better place is free', () => {
  const box = [300, 300, 420, 326], got = placeAll([label('a', 600, 600, { box })], { walls: [], frame });
  assert.equal(got.get('a'), box);
});

test('a label gives way when a part of the page opens over it', () => {
  const box = [300, 300, 420, 326], got = placeAll([label('a', 280, 313, { box })], { walls: [[290, 200, 500, 400]], frame });
  assert.ok(got.get('a') !== box && !touches(got.get('a'), [290, 200, 500, 400]));
});

test('a label gives way when the chosen gem comes under it, and the own label of the gem stays', () => {
  const body = [360, 313, 30, 'extra:chosen'], box = [300, 300, 420, 326], around = { walls: [], frame, things: [[360, 313, 10, 'station:accept'], [360, 313, 10, 'task:X-1'], body] };
  const clear = ([l, t, r, b]) => Math.hypot(Math.max(l - 360, 0, 360 - r), Math.max(t - 313, 0, 313 - b)) >= 30, put = (more, where = around) => placeAll([label('station:accept', 360, 313, more)], where).get('station:accept');
  const first = put({}, { ...around, things: [] }); assert.ok(first && !clear(put({ box: first, y: 295 }, { ...around, things: [] })), 'the label stands before the gem comes');
  const next = put({ box: first }); assert.ok(next && next !== first && clear(next), `it went to ${next}`); assert.equal(put({ box: next }), next, 'and stands still there');
  for (const must of [false, true]) { const tight = put({ box, must }, { ...around, frame: [290, 290, 430, 380] }); assert.ok(!tight || clear(tight), 'nor does it come back onto the gem where there is no other room'); }
  assert.equal(placeAll([label('task:X-1', 360, 270, { box, chosen: true })], around).get('task:X-1'), box);
});

test('the own label of the chosen gem goes over it also where the wide circle of the landing lies behind, and never onto the gem', () => {
  const gem = [360, 313, 30, 'extra:chosen'], landing = [400, 240, 146, 'landing'], it = label('task:X-1', 360, 283, { r: 4, side: 'above', chosen: true, box: [300, 300, 420, 326] }), free = { taken: [], frame };
  const over = wishedPlace(it, { ...free, things: [gem] }); assert.ok(over && over[3] <= 283, `over the gem: ${over}`);
  assert.deepEqual(wishedPlace(it, { ...free, things: [landing, gem] }), over); assert.equal(wishedPlace({ ...it, y: 313 }, { ...free, things: [gem] }), null);
  assert.equal(wishedPlace(it, { ...free, things: [[360, 262, 9, 'agent:a'], gem] }), null, 'it still keeps off small things beside the gem');
  assert.equal(wishedPlace({ ...it, box: [300, 360, 420, 386] }, { ...free, things: [landing, gem] }), null, 'one that lies beside the gem stays where it is');
  assert.equal(wishedPlace({ ...it, chosen: false }, { ...free, things: [landing, gem] }), null, 'any other label keeps off the landing');
});

test('no more labels than asked for, and one that must be seen comes first', () => {
  const many = [1, 2, 3, 4].map((i) => label(`l${i}`, i * 250, 300, { rank: 100 - i })),
    got = placeAll([...many, label('must', 700, 700, { rank: 0, must: true })], { walls: [], frame, most: 2 });
  assert.deepEqual([...got.keys()], ['must', 'l1']);
});

test('the line of a label begins at the side that looks at the thing', () => {
  assert.deepEqual(doorOf([100, 100, 200, 120], 150, 300), [150, 120]); assert.deepEqual(doorOf([100, 100, 200, 120], 20, 110), [110, 110]);
  assert.ok(crosses(0, 0, 10, 10, [4, 4, 6, 6])); assert.ok(!crosses(0, 0, 10, 0, [4, 4, 6, 6]));
});

const agent = (id, task, more = {}) => ({ id, task, kind: 'build', stepName: 'Build', minutes: 5, stepMinutes: 5, stopped: null, life: 1, ...more });
const state = (more = {}) => ({ alarms: [], agents: [], tasks: [], others: [], landing: null, project: { needsYou: 0 }, done: { count: 3 },
  stations: [{ id: 'station:build', key: 'build', name: 'Building', count: 0, known: true }], ...more });
const spot = (id, more = {}) => ({ id, x: 100, y: 100, r: 9, seen: true, ...more });

test('agents on one task share one label, and the task does not repeat it', () => {
  const about = { state: state({ agents: [agent('agent:a', 'X-1', { stepName: 'Review 1' }), agent('agent:b', 'X-1', { stepName: 'Review 2' })],
    tasks: [{ id: 'task:X-1' }] }) };
  const got = labelItems([spot('agent:a'), spot('agent:b'), spot('task:X-1', { r: 60 })], about);
  assert.equal(got.length, 1); assert.deepEqual([got[0].words.head, got[0].words.text], ['X-1', 'Review 1, Review 2']);
});

test('what is wrong comes before everything but what one points at', () => {
  const about = { state: state({ alarms: [{ target: 'agent:a' }], agents: [agent('agent:a', 'X-1', { stopped: 'an error' }), agent('agent:b', 'X-2')],
    landing: { tasks: ['X-3'], failed: [], tests: null, share: null } }) };
  const got = labelItems([spot('landing'), spot('agent:b'), spot('agent:a'), spot('station:build')], about,
    { hover: 'station:build' }).sort((a, b) => b.rank - a.rank);
  assert.deepEqual(got.map((x) => x.id), ['station:build', 'agent:a', 'landing', 'agent:b']); assert.equal(got[1].words.tone, 'bad'); assert.ok(got[1].must);
});

test('an agent whose label hangs on an anchor keeps it', () => {
  const about = { state: state({ agents: [agent('agent:a', 'X-1')] }) }, ids = (more) => labelItems([spot('agent:a', more)], about).map((i) => i.id);
  assert.deepEqual(ids({ r: 4, big: 20 }), ['agent:a']); assert.deepEqual(ids({ r: 4, big: 4 }), []);
});

test('a small screen gets few labels', () => { assert.ok(roomFor(390, 844) <= 9); assert.ok(roomFor(1440, 900) >= 20); });

test('what is not on record is not claimed', () => {
  assert.deepEqual(labelWords('landing', { state: state({ landing: { tasks: ['X-1'], failed: [], tests: null, share: null, minutesLeft: null } }) }),
    { head: 'Landing', text: '1 task' });
  const failed = (files, narrow) => { const w = labelWords('landing', { state: state({ landing: { tasks: ['X-1'], failed: files } }) }, narrow); return `${w.head} ${w.text}`.trim(); };
  assert.deepEqual([failed(['the full check']), failed(['a', 'b']), failed(['a'], true)], ['1 check failed in a landing of 1 task', '2 checks failed in a landing of 1 task', '1 check failed'],
    'a landing can fail without naming a test');
  const review = { id: 'station:review', key: 'review', name: 'Review', count: null, known: false };
  assert.equal(labelWords('station:review', { state: state({ stations: [review] }) }).text, '');
  assert.equal(labelWords('task:X-9', { state: state() }), null);
});

/** What waits for the person as an alarm says it: the action and the task it is about. */
const asks = (task, title, action = 'Accept') => ({ kind: 'needs', target: 'needs', words: `${task} waits`, task, title, action });
test('the label of one waiting thing says what to do and names it, the label of several how many they are', () => {
  const says = (needsYou, alarms, narrow) => { const w = labelWords('needs', { state: state({ project: { needsYou }, alarms }) }, narrow); return w && `${w.head} ${w.text}`.trim(); };
  const one = [asks('X-12', 'Opening hours on the start page')], stop = { kind: 'stopped', target: 'agent:a', words: 'It stopped', task: null, title: null, action: null };
  for (const [what, needsYou, alarms, wide, phone] of [
    ['one', 1, one, '1 for you · Accept: Opening hours on the start page', '1 for you · Accept X-12'],
    ['one beside a stopped agent', 1, [stop, ...one], '1 for you · Accept: Opening hours on the start page', '1 for you · Accept X-12'],
    ['a long name ends after a word', 1, [asks('X-12', 'Opening hours and the way to the shop on the start page of the bakery')], '1 for you · Accept: Opening hours and the way to the shop…', '1 for you · Accept X-12'],
    ['a long name in other letters too', 1, [asks('X-12', 'Часы работы пекарни, мельницы и магазина на главной странице')], '1 for you · Accept: Часы работы пекарни, мельницы и…', '1 for you · Accept X-12'],
    ['a sign made of several letters at the cut stays whole', 1, [asks('X-12', `${'Ab'.repeat(18)}cde👩‍🍳 and the oven`)], `1 for you · Accept: ${'Ab'.repeat(18)}cde👩‍🍳…`, '1 for you · Accept X-12'],
    ['a sign that is no letter is one sign', 1, [asks('X-12', '🥐'.repeat(40))], `1 for you · Accept: ${'🥐'.repeat(40)}`, '1 for you · Accept X-12'],
    ['a long word after a short one is cut', 1, [asks('X-12', `The ${'crust'.repeat(12)}`)], `1 for you · Accept: The ${'crust'.repeat(7)}c…`, '1 for you · Accept X-12'],
    ['a name nobody knows', 1, [asks('X-12', null, 'Look at')], '1 for you · Look at X-12', '1 for you · Look at X-12'],
    ['three', 3, [...one, asks('X-13', 'Two'), asks('X-14', 'Three')], '3 for you', '3 for you'],
    ['a number and no thing', 1, [], '1 for you', '1 for you'],
    ['nothing', 0, [], null, null], ['nobody knows', null, [], null, null],
  ]) assert.deepEqual([says(needsYou, alarms), says(needsYou, alarms, true)], [wide, phone], what);
});

test('the label of another project says why it needs a look, and never that a stopped agent is quiet', () => {
  const says = (more, narrow) => { const other = { key: 'mill', name: 'Mill', agents: 0, stopped: 0, failed: 0, needsYou: 0, ...more }; const w = labelWords('project:mill', { state: state({ others: [other] }) }, narrow); return [w.text, w.tone]; };
  for (const [more, wide, phone, tone] of [
    [{ stopped: 1, needsYou: 1 }, '1 agent stopped, 1 for you', '1 agent stopped, 1 for you', 'bad'],
    [{ stopped: 2, agents: 3 }, '2 agents stopped, 3 at work', '2 agents stopped', 'bad'],
    [{ failed: 1 }, '1 check failed', '1 check failed', 'bad'], [{ failed: 4, stopped: 1 }, '4 checks failed, 1 agent stopped', '4 checks failed, 1 agent stopped', 'bad'],
    [{ needsYou: 2 }, '2 for you, quiet', '2 for you', 'wait'], [{ agents: 2 }, '2 at work', '', null], [{}, 'quiet', '', null],
  ]) assert.deepEqual([says(more), says(more, true)], [[wide, tone], [phone, tone]], JSON.stringify(more));
});

test('a chosen task speaks for its agents, and a far crowd of agents is quiet', () => {
  const about = { state: state({ agents: [agent('agent:a', 'X-1')], tasks: [{ id: 'task:X-1' }] }) }, near = [spot('agent:a', { r: 12 }), spot('task:X-1')];
  const got = labelItems(near, about, { chosen: 'task:X-1' }); assert.deepEqual(got.map((g) => [g.id, g.words.text]), [['task:X-1', 'Build, 5 min']]);
  assert.equal(labelItems([spot('agent:a', { r: 5 })], about).length, 0);
});

test('six agents on six tasks at one station have one label with their number until the eye is near', () => {
  const agents = Array.from({ length: 6 }, (_, i) => agent(`agent:${i}`, `X-${i}`, { station: 'build' })), spots = agents.map((a) => spot(a.id, { r: 12 }));
  const about = { state: state({ agents, stations: [{ id: 'station:build', key: 'build', name: 'Building', count: 6, known: true }] }) };
  const far = labelItems([...spots, spot('station:build')], about);
  assert.deepEqual(far.map((x) => [x.words.head, x.words.text]), [['Building', '6 · 6 agents']]);
  assert.equal(labelItems([...spots, spot('station:build')], about, {}, { close: true }).length, 7);
});

test('three stopped agents at one station have one red label, and the one that is chosen has its own', () => {
  const agents = Array.from({ length: 3 }, (_, i) => agent(`agent:${i}`, `X-${i}`, { station: 'ready', stopped: 'an error' })),
    about = { state: state({ agents, alarms: agents.map((a) => ({ target: a.id })) }) }, spots = agents.map((a, i) => spot(a.id, { x: i * 20 }));
  assert.deepEqual(labelItems(spots, about).map((x) => [x.id, x.words.head, x.words.tone]), [['stops:ready', '3 agents stopped', 'bad']]);
  assert.deepEqual(labelItems(spots, about, { chosen: 'agent:0' }).map((x) => x.id).sort(), ['agent:0', 'agent:1', 'agent:2']);
  const four = [...agents, agent('agent:3', 'X-3', { station: 'ready', stopped: 'an error' })];
  assert.deepEqual(labelItems([...spots, spot('agent:3')], { state: state({ agents: four, alarms: four.map((a) => ({ target: a.id })) }) }, { chosen: 'agent:0' })
    .map((x) => [x.id, x.words.head]).sort(), [['agent:0', 'X-0'], ['stops:ready', '4 agents stopped']], 'as many as the list that it opens');
  assert.equal(labelItems(spots.slice(1), about).length, 2, 'two can speak for themselves');
});

test('while finished work is lit only the alarms and the lit things have names', () => {
  const agents = [agent('agent:a', 'X-1', { stopped: 'an error' }), agent('agent:b', 'X-2')],
    about = { state: state({ agents, alarms: [{ target: 'agent:a' }] }) };
  const spots = [spot('agent:a'), spot('agent:b'), spot('station:build'), spot('day:2026-01-02', { label: true, words: { head: '2 January', text: '' } })];
  assert.deepEqual(labelItems(spots, about, { looking: true }).map((x) => x.id).sort(), ['agent:a', 'day:2026-01-02']);
});

test('a label goes back to the side it wishes for only where nothing stands', () => {
  const it = label('a', 600, 400, { side: 'below' }), free = { taken: [], things: [], frame };
  const box = wishedPlace(it, free); assert.ok(box[1] > 410);
  assert.equal(wishedPlace(it, { ...free, taken: [box] }), null); assert.equal(wishedPlace(it, { ...free, things: [[600, 430, 8, 'b']] }), null);
  assert.deepEqual(wishedPlace(it, { ...free, things: [[600, 430, 8, 'a']] }), box); assert.equal(wishedPlace(label('a', 600, 400), free), null);
});

/** The labels over a page that only knows how large each one is: 120 × 26 pixels. */
function layer(t, still = false) {
  const part = () => ({ style: {}, dataset: {}, append() {}, remove() {}, setAttribute() {}, offsetWidth: 120, offsetHeight: 26 });
  t.after(() => { delete globalThis.document; }); globalThis.document = { createElement: part }; const labels = new Labels(part(), still);
  const picture = (items) => labels.frame(1 / 60, items, { walls: [], frame, things: items.map((i) => [i.x, i.y, i.r, i.id]), most: 24, reach: 120 });
  return { labels, picture };
}
const named = (id, x, y, more = {}) => ({ id, x, y, r: 10, rank: 50, style: '', words: { head: id, text: '' }, ...more });

test('two labels that wish for places too near to each other come to rest', (t) => {
  const { labels, picture } = layer(t), items = [named('a', 600, 400, { side: 'below' }), named('b', 400, 433, { side: 'right', rank: 90 })];
  const lost = [], stood = new Set();
  for (let i = 0; i < 1800; i++) {                                  // thirty seconds
    picture(items);
    for (const l of labels.all.values()) { if (stood.has(l.id) && !l.on) lost.push([l.id, i]); if (l.on) stood.add(l.id); else stood.delete(l.id); }
  }
  assert.deepEqual(lost, []); assert.deepEqual([...stood].sort(), ['a', 'b']);
});

test('reduced motion: a label is at its place at once, and without it a label follows on its loose lead', (t) => {
  for (const still of [true, false]) {
    const { labels, picture } = layer(t, still); picture([named('a', 600, 400)]); const l = labels.all.get('a'), dx = l.x - 600;
    picture([named('a', 640, 400)]); assert.equal(l.x === 640 + dx, still);
  }
});
