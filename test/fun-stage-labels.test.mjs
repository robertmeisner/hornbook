// The rules of the labels: nothing covers anything, the important ones stay, and what stands well is left alone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dice } from '../components/fun-worlds/stage/kit/ease.js';
import { labelItems, roomFor } from '../components/fun-worlds/stage/label-items.js';
import { labelWords } from '../components/fun-worlds/stage/label-words.js';
import { crosses, doorOf, placeAll, touches } from '../components/fun-worlds/stage/labels-place.js';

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

test('a label that stands well stays although a better place is free', () => {
  const box = [300, 300, 420, 326], got = placeAll([label('a', 600, 600, { box })], { walls: [], frame });
  assert.equal(got.get('a'), box);
});

test('a label gives way when a part of the page opens over it', () => {
  const box = [300, 300, 420, 326], got = placeAll([label('a', 280, 313, { box })], { walls: [[290, 200, 500, 400]], frame });
  assert.ok(got.get('a') !== box && !touches(got.get('a'), [290, 200, 500, 400]));
});

test('no more labels than asked for, but one that must be seen comes on top', () => {
  const many = [1, 2, 3, 4].map((i) => label(`l${i}`, i * 250, 300, { rank: 100 - i })),
    got = placeAll([...many, label('must', 700, 700, { rank: 0, must: true })], { walls: [], frame, most: 2 });
  assert.deepEqual([...got.keys()], ['l1', 'l2', 'must']);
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

test('a small screen gets few labels', () => { assert.ok(roomFor(390, 844) <= 9); assert.ok(roomFor(1440, 900) >= 20); });

test('what is not on record is not claimed', () => {
  assert.deepEqual(labelWords('landing', { state: state({ landing: { tasks: ['X-1'], failed: [], tests: null, share: null, minutesLeft: null } }) }),
    { head: 'Landing', text: '1 task' });
  const review = { id: 'station:review', key: 'review', name: 'Review', count: null, known: false };
  assert.equal(labelWords('station:review', { state: state({ stations: [review] }) }).text, '');
  assert.equal(labelWords('task:X-9', { state: state() }), null);
});

test('a chosen task speaks for its agents, and a far crowd of agents is quiet', () => {
  const about = { state: state({ agents: [agent('agent:a', 'X-1')], tasks: [{ id: 'task:X-1' }] }) }, near = [spot('agent:a', { r: 12 }), spot('task:X-1')];
  const got = labelItems(near, about, { chosen: 'task:X-1' }); assert.deepEqual(got.map((g) => [g.id, g.words.text]), [['task:X-1', 'Build, 5 min']]);
  assert.equal(labelItems([spot('agent:a', { r: 5 })], about).length, 0);
});
