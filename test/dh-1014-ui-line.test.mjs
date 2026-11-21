// DH-1014: hb brief and hb report show one read-only ui line. The health answer is injected and the console records are
// fixture files, so no server is started, stopped or probed over the network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { report, render } from '../src/report.mjs';
import { uiState } from '../src/ui-state.mjs';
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

// The DH-1012 console record: the process, its port and the project it serves.
const record = (dir, fields) => ({ pid: process.pid, port: 3090, project: path.resolve(dir), host: 'fixture-host', release: 'rel-1', pin: '0.14.0', startedAt: NOW, ...fields });

// Both outputs of the two commands, with the one health read already resolved.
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

test('a live record with an answering health shows its URL and pid', async () => {
  const dir = fixture('live');
  writeJson(statePath(dir, 'ui.json'), record(dir, {}));
  const urls = [];
  const fetchImpl = async (url) => { urls.push(url); return { ok: true, json: async () => ({ version: '0.14.0' }) }; };
  const ui = await uiState(dir, { fetchImpl });
  assert.deepEqual(urls, ['http://127.0.0.1:3090/api/health'], 'one health read, on the recorded port');
  assert.deepEqual(ui, { state: 'live', url: 'http://127.0.0.1:3090/', pid: process.pid });
  await assertBothOutputs(dir, ui, new RegExp(`ui: running at http://127\\.0\\.0\\.1:3090/ \\(pid ${process.pid}\\)`));
});

test('a dead record shows the proposal, and a dead pid is not probed', async () => {
  const dir = fixture('dead');
  writeJson(statePath(dir, 'ui.json'), record(dir, { pid: DEAD_PID }));
  let reads = 0;
  const ui = await uiState(dir, { fetchImpl: async () => { reads += 1; return { ok: true, json: async () => ({ version: '0.14.0' }) }; } });
  assert.equal(reads, 0, 'a recorded pid that is gone is not probed');
  assert.deepEqual(ui, { state: 'dead', url: 'http://127.0.0.1:3090/', pid: DEAD_PID, command: command(dir), proposal: `to start the page, run: ${command(dir)}` });
  await assertBothOutputs(dir, ui, new RegExp(`ui: not running; to start the page, run: ${command(dir).replaceAll('.', '\\.')}`));

  // A live pid whose health answer fails is equally a dead record, after exactly one read.
  writeJson(statePath(dir, 'ui.json'), record(dir, {}));
  let failed = 0;
  const unhealthy = await uiState(dir, { fetchImpl: async () => { failed += 1; return null; } });
  assert.equal(failed, 1);
  assert.equal(unhealthy.state, 'dead');
  assert.equal(unhealthy.pid, process.pid);
});

test('no record shows the proposal', async () => {
  const dir = fixture('empty-record');
  writeJson(statePath(dir, 'ui.json'), null);
  let reads = 0;
  const ui = await uiState(dir, { fetchImpl: async () => { reads += 1; return { ok: true, json: async () => ({ version: '0.14.0' }) }; } });
  assert.equal(reads, 0, 'no record means no health read');
  assert.deepEqual(ui, { state: 'none', command: command(dir), proposal: `to start the page, run: ${command(dir)}` });
  await assertBothOutputs(dir, ui, new RegExp(`ui: not running; to start the page, run: ${command(dir).replaceAll('.', '\\.')}`));
});

test('no ui.json at all shows the proposal with the bare command', async () => {
  const dir = fixture('no-file');
  const ui = await uiState(dir);
  assert.deepEqual(ui, { state: 'none', command: command(dir), proposal: `to start the page, run: ${command(dir)}` });
  assert.equal(ui.command, `hb ui --project ${path.resolve(dir)}`, 'the bare command is printed exactly');
  await assertBothOutputs(dir, ui, new RegExp(`ui: not running; to start the page, run: hb ui --project ${path.resolve(dir).replaceAll('.', '\\.')}`));
});
