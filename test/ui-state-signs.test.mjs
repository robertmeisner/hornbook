// DH-1765: every run verdict and step state in hb ui is one shared sign (class, colour tokens, icon and word), and paused
// has its own. Fixtures are real harness projects with a stub Archon console on loopback (test/ui-workflow-helpers.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { refine, setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { openUi } from '../src/ui.mjs';
import { shell } from '../src/ui-shell.mjs';
import * as components from '../src/ui-components.mjs';
import { EventEmitter, MIN, T0, box, definition, eventsFor, install, iso, openConsole, optionsFor, output, page, pageUrl, runObject, stubArchon, writeJournal } from './ui-workflow-helpers.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const shop = () => snapshot('ui-signs-shop', () => { const p = setup(1); refine(p.project, 'DH-1', 'claude:coord', {}); return p; });
const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ICONS = { done: '✓', running: '◌', paused: '⏸', failed: '✕', stopped: '■', skipped: '⊘', 'not-yet': '○' };
// The sign markup for `key` with its word, as every place draws it.
const SIGN = (key, word) => `<span class="sign sign-${key}"><span class="sign-icon" aria-hidden="true">${ICONS[key]}</span>${word}</span>`;

async function start(t, { list } = {}) {
  const b = box('signs');
  const dir = install(shop(), { pin: '0.17.1' });
  const checkout = fs.realpathSync(dir);
  const stub = await stubArchon({ codebases: [{ id: 'cb1', name: 'o/shop', default_cwd: checkout }], version: '0.17.1' });
  t.after(() => stub.close());
  const out = output();
  const signals = new EventEmitter();
  const promise = openUi([dir], optionsFor(b, out, { signals, port: stub.port, version: '0.17.1', extra: { now: () => new Date(T0 + 12 * MIN), ...(list && { runList: list }) } }));
  promise.catch(() => {});
  t.after(() => { signals.emit('SIGTERM'); return promise.catch(() => {}); });
  const url = await pageUrl(out);
  await openConsole(url);
  return { b, dir, checkout, stub, cb: stub.codebases[0], url, add: (run, events, defs) => { stub.runs.set(run.id, { run, events }); if (defs) stub.definitions.push(defs); } };
}

test('each of the 14 names maps to its sign, an unknown name to not yet, and the seven signs differ in class and icon', () => {
  assert.equal(typeof components.signOf, 'function', 'ui-components exports the shared sign map');
  const names = { passed: 'done', completed: 'done', running: 'running', paused: 'paused', waiting: 'paused', failed: 'failed', blocked: 'failed',
    interrupted: 'stopped', retired: 'stopped', stopped: 'stopped', cancelled: 'stopped', skipped: 'skipped', pending: 'not-yet', queued: 'not-yet' };
  for (const [name, key] of Object.entries(names)) assert.equal(components.signOf(name), key, name);
  for (const name of ['continued', 'no-work', 'constructor', undefined]) assert.equal(components.signOf(name), 'not-yet', `${name} is not yet`);
  assert.deepEqual(components.SIGNS, ICONS, 'seven states, each its own icon');
  const drawn = Object.keys(ICONS).map((key) => components.sign(Object.keys(names).find((n) => names[n] === key)));
  assert.equal(new Set(drawn.map((h) => h.match(/class="sign (sign-[a-z-]+)"/)[1])).size, 7, 'seven classes');
  assert.equal(new Set(drawn.map((h) => h.match(/aria-hidden="true">([^<]+)</)[1])).size, 7, 'seven icons');
  assert.equal(components.sign('blocked'), SIGN('failed', 'Blocked'), "the sign shows the icon and the run's own word");
});

test('a paused run shows the paused sign and a running run the running sign in the run list, the run title and the task page', async (t) => {
  const s = await start(t);
  const one = definition('hornbook-task', [['a']]);
  s.add(runObject({ id: ID(1), status: 'running', origin: s.checkout, codebase: s.cb, startedAt: 2 * MIN, nodeIds: ['a'] }), eventsFor({ a: { state: 'running' } }), one);
  s.add(runObject({ id: ID(2), status: 'paused', origin: s.checkout, codebase: s.cb, startedAt: MIN, nodeIds: ['a'] }), eventsFor({ a: { state: 'waiting' } }));
  writeJournal(s.dir, s.b, [{ run: ID(1), task: 'DH-1' }, { run: ID(2), task: 'DH-1' }]);
  const list = await page(s.url, '/p/shop/workflows');
  const row = (id) => list.slice(list.indexOf(`data-run="${id}"`)).split('</tr>')[0];
  assert.ok(row(ID(1)).includes(SIGN('running', 'Running')), 'list: the running sign');
  assert.ok(row(ID(2)).includes(SIGN('paused', 'Paused')), 'list: the paused sign');
  assert.ok(!/class="[^"]*\bv-(running|paused)\b/.test(list), 'list: no other verdict style');
  assert.ok((await page(s.url, `/p/shop/workflows/run/${ID(1)}`)).includes(`<h1>hornbook-task ${SIGN('running', 'Running')}</h1>`), 'run title: running');
  assert.ok((await page(s.url, `/p/shop/workflows/run/${ID(2)}`)).includes(`<h1>hornbook-task ${SIGN('paused', 'Paused')}</h1>`), 'run title: paused');

  // The task page lists the runs the journal records for the task.
  writeJournal(s.dir, s.b, [{ run: ID(3), task: 'DH-1', verdict: 'paused', at: iso(4 * MIN) }, { run: ID(4), task: 'DH-1', verdict: 'running', at: iso(5 * MIN) }]);
  const task = await page(s.url, '/p/shop/task/DH-1');
  const runs = task.slice(task.indexOf('<h2>Workflow runs</h2>')).split('</ul>')[0];
  assert.ok(runs.includes(SIGN('paused', 'Paused')), 'task page: the paused sign');
  assert.ok(runs.includes(SIGN('running', 'Running')), 'task page: the running sign');
  assert.ok(!/class="verdict|\bv-paused\b|\bv-running\b/.test(runs), 'task page: no other verdict style');
});

test("the Overview's Running now marks a paused run with the paused sign", async (t) => {
  const s0 = { checkout: null };
  const listed = () => ({ runs: [{ ...runObject({ id: ID(5), workflow: 'hornbook-task', status: 'paused', startedAt: 4 * MIN, codebase: { id: 'cb1' }, origin: s0.checkout, message: 'Backlog task DH-1 (version x): Task 1' }), current_step_name: 'approve' }] });
  const s = await start(t, { list: async () => listed() });
  s0.checkout = s.checkout;
  const body = await page(s.url, '/p/shop/overview');
  const running = body.slice(body.indexOf('id="running-now"')).split('</section>')[0];
  assert.ok(running.includes(SIGN('paused', 'Paused')), 'Running now: the paused sign');
  assert.ok(!running.includes('v-paused'), 'no other paused style');
});

// DH-1838: Step timings sit in the Workflows list's run panel; a run's page has none.
test("the list's Step timings and a run page's Flow bars draw a waiting step with the paused sign, not the running one", async (t) => {
  const s = await start(t);
  s.add(runObject({ id: ID(6), status: 'paused', origin: s.checkout, codebase: s.cb, startedAt: 0, nodeIds: ['a', 'b'] }),
    eventsFor({ a: { state: 'completed', ms: MIN }, b: { state: 'waiting', ms: 0 } }), definition('hornbook-task', [['a'], ['b', ['a'], { kind: 'approval' }]]));
  writeJournal(s.dir, s.b, [{ run: ID(6), task: 'DH-1' }]);
  const body = await page(s.url, `/p/shop/workflows/run/${ID(6)}`);
  const list = await page(s.url, '/p/shop/workflows');
  assert.ok(list.includes(`<section class="panel run-panel" data-panel="${ID(6)}"`), "the list's panel is the waiting run's");
  const timing = list.slice(list.indexOf('<li data-step="b">')).split('</li>')[0];
  assert.match(timing, /<span class="sign-icon sign-paused" title="waiting">⏸<\/span>b<\/span>/, 'Step timings: the paused icon');
  assert.match(timing, /class="fill sign-paused"/, 'Step timings: the paused class');
  const bar = body.slice(body.search(/<(?:a|div) class="flow-bar [^"]*"[^>]*data-node="b"/)).split(/<\/(?:a|div)>/)[0];
  assert.match(bar, /^<(?:a|div) class="flow-bar pos w kind-[a-z]+ sign-paused[ "]/, 'Flow bar: the paused class');
  assert.ok(bar.includes('<span class="sign-icon sign-paused" title="waiting">⏸</span>'), 'Flow bar: the paused icon');
  assert.ok(!/sign-running|◌/.test(timing + bar), 'not the running sign');
});

test('the shared base style gives the paused sign other colour tokens than the running sign', () => {
  const html = shell([{ key: 'p', name: 'P' }], { key: 'p', name: 'P' }, 'backlog', '', { views: [], pagePort: 1, running: 0 });
  const style = html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'));
  const rule = (cls) => { const m = new RegExp(`(?:^|\\n|,)[^{}\\n]*\\.${cls}\\b[^{}]*\\{([^}]*)\\}`).exec(style); assert.ok(m, `a rule for .${cls}`); return m[1]; };
  const tokens = (cls) => [...rule(cls).matchAll(/--sign(?:-bg)?:var\((--[a-z-]+)\)/g)].map((m) => m[1]);
  assert.deepEqual(tokens('sign-running'), ['--done', '--done-bg'], 'running is on the done colours');
  assert.deepEqual(tokens('sign-paused'), ['--warn', '--warn-bg'], 'paused is on the waiting colours');
  assert.notDeepEqual(tokens('sign-paused'), tokens('sign-running'));
});

test('the workflow definition page shows its source as plain text, with no badge or sign', async (t) => {
  const s = await start(t);
  const file = path.join(s.dir, '.archon', 'workflows', 'hornbook', 'hornbook-groom', 'hornbook-groom.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'name: hornbook-groom\ndescription: Grooms a task.\nnodes:\n  - id: load\n    bash: |\n      true\n');
  const body = await page(s.url, '/p/shop/workflows/def/hornbook-groom');
  const head = body.slice(body.indexOf('<h1>'), body.indexOf('<h1>') + 200);
  assert.match(head, /^<h1>hornbook-groom<\/h1><p class="wf-source">Source: Hornbook<\/p>/);
  assert.ok(!/class="(?:badge|sign)\b/.test(head), 'no badge or sign class');
});
