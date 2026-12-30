// DH-898: recovery of a release built without the policy core, and the unsaved-file check over every ledger-named file.
// Offline: real components built into a temporary folder; a committed fixture project for the doctor and the launch check.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { preflightRun } from '../src/run-preflight.mjs';
import { buildRelease, recoverRelease } from '../src/build.mjs';
import { doctor } from '../src/doctor.mjs';
import { SETTINGS_FILE } from '../src/project.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CORE = 'claude/hb-core/policy-core.md';
const PLAN = 'claude/hb-core/policy-core-parts.json';
const exists = (...parts) => fs.existsSync(path.join(...parts));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
process.env.HB_HOME = path.join(TEST_TMP, 'home');
// recoverRelease builds in os.tmpdir(); its scratch folders stay under this file's temporary root.
const scratch = path.join(TEST_TMP, 'scratch');
fs.mkdirSync(scratch);
Object.assign(process.env, { TMPDIR: scratch, TMP: scratch, TEMP: scratch });

let count = 0;
const manifest = () => ({
  name: 'fixture', version: '1.0.0', agents: ['claude'],
  components: {
    core: { kind: 'plugin', source: { type: 'local', path: path.join(ROOT, 'components/core') } },
    policy: { kind: 'policy', source: { type: 'local', path: path.join(ROOT, 'components/policy') } },
  },
});
const projectOf = () => {
  const dir = path.join(TEST_TMP, `project${count++}`);
  writeJson(path.join(dir, 'harness.json'), manifest());
  return dir;
};
// The project as the earlier build left it: its lock, and an active record of a release that is not installed.
const recordedAs = async (dir, layout) => {
  const built = await buildRelease(dir, { outDir: path.join(dir, `out-${count++}`), recovery: true, ...layout });
  const release = readJson(path.join(built.dir, 'release.json'));
  fs.copyFileSync(path.join(built.dir, 'harness.lock.json'), path.join(dir, 'harness.lock.json'));
  writeJson(path.join(dir, '.harness/active.json'), { release: built.id, content: release.content, history: [] });
  return { built, content: release.content, restored: path.join(dir, '.harness/releases', built.id) };
};

test('criterion 2: a legacy-layout recovery build holds no policy core, and the current layout still writes it', async () => {
  const dir = projectOf();
  const out = (name) => path.join(dir, `out-${name}`);
  const current = await buildRelease(dir, { outDir: out('current'), recovery: true });
  const legacy = await buildRelease(dir, { outDir: out('legacy'), recovery: true, legacy: true });
  assert.ok(exists(current.dir, CORE));
  assert.ok(!exists(legacy.dir, CORE));
  assert.ok(exists(legacy.dir, 'claude/hb-core/policy.md'), 'only the core file is left out');
});

test('criterion 1: a release recorded without the policy plan recovers with its recorded content', async () => {
  const dir = projectOf();
  const { built, content, restored } = await recordedAs(dir, { noPlan: true });
  assert.ok(exists(built.dir, CORE));
  assert.ok(!exists(built.dir, PLAN), 'a release built before DH-1011 has no plan');
  assert.equal(await recoverRelease(dir), true);
  assert.equal(readJson(path.join(restored, 'release.json')).content, content);
  assert.ok(exists(restored, CORE));
  assert.ok(!exists(restored, PLAN), 'the rebuilt release stays as it was recorded');
});

test('criterion 1: a release recorded without the policy core but with the settings file recovers with its recorded content', async () => {
  const dir = projectOf();
  const { built, content, restored } = await recordedAs(dir, { noCore: true });
  assert.ok(!exists(built.dir, CORE));
  assert.ok(exists(built.dir, SETTINGS_FILE), 'the settings file is there');
  assert.equal(await recoverRelease(dir), true);
  assert.equal(readJson(path.join(restored, 'release.json')).content, content);
  assert.ok(!exists(restored, CORE));
  assert.ok(exists(restored, 'claude/hb-core/policy.md'));
});

test('criterion 1: a release recorded in the current layout keeps its core, and a legacy-layout release still recovers', async () => {
  const withCore = projectOf();
  const now = await recordedAs(withCore, {});
  assert.equal(await recoverRelease(withCore), true);
  assert.equal(readJson(path.join(now.restored, 'release.json')).content, now.content);
  assert.ok(exists(now.restored, CORE));

  const older = projectOf();
  const legacy = await recordedAs(older, { legacy: true });
  assert.equal(await recoverRelease(older), true);
  assert.equal(readJson(path.join(legacy.restored, 'release.json')).content, legacy.content);
  assert.ok(!exists(legacy.restored, CORE));
});

// The doctor and the launch check on one committed project whose ledger names a Claude and a Codex skill file.
const SKILLS = ['.claude/skills/hb-core/policy-core.md', '.agents/skills/hb-guide/SKILL.md'];
test('criterion 4: a ledger-named skill file the committed tree lacks is named by the doctor and the launch, and both fall silent once it is committed', () => {
  const dir = path.join(TEST_TMP, 'unsaved');
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  writeJson(path.join(dir, 'harness.json'), manifest());
  writeJson(path.join(dir, '.harness/ledger.json'), { release: 'fixture', files: Object.fromEntries(SKILLS.map((rel) => [rel, 'a'.repeat(64)])), preexisting: {}, reused: {} });
  writeJson(path.join(dir, '.harness/active.json'), { release: 'fixture', history: [] });
  git(dir, 'add', '-f', 'harness.json', '.harness/ledger.json', '.harness/active.json');
  git(dir, 'commit', '-qm', 'fixture');
  for (const rel of SKILLS) writeFile(path.join(dir, rel), 'x\n');

  const warnings = () => doctor(dir).warnings.filter((w) => w.includes('the committed tree (HEAD) lacks'));
  const refusal = () => { try { preflightRun(dir, 'hornbook-groom', 'x'); return null; } catch (e) { return e; } };
  const said = (text) => {
    for (const rel of SKILLS) assert.ok(text.includes(rel), `${rel} in ${text}`);
    assert.ok(text.includes('git add -f -- '), text);
  };

  assert.equal(warnings().length, 1);
  assert.match(warnings()[0], /lacks 2 file\(s\) the active release needs/);
  said(warnings()[0]);
  const refused = refusal();
  assert.equal(refused?.refusal, 'release-files-unsaved');
  said(refused.message);

  git(dir, 'add', '-f', '--', ...SKILLS);
  git(dir, 'commit', '-qm', 'save the skill files');
  assert.deepEqual(warnings(), []);
  assert.equal(refusal(), null);
});
