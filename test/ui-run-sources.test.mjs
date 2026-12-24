import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, readyUrl, startUi } from './ui-page-helpers.mjs';
import { pageRecordPath } from '../src/ui-state.mjs';
import { runSources } from '../src/ui-run-sources.mjs';
import { statePath } from '../src/names.mjs';
import { sha256 } from '../src/util.mjs';

const at = '2026-10-01T10:00:00.000Z';
const row = { run: 'a'.repeat(64), attempt: 'b'.repeat(64), at, status: 'running', task: 'DH-1', workflow: 'hornbook-task' };
const report = { version: 1, system: 'windows', project: 'shop-win', observedAt: at, warnings: [], runs: [row] };
const studio = { machine: 'Studio', system: 'windows', project: 'shop-win', file: 'one.json' };
const sources = [studio, { machine: 'Studio', system: 'wsl', project: 'shop-wsl', file: 'two.json' },
  { ...studio, machine: 'Café Nord', file: 'three.json' }];

test('one dashboard keeps local navigation and filters identical attempts by source', async t => {
  const dirs = ['shop', 'books'].map(name => install(snapshot('ui-sources', () => setup(1)), { name }));
  const { root } = boxFor('sources');
  const manifest = path.join(root, 'sources.json');
  fs.writeFileSync(manifest, JSON.stringify(sources));
  for (const { file, system, project } of sources) {
    fs.writeFileSync(path.join(root, file), JSON.stringify({ ...report, system, project, log: 'private-decoy' }));
  }
  const originals = sources.map(({ file }) => fs.readFileSync(path.join(root, file)));
  const probe = path.join(root, 'listen.cjs');
  fs.writeFileSync(probe, `const server = require('node:net').Server.prototype;
    const listen = server.listen;
    server.listen = function (...args) { console.log('listen-call'); return listen.apply(this, args); };`);
  const child = spawn(process.execPath, ['--require', probe, 'bin/hb.mjs', 'ui', '--port', '0',
    ...dirs.flatMap(dir => ['--project', dir])], { windowsHide: true, env: { ...process.env, HB_UI_SOURCES: manifest }, timeout: 45000 });
  const exit = once(child, 'close');
  t.after(async () => { if (child.exitCode === null) child.kill(); await exit; });
  let stdout = '', stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    stdout += chunk;
    if (stdout.includes('ui start reads done')) break;
  }
  assert.ok(stdout.includes('ui start reads done'), JSON.stringify([child.exitCode, stdout, stderr]));
  const base = new URL(stdout.match(/http:\/\/127\.0\.0\.1:\d+\//)[0]);
  for (const dir of dirs) {
    const record = JSON.parse(fs.readFileSync(pageRecordPath(dir)));
    assert.equal(record.pid, child.pid);
    assert.equal(String(record.port), base.port);
  }
  const get = async route => {
    const response = await fetch(new URL(route, base));
    assert.equal(response.status, 200);
    return response.text();
  };
  const overview = await get('/overview');
  const entry = html => /<a class="(section-link[^"]*)" href="([^"]*)"><svg class="icon workflows"/.exec(html).slice(1);
  assert.deepEqual(entry(overview), ['section-link', '/combined-runs'], 'Workflows of All projects leads to the page');
  assert.match(overview, /<\/table>[\s\S]*<a href="\/combined-runs">Runs on all systems<\/a>/, 'the Overview names it under its project table');
  const combined = await get('/combined-runs');
  assert.match(combined, /<title>Runs on all systems · All projects — Hornbook<\/title>/);
  assert.match(combined, /<h1>Runs on all systems<\/h1>/);
  assert.match(combined, /<p class="muted">What runs now and what ran earlier[^<]*<\/p>/);
  assert.deepEqual(entry(combined), ['section-link on', '/combined-runs']);
  assert.match(combined, /id="stop-button"/);
  assert.match(combined, /<a class="counter-link" href="\/combined-runs#running-now"><span class="counter running">.*?0 runs<\/span>/);
  assert.match(combined, /<section[^>]* id="running-now"/);
  const [, manual, heading] = /<a class="how-link" href="([^"#]*)#([^"]*)"/.exec(combined);
  assert.ok((await get(manual)).includes(`id="${heading}"`), 'the question mark leads to an existing heading');
  for (const [query, expected] of [['', [0, 1, 2]], ['machine=Studio', [0, 1]], ['system=windows', [0, 2]],
    ['project=shop-wsl', [1]], ['machine=Caf%C3%A9+Nord&system=windows&project=shop-win', [2]],
    ['machine=Studio&system=wsl&project=shop-win', []], ['machine=%3Cprivate-decoy%3E', []]]) {
    const page = await get('/combined-runs?' + query);
    assert.ok(page.includes('href="/overview">All projects</a>'));
    assert.ok(!page.includes('private-decoy'));
    // A row's key starts with the place of its source in the list.
    const matches = [...page.matchAll(/<tr data-key="(\d+)-[^"]+">/g)].map(m => Number(m[1]));
    assert.deepEqual(matches.sort(), expected, query);
  }
  for (const view of ['tasks', 'workflows']) {
    const route = overview.match(new RegExp('href="(/p/[^/]+/' + view + ')"'))[1];
    assert.ok((await get(route)).includes('<main'));
  }
  assert.deepEqual(sources.map(({ file }) => fs.readFileSync(path.join(root, file))), originals);
  const token = overview.match(/data-stop-token="([^"]+)"/)[1];
  const stop = await fetch(new URL('/hb-ui/stop', base), { method: 'POST',
    headers: { origin: base.origin, 'x-hb-restart-token': token } });
  assert.equal(stop.status, 202);
  assert.deepEqual(await exit, [0, null]);
  assert.equal(stdout.match(/listen-call/g)?.length, 1);
  assert.ok(!stderr.includes('private-decoy'));
  assert.deepEqual(fs.readdirSync(root).sort(), ['listen.cjs', 'one.json', 'sources.json', 'three.json', 'two.json']);
});

const instant = Date.parse(at);
const iso = ms => new Date(instant + ms).toISOString();

function fixture(entries = [studio]) {
  const reads = [];
  const files = new Map([[path.resolve('manifest.json'), entries], [path.resolve(studio.file), report]]);
  const render = runSources('manifest.json', file => {
    reads.push(path.basename(file));
    if (!files.has(file)) throw Error('private read error');
    return files.get(file);
  });
  return { reads, files, show: (ms = 0, query = '', ...open) => render(new URLSearchParams(query), instant + ms, ...open) };
}

const running = html => /id="running-now"[\s\S]*?<\/section>/.exec(html)?.[0].includes('</span>Running</span>') ?? false;

// DH-2897: a run somebody cancelled is neither failed nor passed, and a run names its task where its project is open here.
test('a cancelled run reads cancelled and stands under Other', () => {
  const { show, files } = fixture();
  files.set(path.resolve(studio.file), { ...report, runs: [{ ...row, status: 'cancelled' }] });
  const cancelled = show(0, 'state=other');
  assert.match(cancelled, /<\/span>Cancelled<\/span>/);
  assert.doesNotMatch(cancelled, /run-title/);
  assert.match(show(0, 'state=failed'), /No run matches this filter/);
});

test('a run names its task where its project is open here and the task list is there', () => {
  const { show, files } = fixture();
  const dir = boxFor('titles').root, project = { key: 'other', name: 'other', dir };
  fs.mkdirSync(path.dirname(statePath(dir, 'runs.jsonl')), { recursive: true });
  fs.writeFileSync(statePath(dir, 'runs.jsonl'), '{"run":"held-1","launch":"l-1"}\n');
  const there = { ...row, run: sha256('held-1'), status: 'passed' };
  files.set(path.resolve(studio.file), { ...report, runs: [there, { ...there, run: 'e'.repeat(64) }] });
  const titles = new Map([[project, new Map([['DH-1', 'Every <price> is right']])]]);
  const cells = html => [...html.matchAll(/<td class="run-lead">([\s\S]*?)<\/td>/g)].map(m => m[1]).sort();
  const link = '<a class="task-link" href="/p/other/task/DH-1">DH-1</a>';
  assert.deepEqual(cells(show(0, '', [project], titles)), [`${link} <span class="run-title">Every &lt;price&gt; is right</span>`, 'DH-1'], 'a run of a project that is not open keeps its number');
  assert.deepEqual(cells(show(0, '', [project], new Map())), [link, 'DH-1'], 'as before without a list');
  assert.deepEqual(cells(show(0, '', [project])), [link, 'DH-1']);
});

test('observation age includes both endpoints and ignores event age', () => {
  const { show, files } = fixture();
  files.set(path.resolve(studio.file), { ...report, runs: [{ ...row, at: iso(-90000) }] });
  for (const ms of [0, 180000]) assert.ok(running(show(ms)), String(ms));
  assert.match(show(180001), /Last seen running/);
  assert.ok(!running(show(180001)));
  assert.match(fixture().show(-1), /cannot be used.*No earlier runs/s);
});

test('outage freezes history until a newer observation, including partial journal recovery', () => {
  const { files, show } = fixture();
  const file = path.resolve(studio.file);
  assert.ok(running(show()));
  files.delete(file);
  assert.match(show(), /cannot be used.*Last seen running/s);
  for (const update of [null, { runs: [row, {}] }, { observedAt: iso(-1) }, {}, { observedAt: iso(2) },
    { observedAt: '2026-02-31T00:00:00.000Z' }, { project: 'decoy' }, { system: 'wsl' }]) {
    files.set(file, update && { ...report, ...update });
    assert.match(show(1), /cannot be used.*Last seen running/s);
  }
  const other = { ...row, attempt: 'c'.repeat(64), status: 'unknown', at: iso(1) };
  files.set(file, { ...report, observedAt: iso(1), warnings: ['journal-damage'], runs: [other] });
  assert.match(show(1), /No result.*Last seen running.*[Dd]amaged entries/s);
  files.set(file, { ...report, observedAt: iso(2), runs: [{ ...row, status: 'passed' }, other] });
  const recovered = show(2);
  assert.match(recovered, /<\/span>Passed<\/span>/);
  assert.doesNotMatch(recovered, /Running<|cannot be used|Last seen|[Dd]amaged/);
});

test('only configured files and public fields reach the page', () => {
  const { files, show, reads } = fixture();
  const file = path.resolve(studio.file);
  files.set(path.resolve('decoy.json'), report);
  files.set(file, { ...report, project: 'unexpected', runs: [row] });
  assert.doesNotMatch(show(), /unexpected|DH-1/);
  files.set(file, { ...report, log: 'private', runs: [{ ...row, task: 'private', workflow: '<script>', path: 'decoy.json', command: 'private' }] });
  const html = show();
  assert.ok(running(html));
  assert.doesNotMatch(html, /private|script|decoy/);
  assert.doesNotMatch(show(0, 'machine=<script>&file=decoy.json'), /script|decoy|<td/);
  assert.deepEqual(reads, ['manifest.json', 'one.json', 'one.json', 'one.json']);
  for (const invalid of [{ status: 'private' }, { at: 'private' }, { run: 'private' }, { attempt: [row.attempt] }]) {
    files.set(file, { ...report, observedAt: iso(1), runs: [{ ...row, ...invalid }] });
    assert.match(show(1), /cannot be used.*Last seen running/s);
  }
});

test('ambiguous and unsafe bindings fail before any report read', () => {
  for (const entry of [{ ...studio, file: 'another.json' }, { ...studio, machine: 'Other', file: './one.json' },
    ...['<script>', 'x'.repeat(65), '../private', 'https://private'].map(machine => ({ ...sources[2], machine })),
    ...['//private/share', 'https://private/report'].map(file => ({ ...sources[2], file }))]) {
    const { show, reads } = fixture([studio, entry]);
    assert.match(show(), /Source list unavailable/);
    assert.deepEqual(reads, ['manifest.json']);
  }
});

test('WSL rejects two spellings of one mounted Windows snapshot', () => {
  const manifest = path.resolve('/mnt/c/local-snapshots/sources.json');
  const render = runSources(manifest, file => {
    if (file === manifest) return [studio, { ...sources[2], file: 'ONE.JSON' }];
    if (file.toLowerCase() === path.join(path.dirname(manifest), studio.file).toLowerCase()) return report;
    throw Error();
  });
  const html = render(new URLSearchParams(), instant);
  assert.match(html, /Source list unavailable/);
  assert.doesNotMatch(html, /<td/);
});

test('different names for one local file cannot bind it to two machines', () => {
  const { root } = boxFor('aliases');
  const manifest = path.join(root, 'sources.json');
  fs.writeFileSync(manifest, JSON.stringify([studio, sources[2]]));
  const first = path.join(root, studio.file);
  fs.writeFileSync(first, JSON.stringify(report));
  fs.linkSync(first, path.join(root, sources[2].file));
  const html = runSources(manifest)(new URLSearchParams(), instant);
  assert.match(html, /Source list unavailable/);
  assert.doesNotMatch(html, /<td/);
});

test('without connected reports the page does not exist and Workflows opens the first project', async t => {
  const before = process.env.HB_UI_SOURCES;
  delete process.env.HB_UI_SOURCES;
  t.after(() => { if (before !== undefined) process.env.HB_UI_SOURCES = before; });
  const out = output(), signals = new EventEmitter();
  const done = startUi(t, ['shop', 'books'].map(name => install(snapshot('ui-sources', () => setup(1)), { name })), optionsFor(boxFor('no-sources'), out, { signals }));
  const url = await readyUrl(out);
  const missing = await fetch(new URL('/combined-runs', url));
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /<h1>Not found<\/h1>/);
  const overview = await (await fetch(new URL('/overview', url))).text();
  assert.match(overview, /href="\/p\/shop\/workflows"><svg class="icon workflows"/);
  assert.doesNotMatch(overview, /combined-runs/);
  signals.emit('SIGINT');
  assert.equal(await done, 0);
});
