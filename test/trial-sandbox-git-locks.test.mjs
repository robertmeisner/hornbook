import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TEST_TMP } from './temp-root.mjs';
import { setupSandbox, sourceBuilderIdentity } from '../src/trial-sandbox.mjs';
import { lockFingerprint } from '../src/resolve.mjs';
import { treeHash } from '../src/util.mjs';
import { RELEASE_LOCK } from '../src/names.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { cwd, encoding: 'utf8', windowsHide: true });

// A committed hb-like source whose index holds an older stat of src/a.mjs: a plain `git status` refreshes and rewrites
// the index under .git/index.lock, while a status that takes no optional lock leaves the index as it is.
async function staleIndexSource() {
  const source = await fs.mkdtemp(path.join(TEST_TMP, 'source-'));
  await fs.mkdir(path.join(source, 'src'));
  await fs.writeFile(path.join(source, 'package.json'), JSON.stringify({ version: '1.0.0' }));
  await fs.writeFile(path.join(source, 'src/a.mjs'), 'export const a = 1;\n');
  git(source, 'init', '-q');
  git(source, 'add', '-A');
  git(source, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'source');
  const past = new Date('2020-01-01T00:00:00Z');
  await fs.utimes(path.join(source, 'src/a.mjs'), past, past);
  return source;
}

// The smallest candidate that passes the release checks and reaches the source builder's identity.
async function candidateIn(inputs) {
  const candidate = path.join(inputs, 'release');
  await fs.mkdir(candidate);
  const lock = { components: {}, fingerprint: lockFingerprint({}) };
  await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify({ content: treeHash(candidate), lockFingerprint: lock.fingerprint }));
  await fs.writeFile(path.join(candidate, RELEASE_LOCK), JSON.stringify(lock));
  return candidate;
}

test('the source-builder status check takes no git lock and leaves the index unwritten', async () => {
  const source = await staleIndexSource();
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'inputs-'));
  const candidate = await candidateIn(inputs);
  const index = path.join(source, '.git/index');
  const before = await fs.readFile(index);
  // The source differs from the running hb, so setup stops right after identifying it.
  await assert.rejects(setupSandbox({ candidate, source, fixture: inputs, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /identities differ/);
  assert.ok((await fs.readFile(index)).equals(before), 'the status check rewrote the source index');
  await assert.rejects(fs.access(path.join(source, '.git/index.lock')), { code: 'ENOENT' });
});

test('the source-builder identity names HEAD for a clean tree and no revision for a changed one', async () => {
  const source = await staleIndexSource();
  const head = git(source, 'rev-parse', 'HEAD').trim();
  assert.equal((await sourceBuilderIdentity(source, process.env)).revision, head);
  await fs.writeFile(path.join(source, 'src/a.mjs'), 'export const a = 2;\n');
  const changed = await sourceBuilderIdentity(source, process.env);
  assert.equal(changed.revision, null);
  assert.equal(changed.version, '1.0.0');
});
