// DH-1941: the page rests, so an open hb ui stops drawing frames nobody watches. The shell is rendered in-process; its
// head rest script runs in node:vm against a stub window and document with injected timers; no server or browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { shell } from '../src/ui-shell.mjs';
import { REGISTERED } from '../src/ui-views.mjs';
import { rules } from './ui-palette.mjs';

const project = { key: 'shop', name: 'Shop' };
const page = shell([project], project, 'overview', '<p>body</p>', { views: REGISTERED, pagePort: 4000, running: 0 });
const MINUTE = 60_000;
const INPUTS = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'];

// Runs the page's rest script; `hidden` is the document's state when it loads.
function load({ hidden = false } = {}) {
  const script = /<script id="page-rest">([\s\S]*?)<\/script>/.exec(page)?.[1];
  assert.ok(script, 'the page carries a rest script');
  const attrs = new Map();
  const on = { window: {}, document: {} };
  const options = [];
  let now = 0;
  let next = 1;
  const timers = new Map();
  const listen = (where) => (type, fn, opts) => { (on[where][type] ??= []).push(fn); options.push([type, opts]); };
  const window = {
    addEventListener: listen('window'),
    setTimeout: (fn, ms) => { timers.set(next, { at: now + ms, fn }); return next++; },
    clearTimeout: (id) => timers.delete(id),
  };
  const document = {
    hidden,
    documentElement: { setAttribute: (k, v) => attrs.set(k, String(v)), removeAttribute: (k) => attrs.delete(k), hasAttribute: (k) => attrs.has(k), getAttribute: (k) => attrs.get(k) ?? null },
    addEventListener: listen('document'),
  };
  vm.runInNewContext(script, { window, document });
  const advance = (ms) => {
    const until = now + ms;
    for (let due; (due = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0]);) {
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = until;
  };
  const fire = (where, type, target = where === 'window' ? window : document) => (on[where][type] ?? []).forEach((fn) => fn({ type, target }));
  return { resting: () => attrs.has('data-rest'), advance, fire, window, document, options, timers };
}

test('the page rests after a minute without input and wakes on the next input', () => {
  const p = load();
  assert.equal(p.resting(), false, 'a page opened in front is awake');
  p.advance(MINUTE - 1);
  assert.equal(p.resting(), false, 'still awake a moment before the minute');
  p.advance(1);
  assert.equal(p.resting(), true, 'rests after a minute without input');
  for (const type of INPUTS) {
    p.fire('window', type);
    assert.equal(p.resting(), false, `${type} wakes the page`);
    p.advance(MINUTE - 1);
    p.fire('window', type);
    p.advance(MINUTE - 1);
    assert.equal(p.resting(), false, `${type} starts the minute again`);
    p.advance(1);
    assert.equal(p.resting(), true, `rests a minute after the last ${type}`);
  }
  p.fire('window', 'scroll');
  p.fire('document', 'scroll');
  assert.equal(p.resting(), true, 'a scroll, such as a live update restoring the place, does not wake the page');
  for (const type of INPUTS) assert.deepEqual(p.options.find(([t]) => t === type)?.[1], { passive: true }, `${type} is listened to passively`);
  for (let i = 0; i < 1000; i++) p.fire('window', 'pointermove');
  assert.ok(p.timers.size <= 1, 'inputs leave one pending timer, not one each');
});

test('the page rests at once when its window is not in front, and not when a field loses focus', () => {
  const p = load();
  const field = { tagName: 'INPUT' };
  p.fire('window', 'blur', field);
  assert.equal(p.resting(), false, 'a field losing focus does not rest the page');
  p.fire('window', 'blur');
  assert.equal(p.resting(), true, 'the window losing focus rests the page at once');
  p.fire('window', 'focus', field);
  assert.equal(p.resting(), true, 'a field gaining focus does not wake the page');
  p.fire('window', 'focus');
  assert.equal(p.resting(), false, 'the window in front again wakes the page');
  p.advance(MINUTE);
  assert.equal(p.resting(), true, 'and the minute starts again from there');
  p.fire('window', 'pointermove');
  p.document.hidden = true;
  p.fire('document', 'visibilitychange');
  assert.equal(p.resting(), true, 'a hidden tab rests at once');
  p.document.hidden = false;
  p.fire('document', 'visibilitychange');
  assert.equal(p.resting(), false, 'the tab shown again wakes the page');
  assert.equal(load({ hidden: true }).resting(), true, 'a page loaded in a hidden tab rests from the start');
});

test('resting pauses every animation', () => {
  const style = [...page.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
  const all = rules(style);
  const pause = all.filter(([, body]) => /animation-play-state:\s*paused\s*!important/.test(body));
  assert.equal(pause.length, 1, 'one rule pauses the animations');
  const [selectors] = pause[0];
  for (const want of [':root[data-rest] *', ':root[data-rest] *::before', ':root[data-rest] *::after']) {
    assert.ok(selectors.includes(want), `the rest rule covers ${want}`);
  }
  const overriding = all.filter((r) => r !== pause[0] && /animation[^:;]*:[^;}]*!important/.test(r[1]));
  assert.deepEqual(overriding, [], 'no other rule sets an animation with !important, which could start it again during a rest');
});
