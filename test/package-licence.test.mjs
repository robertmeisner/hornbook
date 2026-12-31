// DH-796: the licence, the third-party notices, the licence manifest of a release and the closed package list.
// Builds are offline: each fixture component's snapshot is seeded into the isolated store's git cache.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, builderRoot } from '../src/build.mjs';
import { ALLOWED_LICENCES, LICENCE_DIR, LICENCE_MANIFEST, NOTICES, isLicenceFile, renderCommittedNotices } from '../src/licences.mjs';
import { install, readRelease, verify } from '../src/project.mjs';
import { readJson, storeDir, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';
import { lockPath, statePath } from '../src/names.mjs';

const read = (...p) => fs.readFileSync(path.join(builderRoot, ...p), 'utf8');
const MIT_BODY = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

test('LICENSE is the unmodified MIT text and package.json says MIT', () => {
  const m = /^MIT License\n\nCopyright \(c\) 2026 (\S[^\n]*)\n\n([\s\S]*)$/.exec(read('LICENSE'));
  assert.ok(m, 'LICENSE does not open with the MIT heading and a `Copyright (c) 2026 <holder>` line');
  assert.equal(m[2], MIT_BODY);
  assert.equal(readJson(path.join(builderRoot, 'package.json')).license, 'MIT');
});

test('THIRD-PARTY-NOTICES.md is what src/licences.mjs renders from the manifest and the lock', () => {
  const text = read(NOTICES);
  assert.equal(text, renderCommittedNotices());
  const lock = readJson(lockPath(builderRoot)).components;
  const [, tools, copied, off] = text.split(/^## .*$/m);
  const lines = (section) => section.split('\n').filter((l) => l.startsWith('- '));
  const expected = { archon: tools, rtk: tools, pi: tools, ponytail: copied, egm: copied };
  for (const [id, section] of Object.entries(expected)) {
    const own = lines(section).filter((l) => l.startsWith(`- **${id}** `));
    assert.equal(own.length, 1, `${id} is listed once in its section`);
    assert.ok(own[0].includes(lock[id].commit), `${id} line names its pin`);
    assert.ok(own[0].includes(`licence ${lock[id].license},`), `${id} line names its licence id`);
  }
  assert.equal(lines(tools).length + lines(copied).length + lines(off).length, 5);
  assert.ok(!text.includes('core'), 'local components are Hornbook\'s own and appear in no section');
});

// A fixture project with a policy and the given git components, each seeded into the offline snapshot cache.
let counter = 0;
function project(components) {
  const dir = path.join(TEST_TMP, `project-${++counter}`);
  writeFile(path.join(dir, 'policy/policy.md'), 'policy\n');
  const manifest = { name: 'fx', version: '1.0.0', components: { policy: { kind: 'policy', source: { type: 'local', path: './policy' } } } };
  for (const [id, c] of Object.entries(components)) {
    const commit = createHash('sha1').update(`${counter}-${id}`).digest('hex');
    const snapshot = path.join(storeDir(), 'cache/git', commit);
    for (const [file, body] of Object.entries(c.files)) writeFile(path.join(snapshot, file), body);
    writeFile(path.join(snapshot, '.hb-complete'), '');
    const { files, path: sub, ...rest } = c;
    manifest.components[id] = { kind: 'skills', source: { type: 'git', repo: `fx/${id}`, commit, ...(sub && { path: sub }) }, include: [id], license: 'MIT', ...rest };
  }
  writeJson(path.join(dir, 'harness.json'), manifest);
  return dir;
}
const MIT_TEXT = `MIT License\n\nCopyright (c) 2026 Upstream\n\n${MIT_BODY}`;
const APACHE_TEXT = 'Apache License\nVersion 2.0, January 2004\n';
// `a` keeps its licence at the repository root, outside its pinned path `skills`; `b` keeps it in its own root.
const two = () => project({
  a: { path: 'skills', files: { 'skills/a/SKILL.md': 'a\n', LICENSE: MIT_TEXT } },
  b: { license: 'Apache-2.0', files: { 'b/SKILL.md': 'b\n', 'LICENSE.md': APACHE_TEXT } },
});
const noLicence = (extra = {}) => project({ c: { files: { 'c/SKILL.md': 'c\n' }, ...extra } });

test('a build copies each upstream licence, writes LICENSES.md and keeps both out of the content hash', async () => {
  const { dir } = await buildRelease(two());
  assert.equal(fs.readFileSync(path.join(dir, LICENCE_DIR, 'a/LICENSE'), 'utf8'), MIT_TEXT);
  assert.equal(fs.readFileSync(path.join(dir, LICENCE_DIR, 'b/LICENSE.md'), 'utf8'), APACHE_TEXT);
  const manifest = fs.readFileSync(path.join(dir, LICENCE_MANIFEST), 'utf8');
  assert.ok(manifest.startsWith(read('LICENSE')), 'Hornbook\'s LICENSE text comes first');
  const [a, b] = [manifest.indexOf(MIT_TEXT), manifest.indexOf(APACHE_TEXT)];
  assert.ok(read('LICENSE').length <= a && a < b, 'each component text follows, in manifest order');
  assert.match(manifest, /## a [0-9a-f]{40}\n\nLicence: MIT/);
  assert.match(manifest, /## b [0-9a-f]{40}\n\nLicence: Apache-2.0/);
  const files = walk(dir).filter((f) => f !== 'release.json' && f !== 'harness.lock.json' && !f.startsWith('skills/hb-guide/') && !isLicenceFile(f));
  assert.equal(readJson(path.join(dir, 'release.json')).content, treeHash(dir, files));
  assert.ok(walk(dir).filter(isLicenceFile).length >= 3);
});

// DH-3173: hb init switches egm off, and the workflows still copy its reviewer texts.
test('a switched-off component whose files the workflows copy keeps its licence in the release; one that nothing copies has none', async () => {
  const dir = project({
    texts: { enabled: false, include: ['agents'], files: { 'agents/one.md': 'one\n', LICENSE: MIT_TEXT } },
    idle: { enabled: false, files: { 'idle/SKILL.md': 'idle\n', LICENSE: MIT_TEXT } },
  });
  writeFile(path.join(dir, 'flows/.shared/note.md'), 'note\n');
  const file = path.join(dir, 'harness.json'), manifest = readJson(file);
  manifest.archon = { provider: 'claude', model: 'opus', effort: 'high' };
  manifest.components.flows = { kind: 'workflows', source: { type: 'local', path: './flows' }, shared: { texts: 'texts:agents' } };
  writeJson(file, manifest);
  const release = (await buildRelease(dir)).dir;
  assert.equal(fs.readFileSync(path.join(release, 'archon/hornbook/.shared/texts/one.md'), 'utf8'), 'one\n');
  assert.equal(fs.readFileSync(path.join(release, LICENCE_DIR, 'texts/LICENSE'), 'utf8'), MIT_TEXT);
  assert.match(fs.readFileSync(path.join(release, LICENCE_MANIFEST), 'utf8'), /^## texts [0-9a-f]{40}$/m);
  assert.equal(fs.existsSync(path.join(release, LICENCE_DIR, 'idle')), false);
});

test('a build refuses a copied component with no licence file or an unlisted licence id, unless a licenseDecision is recorded', async () => {
  await assert.rejects(buildRelease(noLicence()), /^Error: c has no licence file/);
  const gpl = () => project({ g: { license: 'GPL-3.0-only', files: { 'g/SKILL.md': 'g\n', LICENSE: 'GNU GENERAL PUBLIC LICENSE\n' } } });
  await assert.rejects(buildRelease(gpl()), (e) => e.message.startsWith('g declares licence GPL-3.0-only') && e.message.includes(ALLOWED_LICENCES.join(', ')));
  const decided = project({ g: { license: 'GPL-3.0-only', licenseDecision: 'owner accepts it for a test', files: { 'g/SKILL.md': 'g\n', LICENSE: 'GNU GENERAL PUBLIC LICENSE\n' } } });
  const { dir } = await buildRelease(decided);
  assert.match(fs.readFileSync(path.join(dir, LICENCE_MANIFEST), 'utf8'), /Licence: GPL-3\.0-only \(accepted by licenseDecision: owner accepts it for a test\)\n\nGNU GENERAL PUBLIC LICENSE/);
  const bare = await buildRelease(noLicence({ licenseDecision: 'upstream confirmed by mail' }));
  assert.match(fs.readFileSync(path.join(bare.dir, LICENCE_MANIFEST), 'utf8'), /upstream confirmed by mail\)\n\nNo licence file was found upstream/);
});

test('activation owns .hornbook/LICENSES.md: it equals the release manifest, verify finds no drift and readRelease accepts the release', async () => {
  const built = await buildRelease(two());
  const target = path.join(TEST_TMP, 'activated');
  fs.mkdirSync(target);
  execFileSync('git', ['init', '-q', target], { windowsHide: true });
  install(target, built.dir);
  const file = statePath(target, LICENCE_MANIFEST);
  assert.equal(fs.readFileSync(file, 'utf8'), fs.readFileSync(path.join(built.dir, LICENCE_MANIFEST), 'utf8'));
  assert.deepEqual(verify(target), []);
  assert.ok(readRelease(target, built.id).release);
  fs.appendFileSync(file, 'edited\n');
  assert.deepEqual(verify(target), [`modified: .hornbook/${LICENCE_MANIFEST}`]);
  fs.rmSync(file);
  assert.deepEqual(verify(target), [`missing: .hornbook/${LICENCE_MANIFEST}`]);
});

test('the package holds only its closed list, and its archive builds a minimal project', () => {
  // On Windows npm is a .cmd file, which needs a shell; a shell would cut Node's own path at the space in C:\Program Files.
  // Node does not quote what it hands to a shell, and the test folder has a space, so each argument is quoted here.
  const run = (cmd, args, options) => {
    const shell = cmd === 'npm' && process.platform === 'win32';
    return execFileSync(cmd, shell ? args.map((arg) => `"${arg}"`) : args, { encoding: 'utf8', stdio: 'pipe', shell, ...options, windowsHide: true });
  };
  const [{ files }] = JSON.parse(run('npm', ['pack', '--dry-run', '--json'], { cwd: builderRoot }));
  const listed = ['bin', 'src', 'components', 'profiles', 'model-sets', 'docs/guide.md', 'docs/guide', 'docs/agent-guide.md', 'docs/model-guidance.json', 'test/fixtures/probe', 'LICENSE', 'THIRD-PARTY-NOTICES.md', 'TRADEMARKS.md', 'package.json', 'README.md'];
  const outside = files.map((f) => f.path).filter((f) => !listed.some((p) => f === p || f.startsWith(`${p}/`)));
  assert.deepEqual(outside, []);
  // docs/guide/ (the guide's topic files) is packed when it exists, and may not exist yet.
  for (const f of listed.filter((p) => !p.endsWith('/') && p !== 'bin' && p !== 'src' && (p !== 'docs/guide' || fs.existsSync(path.join(builderRoot, p))))) assert.ok(files.some((x) => x.path === f || x.path.startsWith(`${f}/`)), `${f} is packed`);
  assert.ok(!files.some((f) => /^(\.claude|\.agents|\.archon|\.harness|\.hornbook|tasks|test(?!\/fixtures\/probe\/)|fixtures|backlog)\//.test(f.path)));

  const out = path.join(TEST_TMP, 'pack');
  const install = path.join(TEST_TMP, 'installed');
  fs.mkdirSync(out);
  fs.mkdirSync(install);
  const env = { ...process.env, npm_config_cache: path.join(TEST_TMP, 'npm-cache'), npm_config_audit: 'false', npm_config_fund: 'false' };
  const [{ filename }] = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', out], { cwd: builderRoot, env }));
  run('npm', ['install', '--offline', '--ignore-scripts', path.join(out, filename)], { cwd: install, env });
  const mini = path.join(TEST_TMP, 'mini');
  writeFile(path.join(mini, 'policy/policy.md'), 'policy\n');
  writeJson(path.join(mini, 'harness.json'), { name: 'mini', version: '1.0.0', components: { policy: { kind: 'policy', source: { type: 'local', path: './policy' } } } });
  run(process.execPath, [path.join(install, 'node_modules/hornbook/bin/hb.mjs'), 'build'], { cwd: mini, env });
  const release = statePath(mini, 'build/mini-1.0.0');
  assert.ok(fs.readFileSync(path.join(release, 'skills/hb-guide/guide.md'), 'utf8').length > 0);
  assert.ok(fs.readFileSync(path.join(release, LICENCE_MANIFEST), 'utf8').startsWith('MIT License'));
});
