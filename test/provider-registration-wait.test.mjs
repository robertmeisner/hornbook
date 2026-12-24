// DH-2907: two first setups at the same moment register the AI providers of one engine home. Archon lets one command at a
// time change its plugins and refuses another; hb waits for the first and then adds only what is still missing. The Archon
// here is made up: `node provider add <ids>` runs the provider.js of the project folder, on every platform.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { registerProviders } from '../src/archon.mjs';
import { run, runAsync, writeFile, writeJson } from '../src/util.mjs';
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
