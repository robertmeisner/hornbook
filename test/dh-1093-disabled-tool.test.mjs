import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { installTools } from '../src/archon.mjs';
import { doctor } from '../src/doctor.mjs';
import { readLocal, syncLocal } from '../src/project.mjs';
import { toolInstalled } from '../src/tools.mjs';
import { readJson, sha256, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HOME = path.join(TEST_TMP, 'dh-1093-home');
process.env.HB_HOME = HOME;
const plat = `${process.platform}-${process.arch}`;
const RELEASE = 'dev-harness-1.0.0';
const RTK_SKIP = 'RTK tool not installed; Codex hook not added (run hb tools)';
const RTK = { version: '1.1.0', repo: 'rtk-ai/rtk', tag: 'v1.1.0', assets: { [plat]: { name: 'rtk', sha256: sha256(Buffer.from('rtk')) } }, bin: { [plat]: 'rtk' } };
const RTK_FILE = path.join(HOME, '.dev-harness/tools/rtk/1.1.0', RTK.bin[plat]);

const setRtk = (present) => {
  if (present) {
    fs.mkdirSync(path.dirname(RTK_FILE), { recursive: true });
    fs.writeFileSync(RTK_FILE, 'rtk');
  } else fs.rmSync(RTK_FILE, { force: true });
};

// One installed, active release pinning RTK for Claude and Codex; `enabled` is the rtk component's switch.
function world(enabled) {
  const project = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'dh-1093-')), 'project');
  const dir = path.join(project, `.harness/releases/${RELEASE}`);
  fs.mkdirSync(dir, { recursive: true });
  writeFile(path.join(dir, 'policy.md'), 'Synthetic policy.\n');
  const release = {
    id: RELEASE, content: treeHash(dir, walk(dir)), agents: ['claude', 'codex'], skills: {}, archon: { providers: ['codex'] },
    components: { rtk: { kind: 'tool', enabled, version: RTK.version } }, tools: { rtk: RTK },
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

test('AC 1: a disabled rtk is not downloaded and its earlier hb Codex hook entry is removed on the next apply', async () => {
  const w = world(true);
  setRtk(true);
  syncLocal(w.project);
  assert.ok(hookCommands(w.project).some((c) => /rtk.*hook codex/.test(c)), 'the enabled apply wrote the hook');

  setEnabled(w, false);
  setRtk(false);
  const announced = [];
  const done = await installTools(w.project, { announce: (line) => announced.push(line), size: () => { throw new Error('nothing is fetched'); }, exec: () => { throw new Error('no program runs'); } });
  assert.deepEqual(done, {});
  assert.deepEqual(announced, []);
  assert.equal(toolInstalled('rtk', RTK), false, 'nothing was downloaded for rtk');

  syncLocal(w.project);
  assert.deepEqual(hookCommands(w.project).filter((c) => /rtk/.test(c)), []);
  const local = readLocal(w.project);
  assert.equal(local.entries.some((e) => e.kind === 'codex-hook'), false);
  assert.deepEqual(local.skipped, [], 'no RTK skip is recorded for a disabled rtk');
});

// A user Claude hook running another rtk version, an installed pinned rtk, no Codex hook and a stale RTK skip: with rtk
// enabled each gives an rtk warning or next step.
function inspect(enabled) {
  const w = world(enabled);
  setRtk(true);
  writeJson(path.join(w.project, '.harness/local.json'), { entries: [], skipped: [RTK_SKIP] });
  return doctor(w.project, {
    env: process.env,
    probe: {
      onPath: () => false,
      auth: () => ({ claude: false, codex: false }),
      plugins: () => [],
      claude: () => ({}),
      codexTrusted: () => false,
      claudeHook: () => ({ exe: 'rtk', bare: true, version: '0.9.0' }),
      local: () => ({ entries: [], skipped: [] }),
      toolInstalled: (name, tool) => toolInstalled(name, tool),
      jevLauncher: () => null,
    },
    external: { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] },
  });
}

const rtkNotes = (report) => ({
  warnings: report.warnings.filter((w) => /\brtk\b|RTK/.test(w)),
  steps: report.nextSteps.filter((s) => /rtk/.test(s.id)).map((s) => s.id),
});

test('AC 2: doctor with rtk disabled shows the row as disabled and no rtk hook warning or next step', () => {
  const on = rtkNotes(inspect(true));
  assert.ok(on.warnings.length && on.steps.length, 'the same setup with rtk enabled reports rtk hook problems');

  const report = inspect(false);
  const row = report.components.find((c) => c.id === 'rtk');
  assert.equal(row.active, 'disabled');
  assert.deepEqual(rtkNotes(report), { warnings: [], steps: [] });
  setRtk(false);
});
