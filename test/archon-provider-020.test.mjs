import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { registerProviders } from '../src/archon.mjs';
import { providerGap, providerPlan, toolPath } from '../src/tools.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const version = '0.20.0';
const archon = { version, bin: { [`${process.platform}-${process.arch}`]: 'archon' } };
const release = { tools: { archon }, archon: { providers: ['claude', 'codex'] } };
const bin = toolPath('archon', archon);
writeFile(bin, '');
const home = path.join(process.env.ARCHON_HOME, 'hornbook-engines', version);
function receipt(dir, id, protocol) {
  writeJson(path.join(dir, 'plugins/installed/coleam00/Archon/plugins', 'provider-' + id, 'receipt.json'),
    { tag: 'v' + version, descriptor: { id, protocol } });
}

test('registration adds missing providers together in the pinned 0.20 home', () => {
  receipt(home, 'pi', 8);
  const added = [];
  registerProviders(TEST_TMP, release, version, bin, (file, args, { env }) => {
    assert.equal(file, bin);
    assert.equal(env.ARCHON_HOME, home);
    assert.deepEqual(args, ['provider', 'add', 'claude', 'codex']);
  }, id => added.push(id), () => {});
  assert.deepEqual(added, ['claude', 'codex']);
});

test('preflight requires protocol 8 receipts in the selected home and installation repairs stale ones', () => {
  const env = { ...process.env, ARCHON_HOME: path.join(TEST_TMP, 'other') };
  const dir = path.join(env.ARCHON_HOME, 'hornbook-engines', version);
  receipt(dir, 'claude', 8);
  assert.deepEqual(providerGap(TEST_TMP, release, env).missing, ['codex']);
  receipt(dir, 'codex', 6);
  assert.deepEqual(providerGap(TEST_TMP, release, env)?.missing, ['codex']);
  receipt(dir, 'codex', 8);
  assert.equal(providerGap(TEST_TMP, release, env), null);
  receipt(home, 'claude', 6);
  assert.ok(providerPlan(TEST_TMP, release, version).add.includes('claude'));
});
