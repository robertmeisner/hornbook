// DH-1381, DH-1569: the Light, Dark and Green theme switch. The shell is rendered in-process and its head script runs in
// node:vm against a stub document and localStorage; no server, browser or network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { shell } from '../src/ui-shell.mjs';

const project = { key: 'shop', name: 'Shop' };
const page = shell([project], project, 'backlog', '<p>body</p>', { views: [{ id: 'backlog', label: 'Backlog', icon: '' }], pagePort: 4000, running: 0 });
const head = page.slice(page.indexOf('<head>'), page.indexOf('</head>'));
const script = /<script id="theme-switch">([\s\S]*?)<\/script>/.exec(head)?.[1] ?? '';
const CHOICES = ['light', 'dark', 'green'];

// Runs the head script with `stored` in localStorage (`throws`: every storage access throws, as a blocked storage does).
// `store` may be passed in to share one localStorage between runs, as a reload of the page does.
function run(stored, { throws = false, store = new Map(stored === undefined ? [] : [['hb-theme', stored]]) } = {}) {
  const attrs = new Map();
  const listeners = {};
  const buttons = CHOICES.map((choice) => {
    const a = new Map([['data-theme-choice', choice], ['aria-pressed', 'false']]);
    const b = { getAttribute: (k) => a.get(k) ?? null, setAttribute: (k, v) => a.set(k, String(v)), closest: (sel) => (sel === '[data-theme-choice]' ? b : null) };
    return b;
  });
  const document = {
    documentElement: { setAttribute: (k, v) => attrs.set(k, String(v)), removeAttribute: (k) => attrs.delete(k), getAttribute: (k) => attrs.get(k) ?? null },
    addEventListener: (type, fn) => (listeners[type] ??= []).push(fn),
    querySelectorAll: (sel) => (sel === '[data-theme-choice]' ? buttons : []),
  };
  const context = { document };
  const denied = () => { throw new Error('SecurityError: storage is blocked'); };
  if (throws) Object.defineProperty(context, 'localStorage', { get: denied });
  else context.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  vm.runInNewContext(script, context);
  const fire = (type, target) => (listeners[type] ?? []).forEach((fn) => fn({ target }));
  const pressed = () => buttons.map((b) => b.getAttribute('aria-pressed'));
  return { theme: () => attrs.get('data-theme') ?? null, store, buttons, fire, pressed };
}

test('the head holds one inline theme script before the style element that reads the stored choice', () => {
  const scripts = head.match(/<script\b[^>]*>/g) ?? [];
  assert.deepEqual(scripts, ['<script id="theme-switch">'], 'one inline script in the head, with no src');
  assert.ok(head.indexOf('<script') < head.indexOf('<style>'), 'the script runs before the style element, so the first paint has the theme');
  assert.ok(script.includes("'hb-theme'") && script.includes('localStorage.getItem('), 'it reads the localStorage key');
});

test('the script applies a stored Light, Dark or Green choice before first paint', () => {
  for (const choice of CHOICES) {
    const t = run(choice);
    assert.equal(t.theme(), choice, `a stored ${choice} is on the root as soon as the head script has run`);
    t.fire('DOMContentLoaded');
    assert.deepEqual(t.pressed(), CHOICES.map((c) => String(c === choice)), `${choice} is marked once the page is read`);
  }
});

test('nothing stored, the old System value, an unknown value and blocked storage leave the neutral system default', () => {
  for (const [why, t] of [['nothing stored', run(undefined)], ['the old System value', run('system')], ['an unknown value', run('purple')]]) {
    assert.equal(t.theme(), null, `${why} sets no data-theme, so the neutral palette follows the system setting`);
    t.fire('DOMContentLoaded');
    assert.deepEqual(t.pressed(), ['false', 'false', 'false'], `${why} marks no choice`);
  }
  let blocked;
  assert.doesNotThrow(() => { blocked = run('green', { throws: true }); }, 'blocked storage raises no error');
  assert.equal(blocked.theme(), null, 'blocked storage leaves the neutral system default');
});

// DH-1471: the switch sits in the sidebar content the Menu button opens, so a phone header stays short.
test('the sidebar holds a Theme group with exactly Light, Dark and Green, and a click applies, stores and marks the choice', () => {
  const side = page.slice(page.indexOf('<div class="side-body" id="side-body">'), page.indexOf('</aside>'));
  const group = /<div class="theme-switch" role="group" aria-label="Theme">([\s\S]*?)<\/div>/.exec(side)?.[1] ?? '';
  const buttons = [...group.matchAll(/<button\b[^>]*>[^<]*<\/button>/g)].map((m) => m[0]);
  const labels = [...group.matchAll(/<button type="button" data-theme-choice="(\w+)" aria-pressed="(true|false)">([^<]*)<\/button>/g)];
  assert.equal(buttons.length, 3, 'three buttons and no other');
  assert.deepEqual(labels.map((m) => [m[1], m[3]]), [['light', 'Light'], ['dark', 'Dark'], ['green', 'Green']], 'Light, Dark and Green in order');
  assert.deepEqual(labels.map((m) => m[2]), ['false', 'false', 'false'], 'without a script no choice is pressed');

  const t = run('light');
  t.fire('DOMContentLoaded');
  t.fire('click', t.buttons[2]);
  assert.equal(t.theme(), 'green', 'a click applies Green at once');
  assert.equal(t.store.get('hb-theme'), 'green', 'and stores it under hb-theme');
  assert.deepEqual(t.pressed(), ['false', 'false', 'true'], 'only the chosen button is pressed');
  t.fire('click', t.buttons[1]);
  assert.equal(t.theme(), 'dark', 'Dark applies at once');
  assert.equal(t.store.get('hb-theme'), 'dark');
  assert.deepEqual(t.pressed(), ['false', 'true', 'false']);
  t.fire('click', { closest: () => null });
  assert.equal(t.store.get('hb-theme'), 'dark', 'a click elsewhere changes nothing');

  const blocked = run(undefined, { throws: true });
  assert.doesNotThrow(() => blocked.fire('click', blocked.buttons[2]), 'a click with blocked storage raises no error');
  assert.equal(blocked.theme(), 'green', 'and still applies the theme for this page');
});

test('each choice survives a reload: the next page reads the stored choice from the same storage', () => {
  for (const [i, choice] of CHOICES.entries()) {
    const first = run(undefined);
    first.fire('click', first.buttons[i]);
    const reloaded = run(undefined, { store: first.store });
    assert.equal(reloaded.theme(), choice, `${choice} is applied again on the next page before it draws`);
  }
});

test('only the shell carries a prefers-color-scheme rule; every view takes its dark colours from the shell tokens', () => {
  const src = path.resolve(import.meta.dirname, '../src');
  const users = fs.readdirSync(src).filter((f) => /^ui-.*\.mjs$/.test(f) && fs.readFileSync(path.join(src, f), 'utf8').includes('prefers-color-scheme'));
  assert.deepEqual(users, ['ui-shell.mjs']);
});
