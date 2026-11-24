// DH-145 criteria 6 and 8: the half-life setting reaches the release. Projects built from local components, as
// test/jev-build.test.mjs does, and an active release changed through upgrade and read by the public hb command.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, builderIdentity } from '../src/build.mjs';
import { releaseOrder } from '../src/changes.mjs';
import { readActive, releasePath } from '../src/project.mjs';
import { hashFile, writeJson } from '../src/util.mjs';
import { upgrade } from '../src/upgrade.mjs';
import { git, task } from './backlog-helpers.mjs';
import { NOW, repoRoot } from './backlog-optimisation-helpers.mjs';
import { stateName, statePath } from '../src/names.mjs';

const components = (c) => path.join(repoRoot, 'components', c);

// --- projects built from local components (criterion 6 and 8: the setting reaches the release) ---

const base = (own = {}) => ({
  name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
  archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
  checks: { ok: 'node -e 0' },
  components: {
    core: { kind: 'plugin', source: { type: 'local', path: components('core') } },
    policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
    backlog: { kind: 'backlog', source: { type: 'local', path: components('backlog') } },
  },
  ...own,
});

const buildRoot = () => fs.mkdtempSync(path.join(TEST_TMP, 'opt-build-'));
const setting = (release) => path.join(release, 'bin/optimisation-setting.json');

test('6: a project that extends a profile setting 14 builds 14; its own 10 replaces it; a changed value at the same version is refused', async () => {
  const root = buildRoot();
  writeJson(path.join(root, 'profile/harness.json'), base({ name: undefined, version: undefined, optimisation: { halfLifeDays: 14 } }));
  const dir = path.join(root, 'project');
  writeJson(path.join(dir, 'harness.json'), { extends: '../profile', name: 'fixture', version: '1.0.0' });
  const out = path.join(root, 'out');
  const first = await buildRelease(dir, { outDir: out });
  assert.deepEqual(JSON.parse(fs.readFileSync(setting(first.dir), 'utf8')), { halfLifeDays: 14 });
  writeJson(path.join(dir, 'harness.json'), { extends: '../profile', name: 'fixture', version: '1.0.0', optimisation: { halfLifeDays: 10 } });
  await assert.rejects(buildRelease(dir, { outDir: out }), /different content; bump the version/);
  const own = await buildRelease(dir, { outDir: path.join(root, 'out-10') });
  assert.equal(JSON.parse(fs.readFileSync(setting(own.dir), 'utf8')).halfLifeDays, 10);
});

test('6: a bumped build carries the new value; a build without the setting writes no file', async () => {
  const root = buildRoot();
  const dir = path.join(root, 'project');
  writeJson(path.join(dir, 'harness.json'), base({ optimisation: { halfLifeDays: 10 } }));
  const bumped = await buildRelease(dir, { bump: 'patch', outDir: path.join(root, 'out') });
  assert.equal(bumped.id, 'fixture-1.0.1');
  assert.equal(JSON.parse(fs.readFileSync(setting(bumped.dir), 'utf8')).halfLifeDays, 10);
  const plain = path.join(root, 'plain');
  writeJson(path.join(plain, 'harness.json'), base());
  const none = await buildRelease(plain, { outDir: path.join(root, 'out-plain') });
  assert.equal(fs.existsSync(setting(none.dir)), false);
});

test('8: the build refuses an invalid half-life, even one inherited and overridden by a valid value, and a refused bump leaves harness.json alone', async () => {
  const root = buildRoot();
  writeJson(path.join(root, 'profile/harness.json'), base({ name: undefined, version: undefined, optimisation: { halfLifeDays: 0 } }));
  const dir = path.join(root, 'project');
  writeJson(path.join(dir, 'harness.json'), { extends: '../profile', name: 'fixture', version: '1.0.0', optimisation: { halfLifeDays: 10 } });
  await assert.rejects(buildRelease(dir, { outDir: path.join(root, 'out') }), /optimisation\.halfLifeDays must be a positive number/);
  const bad = path.join(root, 'bad');
  writeJson(path.join(bad, 'harness.json'), base({ optimisation: { halfLifeDays: null } }));
  await assert.rejects(buildRelease(bad, { bump: 'minor', outDir: path.join(root, 'out-bad') }), /optimisation\.halfLifeDays/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(bad, 'harness.json'), 'utf8')).version, '1.0.0');
});

// A project with its own git remote, as upgrade needs, with the backlog component's ledger set up.
function gitProject() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'opt-up-'));
  git(root, 'init', '-q', '--bare', '-b', 'main', path.join(root, 'remote.git'));
  git(root, 'clone', '-q', path.join(root, 'remote.git'), 'p');
  const p = path.join(root, 'p');
  git(p, 'config', 'user.name', 't');
  git(p, 'config', 'user.email', 't@t');
  fs.writeFileSync(path.join(p, 'AGENTS.md'), 'user agents\n');
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'base');
  git(p, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  return p;
}

test('8: upgrade activates a changed half-life; with no change it reports nothing newer; the active release value is what list shows', async () => {
  const p = gitProject();
  writeJson(path.join(p, 'harness.json'), base({ optimisation: { halfLifeDays: 10 } }));
  const first = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(first.activated, true);
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  const shown = () => task(p, ['optimise', 'list', '--json', '--now', NOW], { cli: true });
  const s = shown();
  assert.deepEqual([s.halfLifeDays, s.halfLifeSource, s.release], [10, 'release', readActive(p).release]);
  assert.equal((await upgrade(p, { validate: () => { throw new Error('must not validate'); } })).upToDate, true);
  const current = JSON.parse(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'));
  writeJson(path.join(p, 'harness.json'), { ...current, optimisation: { halfLifeDays: 14 } });
  const second = await upgrade(p, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(second.activated, true);
  assert.equal(shown().halfLifeDays, 14);
});

test('an active release built and activated by another hb gets a new release on upgrade, though its content is unchanged', async () => {
  const p = gitProject();
  writeJson(path.join(p, 'harness.json'), base());
  const ok = () => ({ ok: true, results: [] });
  const first = await upgrade(p, { validate: ok });
  assert.equal(first.activated, true);
  // The release an older hb built: same content, another builder and activator, as after a change to hb's own code.
  const file = statePath(p, 'active.json');
  const other = { version: '0.0.1', fingerprint: 'other', revision: null, source: 'files:other' };
  writeJson(file, { ...JSON.parse(fs.readFileSync(file, 'utf8')), builder: other, activatedBy: other });
  assert.equal(releaseOrder(builderIdentity(), readActive(p)), 'newer');
  const second = await upgrade(p, { bump: 'patch', validate: ok });
  assert.equal(second.activated, true);
  assert.notEqual(second.release, first.release);
  assert.match(second.message, /release content is unchanged; a new release records this hb as its builder/);
  assert.equal(releaseOrder(builderIdentity(), readActive(p)), 'same');
  // Built by this very hb with unchanged content: nothing newer.
  const third = await upgrade(p, { validate: () => { throw new Error('must not validate'); } });
  assert.equal(third.upToDate, true);
  assert.match(third.message, /nothing newer/);
});

test('8: an active release whose installed half-life is invalid makes hb task optimise list refuse, naming the key', async () => {
  const p = gitProject();
  writeJson(path.join(p, 'harness.json'), base({ optimisation: { halfLifeDays: 10 } }));
  assert.equal((await upgrade(p, { validate: () => ({ ok: true, results: [] }) })).activated, true);
  task(p, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  const hb = (args) => spawnSync(process.execPath, [path.join(repoRoot, 'bin/hb.mjs'), '--project', p, 'task', 'optimise', 'list', ...args], { encoding: 'utf8', env: { ...process.env, HB_FETCH_WINDOW: '0' }, windowsHide: true });
  const ok = hb(['--json', '--now', NOW]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).halfLifeDays, 10);
  // The installed file, the release copy and the ledger's recorded hash all hold 0, so the drift check passes and the script refuses.
  const key = `${stateName(p)}/bin/optimisation-setting.json`;
  const ledgerFile = statePath(p, 'ledger.json');
  const ledger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
  assert.ok(ledger.files[key], `the active release does not record ${key}`);
  writeJson(path.join(p, key), { halfLifeDays: 0 });
  writeJson(path.join(releasePath(p, readActive(p).release), 'bin/optimisation-setting.json'), { halfLifeDays: 0 });
  ledger.files[key] = hashFile(path.join(p, key));
  writeJson(ledgerFile, ledger);
  const bad = hb([]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /optimisation\.halfLifeDays/);
});
