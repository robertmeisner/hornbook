// DH-1368: a pinned component's tag lookup (git ls-remote) survives a short network failure. It is retried up to three
// times with the checksum download's delays; a moved exact pin is still refused, and a lookup that keeps failing stops
// with a reason naming the component, the address and the attempts. Offline: the remote seam answers and its wait
// only records the delay.
import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import * as resolve from '../src/resolve.mjs';

const { http, pinRemote, resolveComponent, sourceKey } = resolve;
// A missing local address: where the seam is absent, the real git fails at once without reaching a network.
const URL = 'file:///hb-test-missing/tool';
const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const BLIP = 'fatal: unable to access \'https://github.com/hb-test/tool/\': Could not resolve host: github.com';
const remote = resolve.remote ?? {};
const original = { ...remote };
const originalFetch = http.fetch;
let calls;
let waits;

// Each step answers one git call: a string is the tag list, an Error a failed call with that git message.
function answer(...steps) {
  remote.run = (args) => {
    calls.push(args);
    const step = steps[Math.min(calls.length, steps.length) - 1];
    return step instanceof Error
      ? { ok: false, status: 128, stdout: '', stderr: `${step.message}\n` }
      : { ok: true, status: 0, stdout: step, stderr: '' };
  };
}

const tags = (commit) => `${commit}\trefs/tags/v1.0.0\n${'c'.repeat(40)}\trefs/tags/v0.9.0\n`;
const tool = { kind: 'tool', source: { type: 'github-release', url: URL, constraint: '1.0.0' }, assets: { 'linux-x64': 'tool.tar.gz' }, license: 'MIT' };
const lockEntry = { kind: 'tool', source: sourceKey(tool.source), version: '1.0.0', tag: 'v1.0.0', commit: OLD, assets: { 'linux-x64': { name: 'tool.tar.gz', sha256: 'd'.repeat(64) } }, license: 'MIT' };

beforeEach(() => {
  calls = [];
  waits = [];
  remote.pause = (ms) => { waits.push(ms); };
  http.fetch = (url) => Promise.reject(new Error(`unexpected fetch ${url}`));
});

after(() => {
  Object.assign(remote, original);
  http.fetch = originalFetch;
});

test('a lookup that fails twice and then answers returns the pin', () => {
  answer(new Error(BLIP), new Error(BLIP), tags(NEW));
  const pin = pinRemote('tool', { type: 'git', url: URL, constraint: '1' });
  assert.deepEqual(pin, { tag: 'v1.0.0', version: '1.0.0', commit: NEW });
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0], ['ls-remote', '--tags', URL]);
  assert.deepEqual(waits, [200, 400]);
});

test('a moved exact pin is still refused after a retry', async () => {
  answer(new Error(BLIP), tags(NEW));
  await assert.rejects(resolveComponent('tool', tool, lockEntry, true), (err) => {
    assert.match(err.message, /moved/);
    assert.ok(err.message.includes(OLD) && err.message.includes(NEW), err.message);
    return true;
  });
  assert.equal(calls.length, 2);
});

test('a lookup that keeps failing stops with a plain reason', async () => {
  const reason = (err) => {
    for (const part of ['tool', URL, '3 attempts', 'Could not resolve host: github.com']) assert.ok(err.message.includes(part), `${part} missing from: ${err.message}`);
    return true;
  };
  answer(new Error(BLIP));
  assert.throws(() => pinRemote('tool', { type: 'git', url: URL, constraint: '1' }), reason);
  assert.equal(calls.length, 3);
  assert.deepEqual(waits, [200, 400]);

  calls = [];
  let entry;
  await assert.rejects(async () => { entry = await resolveComponent('tool', tool, lockEntry, true); }, reason);
  assert.equal(calls.length, 3);
  assert.equal(entry, undefined);
});
