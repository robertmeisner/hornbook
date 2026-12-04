import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyProject } from '../src/apply.mjs';
import { archonBin, installTools } from '../src/archon.mjs';
import { buildRelease } from '../src/build.mjs';
import { doctor } from '../src/doctor.mjs';
import { statePath } from '../src/names.mjs';
import { readLocal, syncLocal } from '../src/project.mjs';
import { toolInstalled, toolPath } from '../src/tools.mjs';
import { readJson, sha256, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';
import { validateRelease } from '../src/validate.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.resolve(import.meta.dirname, '..');
const HOME = path.join(TEST_TMP, 'dh-1093-home');
process.env.HB_HOME = HOME;
const plat = `${process.platform}-${process.arch}`;
const RELEASE = 'dev-harness-1.0.0';
const RTK_SKIP = 'RTK tool not installed; Codex hook not added (run hb tools)';
const RTK = { version: '1.1.0', repo: 'rtk-ai/rtk', tag: 'v1.1.0', assets: { [plat]: { name: 'rtk', sha256: sha256(Buffer.from('rtk')) } }, bin: { [plat]: 'rtk' } };
const ARCHON = { version: '0.0.0-dh-1093', bin: { [plat]: 'archon' } };

// toolPath, not a fixed folder: the store's name follows what exists under HB_HOME, and an apply can create it.
const setRtk = (present) => {
  const RTK_FILE = toolPath('rtk', RTK);
  if (present) {
    fs.mkdirSync(path.dirname(RTK_FILE), { recursive: true });
    fs.writeFileSync(RTK_FILE, 'rtk');
  } else fs.rmSync(RTK_FILE, { force: true });
};

// One installed, active release pinning RTK for Claude and Codex; `enabled` is the rtk component's switch.
function world(enabled, extra = {}) {
  const project = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'dh-1093-')), 'project');
  const dir = path.join(project, `.harness/releases/${RELEASE}`);
  fs.mkdirSync(dir, { recursive: true });
  writeFile(path.join(dir, 'policy.md'), 'Synthetic policy.\n');
  const release = {
    id: RELEASE, content: treeHash(dir, walk(dir)), agents: ['claude', 'codex'], skills: {}, archon: { providers: ['codex'] },
    components: { rtk: { kind: 'tool', enabled, version: RTK.version }, ...extra.components }, tools: { rtk: RTK, ...extra.tools },
  };
  writeJson(path.join(dir, 'release.json'), release);
  writeJson(path.join(project, '.harness/active.json'), { release: RELEASE });
  return { project, dir };
}

const setEnabled = (w, enabled) => {
  const file = path.join(w.dir, 'release.json');
  const release = readJson(file);
  release.components.rtk.enabled = enabled;
  writeJson(file, release);
};

const hookCommands = (project) => {
  const file = path.join(project, '.codex/hooks.json');
  if (!fs.existsSync(file)) return [];
  return (JSON.parse(fs.readFileSync(file, 'utf8')).hooks?.PreToolUse ?? []).flatMap((m) => m.hooks.map((h) => h.command));
};

test('AC 1: installTools neither announces nor fetches a disabled rtk whose pinned file is absent', async () => {
  const w = world(false);
  setRtk(false);
  const announced = [];
  const done = await installTools(w.project, { announce: (line) => announced.push(line), size: () => { throw new Error('nothing is fetched'); }, exec: () => { throw new Error('no program runs'); } });
  assert.deepEqual(done, {});
  assert.deepEqual(announced, []);
  assert.equal(toolInstalled('rtk', RTK), false, 'nothing was downloaded for rtk');
});

// A project whose manifest disables rtk, with rtk not installed: apply's missing-tools check must not count it, or a
// repeated apply would never report a no-op.
test('AC 1: apply does not count a disabled, missing rtk as a missing tool', async () => {
  const project = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'dh-1093-apply-')), 'shop');
  const remote = path.join(path.dirname(project), 'remote.git');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  fs.mkdirSync(project, { recursive: true });
  git(path.dirname(project), 'init', '--bare', '-q', remote);
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'config', 'user.name', 'Test');
  git(project, 'config', 'user.email', 'test@example.com');
  git(project, 'remote', 'add', 'origin', remote);
  const source = { type: 'github-release', repo: 'test/rtk', constraint: '1.0.0' };
  writeJson(path.join(project, 'harness.json'), {
    name: 'shop-api', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    archon: { provider: 'claude', model: 'm', effort: 'low', workflowSkills: ['x'] },
    components: {
      workflows: { kind: 'workflows', source: { type: 'local', path: path.join(root, 'test/fixtures/models/workflows') } },
      rtk: { kind: 'tool', enabled: false, source, assets: { [plat]: 'rtk' }, bin: { [plat]: 'rtk-dh-1093' } },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: path.join(root, 'components/backlog') } },
    },
  });
  writeJson(path.join(project, 'harness.lock.json'), { components: { rtk: { kind: 'tool', source, version: '1.0.0', tag: 'v1.0.0', commit: 'a'.repeat(40), assets: { [plat]: { name: 'rtk', sha256: 'x' } } } } });
  git(project, 'add', 'harness.json'); git(project, 'commit', '-qm', 'initial');
  const options = { installTools: async () => ({}), doctor: () => ({ manual: [] }), actor: 'human:test' };
  await applyProject(project, options);
  await applyProject(project, options);
  const release = readJson(statePath(project, 'releases', readJson(statePath(project, 'active.json')).release, 'release.json'));
  assert.equal(release.components.rtk.enabled, false);
  assert.ok(release.tools.rtk && !toolInstalled('rtk', release.tools.rtk), 'the release pins rtk and it is not installed');
  assert.equal((await applyProject(project, options)).noop, true);
});

test('AC 2: with rtk disabled and its pinned file still installed, apply removes hb\'s Codex hook entry and records no RTK skip', () => {
  const w = world(true);
  setRtk(true);
  syncLocal(w.project);
  assert.ok(hookCommands(w.project).some((c) => /rtk.*hook codex/.test(c)), 'the enabled apply wrote the hook');

  setEnabled(w, false);
  syncLocal(w.project);
  assert.deepEqual(hookCommands(w.project).filter((c) => /rtk/.test(c)), []);
  assert.equal(readLocal(w.project).entries.some((e) => e.kind === 'codex-hook'), false);

  setRtk(false);
  syncLocal(w.project);
  assert.deepEqual(readLocal(w.project).skipped, [], 'no RTK skip is recorded for a disabled rtk');
});

// A user Claude hook running another rtk version, an installed pinned rtk, no Codex hook and an RTK skip from the
// local-state probe: with rtk enabled each gives an rtk warning or next step.
function inspect(enabled) {
  const w = world(enabled);
  setRtk(true);
  return doctor(w.project, {
    env: process.env,
    probe: {
      onPath: () => false,
      auth: () => ({ claude: false, codex: false }),
      plugins: () => [],
      claude: () => ({}),
      codexTrusted: () => false,
      claudeHook: () => ({ exe: 'rtk', bare: true, version: '0.9.0' }),
      local: () => ({ entries: [], skipped: [RTK_SKIP] }),
      toolInstalled: (name, tool) => toolInstalled(name, tool),
      jevLauncher: () => null,
    },
    external: { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] },
  });
}

const rtkNotes = (report) => ({
  hook: report.warnings.filter((w) => /\brtk\b/.test(w) && !w.includes(RTK_SKIP)),
  skip: report.warnings.filter((w) => w.includes(RTK_SKIP)),
  steps: report.nextSteps.filter((s) => /rtk/.test(s.id)).map((s) => s.id),
});

test('AC 3: doctor with rtk disabled shows the row as disabled and no rtk hook warning, RTK skip or next step', () => {
  const on = rtkNotes(inspect(true));
  assert.ok(on.hook.length && on.skip.length && on.steps.length, `the same setup with rtk enabled reports them: ${JSON.stringify(on)}`);

  const report = inspect(false);
  assert.equal(report.components.find((c) => c.id === 'rtk').active, 'disabled');
  assert.deepEqual(rtkNotes(report), { hook: [], skip: [], steps: [] });
  setRtk(false);
});

test('AC 4: the refusal for a pinned Archon that is not installed says when its component is disabled', () => {
  const pinned = (enabled) => world(true, { components: { archon: { kind: 'tool', enabled, version: ARCHON.version } }, tools: { archon: ARCHON } }).project;
  assert.equal(toolInstalled('archon', ARCHON), false);
  assert.throws(() => archonBin(pinned(false)), (e) => /archon component is disabled/.test(e.message) && !e.message.includes('run: hb tools'));
  assert.throws(() => archonBin(pinned(true)), { message: 'Archon is not installed; run: hb tools' });
});

test('AC 4: the release check\'s Archon step gives the same refusal for a disabled Archon', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'dh-1093-validate-'));
  fs.cpSync(path.join(root, 'test/fixtures/models'), dir, { recursive: true, filter: (src) => path.basename(src) !== 'golden' });
  const rel = (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
  const file = path.join(rel, 'release.json');
  const release = readJson(file);
  writeJson(file, { ...release, components: { ...release.components, archon: { kind: 'tool', enabled: false, version: ARCHON.version } }, tools: { archon: ARCHON } });
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'dh-1093-os-tmp-'));
  const vars = ['TEMP', 'TMP', 'TMPDIR'];
  const previous = Object.fromEntries(vars.map((v) => [v, process.env[v]]));
  let results;
  try {
    for (const v of vars) process.env[v] = tmp;
    assert.equal(os.tmpdir(), tmp);
    ({ results } = await validateRelease(rel));
  } finally {
    for (const [v, value] of Object.entries(previous)) { if (value === undefined) delete process.env[v]; else process.env[v] = value; }
  }
  const step = results.find((r) => r.name === 'archon validate');
  assert.equal(step.ok, false);
  assert.match(step.detail, /archon component is disabled/);
  assert.doesNotMatch(step.detail, /run:? hb tools/);
});
