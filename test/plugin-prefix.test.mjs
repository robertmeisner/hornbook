import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { manifestPath } from '../src/names.mjs';
import { readActive, releasePath } from '../src/project.mjs';
import { formatUpgrade, upgrade } from '../src/upgrade.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';

const root = path.join(import.meta.dirname, '..');
const profilePath = path.join(root, 'profiles/default/hornbook.json');
const profile = readJson(profilePath);
const cli = path.join(root, 'bin/hb.mjs');
const guards = ['read-guard', 'shell-guard'];
const kept = ['core', 'delivery', 'policy', ...guards];
const pluginManifest = '.claude-plugin/plugin.json';
const sourceDir = (id) => path.resolve(path.dirname(profilePath), profile.components[id].source.path);
const legacyRoot = path.join(TEST_TMP, 'legacy');
for (const id of guards) {
  const dir = path.join(legacyRoot, id);
  fs.cpSync(sourceDir(id), dir, { recursive: true });
  const manifest = path.join(dir, pluginManifest);
  writeJson(manifest, { ...readJson(manifest), name: id });
}
const pass = { validate: () => ({ ok: true, results: [] }) };

function fixture({ shell }) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'project-'));
  fs.cpSync(legacyRoot, path.join(dir, 'legacy'), { recursive: true });
  const legacy = Object.fromEntries(guards.map((id) => [id, { source: { type: 'local', path: `legacy/${id}` } }]));
  const manifest = {
    extends: 'hb:default', name: 'prefix', version: '1.0.0', agents: ['claude'],
    checks: { test: 'true' },
    components: {
      ...Object.fromEntries(Object.keys(profile.components).filter((id) => !kept.includes(id)).map((id) => [id, null])),
      'shell-guard': { enabled: shell },
    },
  };
  const adopter = {
    '.claude/settings.json': '{"permissions":{"allow":["Read"]}}\n',
    '.archon/workflows/mine/mine.yaml': 'name: mine\nprovider: claude\nnodes:\n  - id: read\n    plugins: ["read-guard@skills-dir"]\n    prompt: Read the file.\n',
    '.claude/skills/adopter-plugin/.claude-plugin/plugin.json': '{"name":"adopter-plugin"}\n',
    '.claude/skills/adopter-plugin/skills/my-skill/SKILL.md': '# My own skill\n',
  };
  for (const [file, content] of Object.entries(adopter)) writeFile(path.join(dir, file), content);
  const snapshot = () => Object.fromEntries(Object.keys(adopter).map((file) => [file, fs.readFileSync(path.join(dir, file), 'utf8')]));
  writeJson(manifestPath(dir), {
    ...manifest,
    checks: { test: 'echo legacy' },
    components: { ...manifest.components, ...legacy, 'shell-guard': { ...legacy['shell-guard'], enabled: shell } },
  });
  return { dir, snapshot, useShippedSources: () => writeJson(manifestPath(dir), { ...manifest, version: '1.0.1' }) };
}

// The CLI serializes the real upgrade result. Replace only the same live validator injected in direct upgrade calls.
// Under Bun the child is Bun, which mocks a module through bun:test in a preload file (DH-1910).
function stageThroughCli(project) {
  const validateUrl = pathToFileURL(path.join(root, 'src/validate.mjs')).href;
  let mocks;
  if (process.versions.bun) {
    const preload = path.join(TEST_TMP, 'mock-validate.mjs');
    fs.writeFileSync(preload, `import { mock } from 'bun:test';
     mock.module(${JSON.stringify(validateUrl)}, () => ({ validateRelease: () => ({ ok: true, results: [] }) }));`);
    mocks = ['--preload', preload];
  } else {
    mocks = ['--experimental-test-module-mocks', '--import', 'data:text/javascript,' + encodeURIComponent(
      `import { mock } from 'node:test';
       mock.module(${JSON.stringify(validateUrl)}, { namedExports: { validateRelease: () => ({ ok: true, results: [] }) } });`,
    )];
  }
  const child = spawnSync(process.execPath, [
    ...mocks, cli, 'upgrade', '--no-activate', '--json', '--no-probe', '--project', project,
  ], { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(child.status, 0, child.stderr || child.error?.message);
  return JSON.parse(child.stdout);
}

function expectedNotices(ids, when) {
  return ids.map((id) => `Claude plugin migration: ${when} ${id}@skills-dir with hb-${id}@skills-dir in your workflow plugins: entries. Commit and push the activation files, including .claude/skills/hb-${id}/.claude-plugin/plugin.json, to the run's actual origin/<base>. Before a worktree run, confirm the new ID is enabled with claude plugin list --json under that run's Claude configuration.`);
}

function inventory(dir) {
  return fs.readdirSync(dir).filter((name) => fs.existsSync(path.join(dir, name, pluginManifest)))
    .map((name) => readJson(path.join(dir, name, pluginManifest)).name).sort();
}

for (const shell of [true, false]) {
  test(`guard upgrade with shell guard ${shell ? 'enabled' : 'disabled'}`, async (t) => {
    const { dir, snapshot, useShippedSources } = fixture({ shell });
    const adopterBefore = snapshot();
    const before = await upgrade(dir, { ...pass, bump: 'patch' });
    assert.equal(before.activated, true);
    assert.equal(before.pluginMigrations, undefined);
    const ids = shell ? guards : guards.slice(0, 1);
    const activePlugins = () => readJson(path.join(releasePath(dir, readActive(dir).release), 'release.json')).plugins;
    assert.deepEqual(activePlugins().filter((p) => guards.includes(p.id)).map((p) => p.name).sort(), [...ids].sort());

    useShippedSources();
    const staged = stageThroughCli(dir);
    assert.equal(staged.activated, false);
    assert.equal(readActive(dir).release, before.release);
    assert.deepEqual(snapshot(), adopterBefore);

    const after = await upgrade(dir, pass);
    assert.equal(after.activated, true);
    assert.deepEqual(snapshot(), adopterBefore);
    await t.test('staged JSON names exactly the guards being renamed', () => {
      assert.deepEqual(staged.pluginMigrations, expectedNotices(ids, 'Wait until the new release is active, then replace'));
    });
    await t.test('activating text names exactly the guards being renamed', () => {
      assert.deepEqual(formatUpgrade(after).split('\n').filter((line) => line.startsWith('Claude plugin migration:')),
        expectedNotices(ids, 'With the new release active, replace'));
    });
    assert.equal((await upgrade(dir, pass)).pluginMigrations, undefined, 'an unchanged release has no migration');

    if (shell) {
      for (const id of guards) {
        assert.equal(readJson(path.join(dir, 'legacy', id, pluginManifest)).name, id);
        assert.equal(sourceDir(id), path.join(root, 'components', `hb-${id}`));
        assert.equal(fs.existsSync(path.join(root, 'components', id)), false);
      }
      const want = ['hb-core', 'hb-delivery', 'hb-read-guard', 'hb-shell-guard'];
      const installed = releasePath(dir, after.release);
      assert.deepEqual(['core', 'delivery', ...guards].map((id) => readJson(path.join(sourceDir(id), pluginManifest)).name), want);
      assert.deepEqual(activePlugins().map((p) => p.name).sort(), want);
      assert.deepEqual(inventory(path.join(installed, 'claude')), want);
      assert.deepEqual(inventory(path.join(dir, '.claude/skills')), ['adopter-plugin', ...want]);
    }
  });
}
