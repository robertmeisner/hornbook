// Writers of one repository on this computer take turns, so a slow write prepares once (DH-2800).
import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { casWrite, setGitEnv, setGitSpawn, setRefNotice } from '../components/backlog/lib/ledger.mjs';
import { fixtures, git } from './backlog-helpers.mjs';

const WAITING = /^note: .*waits for another write to the backlog on this computer.*nothing is written yet.*\n$/;
const LEDGER = pathToFileURL(path.join(import.meta.dirname, '../components/backlog/lib/ledger.mjs')).href;
// Fetches the ledger first and passes that tip on, as `write` in task.mjs does. With a `gate` path the first preparation
// is held until that file exists.
const WRITER = `
import fs from 'node:fs';
import { casWrite, fetchLedger } from ${JSON.stringify(LEDGER)};
const [project, name, gate] = process.argv.slice(1);
let prepares = 0;
const fetched = fetchLedger(project);
casWrite(project, () => {
  if (++prepares === 1 && gate) {
    fs.writeSync(1, 'preparing\\n');
    while (!fs.existsSync(gate)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  return { message: name, changes: new Map([['notes/' + name, name]]) };
}, { fetched });
fs.writeSync(1, 'prepared ' + prepares + '\\n');
`;

const children = [];
after(async () => { for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL'); await Promise.all(children.map((c) => c.closed)); });

function writer(project, name, gate) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', WRITER, project, name, ...(gate ? [gate] : [])], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  Object.assign(child, { out: '', err: '' });
  child.stdout.on('data', (d) => { child.out += d; });
  child.stderr.on('data', (d) => { child.err += d; });
  child.closed = new Promise((resolve) => { child.on('close', resolve); });
  // Settles when `stream` has printed something or the process has ended, whichever comes first.
  child.printed = (stream) => Promise.race([child.closed, new Promise((resolve) => { child[stream].once('data', resolve); })]);
  children.push(child);
  return child;
}

const turnFile = (project) => path.join(project, '.git', 'hb', 'ledger-turn');
const holds = (project, name) => git(project, 'show', `refs/remotes/origin/hb/backlog:notes/${name}`);
const plan = (name) => ({ message: name, changes: new Map([[`notes/${name}`, name]]) });
afterEach(() => { setGitEnv(); setGitSpawn(); setRefNotice(); });

test('a slow write is prepared once while a quick one from a linked worktree waits for it', async () => {
  const { root, project } = fixtures.tasks(1);
  const linked = path.join(root, 'linked');
  git(project, 'worktree', 'add', '-q', '--detach', linked, 'origin/main');
  const gate = path.join(root, 'go');
  const slow = writer(project, 'slow', gate);
  await slow.printed('stdout');
  assert.equal(slow.out, 'preparing\n', slow.err);
  const quick = writer(linked, 'quick');
  await quick.printed('stderr');
  fs.writeFileSync(gate, '');
  await Promise.all([slow.closed, quick.closed]);
  assert.equal(slow.out, 'preparing\nprepared 1\n', slow.err);
  assert.equal(slow.err, '');
  assert.match(quick.err, WAITING);
  assert.equal(quick.out, 'prepared 1\n');
  assert.deepEqual([holds(project, 'slow'), holds(project, 'quick')], ['slow', 'quick']);
  assert.ok(!fs.existsSync(turnFile(project)));
});

test('a killed writer frees its turn', async () => {
  const { root, project } = fixtures.tasks(1);
  const first = writer(project, 'first', path.join(root, 'never'));
  await first.printed('stdout');
  assert.equal(first.out, 'preparing\n', first.err);
  const second = writer(project, 'second');
  await second.printed('stderr');
  const killed = performance.now();
  first.kill('SIGKILL');
  await Promise.all([first.closed, second.closed]);
  assert.match(second.err, WAITING);
  assert.equal(second.out, 'prepared 1\n');
  // The limit is two minutes; half of it leaves a loaded machine room.
  assert.ok(performance.now() - killed < 60_000);
  assert.equal(holds(project, 'second'), 'second');
  assert.ok(!fs.existsSync(turnFile(project)));
});

test('a turn that is left over, too old or cannot be kept does not hold the next write', () => {
  const { project } = fixtures.tasks(1);
  const file = turnFile(project);
  const folder = path.dirname(file);
  const leave = (turn) => { fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(file, JSON.stringify(turn)); };
  const at = (ago) => new Date(Date.now() - ago).toISOString();
  let sleeps = [];
  setGitSpawn({ sleep: (ms) => { sleeps.push(ms); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } });
  // Writes once, and returns the waits the write took.
  const write = (name) => {
    sleeps = [];
    assert.equal(casWrite(project, () => plan(name)).attempts, 1);
    assert.equal(holds(project, name), name);
    return sleeps;
  };
  const ended = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
  leave({ pid: ended, start: null, at: at(0) });
  assert.deepEqual(write('ended'), []);
  assert.ok(!fs.existsSync(file));
  leave({ pid: process.pid, start: null, at: at(180_000) });
  assert.deepEqual(write('old'), []);
  assert.ok(!fs.existsSync(file));
  // A power cut can leave an empty file.
  fs.writeFileSync(file, '');
  assert.deepEqual(write('damaged'), []);
  assert.ok(!fs.existsSync(file));

  fs.renameSync(folder, `${folder}-aside`);
  fs.writeFileSync(folder, 'a file where the folder belongs');
  assert.deepEqual(write('no-folder'), []);
  fs.rmSync(folder);
  fs.renameSync(`${folder}-aside`, folder);

  setGitEnv({ ...process.env, HB_TEST_LEDGER_WAIT_MS: '1000' });
  leave({ pid: process.pid, start: null, at: at(0) });
  const waits = write('living');
  assert.ok(waits.length > 0 && waits.length <= 10, `waited ${waits}`);
  assert.deepEqual(write('after'), []);
  assert.ok(!fs.existsSync(file));
});

test('a write that fails keeps its own error and gives its turn back, but never the turn of another writer', () => {
  const { project } = fixtures.tasks(1);
  const file = turnFile(project);
  const own = Object.assign(new Error('the write failed'), { code: 'EEXIST' });
  let prepares = 0;
  assert.throws(() => casWrite(project, () => { prepares++; assert.ok(fs.existsSync(file)); throw own; }), own);
  assert.equal(prepares, 1);
  assert.ok(!fs.existsSync(file));
  // A writer whose turn was put aside for its age leaves the turn of its successor alone.
  casWrite(project, () => { fs.writeFileSync(file, 'the next writer'); return plan('late'); });
  assert.equal(fs.readFileSync(file, 'utf8'), 'the next writer');
});
