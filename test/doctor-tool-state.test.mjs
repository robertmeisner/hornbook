import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { doctor } from '../src/doctor.mjs';
import { install, liveSkips, readLocal, syncLocal } from '../src/project.mjs';
import { toolInstalled, toolPath } from '../src/tools.mjs';
import { sha256, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const HOME = path.join(TEST_TMP, 'doctor-state-home');
process.env.HB_HOME = HOME;
const plat = `${process.platform}-${process.arch}`;
const RELEASE = 'dev-harness-1.0.0';
const POLICY = 'Synthetic policy for the doctor tool-state test.\n';
// The recorded skip texts are receipts written by earlier activations; a test records them by their exact words.
const DEV_SKIP = '.codex/config.toml already sets developer_instructions; policy not added';
const CONFIG_TRACKED = '.codex/config.toml is tracked; policy not added';
const HOOK_TRACKED = '.codex/hooks.json is tracked; machine-local RTK hook not added';
const HOOK_JSON = '.codex/hooks.json is invalid JSON; hook not added';
const HOOK_SHAPE = '.codex/hooks.json is invalid JSON or has invalid shape; hook not added';
const RTK_SKIP = 'RTK tool not installed; Codex hook not added (run hb tools)';
const RTK = { version: '1.1.0', repo: 'rtk-ai/rtk', tag: 'v1.1.0', assets: { [plat]: { name: 'rtk', sha256: sha256(Buffer.from('rtk')) } }, bin: { [plat]: 'rtk' } };
const RTK_FILE = path.join(HOME, '.dev-harness/tools/rtk/1.1.0', RTK.bin[plat]);

const setRtk = (present) => {
  if (present) {
    fs.mkdirSync(path.dirname(RTK_FILE), { recursive: true });
    fs.writeFileSync(RTK_FILE, 'rtk');
  } else fs.rmSync(RTK_FILE, { force: true });
};

// A project with one installed, active release: Codex policy plus a pinned RTK, and the policy file activation reads.
function world() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'doctor-state-'));
  const project = path.join(root, 'project');
  const dir = path.join(project, `.harness/releases/${RELEASE}`);
  fs.mkdirSync(dir, { recursive: true });
  writeFile(path.join(dir, 'policy.md'), POLICY);
  const release = { id: RELEASE, content: treeHash(dir, walk(dir)), agents: ['codex'], skills: {}, components: { rtk: { kind: 'tool', version: RTK.version } }, tools: { rtk: RTK } };
  writeJson(path.join(dir, 'release.json'), release);
  writeJson(path.join(project, '.harness/active.json'), { release: RELEASE });
  return { root, project, dir, release };
}

// The Archon, Claude and Codex queries are replaced, so no test starts another program; the tool store is the real one.
const inspect = (project) => doctor(project, {
  env: process.env,
  probe: {
    onPath: () => false,
    auth: () => ({ claude: false, codex: false }),
    plugins: () => [],
    codexTrusted: () => false,
    claudeHook: () => null,
    local: () => readLocal(project),
    toolInstalled: (name, tool) => toolInstalled(name, tool),
    jevLauncher: () => null,
  },
  external: { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] },
});

test('a recorded RTK skip is shown only while RTK is missing or its hook is not recorded', () => {
  const w = world();
  const hook = { file: '.codex/hooks.json', kind: 'codex-hook', command: `"${toolPath('rtk', RTK).replaceAll('\\', '/')}" hook codex`, created: true };
  setRtk(true);
  assert.deepEqual(liveSkips(w.project, w.release, { entries: [hook], skipped: [RTK_SKIP] }), []);
  assert.deepEqual(liveSkips(w.project, w.release, { entries: [], skipped: [RTK_SKIP] }), [RTK_SKIP], 'RTK installed but the hook is not recorded');
  setRtk(false);
  assert.deepEqual(liveSkips(w.project, w.release, { entries: [hook], skipped: [RTK_SKIP] }), [RTK_SKIP], 'RTK genuinely missing');
  assert.deepEqual(liveSkips(w.project, { tools: {} }, { entries: [hook], skipped: [RTK_SKIP] }), [], 'a release that does not pin RTK');
  assert.deepEqual(liveSkips(w.project, w.release, { entries: [], skipped: ['a skip from another release'] }), ['a skip from another release']);
});

test('a recorded tracked-file skip holds only while the file is tracked', () => {
  const w = world();
  writeJson(path.join(w.project, '.codex/hooks.json'), { hooks: {} });
  writeFile(path.join(w.project, '.codex/config.toml'), 'model = "x"\n');
  const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: w.project, encoding: 'utf8', windowsHide: true });
  assert.equal(git('init', '-q', '-b', 'main').status, 0);
  assert.equal(git('add', '.codex/config.toml', '.codex/hooks.json').status, 0);
  const local = { entries: [], skipped: [CONFIG_TRACKED, HOOK_TRACKED] };
  assert.deepEqual(liveSkips(w.project, w.release, local), [CONFIG_TRACKED, HOOK_TRACKED], 'both files are tracked');
  const removed = git('rm', '--cached', '-q', '.codex/config.toml', '.codex/hooks.json');
  assert.equal(removed.status, 0, removed.stderr);
  assert.deepEqual(liveSkips(w.project, w.release, local), [], 'the cause is gone, so the receipts are not reported');
});

test('an invalid-JSON skip holds only while the file is invalid, and the developer_instructions skip only while the line is set', () => {
  const w = world();
  const hooks = path.join(w.project, '.codex/hooks.json');
  writeFile(hooks, '{not json');
  assert.deepEqual(liveSkips(w.project, w.release, { entries: [], skipped: [HOOK_JSON] }), [HOOK_JSON]);
  assert.deepEqual(liveSkips(w.project, w.release, { entries: [], skipped: [HOOK_SHAPE] }), [HOOK_SHAPE]);
  writeJson(hooks, { hooks: {} });
  assert.deepEqual(liveSkips(w.project, w.release, { entries: [], skipped: [HOOK_JSON, HOOK_SHAPE] }), []);
  const config = path.join(w.project, '.codex/config.toml');
  writeFile(config, 'developer_instructions = "mine"\n');
  assert.deepEqual(liveSkips(w.project, w.release, { entries: [], skipped: [DEV_SKIP] }), [DEV_SKIP]);
  writeFile(config, 'model = "x"\n');
  assert.deepEqual(liveSkips(w.project, w.release, { entries: [], skipped: [DEV_SKIP] }), []);
});

test('AC 7: a repeated apply after hb tools records the Codex RTK hook and stops warning about the old skip', () => {
  const w = world();
  setRtk(false);
  syncLocal(w.project);
  const before = readLocal(w.project);
  assert.deepEqual(before.skipped, [RTK_SKIP]);
  assert.equal(before.entries.some((e) => e.kind === 'codex-hook'), false);

  setRtk(true);
  const result = install(w.project, w.dir);
  assert.equal(result.noop, true);
  const after = readLocal(w.project);
  assert.deepEqual(after.skipped, []);
  const hook = after.entries.find((e) => e.kind === 'codex-hook');
  assert.ok(hook, 'the hook entry is recorded on the repeated apply');
  assert.match(hook.command, /rtk.*hook codex/);
  const hooks = JSON.parse(fs.readFileSync(path.join(w.project, '.codex/hooks.json'), 'utf8'));
  assert.equal(hooks.hooks.PreToolUse.length, 1);
  assert.equal(hooks.hooks.PreToolUse[0].hooks[0].command, hook.command);

  const report = inspect(w.project);
  const row = report.components.find((c) => c.id === 'rtk');
  assert.equal(row.installed, true);
  assert.match(row.active, /codex: project hook/);
  assert.equal(report.warnings.includes(RTK_SKIP), false);
  setRtk(false);
});

test('AC 8: with RTK genuinely missing hb doctor warns, exits 0 and adds no drift entry', () => {
  const w = world();
  setRtk(false);
  syncLocal(w.project);
  const result = spawnSync(process.execPath, [CLI, 'doctor', '--json', '--project', w.project], {
    cwd: TEST_TMP, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: HOME },
  });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.ok(report.warnings.includes(RTK_SKIP), report.warnings.join('\n'));
  assert.deepEqual(report.drift, []);
  assert.equal(report.components.find((c) => c.id === 'rtk').installed, false);
});
