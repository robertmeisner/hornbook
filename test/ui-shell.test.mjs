// DH-1682: the page frame's shared signs of work happening now: the pulsing dot, the attention highlight, the waiting
// bar, their reduced-motion rule, the running counter's dot and the counting clocks. The shell is rendered in-process
// and its clock script runs in node:vm against a stub document, a fixed clock and a captured timer.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { shell } from '../src/ui-shell.mjs';

const project = { key: 'shop', name: 'Shop' };
const page = (running, content = '') => shell([project], project, 'overview', content, { views: [], pagePort: 4000, running });
const CLOCK = '<time class="ticking" datetime="2026-12-09T10:00:00.000Z">1 min 05 s</time>';
const clockScript = (html) => /<script id="live-clocks">([\s\S]*?)<\/script>/.exec(html)?.[1];
const style = /<style>([\s\S]*?)<\/style>/.exec(page(0))[1];
const rule = (selector) => new RegExp(`(?:^|[}\\s])${selector.replace(/[.()]/g, '\\$&')}\\{([^}]*)\\}`, 'm').exec(style)?.[1] ?? '';

test('the dot, the attention highlight and the waiting bar animate, and reduced motion stops all three', () => {
  for (const [sign, frames] of [['.live-dot', 'hb-pulse'], ['.attention', 'hb-attention'], ['.waiting-bar', 'hb-slide']]) {
    assert.match(rule(sign), new RegExp(`animation:${frames} `), `${sign} runs ${frames}`);
    assert.match(style, new RegExp(`@keyframes ${frames}\\{`), `${frames} is defined`);
  }
  assert.match(rule('.live-dot'), /infinite/, 'the dot keeps pulsing');
  assert.match(rule('.attention'), /ease-out 1$/, 'the highlight pulses once');
  const reduced = /@media \(prefers-reduced-motion: reduce\)\{([^{}]*)\{animation:none\}\}/.exec(style);
  assert.ok(reduced, 'a prefers-reduced-motion: reduce block sets the animation to none');
  for (const sign of ['.live-dot', '.attention', '.waiting-bar']) assert.ok(reduced[1].split(',').includes(sign), `reduced motion stops ${sign}`);
});

test('the top bar running counter shows the dot while something runs and not when nothing does', () => {
  const counter = (running) => /<span class="counter running">.*? running<\/span>/.exec(page(running))?.[0];
  assert.equal(counter(2), '<span class="counter running"><span class="live-dot" aria-hidden="true"></span>2 running</span>');
  assert.equal(counter(0), '<span class="counter running">0 running</span>');
  assert.equal(counter({ count: 0, paused: 1 }), '<span class="counter running">0 running</span>', 'a paused run alone is not moving');
  assert.match(rule('.counter:has(.live-dot)::before'), /content:none/, 'the dot replaces the counter\'s still dot');
});

// The page's clock script in a stub document holding one `<time class="ticking">`, with `now` as the clock.
function clocks(datetime, now) {
  const attrs = new Map([['datetime', datetime]]);
  const time = { textContent: 'as rendered', getAttribute: (k) => attrs.get(k) ?? null, setAttribute: (k, v) => attrs.set(k, String(v)) };
  const timers = [];
  const clock = { now };
  const context = {
    document: { querySelectorAll: (sel) => (sel === 'time.ticking' ? [time] : []) },
    Date: { now: () => clock.now, parse: Date.parse },
    setInterval: (fn, ms) => timers.push({ fn, ms }),
  };
  vm.runInNewContext(clockScript(page(0, CLOCK)), context);
  return { time, attrs, timers, clock };
}

test('a ticking clock started 65 seconds ago shows 1 min 05 s, and one second later 1 min 06 s', () => {
  const start = Date.parse('2026-12-09T10:00:00.000Z');
  const c = clocks(new Date(start).toISOString(), start + 65_000);
  assert.equal(c.time.textContent, '1 min 05 s', 'the clock is set as soon as the page reads it, in the pages\' usual format');
  assert.deepEqual(c.timers.map((t) => t.ms), [1000], 'one timer ticks each second');
  c.clock.now += 1000;
  c.timers[0].fn();
  assert.equal(c.time.textContent, '1 min 06 s', 'one second later it counts on');
  assert.equal(c.attrs.get('aria-live'), 'off', 'the ticking text is not announced to screen readers');
});

test('a clock with no readable start keeps its rendered text', () => {
  const c = clocks('not a time', Date.parse('2026-12-09T10:00:00.000Z'));
  assert.equal(c.time.textContent, 'as rendered');
});

test('only a page holding a ticking clock carries the clock script', () => {
  assert.equal(clockScript(page(0)), undefined, 'a page with no ticking clock keeps no timer');
  assert.ok(clockScript(page(0, '<p>Started <time class="when ticking" datetime="2026-12-09T10:00:00.000Z">5 s</time> ago</p>')), 'a ticking clock among other classes counts');
  assert.equal(clockScript(page(0, '<time class="ticking-off" datetime="2026-12-09T10:00:00.000Z">5 s</time>')), undefined, 'another class is not a ticking clock');
});

// DH-1686: the waiting place's countdown counts down from the page's load to its next look and stops at 0s.
test('a countdown of 5 seconds shows 5 s at load, 3 s two seconds later and 0 s once due', () => {
  const attrs = new Map([['datetime', 'PT5S']]);
  const time = { textContent: '5 s', getAttribute: (k) => attrs.get(k) ?? null, setAttribute: (k, v) => attrs.set(k, String(v)) };
  const timers = [];
  const clock = { now: Date.parse('2026-12-09T10:00:00.000Z') };
  const context = {
    document: { querySelectorAll: (sel) => (sel === 'time.countdown' ? [time] : []) },
    Date: { now: () => clock.now, parse: Date.parse },
    setInterval: (fn, ms) => timers.push({ fn, ms }),
  };
  const html = page(0, '<time class="countdown" datetime="PT5S">5 s</time>');
  vm.runInNewContext(clockScript(html), context);
  assert.equal(time.textContent, '5 s');
  clock.now += 2000;
  timers[0].fn();
  assert.equal(time.textContent, '3 s', 'it counts down each second');
  clock.now += 9000;
  timers[0].fn();
  assert.equal(time.textContent, '0 s', 'it stops at zero');
  assert.equal(attrs.get('aria-live'), 'off', 'the countdown is not announced each second');
});

test('section links clear the top bar and the reveal offset on wide screens and phones', () => {
  const padding = Number(/scroll-padding-top:(\d+)px/.exec(rule('html'))?.[1]);
  for (const height of [49, 52]) assert.ok(padding >= height + 22, 'allow for the bar and 22px of travel');
  assert.match(rule('@keyframes hb-reveal'), /from,to\{transform-origin:top\b/);
});
