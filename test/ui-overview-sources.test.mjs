// DH-2876: a project's own Overview says the same in the same words, and an older console is no missing fact.
// DH-2637: the project table of `/overview` also says what the connected reports (HB_UI_SOURCES) hold: a figure in the
// Running cell of a project already listed, a row of its own for any other. One case goes through the page server; the
// others render the view in process over stand-in reports. The page clock is fixed, and no Archon, network or provider runs.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { runObject } from './ui-workflow-helpers.mjs';
import { boxFor, install, optionsFor, output, readAt, readyUrl, startUi } from './ui-page-helpers.mjs';
import { OVERVIEW_VIEW } from '../src/ui-overview.mjs';
import { runSources } from '../src/ui-run-sources.mjs';

const T0 = Date.parse('2026-10-01T10:00:00.000Z');
const iso = (ms) => new Date(T0 + ms).toISOString();
const run = (n, status = 'running') => ({ run: String(n).repeat(64), attempt: String(n + 1).repeat(64), at: iso(-90000), status, task: 'DH-1', workflow: 'hornbook-task' });
const report = (source, runs = [run(1)], more = {}) => ({ version: 1, system: source.system, project: source.project, observedAt: iso(0), warnings: [], runs, ...more });
const source = (project, system = 'windows', machine = 'Studio') => ({ machine, system, project, file: `${machine}-${system}-${project}.json` });

const text = (html) => html.replace(/<[^>]+>/g, '').replaceAll('\u00a0', ' ').trim();
// The summary table's rows, each as its cells' markup.
function rows(body) {
  const table = body.match(/<table class="[^"]*\bov-summary\b[^"]*">[\s\S]*?<\/table>/)?.[0] ?? '';
  return [...table.matchAll(/<tr data-key="[^"]*">([\s\S]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]));
}
const combinedLinks = (html) => [...html.matchAll(/href="\/combined-runs\?([^"]*)"/g)].map((m) => Object.fromEntries(new URLSearchParams(m[1].replaceAll('&amp;', '&'))));

test('the page server shows a build running on the other system in the row of the same project', async (t) => {
  // The other system of whichever one runs this test.
  const [system, name] = process.platform === 'win32' ? ['wsl', 'WSL'] : ['windows', 'Windows'];
  const { root } = boxFor('overview-sources');
  const shop = source('shop', system);
  fs.writeFileSync(path.join(root, 'sources.json'), JSON.stringify([shop]));
  fs.writeFileSync(path.join(root, shop.file), JSON.stringify(report(shop)));
  const before = process.env.HB_UI_SOURCES;
  process.env.HB_UI_SOURCES = path.join(root, 'sources.json');
  t.after(() => { if (before === undefined) delete process.env.HB_UI_SOURCES; else process.env.HB_UI_SOURCES = before; });
  const dirs = ['shop', 'books'].map((project) => install(snapshot('ui-overview-sources', () => setup(1)), { name: project }));
  const out = output();
  const signals = new EventEmitter();
  const done = startUi(t, dirs, optionsFor({ root }, out, { signals, extra: { now: () => new Date(T0 + 12000) } }));
  const url = await readyUrl(out);
  const [first, second] = rows(await readAt(new URL('/overview', url).toString()));
  assert.match(text(first[2]), new RegExp(`^0 runs · 1 on ${name}`), 'the row says what runs on the other system');
  assert.deepEqual(combinedLinks(first[2]), [{ machine: 'Studio', system, project: 'shop' }]);
  assert.equal(text(second[2]), '0 runs', 'a project without a report keeps its own figure alone');
  signals.emit('SIGINT');
  assert.equal(await done, 0);
});

// Renders `/overview` of the projects `names` (with `one`, the first project's own page) at T0 + `ms` on a dashboard
// running on `host`; `files` maps each source to its report, null for a missing one; `list` answers Archon's run list.
function overview(files, { names = ['shop'], ms = 0, host = 'wsl', entries = files.map(([s]) => s), one = false, list = { runs: [] }, more = {} } = {}) {
  const held = new Map([[path.resolve('sources.json'), entries], ...files.map(([s, r]) => [path.resolve(s.file), r])]);
  const combined = runSources('sources.json', (file) => { if (!held.get(file)) throw Error('private read error'); return held.get(file); }, host);
  const projects = names.map((key) => ({ key, name: key, ledger: 'abc', needsYou: [], done: [], dir: path.join(TEST_TMP, 'ui-overview-sources-none') }));
  const ctx = { now: T0 + ms, ownRuns: async () => list, sources: () => combined.inProgress(T0 + ms), ...more };
  const read = async () => ({ tasks: [] });
  return OVERVIEW_VIEW.route({ project: projects[0], parts: one ? ['p', names[0], 'overview'] : ['overview'], query: new URLSearchParams(), ctx, projects, read });
}

test('a listed project says how many runs its other system has in progress, how fresh that is, and links to them', async () => {
  const shop = source('Shop');
  const runs = [run(1), run(2, 'queued'), run(3, 'pending'), run(4, 'paused'), run(5, 'passed'), run(6, 'unknown')];
  const body = await overview([[shop, report(shop, runs)]], { ms: 12000 });
  assert.match(body, /<h2>Nothing needs you and nothing is running here\.<\/h2>/, 'the idle line speaks only for this dashboard');
  const [row, ...more] = rows(body);
  assert.deepEqual(more, [], 'the same project gets no second row');
  assert.equal(text(row[2]), '0 runs · 3 on Windows 12 s ago', 'paused, finished and unconfirmed runs are not counted');
  assert.deepEqual(combinedLinks(row[2]), [{ machine: 'Studio', system: 'windows', project: 'Shop' }]);
  assert.deepEqual([row[1], row[3], row[4]].map(text), ['0', '0', '0'], 'the other cells stay the project\'s own');
});

test('two machines of one system are told apart by their nicknames', async () => {
  const [studio, cafe] = [source('shop'), source('shop', 'windows', 'Café Nord')];
  const [row] = rows(await overview([[studio, report(studio)], [cafe, report(cafe, [])]]));
  assert.equal(text(row[2]), '0 runs · 1 on Windows (Studio) 0 s ago · 0 on Windows (Café Nord) 0 s ago');
  assert.deepEqual(combinedLinks(row[2]).map((l) => l.machine), ['Studio', 'Café Nord']);
});

test('a connected project that is not listed has its own row with its name, system and machine', async () => {
  const [books, own] = [source('books'), source('games', 'wsl')];
  const [, first, second] = rows(await overview([[books, report(books)], [own, report(own, [])]]));
  assert.equal(text(first[0]), 'books Windows · Studio');
  assert.equal(text(first[2]), '1 run 0 s ago');
  assert.deepEqual(combinedLinks(first[2]), [{ machine: 'Studio', system: 'windows', project: 'books' }]);
  assert.deepEqual([first[1], first[3], first[4]].map(text), ['—', '—', '—'], 'what the report does not tell is a dash, never 0');
  assert.equal(text(second[0]), 'games WSL · Studio', 'a report of the dashboard\'s own system still brings a project that is not listed');
  assert.ok(!first[0].includes('href='), 'the other system\'s project is not opened from here');
});

test('an outdated and a missing report are named in words, without a number', async () => {
  const [shop, books] = [source('shop'), source('books')];
  for (const [held, ms, word] of [[report(shop), 180001, 'outdated'], [null, 0, 'missing']]) {
    const [row, own] = rows(await overview([[shop, held], [books, held && report(books)]], { ms }));
    assert.equal(text(row[2]), `0 runs · Windows report ${word}`);
    assert.equal(text(own[2]), `Report ${word}`);
    assert.doesNotMatch(own[2].replace(/href="[^"]*"/g, ''), /\d/, 'no number, in its hover text either');
  }
  const [edge] = rows(await overview([[shop, report(shop)]], { ms: 180000 }));
  assert.match(text(edge[2]), /1 on Windows 180 s ago$/, 'three minutes is still current');
});

test('a report of the dashboard\'s own system adds nothing to a listed project', async () => {
  const shop = source('shop', 'wsl');
  assert.deepEqual(rows(await overview([[shop, report(shop)]])).map((r) => text(r[2])), ['0 runs']);
  assert.deepEqual(rows(await overview([[shop, report(shop)]], { host: 'windows' })).map((r) => text(r[2])), ['0 runs · 1 on WSL 0 s ago']);
});

test('a source list that cannot be used is named, and the listed projects are still drawn', async () => {
  const body = await overview([], { entries: [] });
  assert.match(body, /Connected reports unavailable\. Check HB_UI_SOURCES\./);
  assert.deepEqual(rows(body).map((r) => text(r[2])), ['0 runs']);
});

test('the hover text of an outdated report names the three minutes', async () => {
  const shop = source('shop');
  assert.match(await overview([[shop, report(shop)]], { ms: 180001 }), /title="The last report is more than three minutes old\."/);
});

// DH-2876: the Running now panel, or the one line in Needs you's place when nothing waits and nothing runs here.
const LOCAL = { runs: [1, 2].map((n) => ({ ...runObject({ id: `run-${n}`, workflow: 'hornbook-task', status: n === 2 ? 'paused' : 'running', codebase: { id: 'cb1' }, message: `Backlog task DH-${n} (version x): Task ${n}` }), current_step_name: 'implement' })) };
const runningNow = (body) => /<section class="panel ov-running" id="running-now">([\s\S]*?)<\/section>/.exec(body)?.[1] ?? /<div class="ov-line" id="running-now">([\s\S]*?)<\/div>/.exec(body)[1];

test('a project\'s own page says what its other system runs and how fresh that is, also when nothing runs here', async () => {
  const [shop, books] = [source('shop'), source('books')];
  const files = [[shop, report(shop, [run(1), run(2)])], [books, report(books)]];
  const quiet = runningNow(await overview(files, { one: true, ms: 12000 }));
  assert.match(text(quiet), /^Nothing needs you and nothing is running here\./);
  assert.match(text(quiet), /2 on Windows 12 s ago$/, 'the words of the project table');
  assert.deepEqual(combinedLinks(quiet), [{ machine: 'Studio', system: 'windows', project: 'shop' }], 'one link, to its own project\'s runs');
  const busy = runningNow(await overview(files, { one: true, ms: 12000, list: LOCAL }));
  assert.match(text(busy), /1 run · 1 paused · 2 on Windows 12 s ago/, 'beside what runs here');
  assert.match(text(runningNow(await overview([[shop, report(shop)]], { one: true, ms: 180001 }))), /Windows report outdated$/, 'an old report is named, without a number');
  assert.match(await overview([], { one: true, entries: [] }), /Connected reports unavailable\. Check HB_UI_SOURCES\./);
  assert.doesNotMatch(runningNow(await overview([], { one: true, list: LOCAL, more: { sources: undefined } })), /1 run ·/, 'without connected reports the rows say it all');
});

test('beside an older console the page counts the runs of the run list it read and calls nothing missing', async () => {
  const more = { legacy: true, consoleUrl: 'http://console.test', sources: undefined, fetchImpl: async () => { throw new Error('an older console is not read'); } };
  const all = await overview([], { list: LOCAL, more });
  assert.doesNotMatch(all, /Not shown/, 'the rows are all there');
  assert.equal(text(rows(all)[0][2]), '1 run', 'the project table counts them');
  const own = await overview([], { one: true, list: LOCAL, more });
  assert.doesNotMatch(own, /Not shown/);
  assert.match(text(runningNow(own)), /1 run · 1 paused/, 'and so does the project\'s own page');
  assert.match(OVERVIEW_VIEW.help, /older console/, 'Help says why live detail can be missing');
});

test('beside an older console a run list that cannot be read is still named', async () => {
  const more = { legacy: true, consoleUrl: 'http://console.test', sources: undefined, fetchImpl: async () => { throw new Error('an older console is not read'); } };
  for (const one of [false, true]) {
    const body = await overview([], { one, list: { error: 'list-failure-marker' }, more });
    assert.match(body, /<strong>Not shown:<\/strong> shop: Archon&#39;s run list is unavailable \(list-failure-marker\)/);
  }
});
