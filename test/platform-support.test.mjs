import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject } from '../src/apply.mjs';
import { doctor, doctorProbe, printDoctor } from '../src/doctor.mjs';
import { initProject } from '../src/edit.mjs';
import { builderTools, hostPlatform, supportedPlatforms } from '../src/tools.mjs';
import { exists, readJson, writeFile, writeJson } from '../src/util.mjs';
import { statePath } from '../src/names.mjs';
import { guideText } from './guide-text.mjs';

const root = path.resolve(import.meta.dirname, '..');
const CLI = path.join(root, 'bin/hb.mjs');
const SUPPORTED = supportedPlatforms(builderTools());
const OTHER = 'darwin-x64';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const refused = (platform, supported = SUPPORTED) => (err) => {
  assert.ok(err.message.includes(platform), `names this platform: ${err.message}`);
  for (const p of supported) assert.ok(err.message.includes(p), `lists ${p}`);
  assert.match(err.message, /container/);
  return true;
};

let n = 0;
function repo() {
  const dir = path.join(TEST_TMP, `p${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  return dir;
}

test('the supported platforms come from the pinned tools and include the three with assets', () => {
  assert.deepEqual([...SUPPORTED].sort(), ['darwin-arm64', 'linux-x64', 'win32-x64']);
  assert.deepEqual(supportedPlatforms({ a: { assets: { x: 1, y: 2 } }, b: { assets: { y: 3 } } }), ['y']);
});

test('AC 1: hb init on a supported platform exits 0, prints the supported list on stderr and returns it as platforms', { skip: !SUPPORTED.includes(hostPlatform()) }, () => {
  const dir = repo();
  const r = spawnSync(process.execPath, [CLI, 'init', '--project', dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).platforms, SUPPORTED);
  assert.deepEqual(r.stderr.split('\n').filter((l) => l.startsWith('Supported platforms:')), [`Supported platforms: ${SUPPORTED.join(', ')}`]);
});

test('AC 2: init on an unsupported platform throws before writing a manifest or adding a remote', () => {
  const dir = repo();
  assert.throws(() => initProject(dir, { platform: OTHER, localRemote: true }), refused(OTHER));
  assert.equal(exists(path.join(dir, 'hornbook.json')), false);
  assert.equal(exists(path.join(dir, 'harness.json')), false);
  assert.equal(git(dir, 'remote'), '');
  // The CLI: a preload makes this process look like an Intel Mac, so the real command refuses.
  const preload = path.join(TEST_TMP, 'intel mac #1.mjs');
  writeFile(preload, "Object.defineProperty(process, 'platform', { value: 'darwin' });\nObject.defineProperty(process, 'arch', { value: 'x64' });\n");
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, CLI, 'init', '--project', dir, '--local-remote'], { encoding: 'utf8', windowsHide: true });
  assert.notEqual(r.status, 0);
  assert.ok(refused(OTHER)({ message: r.stderr }));
  assert.equal(git(dir, 'remote'), '');
  assert.equal(exists(path.join(dir, 'hornbook.json')), false);
  assert.equal(exists(path.join(dir, 'harness.json')), false);
});

// A project whose one pinned tool has an asset for this machine only, so any other platform is unsupported.
function applyFixture() {
  const dir = repo();
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  const remote = path.join(TEST_TMP, 'remote.git');
  git(TEST_TMP, 'init', '--bare', '-q', remote);
  git(dir, 'remote', 'add', 'origin', remote);
  const platform = hostPlatform();
  const source = { type: 'github-release', repo: 'test/rtk', constraint: '1.0.0' };
  writeJson(path.join(dir, 'harness.json'), {
    name: 'shop-api', version: '1.0.0', agents: ['claude', 'codex'], checks: { test: 'true' },
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: ['x'] },
    components: {
      workflows: { kind: 'workflows', source: { type: 'local', path: path.join(root, 'test/fixtures/models/workflows') } },
      rtk: { kind: 'tool', source, assets: { [platform]: 'rtk' }, bin: { [platform]: 'rtk' } },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
    },
  });
  writeFile(path.join(dir, 'workflow-models.yaml'), 'default: claude/opus low\nreview: codex/m low\n');
  writeJson(path.join(dir, 'harness.lock.json'), { components: { rtk: { kind: 'tool', source, version: '1.0.0', tag: 'v1.0.0', commit: 'a'.repeat(40), assets: { [platform]: { name: 'rtk', sha256: 'x' } } } } });
  git(dir, 'add', 'harness.json'); git(dir, 'commit', '-qm', 'initial');
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
  return dir;
}

test('AC 3 and 4: apply refuses after the build and before activation; doctor names one platform step', async () => {
  const dir = applyFixture();
  const installTools = async () => assert.fail('no tool is installed on an unsupported platform');
  await assert.rejects(applyProject(dir, { platform: OTHER, installTools, doctor: () => ({}), actor: 'human:test' }), refused(OTHER, [hostPlatform()]));
  assert.ok(exists(statePath(dir, 'build/shop-api-1.0.0/release.json')), 'the refusal comes after the build');
  assert.equal(exists(statePath(dir, 'active.json')), false);

  // A supported apply activates the release; doctor then reads the platform from its pinned tools.
  const bin = path.join(TEST_TMP, 'bin-rtk');
  await applyProject(dir, { installTools: async () => ({ rtk: bin }), doctor: () => ({}), actor: 'human:test' });
  const external = { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 5, dayTokens: 1000 }), projects: () => [], auth: () => ({}), plugins: () => null };
  const report = (platform) => doctor(dir, { external, probe: { ...doctorProbe(dir, process.env, { platform }), onPath: () => false } });
  const ok = report(hostPlatform());
  assert.deepEqual(ok.platform, { platform: hostPlatform(), supported: [hostPlatform()] });
  assert.ok(ok.nextSteps.some((s) => s.id === 'tool-rtk'), 'on a supported platform the install step stays');
  const lines = [];
  const log = console.log;
  console.log = (line) => lines.push(String(line));
  try { printDoctor(report(OTHER)); } finally { console.log = log; }
  assert.ok(lines.some((l) => l === `platform ${OTHER}; supported ${hostPlatform()}`));
  const bad = report(OTHER);
  assert.deepEqual(bad.nextSteps.filter((s) => s.id === 'platform').length, 1);
  assert.equal(bad.nextSteps.some((s) => s.id.startsWith('tool-')), false);
  assert.ok(bad.warnings.some((w) => w.includes(OTHER)));
  assert.equal(bad.nextSteps.some((s) => s.id === 'codex-rtk-hook'), false, 'no hook step for a tool that cannot be installed');
  assert.deepEqual(bad.warnings.filter((w) => /hb tools/.test(w)), [], 'no warning sends the person to hb tools');
  assert.ok(report(hostPlatform()).warnings.some((w) => /hb tools/.test(w)), 'on a supported platform the hb tools hint stays');
  assert.deepEqual(readJson(statePath(dir, 'active.json')).release, 'shop-api-1.0.0');
});

test('AC 4: doctor gives the platform step in a project without harness.json', () => {
  const dir = repo();
  const external = { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 5, dayTokens: 1000 }), projects: () => [], auth: () => ({}), plugins: () => null };
  const steps = (platform) => doctor(dir, { external, probe: { ...doctorProbe(dir, process.env, { platform }), onPath: () => false } }).nextSteps.filter((s) => s.id === 'platform');
  assert.equal(steps(OTHER).length, 1);
  assert.equal(steps(hostPlatform()).length, 0);
});

test('AC 5: the capabilities matrix, README and the guide tell one support story', () => {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const docs = { capabilities: read('docs/capabilities.md'), readme: read('README.md'), guide: guideText() };
  const KNOWN = ['win32-x64', 'win32-arm64', 'linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'];
  const UNSUPPORTED = KNOWN.filter((p) => !SUPPORTED.includes(p));
  const rows = (text, re) => [...text.matchAll(re)].map((m) => m[1]);
  // The matrix: a row per supported platform, and every other known platform on a row that says Unsupported.
  const supportedRows = rows(docs.capabilities, /^\| `([a-z0-9-]+)` \| (?!Unsupported)/gm);
  assert.deepEqual(supportedRows.sort(), [...SUPPORTED].sort(), 'capabilities lists exactly the supported platforms as supported');
  assert.deepEqual(rows(docs.capabilities, /^\| `([a-z0-9-]+)` \| Unsupported/gm).sort(), [...UNSUPPORTED].sort());
  // README and the guide: the sentence that gives the supported list names exactly these platforms.
  for (const name of ['readme', 'guide']) {
    const lists = docs[name].split('\n').filter((l) => /supported platforms?\b|one hb supports/i.test(l) && SUPPORTED.every((p) => l.includes(`\`${p}\``)));
    assert.ok(lists.length, `${name} gives the supported list`);
    // Only the text before "unsupported" or "refuse" can claim support: the unsupported ones are named after it.
    for (const line of lists) {
      const claim = line.split(/\b(?:On any other platform|unsupported|refuses?|Intel Macs)\b/i)[0];
      const named = KNOWN.filter((p) => claim.includes(`\`${p}\``));
      assert.deepEqual(named.sort(), [...SUPPORTED].sort(), `${name}: the supported list is exactly ${SUPPORTED.join(', ')}`);
    }
  }
  for (const [name, text] of Object.entries(docs)) {
    assert.doesNotMatch(text, /Linux(?:,| and| or)? (?:and |or )?macOS\W+(?:are |is )?(?:untested|not tested)/i, `${name}: no wholesale untested row`);
    assert.doesNotMatch(text, /(?:untested|not tested) on (?:linux|macos)\b(?! arm64)/i, `${name}: Linux and macOS are not untested wholesale`);
    assert.doesNotMatch(text, /(?:tested|developed|supported|works|runs)[^.\n]{0,30}\bon windows\b[^.\n]{0,10}\bonly\b|windows only|only (?:on |for )?windows/i, `${name}: not Windows only`);
  }
});
