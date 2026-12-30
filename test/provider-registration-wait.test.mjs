// DH-2907: two first setups at the same moment register the AI providers of one engine home. Archon lets one command at a
// time change its plugins and refuses another; hb waits for the first and then adds only what is still missing. The Archon
// here is made up: `node provider add <ids>` runs the provider.js of the project folder, on every platform.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { gone, registerProviders } from '../src/archon.mjs';
import { newRecord, recordEngine } from '../src/registration-record.mjs';
import { readJson, run, runAsync, writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ARCHON = `
const fs = require('node:fs');
const path = require('node:path');
const plugins = path.join(process.env.ARCHON_HOME, 'plugins');
const lock = path.join(plugins, '.mutation-lock');
fs.mkdirSync(plugins, { recursive: true });
try { fs.mkdirSync(lock); } catch {
  fs.writeFileSync('second-came', '');
  console.error('Error: Plugin mutation locked at ' + lock + '. Retry after the other plugin command finishes.');
  process.exit(1);
}
// The first one goes on only when the second one is there, so the two always meet.
const end = Date.now() + 20000;
const nap = new Int32Array(new SharedArrayBuffer(4));
while (process.env.MEET && !fs.existsSync('second-came') && Date.now() < end) Atomics.wait(nap, 0, 0, 20);
const tag = 'v' + path.basename(process.env.ARCHON_HOME);
for (const id of process.argv.slice(3)) {
  const dir = path.join(plugins, 'installed/coleam00/Archon/plugins/provider-' + id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'receipt.json'), JSON.stringify({ tag, descriptor: { id, protocol: 8 } }));
  fs.appendFileSync('added', id + '\\n');
  // A download that takes long: this one is at work, with the lock folder held, until somebody ends it.
  if (process.env.HOLD) { fs.writeFileSync('at-work', String(process.pid)); Atomics.wait(nap, 0, 0, 60000); }
  if (process.env.KILLED) process.kill(process.pid, 'SIGKILL');
}
fs.rmdirSync(lock);
`;
const release = { archon: { providers: ['claude', 'codex', 'pi'] } };

// A project with the made-up Archon and an engine home of its own; `hold` stands for another command that changes the plugins.
function setup(version = '0.20.0') {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'project-'));
  writeFile(path.join(project, 'provider.js'), ARCHON);
  process.env.ARCHON_HOME = path.join(project, 'home');
  const home = path.join(process.env.ARCHON_HOME, 'hornbook-engines', version);
  const lock = path.join(home, 'plugins', '.mutation-lock');
  const calls = [];
  const said = [];
  const added = [];
  let time = 0;
  return {
    project, home, lock, calls, said, added,
    hold: () => fs.mkdirSync(lock, { recursive: true }),
    receipt: (id) => writeJson(path.join(home, 'plugins/installed/coleam00/Archon/plugins', `provider-${id}`, 'receipt.json'), { tag: `v${version}`, descriptor: { id, protocol: 8 } }),
    waits: () => said.filter((line) => line.includes('waiting')),
    // `before` runs ahead of each start of Archon, `asleep` in each pause; time passes only in a pause.
    register: ({ before = () => {}, asleep = () => {} } = {}) => registerProviders(project, release, version, process.execPath, (bin, args, opts) => {
      calls.push(args.slice(2));
      before(calls.length);
      return run(bin, args, opts);
    }, (id) => added.push(id), (line) => said.push(line), { now: () => time, sleep: (ms) => { time += ms; asleep(); } }),
  };
}

test('two registrations at the same moment both succeed and add each provider once', async () => {
  const { project, lock } = setup();
  writeFile(path.join(project, 'register.mjs'), `
import fs from 'node:fs';
import { registerProviders } from ${JSON.stringify(pathToFileURL(path.resolve('src/archon.mjs')).href)};
registerProviders(process.cwd(), ${JSON.stringify(release)}, '0.20.0', process.execPath, undefined, undefined, (line) => {
  console.error(line);
  if (line.includes('waiting')) fs.writeFileSync('second-came', '');
});
`);
  const both = await Promise.all([1, 2].map(() => runAsync(process.execPath, ['register.mjs'], { cwd: project, env: { ...process.env, MEET: '1' }, timeout: 50000 })));
  assert.deepEqual(both.map((r) => r.status), [0, 0], both.map((r) => r.stderr).join('\n'));
  assert.deepEqual(fs.readFileSync(path.join(project, 'added'), 'utf8').trim().split('\n'), ['claude', 'codex', 'pi']);
  assert.equal(both.flatMap((r) => r.stderr.split('\n')).filter((line) => line.includes('waiting')).length, 1);
  assert.equal(fs.existsSync(lock), false);
});

test('a registration that finds the lock folder waits, says so once and adds only what is still missing', () => {
  const s = setup();
  s.hold();
  let pauses = 0;
  s.register({ asleep: () => { if (++pauses === 3) { s.receipt('claude'); s.receipt('pi'); fs.rmdirSync(s.lock); } } });
  assert.deepEqual(s.calls, [['codex']]);
  assert.deepEqual(s.added, ['codex']);
  assert.equal(s.waits().length, 1);
  assert.ok(s.waits()[0].includes(s.home));
});

test('a registration that Archon refuses because another came first waits and reads anew what is missing', () => {
  const s = setup();
  s.register({
    before: (call) => { if (call === 1) s.hold(); },
    asleep: () => { s.receipt('claude'); fs.rmdirSync(s.lock); },
  });
  assert.deepEqual(s.calls, [['claude', 'codex', 'pi'], ['codex', 'pi']]);
  assert.deepEqual(s.added, ['codex', 'pi']);
  assert.equal(s.waits().length, 1);
});

test('an engine that adds one provider at a time skips the one another registration added in between', () => {
  const s = setup('0.19.0');
  s.register({
    before: (call) => { if (call === 2) s.hold(); },
    asleep: () => { s.receipt('codex'); fs.rmdirSync(s.lock); },
  });
  assert.deepEqual(s.calls, [['claude'], ['codex'], ['pi']]);
  assert.deepEqual(s.added, ['claude', 'pi']);
});

test('the wait ends, names the lock folder and leaves it there', () => {
  const s = setup();
  s.hold();
  assert.throws(() => s.register(), (err) => err.message.includes(s.lock));
  assert.deepEqual(s.calls, []);
  assert.ok(fs.existsSync(s.lock));
});

test('another failure of Archon is told at once', () => {
  const s = setup();
  assert.throws(() => s.register({ before: () => { throw new Error('no network'); } }), /no network/);
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.waits(), []);
});

async function until(what, done) {
  for (const end = performance.now() + 30000; !done(); await delay(20)) assert.ok(performance.now() < end, `not in 30 seconds: ${what}`);
}
const end = (pid) => { try { process.kill(pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; } };

// A real hb and the made-up Archon it started, which has added claude and holds the lock folder; then hb is killed.
async function cutOff(t, s) {
  writeFile(path.join(s.project, 'register.mjs'), `
import { registerProviders } from ${JSON.stringify(pathToFileURL(path.resolve('src/archon.mjs')).href)};
registerProviders(process.cwd(), ${JSON.stringify(release)}, '0.20.0', process.execPath);
`);
  const hb = spawn(process.execPath, ['register.mjs'], { cwd: s.project, env: { ...process.env, HOLD: '1' }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  const closed = new Promise((resolve) => { hb.once('close', resolve); });
  let stderr = '';
  hb.stderr.setEncoding('utf8').on('data', (text) => { stderr += text; });
  const file = path.join(s.project, 'at-work');
  await until('Archon at work', () => fs.existsSync(file) && fs.readFileSync(file, 'utf8'));
  const engine = Number(fs.readFileSync(file, 'utf8'));
  t.after(() => end(engine));
  hb.kill('SIGKILL');
  await closed;
  return { engine, stderr };
}

test('a registration that was cut off is gone on with at once, in one line, with only what is missing', async (t) => {
  const s = setup();
  const { engine, stderr } = await cutOff(t, s);
  end(engine);
  await until('the end of Archon', () => gone(engine));
  assert.ok(fs.existsSync(s.lock));
  s.register({ asleep: () => assert.fail('waits for a command that has ended') });
  assert.deepEqual(s.calls, [['codex', 'pi']]);
  assert.equal(s.said.filter((line) => line.includes('has ended')).length, 1, s.said.join('\n'));
  assert.deepEqual(s.waits(), []);
  assert.equal(fs.existsSync(s.lock), false);
  assert.match(stderr, /registering providers claude, codex, pi .*run the same command again/);
});

const WINDOWS = process.platform === 'win32';
// The wait as it is without a record: it runs to its end, names the lock folder and leaves it there.
function waitsToTheEnd(s) {
  assert.throws(() => s.register(), (err) => err.message.includes('waited 15 minutes') && err.message.includes(s.lock));
  assert.deepEqual(s.calls, []);
  assert.equal(s.waits().length, 1);
  assert.ok(fs.existsSync(s.lock));
}

test('an Archon that still works after its hb has ended is waited for', async (t) => {
  const s = setup();
  // Windows ends Archon together with the hb that started it, so there the process at work is this test.
  if (WINDOWS) { s.hold(); recordEngine(newRecord(s.home), process.pid); }
  else {
    const { engine } = await cutOff(t, s);
    assert.equal(gone(engine), false);
  }
  waitsToTheEnd(s);
});

// A process that has ended, on record for the home of each setup that asks for it.
let ended;
async function leftover(s, change = (record) => record) {
  if (!ended) {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    await once(child, 'spawn');
    const file = path.join(TEST_TMP, 'ended.json');
    recordEngine(file, child.pid);
    child.kill('SIGKILL');
    await once(child, 'exit');
    ended = readJson(file);
  }
  fs.mkdirSync(s.home, { recursive: true });
  const file = newRecord(s.home);
  writeJson(file, change(ended));
  return file;
}

// The names of the records of this setup's home.
function records(s) {
  const { dir, name } = path.parse(newRecord(s.home));
  return fs.readdirSync(dir).filter((other) => other.startsWith(name.split('-')[0])).sort();
}

for (const [name, prepare] of [
  ['a record of another computer', (s) => leftover(s, (record) => ({ ...record, host: `${os.hostname()}-2` }))],
  ['a record from a container, whose process ids are its own', (s) => leftover(s, (record) => ({ ...record, processes: 'pid:[1]' }))],
  ['a record that cannot be read', async (s) => { fs.writeFileSync(await leftover(s), '{'); }],
  ['a second record, of a process at work', async (s) => { await leftover(s); recordEngine(newRecord(s.home), process.pid); }],
  ['something inside', async (s) => { await leftover(s); fs.writeFileSync(path.join(s.lock, 'kept'), ''); }],
]) test(`a lock folder with ${name} is left alone`, async () => {
  const s = setup();
  s.hold();
  await prepare(s);
  const before = records(s);
  waitsToTheEnd(s);
  assert.deepEqual(records(s), before);
});

// Such a record can never be proven ended here, so one that is old goes with the first registration that finds no lock folder.
// DH-3105: that of a process still at work here stays however old it is, or its lock would count as a leftover.
test('an old record of another computer makes no later setup wait, and a new one or one of a process at work stays', async () => {
  const s = setup();
  const host = (record) => ({ ...record, host: `${os.hostname()}-2` });
  const old = await leftover(s, host), hours = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const recent = await leftover(s, host), working = newRecord(s.home);
  recordEngine(working, process.pid);
  for (const file of [old, working]) fs.utimesSync(file, hours, hours);
  s.register({ before: () => assert.deepEqual([old, recent, working].map((file) => fs.existsSync(file)), [false, true, true]) });
  fs.unlinkSync(working);
  // The next command that is cut off is gone on with at once.
  fs.unlinkSync(recent);
  s.hold();
  const file = await leftover(s);
  fs.rmSync(path.join(s.home, 'plugins/installed'), { recursive: true });
  s.register({ asleep: () => assert.fail('waits for a command that has ended') });
  assert.ok(!fs.existsSync(file));
});

test('a registration that ends while another waits for it is gone on with', async () => {
  const s = setup();
  s.hold();
  let pauses = 0;
  const file = await leftover(s);
  const record = fs.readFileSync(file);
  recordEngine(file, process.pid);
  s.register({ asleep: () => { if (++pauses === 3) fs.writeFileSync(file, record); } });
  assert.equal(pauses, 3);
  assert.deepEqual(s.calls, [['claude', 'codex', 'pi']]);
});

test('a registration that Archon refuses because of a leftover goes on without a wait', async () => {
  const s = setup();
  const file = await leftover(s);
  const record = fs.readFileSync(file);
  s.register({
    before: (call) => { if (call === 1) { s.hold(); fs.writeFileSync(file, record); } },
    asleep: () => assert.fail('waits for a command that has ended'),
  });
  assert.equal(s.calls.length, 2);
  assert.deepEqual(s.waits(), []);
});

test('an Archon that is killed under a running hb is on record for the next command', () => {
  const s = setup();
  process.env.KILLED = '1';
  try { assert.throws(() => s.register(), /provider add claude codex pi/); }
  finally { delete process.env.KILLED; }
  assert.ok(fs.existsSync(s.lock));
  s.register({ asleep: () => assert.fail('waits for a command that has ended') });
  assert.deepEqual(s.calls.at(-1), ['codex', 'pi']);
  assert.deepEqual(records(s), []);
});
