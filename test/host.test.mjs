import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { importHost, verifyHost } from '../src/host.mjs';
import { treeHash, walk } from '../src/util.mjs';

const base = process.env.HB_TEST_TMP ?? path.join(os.tmpdir(), 'hb-test-tmp');
fs.mkdirSync(base, { recursive: true });
const root = fs.mkdtempSync(path.join(base, 'host-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('imports and rechecks the complete host, including paths with spaces', () => {
  const source = path.join(root, 'source with spaces');
  for (const f of ['bin/hb.mjs', 'src/archon.mjs', 'src/util.mjs', 'components/backlog/lib/process-tree.mjs', 'package.json']) {
    fs.mkdirSync(path.dirname(path.join(source, f)), { recursive: true });
    fs.writeFileSync(path.join(source, f), f);
  }
  const builder = { hostFingerprint: treeHash(source, walk(source)) };
  const env = { HB_HOME: path.join(root, 'home with spaces') };
  const snapshot = importHost(source, builder, env);
  assert.equal(importHost(source, builder, env), snapshot);
  fs.writeFileSync(path.join(snapshot, 'src/util.mjs'), 'changed');
  assert.throws(() => verifyHost(snapshot, builder), /fingerprint differs/);
  assert.throws(() => importHost(source, builder, env), /fingerprint differs/);
  assert.throws(() => verifyHost(source, {}), /no complete host fingerprint/);
});


test('retains the complete host from a locally recorded legacy revision', () => {
  const source = path.join(root, 'recorded source');
  fs.mkdirSync(source);
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: source, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  for (const f of ['bin/hb.mjs', 'src/archon.mjs', 'src/util.mjs', 'components/backlog/lib/process-tree.mjs', 'package.json']) {
    fs.mkdirSync(path.dirname(path.join(source, f)), { recursive: true });
    fs.writeFileSync(path.join(source, f), f);
  }
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');
  const builder = { revision: git('rev-parse', 'HEAD'), fingerprint: treeHash(source, walk(source).filter((f) => /^(bin|src)\/|^package\.json$/.test(f))) };
  const env = { HB_HOME: path.join(root, 'legacy home') };
  const snapshot = importHost(source, builder, env);
  fs.writeFileSync(path.join(source, 'src/util.mjs'), 'new source');
  assert.equal(verifyHost(snapshot, builder), snapshot);
  fs.writeFileSync(path.join(snapshot, 'components/backlog/lib/process-tree.mjs'), 'changed');
  assert.throws(() => verifyHost(snapshot, builder), /recorded revision differs/);
  assert.throws(() => importHost(source, { ...builder, revision: '0'.repeat(40) }, env), /recorded revision .* unavailable/);
});
