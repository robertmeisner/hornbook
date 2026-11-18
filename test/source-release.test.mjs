import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { treeHash } from '../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..');
let tmp, template, count = 0;
const run = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
const read = (p, f) => fs.readFileSync(path.join(p, f), 'utf8');
const json = (p, f) => JSON.parse(read(p, f));
const put = (p, f, data) => { const file = path.join(p, f); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
const writeJson = (p, f, data) => put(p, f, JSON.stringify(data, null, 2) + '\n');
const records = (p) => Object.fromEntries(['harness.json', 'package.json', 'package-lock.json', 'docs/guide.md'].map((f) => [f, fs.existsSync(path.join(p, f)) ? read(p, f) : null]));
const moduleOf = (p, f) => import(pathToFileURL(path.join(p, 'src', f)).href);
const ok = () => ({ ok: true, results: [] });

before(() => {
  tmp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-source-release-'));
  process.env.HB_HOME = path.join(tmp, 'home');
  template = path.join(tmp, 'template');
  fs.mkdirSync(template);
  for (const name of ['bin', 'src', 'components', 'profiles', 'model-sets', 'docs', 'package.json', 'LICENSE']) fs.cpSync(path.join(root, name), path.join(template, name), { recursive: true });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function fixture() {
  const p = path.join(tmp, `own-${++count}`);
  fs.cpSync(template, p, { recursive: true });
  put(p, 'mine/skill/SKILL.md', '---\nname: skill\ndescription: test\n---\ntest\n');
  writeJson(p, 'harness.json', { name: 'hornbook', version: '1.2.3', agents: ['codex'], checks: { ok: 'node -e 0' }, components: { mine: { kind: 'skills', source: { type: 'local', path: 'mine' } }, policy: { kind: 'policy', source: { type: 'local', path: 'components/policy' } } } });
  writeJson(p, 'package-lock.json', { version: '0.1.0', packages: { '': { version: '0.1.0' } } });
  run(p, 'init', '-q', '-b', 'main');
  run(p, 'config', 'user.email', 't@t'); run(p, 'config', 'user.name', 't');
  run(p, 'remote', 'add', 'origin', p);
  run(p, 'add', '.'); run(p, 'commit', '-qm', 'initial');
  fs.mkdirSync(path.join(p, '.harness'));
  const { buildRelease } = await moduleOf(p, 'build.mjs');
  const { upgrade } = await moduleOf(p, 'upgrade.mjs');
  const { install } = await moduleOf(p, 'project.mjs');
  const { applyProject } = await moduleOf(p, 'apply.mjs');
  const built = await buildRelease(p);
  install(p, built.dir);
  run(p, 'add', '.'); run(p, 'commit', '-qm', 'first release');
  return { p, buildRelease, upgrade, applyProject };
}

const guide = (p, file, v) => assert.match(read(p, file), new RegExp(`^Applies to builder ${v.replaceAll('.', '\\.')}\\.$`, 'm'));
const active = (p) => json(p, '.harness/active.json').release;
const applyOptions = { actor: 'agent:test', installTools: async () => ({}), doctor: () => ({ manual: [], nextSteps: [] }) };

test('source no-op, lock drift, no-activate and apply select consistent records', async () => {
  const { p, upgrade, applyProject } = await fixture();
  assert.equal((await upgrade(p, { locked: true, validate: ok })).upToDate, true);
  const lock = json(p, 'package-lock.json'); lock.packages[''].version = '0.0.1'; writeJson(p, 'package-lock.json', lock);
  const staged = await upgrade(p, { locked: true, bump: 'patch', activateNow: false, validate: ok });
  assert.equal(staged.release, 'hornbook-1.2.4');
  assert.equal(active(p), 'hornbook-1.2.3');
  assert.equal(json(p, 'package.json').version, '1.2.4');
  assert.equal(json(p, 'package-lock.json').version, '1.2.4');
  assert.equal(json(p, 'package-lock.json').packages[''].version, '1.2.4');
  guide(p, 'docs/guide.md', '1.2.4');
  guide(p, '.harness/releases/hornbook-1.2.4/skills/hb-guide/guide.md', '1.2.4');
  await applyProject(p, applyOptions);
  assert.equal(active(p), 'hornbook-1.2.4');
  const release = json(p, '.harness/releases/hornbook-1.2.4/release.json');
  assert.equal(release.id, 'hornbook-1.2.4'); assert.equal(release.version, '1.2.4'); assert.equal(release.builder.version, '1.2.4');
  guide(p, '.harness/releases/hornbook-1.2.4/skills/hb-guide/guide.md', '1.2.4');
  const downstream = path.join(tmp, 'downstream');
  fs.mkdirSync(downstream);
  writeJson(downstream, 'harness.json', { name: 'hornbook', version: '1.0.0', agents: ['codex'], checks: { ok: 'node -e 0' }, components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(p, 'components/policy') } } } });
  put(downstream, 'package.json', '{"name":"hornbook","version":"9.0.0"}\n');
  put(downstream, 'docs/guide.md', 'downstream guide\n');
  const before = [read(downstream, 'package.json'), read(downstream, 'docs/guide.md'), read(p, 'package.json'), read(p, 'docs/guide.md')];
  const result = await upgrade(downstream, { locked: true, bump: 'patch', validate: ok });
  assert.equal(result.release, 'hornbook-1.0.1');
  assert.deepEqual([read(downstream, 'package.json'), read(downstream, 'docs/guide.md'), read(p, 'package.json'), read(p, 'docs/guide.md')], before);
});

test('shared hb refuses each source route with the same target and mode before writes', async () => {
  const { p } = await fixture();
  const before = records(p);
  const activeBefore = read(p, '.harness/active.json');
  const payloads = ['build', 'releases'].map((dir) => treeHash(path.join(p, '.harness', dir)));
  for (const args of [['build', '--bump', 'patch'], ['upgrade', '--bump', 'patch'], ['upgrade', '--no-activate'], ['apply']]) {
    const cli = spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), ...args, '--project', p], { cwd: tmp, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: path.join(tmp, 'home') } });
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /source checkout must use its own hb/);
    assert.ok(cli.stderr.includes(path.join(p, 'bin/hb.mjs')));
    assert.ok(cli.stderr.includes('--project'));
    if (args.includes('--no-activate')) assert.ok(cli.stderr.includes('--no-activate'));
  }
  assert.deepEqual(records(p), before);
  assert.equal(read(p, '.harness/active.json'), activeBefore);
  assert.deepEqual(['build', 'releases'].map((dir) => treeHash(path.join(p, '.harness', dir))), payloads);
  fs.rmSync(path.join(p, 'docs/guide.md'));
  const broken = spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), 'build', '--project', p], { cwd: tmp, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: path.join(tmp, 'home') } });
  assert.notEqual(broken.status, 0);
  assert.match(broken.stderr, /source checkout must use its own hb/);
  assert.deepEqual(['build', 'releases'].map((dir) => treeHash(path.join(p, '.harness', dir))), payloads);
  fs.renameSync(path.join(p, 'profiles/default/harness.json'), path.join(p, 'profiles/default/hornbook.json'));
  const renamed = spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), 'build', '--project', p], { cwd: tmp, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: path.join(tmp, 'home') } });
  assert.notEqual(renamed.status, 0);
  assert.match(renamed.stderr, /source checkout must use its own hb/);
  assert.deepEqual(['build', 'releases'].map((dir) => treeHash(path.join(p, '.harness', dir))), payloads);
});

test('same-ID candidates and active payloads with wrong versions are refused without rewriting', async () => {
  const { p, buildRelease, upgrade } = await fixture();
  const candidate = '.harness/build/hornbook-1.2.3/skills/hb-guide/guide.md';
  const original = read(p, candidate);
  put(p, candidate, original.replace('Applies to builder 1.2.3.', 'Applies to builder 1.2.2.'));
  const corrupt = read(p, candidate);
  await assert.rejects(buildRelease(p), /inconsistent retained release.*bump the version/);
  await assert.rejects(upgrade(p, { locked: true, validate: ok }), /inconsistent retained release/);
  assert.equal(read(p, candidate), corrupt);
  put(p, candidate, original);
  const installed = '.harness/releases/hornbook-1.2.3/skills/hb-guide/guide.md';
  const payload = read(p, installed);
  put(p, installed, payload.replace('Applies to builder 1.2.3.', 'Applies to builder 1.2.2.'));
  await assert.rejects(upgrade(p, { locked: true, validate: ok }), /inconsistent retained release/);
  await assert.rejects(buildRelease(p), /inconsistent retained release/);
  assert.notEqual(read(p, installed), payload);
  put(p, installed, payload);
  fs.appendFileSync(path.join(p, 'docs/guide.md'), '\nApplies to builder 1.2.3.\n');
  const before = records(p);
  await assert.rejects(buildRelease(p, { bump: 'patch' }), /exactly one valid Applies to builder line/);
  assert.deepEqual(records(p), before);
  put(p, 'docs/guide.md', before['docs/guide.md'].replace(/\nApplies to builder 1\.2\.3\.\n$/, '\n'));
  const clean = records(p);
  await assert.rejects(buildRelease(p, { bump: 'patch', guideSources: { agent: '---\nname: hb-guide\ndescription: test\n---\n{{map}}\n', guide: 'Applies to builder 1.2.0.\n' } }), /inconsistent retained release/);
  assert.deepEqual(records(p), clean);
});

test('no replacement failure restores prior bytes and optional lock absence', async () => {
  const { p, applyProject } = await fixture();
  const pkg = json(p, 'package.json'); pkg.version = '0.0.1'; writeJson(p, 'package.json', pkg);
  fs.rmSync(path.join(p, 'package-lock.json'));
  const before = records(p), previous = read(p, '.harness/active.json');
  await assert.rejects(applyProject(p, { ...applyOptions, installTools: async () => { throw new Error('tool failure'); } }), /tool failure/);
  assert.deepEqual(records(p), before);
  assert.equal(read(p, '.harness/active.json'), previous);
});

test('atomic replacement failure restores edited records and reports incomplete restoration', async () => {
  const { p, upgrade } = await fixture();
  fs.appendFileSync(path.join(p, 'docs/guide.md'), '\nUser edit.\n');
  const before = records(p), previous = read(p, '.harness/active.json');
  const rename = fs.renameSync;
  try {
    fs.renameSync = (from, to) => { if (path.basename(String(to)) === 'active.json') throw new Error('rename failed'); return rename(from, to); };
    await assert.rejects(upgrade(p, { locked: true, bump: 'patch', validate: ok }), /rename failed/);
  } finally { fs.renameSync = rename; }
  assert.deepEqual(records(p), before);
  assert.equal(read(p, '.harness/active.json'), previous);
  const write = fs.writeFileSync;
  try {
    fs.renameSync = (from, to) => { if (path.basename(String(to)) === 'active.json') throw new Error('original rename failure'); return rename(from, to); };
    fs.writeFileSync = (file, data, ...rest) => {
      if (String(file) === path.join(p, 'docs/guide.md') && Buffer.isBuffer(data)) throw new Error('restore denied');
      return write(file, data, ...rest);
    };
    await assert.rejects(upgrade(p, { locked: true, bump: 'patch', validate: ok }), /original rename failure.*incomplete restoration.*docs\/guide.md.*restore denied/);
  } finally { fs.renameSync = rename; fs.writeFileSync = write; }
});

test('same-ID successful switch followed by an error keeps the prepared records', async () => {
  const { p, applyProject } = await fixture();
  const pkg = json(p, 'package.json'); pkg.version = '0.0.1'; writeJson(p, 'package.json', pkg);
  fs.appendFileSync(path.join(p, '.agents/skills/skill/SKILL.md'), '\nuser edit\n');
  const remove = fs.rmSync;
  try {
    fs.rmSync = (file, ...args) => { if (path.basename(String(file)) === 'pending.json') throw new Error('post-switch failure'); return remove(file, ...args); };
    await assert.rejects(applyProject(p, { ...applyOptions, force: true }), /post-switch failure.*hornbook-1\.2\.3 is active/);
  } finally { fs.rmSync = remove; }
  assert.equal(active(p), 'hornbook-1.2.3');
  assert.equal(json(p, 'package.json').version, '1.2.3');
  guide(p, 'docs/guide.md', '1.2.3');
});
