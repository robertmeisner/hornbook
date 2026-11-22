// DH-1050: hb apply proves before activation that each manifest check it can judge can run here, without running the
// project's tests: a python module is importable, package.json declares a test script, and an npx tool is in
// node_modules/.bin or on PATH. An unjudged command is left alone, and the Claude workspace trust command is printed
// when the plugin list for the folder in force lacks hb-core@skills-dir.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject, printApply } from '../src/apply.mjs';
import { shellFolder } from '../src/claude-config.mjs';
import { doctor, doctorProbe } from '../src/doctor.mjs';
import { manifestPath, statePath } from '../src/names.mjs';
import { exists, readJson, writeFile, writeJson } from '../src/util.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const home = path.join(TEST_TMP, 'apply-check-proof-home');
process.env.HB_HOME = home;
const hasPython = spawnSync('python3', ['-c', 'import sys'], { stdio: 'ignore', windowsHide: true }).status === 0;
const options = { installTools: async () => ({}), doctor: () => ({ manual: [] }), actor: 'claude:setup' };
const plugin = { 'plugin/.claude-plugin/plugin.json': '{"name":"sample","version":"1.0.0"}\n', 'plugin/README.md': 'sample plugin\n' };
const pluginComponent = { sample: { kind: 'plugin', source: { type: 'local', path: 'plugin' } } };
const policyComponent = { policy: { kind: 'policy', source: { type: 'local', path: path.join(REPO, 'components/policy') } } };

// One committed project with a bare origin, made once and copied; each test writes its own manifest.
const template = path.join(TEST_TMP, 'apply-check-proof-template');
fs.mkdirSync(template, { recursive: true });
git(template, 'init', '-q', '-b', 'main');
git(template, 'config', 'user.name', 'Test');
git(template, 'config', 'user.email', 'test@example.com');
git(TEST_TMP, 'init', '--bare', '-q', path.join(TEST_TMP, 'apply-check-proof-origin.git'));
git(template, 'remote', 'add', 'origin', path.join(TEST_TMP, 'apply-check-proof-origin.git'));
for (const [rel, content] of Object.entries(plugin)) writeFile(path.join(template, rel), content);
writeFile(path.join(template, 'app.txt'), 'v1\n');
git(template, 'add', '-A');
git(template, 'commit', '-qm', 'fixture');
let n = 0;
const fixture = (checks, extra = {}) => {
  const dir = path.join(TEST_TMP, `apply-check-proof-${++n}`);
  fs.cpSync(template, dir, { recursive: true });
  writeJson(manifestPath(dir), { name: 'proof', version: '1.0.0', agents: ['claude'], ...extra, components: { ...pluginComponent, ...policyComponent }, checks });
  return dir;
};

test('AC 2: a missing python module is refused before activation, naming the check, command, module and fix', { skip: !hasPython }, async () => {
  const dir = fixture({ test: 'python3 -m hb_missing_module_xyz' });
  const before = fs.readdirSync(dir).sort();
  await assert.rejects(applyProject(dir, options), (err) => {
    const m = err.message;
    return m.includes('check "test" cannot run here: python3 -m hb_missing_module_xyz')
      && m.includes('the Python module hb_missing_module_xyz is not importable')
      && m.includes('python3 -m pip install hb_missing_module_xyz')
      && m.includes('checks.test in hornbook.json');
  });
  // Nothing was built or activated: the refusal comes before both.
  assert.deepEqual(fs.readdirSync(dir).sort(), before);
  assert.equal(exists(statePath(dir, 'build')), false);
});

test('AC 2: a python -m check judge the module after -m, so the derived "python -m pytest -q" is judged too', { skip: !hasPython }, async () => {
  const dir = fixture({ test: 'python -m hb_missing_module_xyz -q' });
  await assert.rejects(applyProject(dir, options), /check "test" cannot run here: python -m hb_missing_module_xyz -q; the Python module hb_missing_module_xyz is not importable/);
});

test('AC 2: an absent npx tool and a missing package.json test script are refused with their fix', async () => {
  const tool = fixture({ lint: 'npx hbproof-absent-xyz' });
  await assert.rejects(applyProject(tool, options), (err) => {
    const m = err.message;
    return m.includes('check "lint" cannot run here: npx hbproof-absent-xyz')
      && m.includes('the tool hbproof-absent-xyz is not in node_modules/.bin or on PATH')
      && m.includes('npm install --save-dev hbproof-absent-xyz')
      && m.includes('checks.lint in hornbook.json');
  });
  const npm = fixture({ test: 'npm test' });
  await assert.rejects(applyProject(npm, options), /check "test" cannot run here: npm test; package\.json declares no "test" script.*add one to package\.json/s);
  const npmRun = fixture({ test: 'npm run test' });
  await assert.rejects(applyProject(npmRun, options), /check "test" cannot run here: npm run test; package\.json declares no "test" script/);
});

test('AC 2: an importable module, an npx tool in node_modules/.bin and a declared test script reach activation', { skip: !hasPython }, async () => {
  const dir = fixture({ test: 'npm run test', module: 'python3 -m sys', tool: 'npx hbproof' });
  writeJson(path.join(dir, 'package.json'), { scripts: { test: 'true' } });
  writeFile(path.join(dir, 'node_modules/.bin/hbproof'), '#!/bin/sh\n');
  const result = await applyProject(dir, options);
  assert.match(result.id, /^proof-1\.0\.0$/);
  assert.equal(readJson(path.join(dir, '.hornbook/active.json')).release, result.id);
});

test('AC 3: a pipeline, a script path and a scoped tool name are not judged and reach activation', async () => {
  const dir = fixture({ test: 'npm test | tail -1', script: 'node test/run.mjs', scoped: 'npx @scope/tool' });
  const result = await applyProject(dir, options);
  assert.match(result.id, /^proof-1\.0\.0$/);
  assert.equal(readJson(path.join(dir, '.hornbook/active.json')).release, result.id);
});

test('AC 1: an apply --as that creates the manifest records integration.allow, and a malformed --as writes no manifest', async () => {
  // No manifest yet: apply creates it through hb init and then refuses for the checks it derived (none here).
  const created = path.join(TEST_TMP, `apply-check-proof-created-${++n}`);
  fs.cpSync(template, created, { recursive: true });
  await assert.rejects(applyProject(created, options), /no checks were found at the project root/);
  assert.deepEqual(readJson(manifestPath(created)).integration, { allow: [{ target: 'main', actors: ['claude:setup'] }] });
  // A malformed actor is refused by the same creation path, before the manifest is written.
  const bad = path.join(TEST_TMP, `apply-check-proof-bad-${++n}`);
  fs.cpSync(template, bad, { recursive: true });
  await assert.rejects(applyProject(bad, { ...options, actor: 'setup' }), /init refused, nothing written: --as must be <host>:<name>/);
  assert.equal(exists(manifestPath(bad)), false);
});

// The doctor's real claude-trust detection, with the probes the CLI would make replaced by an answer.
const trustProbe = (dir, { named = null, plugins }) => ({
  ...doctorProbe(dir),
  onPath: (cmd) => cmd === 'claude',
  cli: () => null,
  auth: () => ({ claude: true, codex: false }),
  plugins,
  claude: () => ({ named, env: process.env, dir: named ?? path.join(process.env.HOME ?? '', '.claude') }),
  local: () => ({ entries: [], skipped: [] }),
});
const external = { spend: () => ({}), projects: () => [] };
const applyWithTrustProbe = (dir, probe) => applyProject(dir, { ...options, doctor: (project) => doctor(project, { external, probe }) });
const printed = (result) => {
  const lines = [];
  const say = console.log;
  try { console.log = (...a) => lines.push(a.join(' ')); printApply(result); } finally { console.log = say; }
  return lines;
};

test('AC 4: hb apply prints one line naming the folder and the exact trust command, and none when the plugin is listed', async () => {
  const dir = fixture({ test: 'true' });
  await applyProject(dir, options);
  const lacking = trustProbe(dir, { plugins: () => [{ id: 'other@market' }] });
  const missing = await applyWithTrustProbe(dir, lacking);
  assert.equal(missing.claudeTrust, `Claude Code has not been trusted in ${dir}; accept its workspace trust prompt with: claude`);
  const lines = printed(missing);
  assert.equal(lines.filter((l) => l.includes('workspace trust')).length, 1, lines.join('\n'));
  assert.ok(lines.includes(missing.claudeTrust));
  // The named folder is named in the command, quoted as one shell word.
  const work = path.join(TEST_TMP, 'a claude folder');
  const namedProbe = trustProbe(dir, { named: work, plugins: () => [{ id: 'other@market' }] });
  const named = doctor(dir, { external, probe: namedProbe });
  assert.equal(named.claudeTrust, `Claude Code has not been trusted in ${dir}; accept its workspace trust prompt with: CLAUDE_CONFIG_DIR=${shellFolder(work)} claude`);
  // The plugin is listed: no line. An unreadable list prints none either.
  const listedProbe = trustProbe(dir, { plugins: () => [{ id: 'hb-core@skills-dir', enabled: true }] });
  const listed = await applyWithTrustProbe(dir, listedProbe);
  assert.equal(listed.claudeTrust, null);
  assert.equal(printed(listed).some((l) => l.includes('workspace trust')), false);
  assert.equal(doctor(dir, { external, probe: trustProbe(dir, { plugins: () => null }) }).claudeTrust, undefined);
});
