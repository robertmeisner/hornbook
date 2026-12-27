// DH-2885: the last finished Metrics reports are kept on disk, so a restarted hb ui shows them at once with their age. The
// views are called in-process as in ui-metrics-demand.test.mjs; a new project object is a new panel. The repository is a
// folder with a `.git`, the clock is a mock and the reader a fake: no hb metrics process, server, network or wait.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { TEST_TMP } from './temp-root.mjs';
import { METRICS_VIEW } from '../src/ui-metrics.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const MIN = 60000;
const OPUS = 'hornbook-task.review=claude/claude-opus-5-5 high';
const NOTICE = 'The report is being computed';

const row = (measureId, value) => ({ measureId, dimensions: {}, value, sampleSize: 4, eligibleCount: 4, sourceCoverage: 'complete', cohort: OPUS });
// A report whose one cohort ran, with `pass` as its first-pass build rate.
function report(args, pass = 0.5) {
  const window = { since: '2026-11-24T00:00:00.000Z', until: '2026-12-01T00:00:00.000Z' };
  if (args.includes('--view')) return { schemaVersion: 2, projects: [{ ...window, columns: [{ column: 'x', provider: 'claude', model: 'claude-opus-5-5', effort: 'high', firstPass: { value: pass, sampleSize: 1 } }], excluded: {} }] };
  const win = { ...window, rows: [row('runs.count', 2), row('quality.first_pass_builds', pass)], headline: { [OPUS]: { usdPerTask: { value: 3, sampleSize: 2 } } } };
  return { schemaVersion: 2, measures: {}, projects: [{ cohorts: [{ key: OPUS, workflow: 'hornbook-task', steps: [{ step: 'review', provider: 'claude', model: 'claude-opus-5-5', class: 'frontier', effort: 'high' }] }], current: win, previous: { ...win, rows: [] } }] };
}

const drain = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };
const clock = (t) => t.mock.timers.enable({ apis: ['Date'], now: NOW });
function repository() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'ui-metrics-kept-'));
  fs.mkdirSync(path.join(dir, '.git'));
  return dir;
}
// One panel over the checkout `dir`, whose reader answers through `answer(args)` and records what it was asked.
function panel(dir, answer = () => new Promise(() => {})) {
  const project = { key: 'shop', name: 'shop', ledger: 'abc', needsYou: [], done: [], dir };
  const signal = new AbortController().signal;
  const calls = [];
  const metrics = async (p, args) => { calls.push(args); return answer(args); };
  const ctx = () => ({ now: Date.now(), ownRuns: async () => ({ runs: [] }) });
  return {
    calls,
    metrics: (search = '') => METRICS_VIEW.route({ project, parts: ['p', 'shop', 'metrics'], query: new URLSearchParams(search), ctx: ctx(), metrics, signal }),
    // All projects side by side, opened: this project beside one that cannot be read.
    beside: async () => (await METRICS_VIEW.route({ project, projects: [project, { key: 'gone', name: 'gone', error: 'unreadable' }], parts: ['p', 'shop', 'metrics'], query: new URLSearchParams('projects=1'), ctx: ctx(), metrics, signal })).split('<h2>All projects side by side')[1],
  };
}
// A first panel that finishes its five reports in `dir`, then stops.
async function finished(dir, pass) {
  const first = panel(dir, (args) => report(args, pass));
  await first.metrics();
  await drain();
  return first;
}
const cacheDir = (dir) => path.join(dir, '.git', 'hb', 'cache');
const keptFiles = (dir) => (fs.existsSync(cacheDir(dir)) ? fs.readdirSync(cacheDir(dir)).filter((n) => /^metrics-report-.*\.gz$/.test(n)).map((n) => path.join(cacheDir(dir), n)) : []);
// Rewrites every kept report through `change`, as another hb version would have written it.
function rewrite(dir, change) {
  const files = keptFiles(dir);
  assert.equal(files.length, 5, 'the five reports of the page are kept');
  for (const file of files) fs.writeFileSync(file, gzipSync(JSON.stringify(change(JSON.parse(gunzipSync(fs.readFileSync(file)))))));
}
const tile = (body, name) => /<span class="tile-value">([^<]*)<\/span>/.exec(body.slice(body.indexOf(`<span class="label">${name}</span>`)))?.[1];
const age = (body) => (/<p id="metrics-age"[^>]*>(.*?)<\/p>/.exec(body)?.[1] ?? '').replace(/<[^>]*>/g, '');

test('a second panel over the same repository shows the last report, its age and that a new one is being made', async (t) => {
  clock(t);
  const dir = repository();
  await finished(dir);
  t.mock.timers.tick(12 * MIN);
  const second = panel(dir);
  const body = await second.metrics();
  assert.equal(tile(body, 'First-pass build rate'), '50%');
  assert.equal(age(body), 'Read 12 min ago · a new report is being made');
  assert.ok(!body.includes(NOTICE), 'nothing waits');
  await drain();
  assert.deepEqual(second.calls, [[]], 'the new report is being read');
  const beside = await panel(dir).beside();
  assert.match(beside, /First-pass build rate, last 7 days, 50%/);
  assert.match(beside, /Read <time [^>]*>12 min ago<\/time> · a new report is being made/);
});

test('a report that is not ten minutes old is shown without a new one, and the comparison of all projects does not name its age', async (t) => {
  clock(t);
  const dir = repository();
  await finished(dir);
  t.mock.timers.tick(9 * MIN);
  const second = panel(dir);
  assert.equal(age(await second.metrics()), 'Read 9 min ago');
  assert.doesNotMatch(await second.beside(), /9 min ago/);
  await drain();
  assert.deepEqual(second.calls, []);
});

test('a report of another hb version is shown with that version named, and a new one starts at once', async (t) => {
  clock(t);
  const dir = repository();
  await finished(dir);
  rewrite(dir, (kept) => ({ ...kept, hb: '0.1.2' }));
  t.mock.timers.tick(2 * MIN);
  const second = panel(dir, (args) => report(args, 0.75));
  const body = await second.metrics();
  assert.equal(tile(body, 'First-pass build rate'), '50%');
  assert.equal(age(body), 'Read 2 min ago · made by hb 0.1.2 · a new report is being made');
  await drain();
  const after = await second.metrics();
  assert.equal(tile(after, 'First-pass build rate'), '75%', 'only until the new one is ready');
  assert.equal(age(after), 'Read just now');
  assert.equal(second.calls.length, 5, 'each once');
});

test('another checkout, period or shape, a report no view can draw and a damaged file show the waiting place', async (t) => {
  clock(t);
  const dir = repository();
  await finished(dir);
  assert.ok(!(await panel(dir).metrics()).includes(NOTICE), 'the same checkout and question has its report');
  const linked = fs.mkdtempSync(path.join(TEST_TMP, 'ui-metrics-kept-linked-'));
  const own = path.join(dir, '.git', 'worktrees', 'linked');
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(linked, '.git'), `gitdir: ${own}\n`);
  assert.ok((await panel(linked).metrics()).includes(NOTICE), 'another checkout');
  assert.ok((await panel(dir).metrics('days=14')).includes(NOTICE), 'another period');
  const whole = keptFiles(dir).map((file) => [file, fs.readFileSync(file)]);
  const bad = {
    'another shape': (kept) => ({ ...kept, value: { ...kept.value, schemaVersion: 3 } }),
    'a report without a window': (kept) => ({ ...kept, value: { ...kept.value, projects: [{}] } }),
    'a report that breaks the drawing': (kept) => ({ ...kept, value: { ...kept.value, projects: [{ ...kept.value.projects[0], current: { rows: [null] } }] } }),
  };
  for (const [name, change] of Object.entries(bad)) {
    rewrite(dir, change);
    const p = panel(dir);
    assert.ok((await p.metrics()).includes(NOTICE), name);
    await drain();
    assert.deepEqual(p.calls, [[]], `${name}: its report is read once`);
    assert.match(await panel(dir).beside(), /class="ov-value ov-wait"/, `${name}: the comparison waits too`);
    for (const [file, bytes] of whole) fs.writeFileSync(file, bytes);
  }
  for (const [file, bytes] of whole) fs.writeFileSync(file, bytes.subarray(0, bytes.length >> 1));
  assert.ok((await panel(dir).metrics()).includes(NOTICE), 'a damaged file');
});

test('of 30 kept reports the newest 24 remain', async (t) => {
  clock(t);
  const dir = repository();
  const first = panel(dir, (args) => report(args));
  // One address of one table reads one report.
  for (let i = 0; i < 30; i++) {
    await first.metrics(new URLSearchParams({ since: `2026-10-${String(i + 1).padStart(2, '0')}`, cohort: OPUS, group: 'Quality' }));
    await drain();
    for (const file of keptFiles(dir)) { const at = fs.statSync(file).mtimeMs / 1000 - 60; fs.utimesSync(file, at, at); }
  }
  assert.equal(first.calls.length, 30);
  assert.equal(keptFiles(dir).length, 24);
  const shows = async (day) => !(await panel(dir).metrics(new URLSearchParams({ since: day, cohort: OPUS, group: 'Quality' }))).includes(NOTICE);
  assert.deepEqual([await shows('2026-10-06'), await shows('2026-10-07'), await shows('2026-10-30')], [false, true, true]);
});

// The page script over a stub document made from the page's own markup: the parts it finds by id, their folds and marks.
function open(body, look) {
  const parts = (html) => {
    const found = new Map();
    for (const [, tag, id, attrs] of html.matchAll(/<(div|p) id="(metrics-[a-z]+)"([^>]*)>/g)) {
      const from = html.indexOf(`<${tag} id="${id}"`);
      const text = tag === 'p' ? html.slice(from, html.indexOf('</p>', from)) : html.slice(from);
      const folds = [...text.matchAll(/<details[^>]*><summary>(.*?)<\/summary>/g)].map((m) => ({ open: false, querySelector: () => ({ textContent: m[1].replace(/<[^>]*>/g, '') }) }));
      const attribute = (name) => new RegExp(` ${name}(?:="([^"]*)")?(?: |$)`).exec(attrs);
      found.set(id, { id, text, folds, hasAttribute: (n) => attribute(n) !== null, getAttribute: (n) => attribute(n)?.[1] ?? null, querySelectorAll: (sel) => (sel === 'details' ? folds : []), replaceWith(n) { changes.push([id, look.at]); shown.set(id, n); } });
    }
    return found;
  };
  const changes = [], timers = [];
  const shown = parts(body);
  const having = (map, sel) => [...map.values()].filter((e) => sel.split(',').some((s) => e.hasAttribute(s.trim().slice(1, -1))));
  const doc = (map) => ({ getElementById: (id) => map.get(id) ?? null, querySelectorAll: (sel) => having(map, sel), querySelector: (sel) => having(map, sel)[0] ?? null, importNode: (n) => n });
  const src = /<script id="metrics-live">([\s\S]*?)<\/script>/.exec(body)?.[1] ?? assert.fail('an open page over a due report carries the page script');
  vm.runInNewContext(src, {
    Date, Math, location: { href: '/p/shop/metrics' }, setTimeout: (fn) => { timers.push(fn); }, document: doc(shown),
    fetch: async () => { const page = await look.fetch(); return { ok: true, text: async () => page }; },
    DOMParser: class { parseFromString(page) { return doc(parts(page)); } },
  });
  return { shown, changes, timers, next: async () => { (timers.shift() ?? assert.fail('the page looks again'))(); await drain(); } };
}

test('an open page changes its numbers and their age together, once, and an open fold stays open', async (t) => {
  clock(t);
  const dir = repository();
  await finished(dir);
  t.mock.timers.tick(12 * MIN);
  const gates = [];
  const second = panel(dir, (args) => new Promise((resolve) => { gates.push(() => resolve(report(args, 0.75))); }));
  const look = { at: 0, fetch: () => second.metrics() };
  const page = open(await second.metrics(), look);
  const report1 = page.shown.get('metrics-report');
  const fold = report1.folds.find((f) => f.querySelector().textContent.startsWith('Measure tables')) ?? assert.fail('the kept report is shown with its fold');
  fold.open = true;
  // The five new reports end one after the other, a look between them.
  for (let i = 0; i < 5; i++) {
    await drain();
    t.mock.timers.tick(MIN);
    gates.shift()();
    await drain();
    look.at = i + 1;
    if (i < 4) {
      await page.next();
      assert.equal(tile(page.shown.get('metrics-report').text, 'First-pass build rate'), '50%', 'the old numbers stand');
      assert.match(age(`${page.shown.get('metrics-age').text}</p>`), /^Read 1[2-6] min ago · a new report is being made$/, 'and are never called new');
    }
  }
  assert.equal(page.changes.filter(([id]) => id === 'metrics-report').length, 0);
  await page.next();
  assert.equal(tile(page.shown.get('metrics-report').text, 'First-pass build rate'), '75%');
  assert.equal(age(`${page.shown.get('metrics-age').text}</p>`), 'Read 5 min ago', 'the oldest new report');
  assert.deepEqual(page.changes.filter(([, at]) => at === 5).map(([id]) => id).sort(), ['metrics-age', 'metrics-report'], 'both in one look');
  assert.ok(page.shown.get('metrics-report').folds.find((f) => f.querySelector().textContent.startsWith('Measure tables')).open, 'the fold stays open');
  assert.deepEqual(page.timers, [], 'and it looks no more');
  assert.equal(second.calls.length, 5);
});

for (const [name, answer] of [['succeed', (args) => report(args, 0.75)], ['fail', () => { throw new Error('hb metrics: no space'); }]]) {
  test(`a page left open over a due report asks for each of its five reports once when the new ones take long and ${name}`, async (t) => {
    clock(t);
    const dir = repository();
    await finished(dir);
    t.mock.timers.tick(12 * MIN);
    const gates = [];
    const second = panel(dir, (args) => new Promise((resolve) => { gates.push(resolve); }).then(() => answer(args)));
    const page = open(await second.metrics(), { fetch: () => second.metrics() });
    // Each new report takes eleven minutes, so the first is due again long before the last has ended.
    for (let i = 0; i < 5; i++) {
      await drain();
      for (let k = 0; k < 11; k++) { t.mock.timers.tick(MIN); await page.next(); }
      gates.shift()();
      await drain();
    }
    while (page.timers.length && second.calls.length < 7) await page.next();
    assert.deepEqual(second.calls.map((args) => JSON.stringify(args)).filter((a, i, all) => all.indexOf(a) !== i), [], 'none twice');
    assert.equal(second.calls.length, 5);
    const says = age(`${page.shown.get('metrics-age').text}</p>`);
    if (name === 'fail') assert.match(says, /^Read 1 h ago · the last try for a new report failed: .*no space$/);
    else assert.equal(says, 'Read 55 min ago');
    t.mock.timers.tick(9 * MIN);
    await second.metrics();
    assert.equal(second.calls.length, 5, 'nine minutes after the last ended nothing is due');
    t.mock.timers.tick(MIN);
    await second.metrics();
    await drain();
    assert.equal(second.calls.length, 6, 'ten minutes after it ended the next one starts');
  });
}

test('two first reads that fail are each tried once while the page is open', async (t) => {
  clock(t);
  const gates = [];
  const p = panel(repository(), (args) => new Promise((resolve) => { gates.push(resolve); }).then(() => { if (args[0] === '--since' && args[1] !== '2026-11-25') throw new Error('hb metrics: refused'); return report(args); }));
  const page = open(await p.metrics(), { fetch: () => p.metrics() });
  for (let i = 0; i < 12 && page.timers.length; i++) { await drain(); gates.shift()?.(); await drain(); await page.next(); }
  assert.deepEqual(page.timers, [], 'the page stops looking');
  assert.equal(p.calls.length, 5, 'and nothing is tried again behind it');
});
