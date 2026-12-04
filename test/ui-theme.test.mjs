// DH-1381: the Light, Dark and System theme switch. The shell is rendered in-process and its head script runs in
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

// Runs the head script with `stored` in localStorage (`throws`: every storage access throws, as a blocked storage does).
function run(stored, { throws = false } = {}) {
  const attrs = new Map();
  const listeners = {};
  const store = new Map(stored === undefined ? [] : [['hb-theme', stored]]);
  const buttons = ['light', 'dark', 'system'].map((choice) => {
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
  assert.match(script, /'light'/, 'it names the light value');
  assert.match(script, /'dark'/, 'it names the dark value');
});

test('the script applies a stored light or dark choice and leaves System, unknown values and blocked storage alone', () => {
  assert.equal(run('dark').theme(), 'dark');
  assert.equal(run('light').theme(), 'light');
  assert.equal(run(undefined).theme(), null, 'nothing stored is System');
  assert.equal(run('system').theme(), null, 'System sets no attribute');
  assert.equal(run('purple').theme(), null, 'only light and dark are applied');
  let blocked;
  assert.doesNotThrow(() => { blocked = run('dark', { throws: true }); }, 'blocked storage raises no error');
  assert.equal(blocked.theme(), null, 'blocked storage leaves System');
});

// DH-1471: the switch sits in the sidebar content the Menu button opens, so a phone header stays short.
test('the sidebar holds a Theme group with Light, Dark and System, and a click applies, stores and marks the choice', () => {
  const side = page.slice(page.indexOf('<div class="side-body" id="side-body">'), page.indexOf('</aside>'));
  const group = /<div class="theme-switch" role="group" aria-label="Theme">([\s\S]*?)<\/div>/.exec(side)?.[1] ?? '';
  const labels = [...group.matchAll(/<button type="button" data-theme-choice="(\w+)" aria-pressed="(true|false)">([^<]*)<\/button>/g)];
  assert.deepEqual(labels.map((m) => [m[1], m[3]]), [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']], 'three buttons in order');
  assert.deepEqual(labels.map((m) => m[2]), ['false', 'false', 'true'], 'without a script the page shows System pressed');

  const t = run('light');
  t.fire('DOMContentLoaded');
  assert.deepEqual(t.pressed(), ['true', 'false', 'false'], 'the stored choice is marked once the page is read');
  t.fire('click', t.buttons[1]);
  assert.equal(t.theme(), 'dark', 'a click applies the theme at once');
  assert.equal(t.store.get('hb-theme'), 'dark', 'and stores it');
  assert.deepEqual(t.pressed(), ['false', 'true', 'false'], 'only the chosen button is pressed');
  t.fire('click', t.buttons[2]);
  assert.equal(t.theme(), null, 'System removes the attribute');
  assert.equal(t.store.get('hb-theme'), 'system');
  assert.deepEqual(t.pressed(), ['false', 'false', 'true']);
  t.fire('click', { closest: () => null });
  assert.equal(t.store.get('hb-theme'), 'system', 'a click elsewhere changes nothing');

  const blocked = run(undefined, { throws: true });
  assert.doesNotThrow(() => blocked.fire('click', blocked.buttons[0]), 'a click with blocked storage raises no error');
  assert.equal(blocked.theme(), 'light', 'and still applies the theme for this page');
});

test('only the shell carries a prefers-color-scheme rule; every view takes its dark colours from the shell tokens', () => {
  const src = path.resolve(import.meta.dirname, '../src');
  const users = fs.readdirSync(src).filter((f) => /^ui-.*\.mjs$/.test(f) && fs.readFileSync(path.join(src, f), 'utf8').includes('prefers-color-scheme'));
  assert.deepEqual(users, ['ui-shell.mjs']);
});
