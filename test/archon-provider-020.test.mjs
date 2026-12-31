import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { registerProviders } from '../src/archon.mjs';
import { providerGap, toolPath } from '../src/tools.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const version = '0.21.2';
const archon = { version, bin: { [`${process.platform}-${process.arch}`]: 'archon' } };
const release = { tools: { archon }, archon: { providers: ['claude', 'codex'] } };
// What Archon 0.20.2 prints: a manifest or executable that cannot be fetched, a broken connection, a wrong checksum.
const manifest = (status) => `Error: No plugin.json for coleam00/Archon/plugins/provider-codex at commit ab9e306 (https://raw.githubusercontent.com/coleam00/Archon/ab9e306/plugins/provider-codex/plugin.json returned ${status})`;
const bin = toolPath('archon', archon);
writeFile(bin, '');
const home = path.join(process.env.ARCHON_HOME, 'hornbook-engines', version);
function receipt(dir, id, protocol) {
  writeJson(path.join(dir, 'plugins/installed/coleam00/Archon/plugins', 'provider-' + id, 'receipt.json'),
    { tag: 'v' + version, descriptor: { id, protocol } });
}

test('registration adds missing providers together in the home of the pinned engine', () => {
  receipt(home, 'pi', 8);
  receipt(home, 'claude', 6);
  const added = [];
  registerProviders(TEST_TMP, release, version, bin, (file, args, { env }) => {
    assert.equal(file, bin);
    assert.equal(env.ARCHON_HOME, home);
    assert.deepEqual(args, ['provider', 'add', 'claude', 'codex']);
  }, id => added.push(id), () => {});
  assert.deepEqual(added, ['claude', 'codex']);
});

test('preflight requires protocol 8 receipts in the selected home', () => {
  const env = { ...process.env, ARCHON_HOME: path.join(TEST_TMP, 'other') };
  const dir = path.join(env.ARCHON_HOME, 'hornbook-engines', version);
  receipt(dir, 'claude', 8);
  assert.deepEqual(providerGap(TEST_TMP, release, env).missing, ['codex']);
  receipt(dir, 'codex', 6);
  assert.deepEqual(providerGap(TEST_TMP, release, env)?.missing, ['codex']);
  receipt(dir, 'codex', 8);
  assert.equal(providerGap(TEST_TMP, release, env), null);
});

// Registers claude, codex and the maintained pi in an engine home of its own; `answers` holds what each start of Archon does: an error text
// it fails with after it registered `first`, or nothing for success. Time passes only in a pause.
const ALL = ['claude', 'codex', 'pi'];
let homes = 0;
function attempt(t, answers, first = []) {
  const before = process.env.ARCHON_HOME;
  t.after(() => { process.env.ARCHON_HOME = before; });
  process.env.ARCHON_HOME = path.join(TEST_TMP, `retry-${++homes}`);
  const calls = [], said = [], added = [], pauses = [];
  let error = null;
  try {
    registerProviders(TEST_TMP, release, version, bin, (_bin, args, { env }) => {
      calls.push(args.slice(2));
      const text = answers[calls.length - 1];
      if (!text) return;
      for (const id of first) receipt(env.ARCHON_HOME, id, 8);
      throw new Error(`archon ${args.join(' ')} exited 1: ${text}`);
    }, (id) => added.push(id), (line) => said.push(line), { now: () => 0, sleep: (ms) => pauses.push(ms) });
  } catch (e) { error = e; }
  return { calls, said, added, pauses, error, again: said.filter((line) => line.includes('trying again')) };
}

test('a passing fault is tried again after a pause, with one line that says so', (t) => {
  const r = attempt(t, [manifest(503)]);
  assert.equal(r.error, null);
  assert.deepEqual(r.calls, [ALL, ALL]);
  assert.deepEqual(r.added, ALL);
  assert.equal(r.again.length, 1);
  assert.match(r.again[0], /returned 503/);
  assert.equal(r.pauses.length, 1);
});

test('the new try fetches only what is missing and still reports what the first one registered', (t) => {
  const r = attempt(t, [manifest(503)], ['claude']);
  assert.equal(r.error, null);
  assert.deepEqual(r.calls, [ALL, ['codex', 'pi']]);
  assert.deepEqual(r.added, ALL);
  assert.ok(r.said.includes('hb: registered provider codex (2 of 3)'), r.said.join('\n'));
});

for (const [name, text] of [
  ['429', manifest(429)],
  ['an unknown host in git', "Error: Could not read refs of https://github.com/coleam00/Archon.git: Command failed: git ls-remote\nfatal: unable to access 'https://github.com/coleam00/Archon.git/': Could not resolve host: github.com"],
  ['a server fault in git', "fatal: unable to access 'https://github.com/coleam00/Archon.git/': The requested URL returned error: 502"],
  ['an unreachable address', 'Error: Unable to connect. Is the computer able to access the url?'],
  ['a closed connection', 'Error: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()'],
  ['a timeout', 'Error: The operation timed out.'],
]) test(`${name} is a passing fault`, (t) => {
  const r = attempt(t, [text]);
  assert.equal(r.error, null);
  assert.equal(r.calls.length, 2);
});

for (const [name, text] of [
  ['a missing version', 'Error: coleam00/Archon has no tag v0.20.0'],
  ['a missing file', manifest(404)],
  ['a wrong checksum', 'Error: archon-provider-codex-linux-x64 does not match checksums.txt of release v0.20.0 (expected 503a, got 429b)'],
  ['no right to write', "Error: EACCES: permission denied, mkdir '/srv/plugins'"],
]) test(`${name} is told at once`, (t) => {
  const r = attempt(t, [text]);
  assert.equal(r.calls.length, 1);
  assert.ok(r.error.message.endsWith(text), r.error.message);
  assert.deepEqual([r.again, r.pauses], [[], []]);
});

test('three passing faults end with the fault and the advice to run the command again', (t) => {
  const r = attempt(t, [manifest(503), manifest(503), manifest(503)]);
  assert.equal(r.calls.length, 3);
  assert.equal(r.again.length, 2);
  assert.match(r.error.message, /returned 503.*run the same command again/s);
  assert.equal(r.pauses.length, 2);
  assert.ok(r.pauses[0] < r.pauses[1] && r.pauses[0] + r.pauses[1] < 30000, String(r.pauses));
});
