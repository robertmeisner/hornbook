// DH-3011: what one look at a Windows computer's processes explains after a failed setup, and when hb looks again.
import assert from 'node:assert/strict';
import test from 'node:test';
import { windowsSetupLeft } from '../components/workflows/.shared/windows-setup.mjs';

const GATE = 10, SETUP = 20, QUERY = 30;
const row = (pid, parent, start, name = `p${pid}.exe`) => [pid, parent, start, Buffer.from(name).toString('base64')];
const answer = (...extra) => ({ pid: QUERY, status: 0, stderr: '', stdout: JSON.stringify([row(5, 1, 50), row(GATE, 5, 100), row(QUERY, GATE, 900), ...extra]) });
const stray = answer(row(40, 41, 200, 'stray.exe'));
// Runs the looks on a clock of its own: `cost` is how long one look takes, `late` what each pause takes beyond its time.
function look(answers, { cost = 0, late = 0, open } = {}) {
  let clock = 0;
  const starts = [], queue = [...answers];
  const left = windowsSetupLeft({ setup: SETUP, open, gate: GATE, now: () => clock, pause: (ms) => { clock += ms + late; },
    query: () => { starts.push(clock); clock += cost; return queue.length > 1 ? queue.shift() : queue[0]; } });
  return { left, starts, ended: clock };
}

test('one look clears the setup only when every newer process leads back to the gate or an older process', () => {
  for (const [why, extra, named] of [
    ['nothing newer', []],
    ['a chain of living parents', [row(50, GATE, 200), row(51, 50, 300), row(52, 5, 300)]],
    ['no living parent, and the child it has', [row(50, 49, 200), row(51, 50, 300)], [50, 51]],
    ['a parent number taken by a newer process', [row(50, 51, 200), row(51, GATE, 300)], [50]],
    ['the setup itself', [row(SETUP, GATE, 200)], [SETUP]],
  ]) {
    const { left } = look([answer(...extra)]);
    if (!named) assert.equal(left, null, why);
    else assert.deepEqual([...left.matchAll(/\(pid (\d+)\)/g)].map((m) => Number(m[1])), named, why);
  }
});

test('a look without a usable answer ends the looking at once', () => {
  const rows = (...all) => ({ ...answer(), stdout: JSON.stringify(all) });
  for (const [why, bad] of [
    ['no query', null], ['a failed query', { ...answer(), status: 1 }], ['a query past its time', { ...answer(), status: null, error: new Error('ETIMEDOUT') }],
    ['a warning', { ...answer(), stderr: 'x' }], ['no JSON', { ...answer(), stdout: '[' }], ['no list', { ...answer(), stdout: '{}' }],
    ['a row without its name', answer([50, GATE, 200])], ['a start that is no number', answer([50, GATE, null, ''])],
    ['one number twice', answer(row(50, GATE, 200), row(50, GATE, 201))],
    ['no gate', rows(row(QUERY, GATE, 900))], ['no query process', rows(row(GATE, 5, 100))],
  ]) {
    assert.deepEqual(look([bad, answer()]), { left: 'hb could not find out what still runs', starts: [0], ended: 0 }, why);
    assert.deepEqual(look([stray, bad, answer()]), { left: 'hb could not find out what still runs', starts: [0, 1000], ended: 1000 }, `${why}, later`);
  }
});

test('hb looks again for ten seconds at most and begins no wait it cannot use', () => {
  assert.deepEqual(look([stray, stray, answer()]), { left: null, starts: [0, 1000, 2000], ended: 2000 });
  const { left, starts, ended } = look([stray]);
  assert.match(left, /stray\.exe \(pid 40\)$/);
  assert.equal(starts.at(-1), 10_000); assert.equal(ended, 10_000);
  // Looks at their own limit: the third starts at 12 s and is not waited for.
  assert.deepEqual(look([stray], { cost: 5000 }), { left, starts: [0, 6000], ended: 11_000 });
  // A pause that outlasts its time, as on a computer that slept, is followed by no look.
  assert.deepEqual(look([stray, answer()], { late: 60_000 }), { left, starts: [0], ended: 61_000 });
});

test('output that is still open gets one look and never clears the setup', () => {
  for (const [first, said] of [
    [answer(), /^the failed setup's output was still open$/],
    [stray, /^the failed setup's output was still open; .*stray\.exe \(pid 40\)$/],
    [null, /^the failed setup's output was still open; hb could not find out what still runs$/],
  ]) {
    const { left, starts } = look([first, answer()], { open: true });
    assert.match(left, said);
    assert.deepEqual(starts, [0]);
  }
});

test('the names stay one readable line whatever characters they hold', () => {
  const { left } = look([answer(row(50, 49, 200, 'żółw "日本".exe'), row(51, 49, 200, 'a\r\nGATE\u202e\u0007.exe'), row(52, 49, 200, ''))]);
  assert.match(left, /: żółw "日本"\.exe \(pid 50\), a GATE \.exe \(pid 51\), unnamed program \(pid 52\)$/);
});
