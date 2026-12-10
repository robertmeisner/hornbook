// DH-1555: a setting check that fails on a layer reached through `extends` names that layer, and for a git layer the
// version and commit it resolved to, the running hb and the way out. Every remote is a local bare repository.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, lockProject } from '../src/build.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HB_VERSION = readJson(path.join(repoRoot, 'package.json')).version;
const LOCK = 'harness.lock.json';
const json = (data) => `${JSON.stringify(data, null, 2)}\n`;
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const headOf = (bare, rev) => git(bare, 'rev-parse', `${rev}^{commit}`).trim();
let n = 0;

// One fast-import stream per history keeps fixtures to one process. A commit is { files, tag, from }.
function remote(name, commits) {
  const bare = path.join(TEST_TMP, `${name}.git`);
  git(TEST_TMP, 'init', '-q', '--bare', '-b', 'main', bare);
  addCommits(bare, commits);
  return bare;
}
function addCommits(bare, commits) {
  const stream = commits.map((c, i) => {
    let s = `commit refs/heads/main\nmark :${i + 1}\ncommitter t <t@t> 0 +0000\ndata ${Buffer.byteLength(c.tag)}\n${c.tag}\n`;
    if (c.from) s += `from ${c.from}\n`;
    for (const [file, body] of Object.entries(c.files)) s += `M 100644 inline ${file}\ndata ${Buffer.byteLength(body)}\n${body}\n`;
    return `${s}reset refs/tags/${c.tag}\nfrom :${i + 1}\n\n`;
  }).join('');
  execFileSync('git', ['fast-import', '--quiet'], { cwd: bare, input: stream, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
}
const harness = (extra = {}) => ({ 'harness.json': json({ name: 'layer', version: '1.0.0', components: {}, ...extra }) });
// The builder layer carries the policy component a release needs.
const POLICY = { policy: { kind: 'policy', source: { type: 'local', path: path.join(repoRoot, 'components', 'policy') } } };

function project(manifest) {
  const dir = path.join(TEST_TMP, `project-${++n}`);
  writeJson(path.join(dir, 'harness.json'), { name: 'fixture', version: '1.0.0', components: {}, ...manifest });
  return dir;
}

let builder;
let domain;
before(() => {
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
  builder = remote('builder', [{ files: harness({ components: POLICY }), tag: 'v1.2.0' }]);
  domain = remote('domain', [{ files: harness({ extends: `git:${builder}@1.2` }), tag: 'v1.0.0' }]);
});

// The three-layer case: project -> git:<domain>@1 -> git:<builder>@1.2, locked at builder 1.2.0, then refreshed after a
// v1.2.1 tag adds a setting this hb does not know.
let lockDir;
let lockBytes;
let refreshCommit;
let refreshErr;
before(async () => {
  lockDir = project({ extends: `git:${domain}@1` });
  await lockProject(lockDir);
  lockBytes = fs.readFileSync(path.join(lockDir, LOCK));
  addCommits(builder, [{ files: harness({ components: POLICY, testBudget: { futureSetting: 1 } }), tag: 'v1.2.1', from: headOf(builder, 'v1.2.0') }]);
  refreshCommit = headOf(builder, 'v1.2.1');
  refreshErr = await lockProject(lockDir, { refresh: true }).then(() => null, (e) => e);
});

test('a newer builder layer under a domain layer is named with its reference, resolved version and commit', () => {
  assert.ok(refreshErr, 'the refresh was accepted');
  for (const part of [`git:${builder}@1.2`, '(resolved 1.2.1 at ', refreshCommit.slice(0, 12), 'testBudget.futureSetting is not a setting']) {
    assert.ok(refreshErr.message.includes(part), `${part} in ${refreshErr.message}`);
  }
});

test('the refusal names this hb and the locked version as the way out, never a minimum version', () => {
  assert.ok(refreshErr, 'the refresh was accepted');
  for (const part of [`This hb is ${HB_VERSION};`, 'hb upgrade --locked', '1.2.0']) assert.ok(refreshErr.message.includes(part), `${part} in ${refreshErr.message}`);
  assert.doesNotMatch(refreshErr.message, />=/);
  assert.doesNotMatch(refreshErr.message, /minimum/i);
});

test('after the refusal the lock is unchanged and a build on it still uses builder 1.2.0', async () => {
  assert.deepEqual(fs.readFileSync(path.join(lockDir, LOCK)), lockBytes);
  await buildRelease(lockDir);
  assert.equal(readJson(path.join(lockDir, LOCK)).bases[`git:${builder}@1.2`].version, '1.2.0');
});

test('a typo in the project\'s own manifest keeps its plain message', () => {
  const dir = project({ testBudget: { fileWriteM: 1 } });
  assert.throws(() => loadManifest(dir), { message: 'harness.json: testBudget.fileWriteM is not a setting' });
});

test('an existing per-layer check on a git base names the base and its version, and with no other lock pin says to update hb', async () => {
  const bad = remote('bad-optimisation', [{ files: harness({ optimisation: { halfLife: 1 } }), tag: 'v1.0.0' }]);
  const reference = `git:${bad}@1`;
  const err = await lockProject(project({ extends: reference })).then(() => assert.fail('the base was accepted'), (e) => e);
  for (const part of [reference, '(resolved 1.0.0 at ', 'optimisation.halfLife is not a setting', `This hb is ${HB_VERSION};`, 'update hb']) assert.ok(err.message.includes(part), `${part} in ${err.message}`);
  assert.doesNotMatch(err.message, /--locked/);
});

test('a local base layer is named by its file path', () => {
  const baseDir = path.join(TEST_TMP, `local-base-${++n}`);
  writeFile(path.join(baseDir, 'harness.json'), json({ name: 'base', version: '1.0.0', components: {}, improvement: { future: 'x' } }));
  const dir = project({ extends: '../' + path.basename(baseDir) });
  assert.throws(() => loadManifest(dir), { message: `harness.json: ${path.join(baseDir, 'harness.json')}: improvement.future is not a setting` });
});
