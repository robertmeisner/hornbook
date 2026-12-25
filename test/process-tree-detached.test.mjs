// DH-2931: ending a process hb started also ends the descendants that lead process groups of their own, and nothing that
// is not proven to be one. Every started process records its own pid and start time; each case ends its own by that record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import * as tree from '../components/backlog/lib/process-tree.mjs';
import { endRecordedPid, startTimeOf } from './started-pid.mjs';

const { endTree, runTimed } = tree;
const POSIX = { skip: process.platform === 'win32' && 'Linux and macOS only: Windows ends the whole tree with taskkill /T' };
const LIB = path.resolve(import.meta.dirname, '../components/backlog/lib');
const GATE = path.resolve(import.meta.dirname, '../components/workflows/.shared/gate.mjs');
const MEMBER = path.join(TEST_TMP, 'member.mjs');
// Each argument after the folder names one process of a chain, with its traits: check, server:detached, browser:detached:stubborn.
fs.writeFileSync(MEMBER, `import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { startTimeOf } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, 'started-pid.mjs')).href)};
const [dir, own, ...rest] = process.argv.slice(2);
const [name, ...traits] = own.split(':');
if (traits.includes('stubborn')) process.on('SIGTERM', () => {});
fs.writeFileSync(path.join(dir, name), JSON.stringify({ pid: process.pid, startTime: startTimeOf(process.pid) }));
if (rest.length) spawn(process.execPath, [process.argv[1], dir, ...rest], { stdio: 'ignore', detached: rest[0].includes(':detached'), windowsHide: true });
setTimeout(() => {}, 120000);
`);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what, ms = 60000) {
  const end = performance.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (performance.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(25);
  }
}
const running = ({ pid, startTime }) => startTimeOf(pid) === startTime;
const exited = (child) => until(() => child.exitCode !== null || child.signalCode !== null, 'the started process to end');
const recordIn = (dir, name) => { try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { return null; } };

// A folder for the records of one chain, whose recorded processes the case's cleanup ends one by one.
function chain(t, ...members) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'chain-'));
  const names = members.map((m) => m.split(':')[0]);
  t.after(async () => {
    for (const record of names.map((name) => recordIn(dir, name))) if (record) await endRecordedPid(record.pid, record.startTime, { graceMs: 0 });
  });
  return { dir, argv: [process.execPath, MEMBER, dir, ...members], last: path.join(dir, names.at(-1)),
    records: async () => Object.fromEntries(await Promise.all(names.map(async (name) => [name, await until(() => recordIn(dir, name), `the record of ${name}`)]))) };
}
async function start(t, ...members) {
  const { argv, records } = chain(t, ...members);
  const child = spawn(argv[0], argv.slice(1), { stdio: 'ignore', detached: true, windowsHide: true });
  return { child, ...await records() };
}
const allEnded = async (records) => { for (const [name, record] of Object.entries(records)) await until(() => !running(record), `the ${name} to end`, 5000); };
// The numbers that got a signal from this process from now on, a group as its negative number.
function signalled(t) {
  const seen = [];
  const kill = process.kill.bind(process);
  t.mock.method(process, 'kill', (pid, signal) => { if (signal !== 0) seen.push(pid); return kill(pid, signal); });
  return seen;
}

test('a check, its detached server and the detached browser of that server have ended when the call returns', POSIX, async (t) => {
  const { child, ...records } = await start(t, 'check', 'server:detached', 'browser:detached');
  await endTree(child);
  for (const [name, record] of Object.entries(records)) assert.ok(!running(record), `the ${name} is still running`);
});

test('a detached browser that ignores the gentle signal gets the hard one after the grace', POSIX, async (t) => {
  const { child, ...records } = await start(t, 'check', 'server:detached', 'browser:detached:stubborn');
  await endTree(child, { graceMs: 200 });
  for (const [name, record] of Object.entries(records)) assert.ok(!running(record), `the ${name} is still running`);
});

test('with graceMs 0 every signal is sent before the call gives its promise', POSIX, async (t) => {
  const { child, ...records } = await start(t, 'check', 'server:detached', 'browser:detached:stubborn');
  const seen = signalled(t);
  endTree(child, { graceMs: 0 });
  for (const name of ['check', 'server', 'browser']) assert.ok(seen.includes(-records[name].pid), `the group of the ${name} got no signal`);
  await allEnded(records);
});

test('a detached process started beside the check gets no signal', POSIX, async (t) => {
  const beside = await start(t, 'beside');
  const { child, ...records } = await start(t, 'check', 'server:detached');
  const seen = signalled(t);
  await endTree(child);
  await allEnded(records);
  assert.deepEqual(seen.filter((pid) => Math.abs(pid) === beside.beside.pid), []);
  assert.ok(running(beside.beside));
});

test('a descendant whose start time no longer agrees gets no signal, and its own proven child still ends', POSIX, async (t) => {
  const { child, check, server, browser } = await start(t, 'check', 'server:detached', 'browser:detached');
  const seen = signalled(t);
  let reads = 0;
  const read = () => {
    const table = tree.readProcesses();
    if (reads++) table.set(server.pid, { ...table.get(server.pid), start: 'another' });
    return table;
  };
  await endTree(child, { graceMs: 200, read });
  await allEnded({ check, browser });
  assert.deepEqual(seen.filter((pid) => Math.abs(pid) === server.pid), []);
  assert.ok(running(server));
});

test('when the processes cannot be read, the check and its group still end', POSIX, async (t) => {
  const { child, check, helper, server } = await start(t, 'check', 'helper', 'server:detached');
  await endTree(child, { read: () => null });
  await allEnded({ check, helper });
  assert.ok(running(server), 'without the list nothing proves that the server belongs to the check');
});

test('a timed call ends the detached server of a program that is left in its group', POSIX, async (t) => {
  const { argv, last, records } = chain(t, 'shell', 'check', 'server:detached:stubborn');
  const r = runTimed(argv[0], argv.slice(1), { timeout: 100, env: { ...process.env, HB_TEST_READY_FILE: last } });
  assert.equal(r.status, null);
  await allEnded(await records());
});

test('a build check that hb ends takes its detached server and browser with it', POSIX, async (t) => {
  const { argv, records } = chain(t, 'check', 'server:detached', 'browser:detached:stubborn');
  const child = spawn(process.execPath, [GATE, 'check-supervisor', JSON.stringify(argv)], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], detached: true, windowsHide: true });
  t.after(() => endTree(child, { graceMs: 0 }));
  child.on('message', (message) => { if (message.ready) child.send({ start: true }); });
  const started = await records();
  child.kill('SIGTERM');
  await exited(child);
  await allEnded(started);
});

for (const watched of [false, true]) {
  test(`a landing check past its limit takes its detached server and browser with it${watched ? ' while its failures are watched' : ''}`, POSIX, async (t) => {
    const { dir, argv, last, records } = chain(t, 'check', 'server:detached', 'browser:detached:stubborn');
    const watch = watched ? JSON.stringify({ module: pathToFileURL(path.resolve(import.meta.dirname, '../src/lane-failure-watch.mjs')).href, project: dir, run: 'watched' }) : '';
    const command = argv.map((a) => `"${a}"`).join(' ');
    const child = spawn(process.execPath, [path.join(LIB, 'heavy-check-run.mjs'), '', '', path.join(dir, 'handoff.json'), command, watch, '0.1'],
      { stdio: 'ignore', detached: true, windowsHide: true, env: { ...process.env, HB_TEST_READY_FILE: last, HB_TEST_RESULTS: path.join(dir, 'results.json') } });
    t.after(() => endTree(child, { graceMs: 0 }));
    const started = await records();
    await exited(child);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'handoff.json'), 'utf8')).timedOut, true);
    await allEnded(started);
  });
}
