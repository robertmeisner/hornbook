// DH-1035: hb brief and hb report show one read-only ui line from this project's page start record. The page answer is
// injected and the records are fixture files, so no server is started, stopped or probed over the network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { report, render } from '../src/report.mjs';
import { pageRecordPath, uiState } from '../src/ui-state.mjs';
import { statePath } from '../src/names.mjs';
import { writeJson } from '../src/util.mjs';

const NOW = '2026-11-21T00:00:00.000Z';
const DEAD_PID = 2147483647;

// A minimal project on the per-part path: the manifest keeps brief out of the no-harness state (DH-506).
function fixture(name) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, `dh1014-${name}-`));
  writeJson(path.join(dir, 'harness.json'), {});
  return dir;
}

const command = (dir) => `hb ui --project ${path.resolve(dir)}`;

// The DH-1035 page start record: the page process, its bound port and the project it serves.
const record = (dir, fields) => ({ pid: process.pid, port: 3090, project: path.resolve(dir), host: 'fixture-host', startedAt: NOW, ...fields });

// The DH-1012 console record, which no longer decides the line.
const consoleRecord = (dir) => ({ pid: process.pid, port: 3090, project: path.resolve(dir), host: 'fixture-host', release: 'rel-1', pin: '0.14.0', startedAt: NOW });

// Both outputs of the two commands, with the one page read already resolved.
const briefFor = (dir, ui) => brief(dir, { fetch: false, now: NOW, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, ui });
const reportFor = (dir, ui) => report(dir, { now: NOW, since: NOW, runs: async () => ({ runs: [] }), balance: async () => ({ error: 'not read' }), env: {}, ui: async () => ui });

const assertBothOutputs = async (dir, ui, line) => {
  const b = briefFor(dir, ui);
  assert.deepEqual(b.uiState, ui, 'hb brief --json carries the ui state');
  assert.match(briefText(b), line);
  const r = await reportFor(dir, ui);
  assert.deepEqual(r.uiState, ui, 'hb report --json carries the ui state');
  assert.match(render(r), line);
};

test('a live page record with an answering page shows its URL and pid', async () => {
  const dir = fixture('live');
  writeJson(pageRecordPath(dir), record(dir, {}));
  const urls = [];
  const fetchImpl = async (url) => { urls.push(url); return { ok: true }; };
  const ui = await uiState(dir, { fetchImpl });
  assert.deepEqual(urls, ['http://127.0.0.1:3090/'], 'one page read, on the recorded port');
  assert.deepEqual(ui, { state: 'live', url: 'http://127.0.0.1:3090/', pid: process.pid });
  await assertBothOutputs(dir, ui, new RegExp(`ui: running at http://127\\.0\\.0\\.1:3090/ \\(pid ${process.pid}\\)`));
});

test('a dead page record shows the proposal, and a dead pid is not read', async () => {
  const dir = fixture('dead');
  writeJson(pageRecordPath(dir), record(dir, { pid: DEAD_PID }));
  let reads = 0;
  const ui = await uiState(dir, { fetchImpl: async () => { reads += 1; return { ok: true }; } });
  assert.equal(reads, 0, 'a recorded pid that is gone is not read');
  assert.deepEqual(ui, { state: 'dead', url: 'http://127.0.0.1:3090/', pid: DEAD_PID, command: command(dir), proposal: `to start the page, run: ${command(dir)}` });
  await assertBothOutputs(dir, ui, new RegExp(`ui: not running; to start the page, run: ${command(dir).replaceAll('.', '\\.')}`));

  // DH-1762: any HTTP answer from a live pid's port is a running page, whatever its status, after exactly one read.
  writeJson(pageRecordPath(dir), record(dir, {}));
  let answered = 0;
  const erroring = await uiState(dir, { fetchImpl: async () => { answered += 1; return { ok: false, status: 500 }; } });
  assert.equal(answered, 1);
  assert.equal(erroring.state, 'live', 'an HTTP answer of any status means the page process serves its port');
  assert.equal(erroring.pid, process.pid);
  let thrown = 0;
  const refused = await uiState(dir, { fetchImpl: async () => { thrown += 1; throw new Error('ECONNREFUSED'); } });
  assert.equal(thrown, 1, 'a refused connection is one failed read');
  assert.equal(refused.state, 'dead', 'a refused connection is a dead record');
});

test('no page record shows the proposal', async () => {
  const dir = fixture('empty-record');
  writeJson(pageRecordPath(dir), null);
  let reads = 0;
  const ui = await uiState(dir, { fetchImpl: async () => { reads += 1; return { ok: true }; } });
  assert.equal(reads, 0, 'no record means no page read');
  assert.deepEqual(ui, { state: 'none', command: command(dir), proposal: `to start the page, run: ${command(dir)}` });
  await assertBothOutputs(dir, ui, new RegExp(`ui: not running; to start the page, run: ${command(dir).replaceAll('.', '\\.')}`));
});

test('no ui-page.json at all shows the proposal with the bare command', async () => {
  const dir = fixture('no file (v1.0) [ui]');
  const ui = await uiState(dir);
  assert.deepEqual(ui, { state: 'none', command: command(dir), proposal: `to start the page, run: ${command(dir)}` });
  assert.equal(ui.command, `hb ui --project ${path.resolve(dir)}`, 'the bare command is printed exactly');
  await assertBothOutputs(dir, ui, new RegExp(`ui: not running; to start the page, run: hb ui --project ${path.resolve(dir).replaceAll('.', '\\.')}`));
});

test('a live console record alone does not make the line say running', async () => {
  const dir = fixture('console-only');
  writeJson(statePath(dir, 'ui.json'), consoleRecord(dir));
  let reads = 0;
  const ui = await uiState(dir, { fetchImpl: async () => { reads += 1; return { ok: true }; } });
  assert.equal(reads, 0, 'a console is not the page, so nothing is read');
  assert.deepEqual(ui, { state: 'none', command: command(dir), proposal: `to start the page, run: ${command(dir)}` });
  await assertBothOutputs(dir, ui, new RegExp(`ui: not running; to start the page, run: ${command(dir).replaceAll('.', '\\.')}`));
});

// DH-1762: a real page on a local port whose `/` answers at once with a redirect to a page that takes 2 seconds to render,
// or, when silent, a port that accepts connections and never answers. The 2-second timer is cleared when the server
// closes, so no test waits for it.
async function slowPage({ silent = false } = {}) {
  const timers = new Set();
  const server = http.createServer((req, res) => {
    if (silent) return;
    if (req.url === '/') { res.writeHead(302, { location: '/project/overview' }); res.end(); return; }
    const timer = setTimeout(() => { timers.delete(timer); res.end('overview'); }, 2000);
    timers.add(timer);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = () => new Promise((resolve) => {
    for (const timer of timers) clearTimeout(timer);
    server.closeAllConnections();
    server.close(resolve);
  });
  return { port: server.address().port, close };
}

test('a live page whose / redirects at once to a page that takes 2 seconds to render shows as running', async (t) => {
  const page = await slowPage();
  t.after(page.close);
  const dir = fixture('slow');
  writeJson(pageRecordPath(dir), record(dir, { port: page.port }));
  const ui = await uiState(dir);
  assert.deepEqual(ui, { state: 'live', url: `http://127.0.0.1:${page.port}/`, pid: process.pid });
  await assertBothOutputs(dir, ui, new RegExp(`ui: running at http://127\\.0\\.0\\.1:${page.port}/ \\(pid ${process.pid}\\)`));
});

test('a live pid whose port gives no answer within the limit shows the proposal', async (t) => {
  const page = await slowPage({ silent: true });
  t.after(page.close);
  const dir = fixture('silent');
  writeJson(pageRecordPath(dir), record(dir, { port: page.port }));
  const ui = await uiState(dir, { timeout: 50 });
  assert.deepEqual(ui, { state: 'dead', url: `http://127.0.0.1:${page.port}/`, pid: process.pid, command: command(dir), proposal: `to start the page, run: ${command(dir)}` });
  await assertBothOutputs(dir, ui, new RegExp(`ui: not running; to start the page, run: ${command(dir).replaceAll('.', '\\.')}`));
});
