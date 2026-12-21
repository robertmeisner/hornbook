import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { boxFor, install } from './ui-page-helpers.mjs';
import { pageRecordPath } from '../src/ui-state.mjs';
import { runSources } from '../src/ui-run-sources.mjs';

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
  assert.ok(overview.includes('href="/combined-runs"'));
  for (const [query, expected] of [['', [0, 1, 2]], ['machine=Studio', [0, 1]], ['system=windows', [0, 2]],
    ['project=shop-wsl', [1]], ['machine=Caf%C3%A9+Nord&system=windows&project=shop-win', [2]],
    ['machine=Studio&system=wsl&project=shop-win', []], ['machine=%3Cprivate-decoy%3E', []]]) {
    const page = await get('/combined-runs?' + query);
    assert.ok(page.includes('href="/overview">All projects</a>'));
    assert.ok(!page.includes('private-decoy'));
    const matches = [...page.matchAll(/<tr data-key="[^"]+"><td>([^<]+)<\/td><td>([^<]+)<\/td><td>([^<]+)<\/td>/g)];
    assert.deepEqual(matches.map(m => m.slice(1)), expected.map(i => {
      const { machine, system, project } = sources[i];
      return [machine, system, project];
    }), query);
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
  return { reads, files, show: (ms = 0, query = '') => render(new URLSearchParams(query), instant + ms) };
}

test('observation age includes both endpoints and ignores event age', () => {
  const { show, files } = fixture();
  files.set(path.resolve(studio.file), { ...report, runs: [{ ...row, at: iso(-90000) }] });
  for (const ms of [0, 60000]) {
    const html = show(ms);
    for (const value of ['Studio', 'windows', 'shop-win', iso(-90000), at, 'running', row.task, row.workflow, row.run, row.attempt]) {
      assert.ok(html.includes('<td>' + value + '</td>'), value);
    }
  }
  assert.match(show(60001), /Stale · last seen running/);
  assert.match(fixture().show(-1), /unavailable.*No matching runs/s);
});

test('outage freezes history until a newer observation, including partial journal recovery', () => {
  const { files, show } = fixture();
  const file = path.resolve(studio.file);
  assert.match(show(), /<td>running</);
  files.delete(file);
  assert.match(show(), /unavailable.*Stale · last seen running/s);
  for (const update of [null, { runs: [row, {}] }, { observedAt: iso(-1) }, {}, { observedAt: iso(2) },
    { observedAt: '2026-02-31T00:00:00.000Z' }, { project: 'decoy' }, { system: 'wsl' }]) {
    files.set(file, update && { ...report, ...update });
    assert.match(show(1), /unavailable.*Stale · last seen running/s);
  }
  const other = { ...row, attempt: 'c'.repeat(64), status: 'unknown', at: iso(1) };
  files.set(file, { ...report, observedAt: iso(1), warnings: ['journal-damage'], runs: [other] });
  assert.match(show(1), /journal-damage.*<td>unknown<.*Stale · last seen running/s);
  files.set(file, { ...report, observedAt: iso(2), runs: [{ ...row, status: 'passed' }, other] });
  const recovered = show(2);
  assert.match(recovered, /<td>passed</);
  assert.doesNotMatch(recovered, /running|unavailable|Stale|journal-damage/);
});

test('only configured files and public fields reach the page', () => {
  const { files, show, reads } = fixture();
  const file = path.resolve(studio.file);
  files.set(path.resolve('decoy.json'), report);
  files.set(file, { ...report, project: 'unexpected', runs: [row] });
  assert.doesNotMatch(show(), /unexpected|DH-1/);
  files.set(file, { ...report, log: 'private', runs: [{ ...row, task: 'private', workflow: '<script>', path: 'decoy.json', command: 'private' }] });
  const html = show();
  assert.match(html, /<td>running</);
  assert.doesNotMatch(html, /private|script|decoy/);
  assert.doesNotMatch(show(0, 'machine=<script>&file=decoy.json'), /script|decoy|<td>/);
  assert.deepEqual(reads, ['manifest.json', 'one.json', 'one.json', 'one.json']);
  for (const invalid of [{ status: 'private' }, { at: 'private' }, { run: 'private' }, { attempt: [row.attempt] }]) {
    files.set(file, { ...report, observedAt: iso(1), runs: [{ ...row, ...invalid }] });
    assert.match(show(1), /unavailable.*last seen running/s);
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
  assert.doesNotMatch(html, /<td>running</);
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
  assert.doesNotMatch(html, /<td>running</);
});
