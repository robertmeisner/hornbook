// DH-2951: the pop-up book while the last day is played. New versions turn its pages, slowly enough to be followed and with a rest between two turns.
import assert from 'node:assert/strict';
import test from 'node:test';
import { moments } from '../components/fun-worlds/sample.js';
import { open, run, sceneOf, tell } from './fun-world-popup-facts.mjs';

const STEP = 0.05, PACE = 2.6, SCENE = sceneOf(moments.busy); // the pace that the stage gives to a replay
const RELEASE = { kind: 'release', target: 'version:1.5', place: 'version', tone: 'good', text: 'Version 1.5 is out', version: '1.5', tasks: [] };

/** A book that has unfolded and lain still for a while, in the replay unless `fast` is false. */
function lying({ tall, still = false, fast = true }) {
  const act = open(SCENE, { tall, still }); run(act, 8, 0.5, fast ? PACE : 1); return act;
}
/** Hears what the book asks to be heard, from now on. */
const listen = (act) => { const heard = []; act.kit.sound = (name) => heard.push(name); return heard; };
/** Plays on, with a version every so many seconds (0: none). Answers each turn that began: when, how long its leaf was in the air, when the book lay still. */
function played(act, { seconds, every, fast = true }) {
  const { book, dragon } = act.live, turns = []; let last = book.turn;
  for (let i = 0; i < Math.round(seconds / STEP); i++) {
    if (every && i % Math.round(every / STEP) === 0) tell(act, SCENE, [RELEASE], fast);
    if (book.turn && book.turn !== last) turns.push({ from: i * STEP, over: Boolean(last), air: 0, flown: true, end: null });
    run(act, STEP, 0.5, fast ? PACE : 1); last = book.turn;
    const now = turns.at(-1); if (!now) continue;
    if (book.share > 0 && book.share < 1) { now.air += STEP; now.flown &&= dragon.aloft && dragon.high > 0.4; }
    if (!last) now.end ??= (i + 1) * STEP;
  }
  return turns;
}

for (const [size, tall] of [['wide', false], ['upright', true]]) {
  test(`a day with many versions turns pages again and again, with a rest between them, ${size}`, () => {
    const act = lying({ tall }), turns = played(act, { seconds: 75, every: 1.5 }); act.dispose();
    assert.ok(turns.length >= 12 && turns.length <= 20, `${turns.length} turns`);
    assert.ok(turns.every((t) => !t.over), 'none begins while another one is under way');
    for (let i = 1; i < turns.length; i++) {
      const { from } = turns[i], before = turns[i - 1];
      assert.ok(from - before.end >= 2 - 1e-6, `it lies still for ${(from - before.end).toFixed(2)} s before turn ${i}`);
      assert.ok(from - before.from >= 4, `${(from - before.from).toFixed(2)} s from turn to turn`);
    }
  });

  test(`a turn in the replay can be followed with the eye, and the dragon flies over it, ${size}`, () => {
    const act = lying({ tall }), turns = played(act, { seconds: 8, every: 20 }); act.dispose();
    assert.equal(turns.length, 1); const [{ air, flown }] = turns;
    assert.ok(air >= 0.7 && air <= 1.6, `the leaf is in the air for ${air.toFixed(2)} s`);
    assert.ok(flown, 'the dragon is in the air as long as the leaf is');
  });

  test(`a new version turns a page outside the replay too, ${size}`, () => {
    const act = lying({ tall, fast: false }), turns = played(act, { seconds: 5, every: 20, fast: false }); act.dispose();
    assert.equal(turns.length, 1); assert.ok(turns[0].flown);
  });

  test(`DH-2952: each turn is heard once, when its leaf rises, in the replay and outside it, ${size}`, () => {
    for (const fast of [true, false]) {
      const act = lying({ tall, fast }), heard = listen(act), turns = played(act, { seconds: 30, every: 1.5, fast }); run(act, 8); act.dispose();
      assert.ok(turns.length > 2); assert.deepEqual(heard, turns.map(() => 'page'), `${turns.length} turns`);
    }
    const act = lying({ tall, fast: false }), heard = listen(act), { book } = act.live; act.live.book.leaf();
    while (!(book.share > 0)) { assert.deepEqual(heard, [], 'a leaf that waits is not heard'); run(act, STEP); }
    assert.deepEqual(heard, ['page']); act.dispose();
  });

  test(`no page turns for who wants no motion, ${size}`, () => {
    const act = lying({ tall, still: true }), turns = played(act, { seconds: 10, every: 1.5 }); act.dispose();
    assert.deepEqual(turns, []);
  });

  test(`no page turns while a day is open, ${size}`, () => {
    const act = lying({ tall }), { book } = act.live;
    act.live.finished(SCENE.finished.days.at(-1).items.map((t) => t.id)); run(act, 8, 0.5, PACE); assert.notEqual(book.open, 'now', 'the day is open');
    const turns = played(act, { seconds: 10, every: 1.5 }); act.dispose();
    assert.deepEqual(turns, []);
  });

  test(`no page turns in a replay without a new version, ${size}`, () => {
    const act = lying({ tall }), turns = played(act, { seconds: 10, every: 0 }); act.dispose();
    assert.deepEqual(turns, []);
  });
}
