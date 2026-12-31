// DH-3117: what hb ui does with a running Archon console that lacks the current guard: it never links it, ends it only
// where this project's own record proves hb started it and no run is in it, and else says how to end it. The page, its
// records and its console link are real; what the console, its process and Archon's run list answer is given by pid and port.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setup, snapshot } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { box, fakeConsole, install, openConsole, optionsFor, output, pageUrl } from './ui-workflow-helpers.mjs';
import { startUi } from './ui-page-helpers.mjs';
import { consoleChild, readUiHealth } from '../src/archon.mjs';
import { statePath } from '../src/names.mjs';
import { writeJson } from '../src/util.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const PIN = '0.17.1', PORT = 6673, NEXT = 6674;
const START = Date.parse('2026-12-29T08:00:00Z');
const at = (port, address = '127.0.0.1') => `http://${address}:${port}/`;

// The number of a process that runs as long as this test does; it only stands in the records and is never signalled.
const PID = process.ppid, CHILD = 71;

const LIVE = { platform: 'linux', state: 'live', identity: 'linux:boot:1', startedAt: START };
// The recorded number after a restart of the computer: another program has it, which started later.
const REUSED = { ...LIVE, identity: 'linux:boot:2', startedAt: START + 60000 };
const owner = (pid, host = os.hostname()) => ({ status: 'running', metadata: { execution_owner: { host, pid } } });

// A project with a recorded console on PORT; `record: null` leaves only the file Archon itself keeps, which `server` changes.
function recorded(record = {}, server = {}) {
  const b = box('console'), dir = install(snapshot('ui-console-shop', () => setup(1)), { pin: PIN });
  const home = path.join(b.root, 'archon-home/hornbook-engines', PIN);
  if (record) writeJson(statePath(dir, 'ui.json'), { pid: PID, port: PORT, project: fs.realpathSync(dir), host: os.hostname(), release: 'rel-1', pin: PIN, home, startedAt: new Date(START + 300).toISOString(), ...record });
  writeJson(path.join(home, 'server.json'), { pid: PID, port: PORT, startedAt: new Date(START + 500).toISOString(), ...server });
  return { b, dir, home };
}

// Opens the page there. `address` is the only one the running console answers at;
// `other` is that of a second console on the same port, which has no guard. `read` is what the system says of the recorded process, `others` of further ones by pid, `guard`
// what the console answers about its guard, `runs` the run list, `ends` whether the process obeys. The console link is
// opened once.
async function opened(t, { record, server, address = '127.0.0.1', other, read = LIVE, others = {}, guard = 'old', runs = [], ends = true, waitMs, last = [] }) {
  const { b, dir } = recorded(record, server);
  const out = output(), cons = fakeConsole(), ended = [];
  let up = true;
  const answers = [...last];
  const extra = {
    health: async (port, { address: asked = '127.0.0.1' } = {}) => (port === PORT ? (up && asked === address) || asked === other : port === NEXT && cons.calls.length > 0) ? { version: PIN } : null,
    consoleSpawn: cons.spawn, consolePort: async () => NEXT,
    consoleCheck: {
      guard: async (port, asked = '127.0.0.1') => port !== PORT ? 'current' : asked === other ? 'old' : asked !== address ? null : up ? guard : answers.shift() ?? null,
      process: (pid) => pid !== PID ? others[pid] ?? { state: 'dead' } : up ? read : last.length ? { ...read, status: 'Z' } : { state: 'dead' },
      processes: () => new Map([[PID, { parent: 1, group: PID }], [CHILD, { parent: PID, group: CHILD }], [72, { parent: 1, group: 72 }]]),
      runs: async () => runs,
      end: async (target) => { ended.push(target.pid); up = !ends; },
      ...(waitMs && { waitMs }),
    },
  };
  const url = await (startUi(t, [dir], optionsFor(b, out, { signals: new EventEmitter(), extra })), pageUrl(out));
  const atStart = [...out.noted];
  const link = await openConsole(url);
  const about = (lines) => lines.filter((line) => line.includes(`port ${PORT}`));
  return { link, starts: cons.calls.length, ended, atStart: about(atStart), all: about(out.noted) };
}

const ONLY_START = { identity: undefined };
const WINDOWS = { platform: 'win32', state: 'live', identity: '2026-12-29T08:00:00.1234567Z' };
for (const [name, given] of [
  ['a record that keeps the identity of its process', { record: { identity: LIVE.identity }, runs: [owner(72), owner(PID, 'another-computer'), { status: 'paused' }] }],
  ['an older record with only the time of its start', { record: ONLY_START }],
  ['an older record on Windows', { record: ONLY_START, read: WINDOWS }],
  ['one that answers only at an address Archon names', { record: { identity: LIVE.identity }, server: { host: '127.0.0.2' }, address: '127.0.0.2' }],
  ['a process nobody collects, whose server answers once more', { record: { identity: LIVE.identity }, last: ['old'] }],
]) {
  test(`hb ends its own console without the current guard and opens a new one: ${name}`, async (t) => {
    const { link, starts, ended, atStart, all } = await opened(t, given);
    assert.equal(link, at(NEXT), 'the old console is not linked');
    assert.deepEqual([ended, starts], [[PID], 1]);
    assert.equal(all.length, 1);
    assert.deepEqual(atStart, all, 'hb says so when the page starts');
    assert.match(all[0], /^hb: ended the Archon console /);
  });
}

// `named` is the pid the sentence gives, or null where nothing proves one.
for (const [name, given, why, tried = [], named = PID] of [
  ['it gives no answer about its guard', { record: { identity: LIVE.identity }, guard: null }, /cannot tell/],
  ['this project has no record of it', { record: null }, /no record/],
  ['this project has no record of it, and it answers only at an address Archon names', { record: null, server: { host: '127.0.0.2' }, address: '127.0.0.2' }, /no record/],
  ['the recorded process started at another time', { record: ONLY_START, read: { ...LIVE, startedAt: START - 60000 } }, /cannot prove/],
  ['another process has the recorded number', { record: { identity: 'linux:boot:2' } }, /cannot prove/],
  ['the start of the process cannot be read', { record: ONLY_START, read: { platform: 'linux', state: 'live', identity: null } }, /cannot prove/, [], null],
  ['a run of another project is in progress in it', { record: { identity: LIVE.identity }, runs: [owner(CHILD)] }, /run is in progress/],
  ['a run in progress names no process', { record: { identity: LIVE.identity }, runs: [{ status: 'running', metadata: {} }] }, /run is in progress/],
  ['the run list cannot be read', { record: { identity: LIVE.identity }, runs: null }, /cannot read/],
  ['it does not end', { record: { identity: LIVE.identity }, ends: false, waitMs: 1 }, /still runs/, [PID]],
  // Archon wrote its time nine seconds before the start the system gives now: within what a corrected clock moves.
  ['another program has the recorded number, and Archon names the console', { record: { identity: LIVE.identity }, read: REUSED, server: { pid: 72, startedAt: new Date(START - 9000).toISOString() }, others: { 72: LIVE } }, /cannot prove/, [], 72],
  ['this project has no record of it, on Windows', { record: null, read: WINDOWS }, /no record/],
  ['another program has the number in both records', { record: { identity: LIVE.identity }, read: REUSED }, /cannot prove/, [], null],
  ['another program has the recorded number, and Archon names a console on another port', { record: { identity: LIVE.identity }, read: REUSED, server: { pid: 72, port: PORT + 9 }, others: { 72: LIVE } }, /cannot prove/, [], null],
  ['another program has the recorded number, and Archon gives no time', { record: { identity: LIVE.identity }, read: REUSED, server: { pid: 72, startedAt: undefined }, others: { 72: LIVE } }, /cannot prove/, [], null],
  ['this project has no record of it, and another program has the number Archon names', { record: null, read: REUSED }, /no record/, [], null],
]) {
  test(`hb leaves a console without the current guard, says how to end it and opens another: ${name}`, async (t) => {
    const { link, starts, ended, atStart, all } = await opened(t, given);
    assert.equal(link, at(NEXT), 'the old console is not linked');
    assert.deepEqual([ended, starts], [tried, 1]);
    assert.equal(all.length, 1, 'one sentence for the start and the click');
    assert.deepEqual(atStart, all);
    assert.match(all[0], why);
    if (named) {
      assert.deepEqual(all[0].match(/\bpid \d+/g), [`pid ${named}`]);
      assert.ok(all[0].includes(`end it yourself with: ${process.platform === 'win32' ? `taskkill /PID ${named} /T /F` : `kill ${named}`};`), all[0]);
    } else {
      assert.doesNotMatch(all[0], new RegExp(`\\bpid\\b|kill|\\b(${PID}|72)\\b`, 'i'));
      assert.match(all[0], /find the program that listens on port 6673 with: (ss|lsof|netstat) .*\b6673\b.*, and end it only if it is an Archon console;/);
    }
  });
}

// DH-3137: hb finds the console at the address in its own record, else at the one Archon names, and without HOST set.
for (const [name, record, server, address, other] of [
  ['the address hb recorded', { address: '127.0.0.2' }, {}, '127.0.0.2'],
  ['the address Archon names, where none answers at the recorded one', { address: '127.0.0.1' }, { host: '127.0.0.2' }, '127.0.0.2'],
  ['127.0.0.1, where Archon says that it listens at every address', {}, { host: '0.0.0.0' }, '127.0.0.1'],
  ['127.0.0.1, where the record has no address and Archon names that of another console', {}, { host: '127.0.0.2' }, '127.0.0.1', '127.0.0.2'],
]) {
  test(`a console with the current guard is linked again after a restart of hb ui, at ${name}`, async (t) => {
    const { link, starts, ended, all } = await opened(t, { record, server, address, other, guard: 'current' });
    assert.deepEqual([link, starts, ended, all], [at(PORT, address), 0, [], []]);
  });
}

test('the record hb writes today is the proof with which hb ends that very process', async (t) => {
  const { b, dir, home } = recorded(null);
  let child;
  const running = () => child.exitCode === null && child.signalCode === null;
  consoleChild(dir, PORT, { env: { ARCHON_HOME: home }, spawnImpl: () => (child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore', windowsHide: true })) });
  t.after(() => new Promise((resolve) => { if (!running()) return resolve(); child.once('exit', resolve); child.kill('SIGKILL'); }));
  await new Promise((resolve) => child.once('spawn', resolve));
  writeJson(path.join(home, 'server.json'), { pid: child.pid, port: PORT, startedAt: new Date().toISOString() });
  const out = output();
  await (startUi(t, [dir], optionsFor(b, out, { signals: new EventEmitter(), port: PORT, version: PIN, extra: {
    consoleCheck: { guard: async (port) => (port === PORT && running() ? 'old' : null), runs: async () => [] },
  } })), pageUrl(out));
  assert.equal(running(), false, out.noted.join('\n'));
  assert.ok(out.noted.some((line) => line.startsWith('hb: ended the Archon console ') && line.includes(`pid ${child.pid}`)));
});

// A server on a free port that answers as Archon does, with the guard of the console hb starts, or with none.
let loads = 0;
async function served(t, preload, address) {
  const before = globalThis.Bun;
  globalThis.Bun = { serve: (options) => options };
  let answer;
  try {
    // Node runs a module once per address, so each server loads the guard under one of its own.
    if (preload) await import(`${preload}#served-${loads += 1}`);
    answer = globalThis.Bun.serve({ hostname: address, port: 0, fetch: () => Response.json({ version: PIN }) }).fetch;
  } finally { globalThis.Bun = before; }
  const server = http.createServer(async (req, res) => {
    const said = await answer(new Request(`http://${req.headers.host}${req.url}`, { headers: req.headers }));
    res.writeHead(said.status, Object.fromEntries(said.headers));
    res.end(await said.text());
  });
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, address, resolve); });
  } catch (e) { t.skip(`this computer cannot listen at ${address} (${e.code})`); return null; }
  t.after(() => { server.closeAllConnections(); server.close(); });
  return server.address().port;
}

test('the console itself tells hb whether it has the current guard', async (t) => {
  const { b, dir, home } = recorded(null);
  let preload;
  consoleChild(dir, PORT, { env: {}, spawnImpl: (_bin, _args, { env }) => { preload = env.BUN_OPTIONS.match(/--preload=(\S+)/)[1]; return new EventEmitter(); } });
  // The guard of a console that another release of hb started, which carries `mark`.
  const text = Buffer.from(preload.split('base64,')[1], 'base64').toString(), MARK = /(?<="x-hb-console-guard":")\d+(?=")/;
  const own = Number(text.match(MARK)[0]);
  const marked = (mark) => `data:text/javascript;base64,${Buffer.from(text.replace(MARK, mark)).toString('base64')}`;
  for (const [name, guard, linked, address = '127.0.0.1'] of [
    ['the guard of this hb', preload, true],
    ['the guard of this hb at another address', preload, true, '127.0.0.2'],
    ['no guard at another address', null, false, '127.0.0.2'],
    ['no guard', null, false],
    ['a mark one higher', marked(own + 1), true],
    ['the mark 10', marked('10'), true],
    ['a lower mark', marked(own - 1), false],
    ['a mark that is no number', marked(`${own + 1}x`), false],
    ['a mark that is no whole number', marked(`${own + 1}.5`), false],
  ]) await t.test(name, async (t) => {
    const port = await served(t, guard, address), out = output(), ended = [];
    if (port === null) return;
    writeJson(path.join(home, 'server.json'), { pid: PID, port, host: address, startedAt: new Date().toISOString() });
    const health = async (asked, options) => (asked === port ? readUiHealth(port, options) : { version: PIN });
    const url = await (startUi(t, [dir], optionsFor(b, out, { signals: new EventEmitter(), extra: { health, consolePort: async () => NEXT, consoleCheck: { end: (target) => ended.push(target.pid) } } })), pageUrl(out));
    assert.equal(await openConsole(url), linked ? at(port, address) : at(NEXT));
    assert.equal(out.noted.filter((line) => /without the current protection/.test(line)).length, linked ? 0 : 1, out.noted.join('\n'));
    assert.deepEqual(ended, []);
  });
});
