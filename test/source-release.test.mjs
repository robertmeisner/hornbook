import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, before } from 'node:test';
import { parseArgs } from 'node:util';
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

async function fixture(name = `own-${++count}`) {
  const p = path.join(tmp, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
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

test('inherited source versions are recorded for build and apply, and upgrade repairs drift without a false payload refusal', async () => {
  const { p, buildRelease, upgrade, applyProject } = await fixture();
  const inherited = json(p, 'harness.json');
  delete inherited.name; delete inherited.version;
  inherited.extends = './base.json';
  writeJson(p, 'base.json', { name: 'hornbook', version: '1.2.3' });
  const omitVersion = () => writeJson(p, 'harness.json', inherited);
  const check = (version) => {
    assert.equal(json(p, 'harness.json').version, version);
    assert.equal(json(p, 'package.json').version, version);
    assert.equal(json(p, 'package-lock.json').version, version);
    assert.equal(json(p, 'package-lock.json').packages[''].version, version);
    guide(p, 'docs/guide.md', version);
  };
  omitVersion();
  const originalGuide = read(p, 'docs/guide.md');
  put(p, 'docs/guide.md', `${originalGuide}\nApplies to builder 1.2.3.\n`);
  const beforeBuildFailure = records(p);
  await assert.rejects(buildRelease(p, { bump: 'patch' }), /exactly one valid Applies to builder line/);
  assert.deepEqual(records(p), beforeBuildFailure);
  put(p, 'docs/guide.md', originalGuide);
  assert.equal((await buildRelease(p)).id, 'hornbook-1.2.3');
  check('1.2.3');
  omitVersion();
  await applyProject(p, applyOptions);
  check('1.2.3');
  const installedGuide = '.harness/releases/hornbook-1.2.3/skills/hb-guide/guide.md';
  guide(p, installedGuide, '1.2.3');
  assert.equal((await upgrade(p, { locked: true, validate: ok })).upToDate, true);
  omitVersion();
  const before = records(p), oldActive = read(p, '.harness/active.json');
  const payloadGuide = read(p, installedGuide);
  put(p, installedGuide, payloadGuide.replace('Applies to builder 1.2.3.', 'Applies to builder 1.2.2.'));
  await assert.rejects(upgrade(p, { locked: true, bump: 'patch', validate: ok }), /inconsistent retained release.*hornbook-1\.2\.3/);
  assert.deepEqual(records(p), before);
  put(p, installedGuide, payloadGuide);
  const failed = await upgrade(p, { locked: true, bump: 'patch', validate: () => {
    check('1.2.4');
    return { ok: false, results: [{ name: 'offline', ok: false }] };
  } });
  assert.equal(failed.activated, false);
  assert.deepEqual(records(p), before);
  assert.equal(read(p, '.harness/active.json'), oldActive);
  const updated = await upgrade(p, { locked: true, bump: 'patch', validate: ok });
  assert.equal(updated.release, 'hornbook-1.2.4');
  check('1.2.4');
  guide(p, '.harness/releases/hornbook-1.2.4/skills/hb-guide/guide.md', '1.2.4');
  const release = json(p, '.harness/releases/hornbook-1.2.4/release.json');
  assert.equal(release.version, '1.2.4');
  assert.equal(release.builder.version, '1.2.4');
});

test('shared hb refuses each source route with the same target and mode before writes', async () => {
  const { p } = await fixture('upgrade');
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
  fs.renameSync(path.join(p, 'profiles/default/hornbook.json'), path.join(p, 'profiles/default/harness.json'));
  const renamed = spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), 'build', '--project', p], { cwd: tmp, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: path.join(tmp, 'home') } });
  assert.notEqual(renamed.status, 0);
  assert.match(renamed.stderr, /source checkout must use its own hb/);
  put(p, 'docs/guide.md', before['docs/guide.md']);
  fs.rmSync(path.join(p, 'profiles/default/harness.json'));
  const missing = spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), 'build', '--bump', 'patch', '--project', p], { cwd: tmp, encoding: 'utf8', windowsHide: true });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /source checkout must use its own hb/);
  assert.deepEqual(records(p), before);
  assert.deepEqual(['build', 'releases'].map((dir) => treeHash(path.join(p, '.harness', dir))), payloads);
  const sharedPolicy = json(p, 'harness.json');
  sharedPolicy.components.policy.source.path = path.join(root, 'components/policy');
  writeJson(p, 'harness.json', sharedPolicy);
  const beforeMissingPolicy = records(p);
  fs.rmSync(path.join(p, 'components/policy/policy.md'));
  for (const args of [['build', '--bump', 'patch'], ['upgrade', '--bump', 'patch'], ['upgrade', '--no-activate'], ['apply']]) {
    const cli = spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), ...args, '--project', p], { cwd: tmp, encoding: 'utf8', windowsHide: true });
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /source checkout must use its own hb/);
    assert.ok(cli.stderr.includes(path.join(p, 'bin/hb.mjs')));
    assert.ok(cli.stderr.includes('--project'));
    if (args.includes('--no-activate')) assert.ok(cli.stderr.includes('--no-activate'));
  }
  assert.deepEqual(records(p), beforeMissingPolicy);
  assert.equal(read(p, '.harness/active.json'), activeBefore);
  assert.deepEqual(['build', 'releases'].map((dir) => treeHash(path.join(p, '.harness', dir))), payloads);
});

test('shared refusal retry preserves parsed options when target is named upgrade', async () => {
  const { p } = await fixture('retry/upgrade');
  const retry = spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), '--project', 'upgrade', '--no-activate', 'upgrade', '--bump', 'patch', '--no-probe'], { cwd: path.dirname(p), encoding: 'utf8', windowsHide: true });
  const printed = retry.stderr.split('Run: ')[1].trim();
  const tokens = [...printed.matchAll(/'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2]);
  assert.equal(tokens[0], 'node');
  assert.equal(tokens[1], path.join(p, 'bin/hb.mjs'));
  const parsed = parseArgs({ args: tokens.slice(2), allowPositionals: true, options: { project: { type: 'string' }, bump: { type: 'string' }, 'no-activate': { type: 'boolean' }, 'no-probe': { type: 'boolean' } } });
  assert.deepEqual(parsed.positionals, ['upgrade']);
  assert.equal(parsed.values.project, p);
  assert.equal(parsed.values.bump, 'patch');
  assert.equal(parsed.values['no-activate'], true);
  assert.equal(parsed.values['no-probe'], true);
});

test('consistent upgrade does not rewrite unchanged guide', async () => {
  const { p, upgrade } = await fixture();
  const write = fs.writeFileSync;
  try {
    fs.writeFileSync = (file, data, ...args) => {
      if (String(file) === path.join(p, 'docs/guide.md')) throw new Error('guide is read-only');
      return write(file, data, ...args);
    };
    assert.equal((await upgrade(p, { locked: true, validate: ok })).upToDate, true);
  } finally { fs.writeFileSync = write; }
});

test('validation failure and one failed restoration retain the diagnosis', async () => {
  const { p, upgrade } = await fixture();
  const lock = json(p, 'package-lock.json'); lock.version = '0.0.1'; writeJson(p, 'package-lock.json', lock);
  const write = fs.writeFileSync;
  let attempts = 0;
  try {
    fs.writeFileSync = (file, data, ...args) => {
      if (String(file) === path.join(p, 'docs/guide.md') && Buffer.isBuffer(data)) { attempts++; throw new Error('restore denied'); }
      return write(file, data, ...args);
    };
    await assert.rejects(upgrade(p, { locked: true, bump: 'patch', validate: () => ({ ok: false, results: [{ name: 'claude validate', ok: false, detail: 'Claude Code could not start' }] }) }), /failed validation.*claude validate.*Claude Code could not start.*incomplete restoration.*docs\/guide.md.*restore denied/);
    assert.equal(attempts, 1);
  } finally { fs.writeFileSync = write; }
});

test('same-ID candidates and active payloads with wrong versions are refused without rewriting', async () => {
  const { p, buildRelease, upgrade } = await fixture();
  const candidate = '.harness/build/hornbook-1.2.3/skills/hb-guide/guide.md';
  const original = read(p, candidate);
  put(p, candidate, original.replace('Applies to builder 1.2.3.', 'Applies to builder 1.2.2.'));
  const corrupt = read(p, candidate);
  await assert.rejects(buildRelease(p), /inconsistent retained release.*Set "version"/);
  await assert.rejects(upgrade(p, { locked: true, validate: ok }), /inconsistent retained release/);
  assert.equal(read(p, candidate), corrupt);
  put(p, candidate, original);
  const installed = '.harness/releases/hornbook-1.2.3/skills/hb-guide/guide.md';
  const payload = read(p, installed);
  put(p, installed, payload.replace('Applies to builder 1.2.3.', 'Applies to builder 1.2.2.'));
  await assert.rejects(upgrade(p, { locked: true, validate: ok }), /inconsistent retained release/);
  await assert.rejects(buildRelease(p), /inconsistent retained release/);
  assert.notEqual(read(p, installed), payload);
  const manifest = read(p, 'harness.json');
  const inherited = JSON.parse(manifest); delete inherited.name;
  writeJson(p, 'base.json', { name: 'hornbook' });
  writeJson(p, 'harness.json', { ...inherited, extends: './base.json' });
  const beforeInherited = records(p), corruptInstalled = read(p, installed);
  await assert.rejects(buildRelease(p), /inconsistent retained release.*hornbook-1\.2\.3/);
  assert.deepEqual(records(p), beforeInherited);
  assert.equal(read(p, installed), corruptInstalled);
  put(p, installed, payload);
  assert.equal((await buildRelease(p)).id, 'hornbook-1.2.3');
  assert.equal(read(p, installed), payload);
  put(p, 'harness.json', manifest);
  fs.appendFileSync(path.join(p, 'docs/guide.md'), '\nApplies to builder 1.2.3.\n');
  const before = records(p);
  await assert.rejects(buildRelease(p, { bump: 'patch' }), /exactly one valid Applies to builder line/);
  assert.deepEqual(records(p), before);
  put(p, 'docs/guide.md', before['docs/guide.md'].replace(/\nApplies to builder 1\.2\.3\.\n$/, '\n'));
  const clean = records(p);
  await assert.rejects(buildRelease(p, { bump: 'patch', guideSources: { agent: '---\nname: hb-guide\ndescription: test\n---\n{{map}}\n', guide: 'Applies to builder 1.2.0.\n' } }), /inconsistent retained release/);
  assert.deepEqual(records(p), clean);
});

test('a retained candidate at the bumped ID is refused with advice that gets past it', async () => {
  const { p, buildRelease, upgrade, applyProject } = await fixture();
  const taken = path.join(p, '.harness/build/hornbook-1.2.4');
  fs.cpSync(path.join(p, '.harness/build/hornbook-1.2.3'), taken, { recursive: true });
  // Drifted lock records make the upgrade build instead of returning the up-to-date no-op.
  const lock = json(p, 'package-lock.json'); lock.packages[''].version = '0.0.1'; writeJson(p, 'package-lock.json', lock);
  const retained = treeHash(taken), before = records(p);
  let advice;
  for (const refuse of [() => buildRelease(p, { bump: 'patch' }), () => upgrade(p, { locked: true, bump: 'patch', validate: ok }), () => buildRelease(p, { bump: 'patch' })]) {
    advice = await refuse().then(() => assert.fail('expected a refusal'), (err) => err.message);
    assert.match(advice, /inconsistent retained release hornbook-1\.2\.4/);
    assert.deepEqual(records(p), before);
    assert.equal(treeHash(taken), retained);
  }
  // The refused ID stays taken, so the advice must not send the person back to the same bump.
  assert.doesNotMatch(advice, /--bump patch/);
  const next = /Set "version".*for example (\d+\.\d+\.\d+)/.exec(advice)?.[1];
  assert.equal(next, '1.2.5');
  writeJson(p, 'harness.json', { ...json(p, 'harness.json'), version: next });
  assert.equal((await buildRelease(p)).id, 'hornbook-1.2.5');
  await applyProject(p, applyOptions);
  assert.equal(active(p), 'hornbook-1.2.5');
  guide(p, 'docs/guide.md', '1.2.5');
  assert.equal(json(p, 'package.json').version, '1.2.5');
  assert.equal(treeHash(taken), retained);
});

test('no replacement failure restores prior bytes and optional lock absence', async () => {
  const { p, buildRelease, upgrade, applyProject } = await fixture();
  const validLock = read(p, 'package-lock.json');
  const payloads = ['build', 'releases'].map((dir) => treeHash(path.join(p, '.harness', dir)));
  for (const malformed of [[], null, { version: '1.2.3', packages: null }, { packages: [] }, { packages: { '': [] } }, { packages: { '': null } }]) {
    writeJson(p, 'package-lock.json', malformed);
    const before = records(p), oldActive = read(p, '.harness/active.json');
    await assert.rejects(buildRelease(p, { bump: 'patch' }), /package-lock\.json.*object/);
    assert.deepEqual(records(p), before);
    assert.equal(read(p, '.harness/active.json'), oldActive);
    assert.deepEqual(['build', 'releases'].map((dir) => treeHash(path.join(p, '.harness', dir))), payloads);
  }
  writeJson(p, 'package-lock.json', { version: '1.2.3', packages: { '': 0 } });
  const malformedBefore = records(p);
  await assert.rejects(upgrade(p, { locked: true, bump: 'patch', validate: ok }), /package-lock\.json.*object/);
  await assert.rejects(applyProject(p, applyOptions), /package-lock\.json.*object/);
  assert.deepEqual(records(p), malformedBefore);
  writeJson(p, 'package-lock.json', { lockfileVersion: 3, packages: {} });
  assert.equal((await buildRelease(p)).id, 'hornbook-1.2.3');
  assert.equal(json(p, 'package-lock.json').version, '1.2.3');
  assert.deepEqual(json(p, 'package-lock.json').packages, {});
  put(p, 'package-lock.json', validLock);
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

const ownUpgrade = 'node bin/hb.mjs upgrade --locked --bump patch';
const driftLock = (p) => { const lock = json(p, 'package-lock.json'); lock.packages[''].version = '0.0.1'; writeJson(p, 'package-lock.json', lock); };

test('a source upgrade that fails before the switch makes doctor name the own upgrade, and rerunning it finishes', async () => {
  const { p, upgrade } = await fixture();
  const { verify } = await moduleOf(p, 'project.mjs');
  const { doctorNext } = await moduleOf(p, 'doctor.mjs');
  driftLock(p);
  const copy = fs.copyFileSync;
  let managed = 0;
  try {
    // The second copy into the project's own files (not the release store) fails, so the switch never happens.
    fs.copyFileSync = (from, to, ...rest) => {
      if (!/\.harness[\\/](releases|build)[\\/]/.test(String(to)) && String(to).startsWith(p) && ++managed === 2) throw new Error('copy failed');
      return copy(from, to, ...rest);
    };
    await assert.rejects(upgrade(p, { locked: true, bump: 'patch', validate: ok }), /copy failed/);
  } finally { fs.copyFileSync = copy; }
  assert.equal(active(p), 'hornbook-1.2.3');
  const drift = verify(p);
  assert.ok(drift.includes('interrupted activation: hornbook-1.2.4'), drift.join('\n'));
  const lines = doctorNext({ project: p, drift, warnings: [] });
  assert.ok(lines.some((l) => l.includes(ownUpgrade) && l.includes('hornbook-1.2.4')), lines.join('\n'));
  assert.ok(!lines.some((l) => l.includes('hb activate')), lines.join('\n'));
  assert.equal((await upgrade(p, { locked: true, bump: 'patch', validate: ok })).release, 'hornbook-1.2.4');
  assert.equal(active(p), 'hornbook-1.2.4');
  assert.deepEqual(verify(p), []);
});

test('an activated source upgrade stages the version records it prepared', async () => {
  const { p, upgrade } = await fixture();
  driftLock(p);
  assert.equal((await upgrade(p, { locked: true, bump: 'patch', validate: ok })).release, 'hornbook-1.2.4');
  const staged = run(p, 'diff', '--cached', '--name-only').split('\n').filter(Boolean);
  for (const file of ['package.json', 'package-lock.json', 'docs/guide.md', 'harness.json']) {
    assert.ok(staged.includes(file), `${file} is not staged; staged:\n${staged.join('\n')}`);
  }
  run(p, 'commit', '-qm', 'activation commit');
  assert.equal(JSON.parse(run(p, 'show', 'HEAD:package.json')).version, '1.2.4');
  assert.match(run(p, 'show', 'HEAD:docs/guide.md'), /^Applies to builder 1\.2\.4\.$/m);
});

test('an apply in a source checkout lists the version records its build prepared', async () => {
  const { p, buildRelease, applyProject } = await fixture();
  driftLock(p);
  await buildRelease(p, { bump: 'patch' });
  const result = await applyProject(p, applyOptions);
  for (const file of ['harness.json', 'package.json', 'package-lock.json', 'docs/guide.md']) {
    assert.ok(result.setup.paths.includes(file), `${file} is not in setup.paths: ${result.setup.paths.join(', ')}`);
  }
});

test('doctor keeps hb activate for a rollback, an older target and records that already agree with the target', async () => {
  const { p, upgrade } = await fixture();
  const { verify } = await moduleOf(p, 'project.mjs');
  const { doctorNext } = await moduleOf(p, 'doctor.mjs');
  driftLock(p);
  const old = records(p);
  assert.equal((await upgrade(p, { locked: true, bump: 'patch', activateNow: false, validate: ok })).release, 'hornbook-1.2.4');
  const next = (target, from, action) => {
    writeJson(p, '.harness/pending.json', { target, from, action, files: {} });
    const lines = doctorNext({ project: p, drift: verify(p), warnings: [] });
    return { plain: lines.includes(`hb activate ${target} finishes the interrupted activation`), own: lines.some((l) => l.includes(ownUpgrade)) };
  };
  // The records carry the staged candidate's version: its activation, a rollback to 1.2.3 and an older activation all keep hb activate.
  for (const args of [['hornbook-1.2.4', 'hornbook-1.2.3', 'activate'], ['hornbook-1.2.3', 'hornbook-1.2.4', 'rollback'], ['hornbook-1.2.3', 'hornbook-1.2.4', 'activate']]) {
    assert.deepEqual(next(...args), { plain: true, own: false }, args.join(' '));
  }
  // Control: with the records put back to 1.2.3, the same activation of the newer candidate gets the own upgrade, a rollback record still does not.
  for (const [f, data] of Object.entries(old)) put(p, f, data);
  assert.deepEqual(next('hornbook-1.2.4', 'hornbook-1.2.3', 'activate'), { plain: false, own: true });
  assert.deepEqual(next('hornbook-1.2.4', 'hornbook-1.2.3', 'rollback'), { plain: true, own: false });
});
