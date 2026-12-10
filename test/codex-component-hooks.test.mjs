// DH-1618: a plugin component names a Codex hooks file with codexHooks; hb builds its folder into the release and merges
// each handler into .codex/hooks.json beside the RTK hook, with ${HB_HOOK_ROOT} pointing at the installed copy.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { statePath } from '../src/names.mjs';
import { install, liveSkips, readLocal, uninstall } from '../src/project.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';

process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'codex-hooks-home-'));
const policy = path.resolve(import.meta.dirname, '..', 'components/policy');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const ID = 'media-guard';
const SKIP = '.codex/hooks.json is tracked; component Codex hooks not added';
const HOOKS = {
  hooks: {
    PreToolUse: [{ matcher: 'apply_patch', hooks: [{ type: 'command', command: 'node "${HB_HOOK_ROOT}/protect.mjs"' }] }],
    SessionStart: [{ hooks: [{ type: 'command', command: 'echo start' }] }],
  },
};
const USER = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] };

// A builder project with the policy and one local plugin; `guard` sets the plugin's own fields.
function builder(guard = { codexHooks: 'hooks/codex.json' }, { hooks = HOOKS, version = '1.0.0' } = {}) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-codex-hooks-'));
  const plugin = path.join(dir, 'plugins/guard');
  writeJson(path.join(plugin, '.claude-plugin/plugin.json'), { name: 'guard' });
  writeJson(path.join(plugin, 'hooks/codex.json'), hooks);
  writeFile(path.join(plugin, 'hooks/protect.mjs'), 'process.exit(0);\n');
  manifest(dir, guard, version);
  return dir;
}
function manifest(dir, guard, version) {
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version, agents: ['claude', 'codex'],
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: policy } },
      [ID]: { kind: 'plugin', source: { type: 'local', path: 'plugins/guard' }, ...guard },
    },
  });
}
const build = async (dir) => (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;

function project() {
  const p = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'hb-codex-hooks-p-')), 'p');
  fs.mkdirSync(p);
  git(p, 'init', '-q', '-b', 'main');
  git(p, 'config', 'user.name', 't');
  git(p, 'config', 'user.email', 't@t');
  writeFile(path.join(p, 'README.md'), 'x\n');
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'user');
  return p;
}
const hooksFile = (p) => path.join(p, '.codex/hooks.json');
const commands = (p, event) => (readJson(hooksFile(p)).hooks[event] ?? []).flatMap((g) => g.hooks.map((h) => h.command));

test("a plugin's codexHooks folder is built into the release", async () => {
  const out = await build(builder());
  assert.deepEqual(fs.readdirSync(path.join(out, 'codex-hooks', ID)).sort(), ['codex.json', 'protect.mjs']);
  assert.deepEqual(readJson(path.join(out, 'codex-hooks', ID, 'codex.json')), HOOKS);
  assert.deepEqual(readJson(path.join(out, 'release.json')).codexHooks, { [ID]: 'codex.json' });
  const plain = await build(builder({}));
  assert.equal(fs.existsSync(path.join(plain, 'codex-hooks')), false);
  assert.equal(readJson(path.join(plain, 'release.json')).codexHooks, undefined);
});

test('an invalid codexHooks stops the build', async () => {
  const cases = [
    [{ codexHooks: 'hooks/missing.json' }, {}],
    [{ codexHooks: '../outside.json' }, {}],
    [{ codexHooks: 'hooks/codex.json' }, { hooks: { hooks: { PreToolUse: [{ hooks: [{ type: 'prompt', prompt: 'stop?' }] }] } } }],
  ];
  for (const [guard, opts] of cases) {
    await assert.rejects(build(builder(guard, opts)), (e) => e.message.includes(ID) && e.message.includes('codexHooks'), JSON.stringify(guard));
  }
});

test('apply merges component hooks beside the RTK hook', async () => {
  const p = project();
  writeJson(hooksFile(p), { hooks: { PreToolUse: [USER] } });
  install(p, await build(builder()));
  const root = statePath(p, 'codex-hooks', ID).replaceAll('\\', '/');
  assert.ok(fs.existsSync(path.join(root, 'protect.mjs')), 'the hook folder is installed under the state folder');
  assert.deepEqual(readJson(hooksFile(p)).hooks.PreToolUse[0], USER, "the user's own entry is unchanged");
  assert.deepEqual(readJson(hooksFile(p)).hooks.PreToolUse[1], { matcher: 'apply_patch', hooks: [{ type: 'command', command: `node "${root}/protect.mjs"` }] });
  assert.deepEqual(commands(p, 'SessionStart'), ['echo start']);
  assert.deepEqual(readLocal(p).entries.filter((e) => e.kind === 'codex-component-hook').map((e) => [e.component, e.event, e.matcher, e.command]),
    [[ID, 'PreToolUse', 'apply_patch', `node "${root}/protect.mjs"`], [ID, 'SessionStart', undefined, 'echo start']]);
  assert.doesNotMatch(git(p, 'status', '--porcelain'), /hooks\.json|\.codex/);
});

test('component hooks are removed when the component goes', async () => {
  const p = project();
  writeJson(hooksFile(p), { hooks: { PreToolUse: [USER] } });
  const b = builder();
  install(p, await build(b));
  assert.deepEqual(commands(p, 'SessionStart'), ['echo start']);
  manifest(b, { codexHooks: 'hooks/codex.json', enabled: false }, '1.0.1');
  install(p, await build(b));
  assert.deepEqual(readJson(hooksFile(p)), { hooks: { PreToolUse: [USER] } });
  assert.equal(fs.existsSync(statePath(p, 'codex-hooks')), false);
  assert.deepEqual(readLocal(p).entries.filter((e) => e.kind === 'codex-component-hook'), []);

  const q = project();
  writeJson(hooksFile(q), { hooks: { PreToolUse: [USER] } });
  install(q, await build(builder()));
  assert.deepEqual(commands(q, 'SessionStart'), ['echo start']);
  uninstall(q);
  assert.deepEqual(readJson(hooksFile(q)), { hooks: { PreToolUse: [USER] } });
});

test('a tracked or invalid hooks file is left alone', async () => {
  const out = await build(builder());
  const tracked = project();
  writeJson(hooksFile(tracked), { hooks: { PreToolUse: [USER] } });
  git(tracked, 'add', '.codex/hooks.json');
  git(tracked, 'commit', '-qm', 'hooks');
  const before = fs.readFileSync(hooksFile(tracked));
  install(tracked, out);
  assert.deepEqual(fs.readFileSync(hooksFile(tracked)), before);
  const local = readLocal(tracked);
  assert.ok(local.skipped.includes(SKIP), local.skipped.join('; '));
  const release = readJson(path.join(out, 'release.json'));
  assert.ok(liveSkips(tracked, release, local).includes(SKIP));
  git(tracked, 'rm', '-q', '--cached', '.codex/hooks.json');
  assert.ok(!liveSkips(tracked, release, local).includes(SKIP), 'reported only while the file is tracked');

  const invalid = project();
  writeFile(hooksFile(invalid), '{ not json');
  install(invalid, out);
  assert.equal(fs.readFileSync(hooksFile(invalid), 'utf8'), '{ not json');
  const shape = project();
  const bad = JSON.stringify({ hooks: { SessionStart: { hooks: [] } } });
  writeFile(hooksFile(shape), bad);
  install(shape, out);
  assert.equal(fs.readFileSync(hooksFile(shape), 'utf8'), bad, 'an event list hb writes to with the wrong shape');
});
