// DH-2952: which events of a 3D world are heard, and when it is too much. The choosing part of the page alone, with its clock
// handed in: no browser and no sound. What plays the chosen sounds is asked in ui-fun-sound.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { day } from '../components/fun-worlds/sample.js';

const missing = (e) => { if (e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; };
const { soundChooser } = await import('../src/ui-assets/fun/sound-choice.mjs').catch(missing);

const HEARD = ['release', 'landing', 'landed', 'test-failed', 'done', 'needs'], LIGHT = ['done', 'page'];
/** The choosing part with a clock of its own. tell(kinds) answers what begins now, and `begun` keeps every start with its time. */
function setup() {
  assert.equal(typeof soundChooser, 'function', 'the page can choose what is heard');
  let at = 0; const choose = soundChooser(() => at), begun = [];
  return { begun, pass: (ms) => { at += ms; }, now: () => at, tell: (kinds) => { const names = choose(kinds); begun.push(...names.map((name) => ({ name, at }))); return names; } };
}
/** The most starts that lie within any one second. */
const most = (begun) => Math.max(...begun.map(({ at }) => begun.filter((b) => b.at >= at && b.at < at + 1000).length));

test('each event once: six kinds have a sound of their own, the turn of a page too, and nothing else is heard', () => {
  const s = setup(), names = [...HEARD, 'page'].map((kind) => { s.pass(60000); const got = s.tell([kind]); assert.equal(got.length, 1, `${kind} is heard once`); return got[0]; });
  assert.equal(new Set(names).size, 7, `each has its own sound: ${names.join(', ')}`);
  const others = new Set([...day.flatMap((step) => step.moments).map((m) => m.kind), 'toString']); for (const kind of HEARD) assert.ok(others.delete(kind), `the sample day holds ${kind}`);
  assert.ok(others.size > 8, 'and kinds that are not heard');
  for (const kind of others) { s.pass(60000); assert.deepEqual(s.tell([kind]), [], kind); }
  s.pass(60000); assert.deepEqual(s.tell([]), []);
});

test('two events of one kind in the same moment are one sound, not a louder one', () => {
  const s = setup(); assert.equal(s.tell(['landed', 'landed', 'landed']).length, 1);
});

test('a busy day: at most three sounds begin within any second, important ones go first, and nothing is played late', () => {
  const s = setup(), name = Object.fromEntries([...HEARD, 'page'].map((kind) => [kind, soundChooser(() => 0)([kind])[0]])), light = LIGHT.map((kind) => name[kind]);
  // The whole day in 75 seconds, told in steps of a fifth of a second as the replay does; each kind lies unevenly over it.
  const count = { release: 77, landing: 98, landed: 98, 'agent-start': 500, 'agent-end': 500, done: 160, 'test-failed': 30, page: 18 }, steps = Array.from({ length: 375 }, () => []);
  for (const [k, [kind, n]] of Object.entries(count).entries()) for (let i = 0; i < n; i++) steps[Math.floor(375 * ((i + 0.5) / n) ** (1 + k / 8))].push(kind);
  for (const kinds of steps) {
    s.pass(200);
    const got = s.tell(kinds);
    for (const heard of got) assert.ok(kinds.some((kind) => name[kind] === heard), `${heard} belongs to what happens now`);
    if (got.some((heard) => light.includes(heard))) for (const kind of kinds) if (name[kind] && !LIGHT.includes(kind)) assert.ok(got.includes(name[kind]), `${kind} goes before finished tasks and pages`);
  }
  assert.ok(most(s.begun) <= 3, `${most(s.begun)} sounds within a second`);
  assert.ok(s.begun.length > 75, `the day is heard: ${s.begun.length} sounds`);
  assert.ok(HEARD.filter((kind) => count[kind]).every((kind) => s.begun.some((b) => b.name === name[kind])), 'every kind of the day is heard');

  // Ten minutes at once, as after a tab was hidden, and then a calm minute.
  const late = setup(), all = steps.slice(0, 100).flat();
  const got = late.tell(all); assert.equal(got.length, 3); assert.ok(!got.some((heard) => light.includes(heard)), got.join(', '));
  for (let i = 0; i < 300; i++) { late.pass(200); assert.deepEqual(late.tell([]), [], 'what found no place is gone'); }
});

test('finished tasks and pages leave one place of each second free, so an important event is still heard', () => {
  const s = setup(); let light = 0;
  for (let i = 0; i < 9; i++) { light += s.tell([LIGHT[i % 2]]).length; s.pass(100); }
  assert.equal(light, 2); assert.equal(s.tell(['needs']).length, 1); assert.equal(s.tell(['test-failed']).length, 0, 'the second is full');
  s.pass(1000); assert.equal(s.tell(['test-failed']).length, 1);
});
