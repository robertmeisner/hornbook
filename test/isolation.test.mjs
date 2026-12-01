// DH-156: every test process runs with its own home, XDG and hb folders and an empty global Git config (run-suite.mjs), and
// the runner removes its folder. A probe project that never imports temp-root.mjs proves it through npm test.
// DH-1183: the launching shell's hb, Claude and provider variables do not reach a test; the suite's HB_TEST_* protocol does.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { storeDir } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { isolatedEnv, testRoot } from './run-suite.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const { test: testScript } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).scripts;

test('testRoot uses HB_TEST_TMP when it is set, otherwise the test-tmp folder of the home', () => {
  assert.equal(testRoot({ HB_TEST_TMP: 'relative-root' }, '/home/x'), path.resolve('relative-root'));
  assert.equal(testRoot({}, '/home/x'), path.join('/home/x', '.dev-harness', 'test-tmp'));
});

test('isolatedEnv puts the home, XDG and hb folders and an empty global Git config under the folder it is given', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'iso-'));
  const env = isolatedEnv({ PATH: 'kept', HB_TEST_REAL_HOME: 'C:/account', GIT_AUTHOR_NAME: 'person' }, dir);
  assert.equal(env.PATH, 'kept');
  assert.equal(env.GIT_AUTHOR_NAME, 'hb tests', 'commits take the test identity, not the person\'s');
  assert.equal(env.HOME, path.join(dir, 'iso-home'));
  assert.equal(env.USERPROFILE, env.HOME);
  assert.equal(env.XDG_CONFIG_HOME, path.join(dir, 'iso-xdg'));
  assert.equal(env.HB_HOME, path.join(dir, 'iso-hb-home'));
  assert.equal(fs.readFileSync(env.GIT_CONFIG_GLOBAL, 'utf8'), '');
  assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(env.HB_TEST_TMP, path.dirname(dir));
  assert.equal(env.HB_TEST_REAL_HOME, 'C:/account', 'a value the environment already sets is kept');
  assert.equal(env.HB_TEST_IN_SUITE, '1', 'a wrapper a test starts is not taken for a model step\'s own run (DH-902)');
  assert.equal(env.HB_OLD_NAMES_NOTICED, '1', 'a plain shell gives tests the same hb stderr as a workflow gate, which holds the mark (DH-913)');
  assert.equal(env.HB_STILL_WORKING_MS, '86400000', 'a loaded machine cannot add a still-working line to a test that compares hb\'s stderr (DH-995)');
  for (const d of [env.HOME, env.XDG_CONFIG_HOME, env.HB_HOME]) assert.deepEqual(fs.readdirSync(d), []);
  assert.ok(isolatedEnv({}, dir).HB_TEST_REAL_HOME, 'the account profile is used when nothing is set');
});

test('isolatedEnv points TMPDIR, TMP and TEMP at a folder under the folder it is given, so os.tmpdir() goes with it (DH-1254)', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'iso-tmp-'));
  const env = isolatedEnv({ TMPDIR: '/tmp', TMP: '/tmp', TEMP: '/tmp' }, dir);
  const tmp = path.join(dir, 'iso-tmp');
  assert.deepEqual([env.TMPDIR, env.TMP, env.TEMP], [tmp, tmp, tmp]);
  assert.ok(fs.statSync(tmp).isDirectory());
});

test('isolatedEnv gives a new repository the hooks and info folders and none of the sample hooks', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'iso-template-'));
  const env = isolatedEnv({ PATH: process.env.PATH }, dir);
  const repo = path.join(dir, 'repo');
  const init = spawnSync('git', ['init', '-q', repo], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(init.status, 0, init.stderr);
  assert.ok(fs.statSync(path.join(repo, '.git/info')).isDirectory());
  assert.deepEqual(fs.readdirSync(path.join(repo, '.git/hooks')).filter((f) => f.endsWith('.sample')), []);
  assert.deepEqual(fs.readdirSync(env.GIT_TEMPLATE_DIR).sort(), ['hooks', 'info']);
  for (const d of ['hooks', 'info']) assert.deepEqual(fs.readdirSync(path.join(env.GIT_TEMPLATE_DIR, d)), []);
});

test('isolatedEnv removes the launching shell\'s hb, Claude and provider variables and keeps the suite\'s HB_TEST_* protocol (DH-1183)', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'iso-launcher-'));
  const env = isolatedEnv({
    PATH: 'kept', HB_TEST_RESULTS: 'results.json', HB_TEST_REAL_HOME: 'C:/account',
    HB_CLAUDE_CONFIG_DIR: 'C:/claude-work', HB_ACTOR: 'claude:someone', HB_READONLY: '1', HB_HOME: 'C:/hb-home', HB_DH1131_REAL_ARCHON_TEST: '1',
    CLAUDE_CONFIG_DIR: 'C:/claude', ANTHROPIC_API_KEY: 'made-up', ANTHROPIC_BASE_URL: 'https://example.invalid',
    CLAUDE_API_KEY: 'made-up', CLAUDE_CODE_OAUTH_TOKEN: 'made-up', DEEPSEEK_API_KEY: 'made-up', OPENAI_API_KEY: 'made-up', GEMINI_API_KEY: 'made-up',
  }, dir);
  for (const k of ['HB_CLAUDE_CONFIG_DIR', 'HB_ACTOR', 'HB_READONLY', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL',
    'CLAUDE_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY']) {
    assert.equal(env[k], undefined, k);
  }
  assert.equal(env.HB_HOME, path.join(dir, 'iso-hb-home'), 'the launcher HB_HOME is replaced by the isolated one');
  assert.equal(env.PATH, 'kept');
  assert.equal(env.HB_TEST_RESULTS, 'results.json');
  assert.equal(env.HB_TEST_REAL_HOME, 'C:/account');
  assert.equal(env.HB_DH1131_REAL_ARCHON_TEST, '1', 'a documented test opt-in flag passes through (DH-1152)');
  assert.equal(env.HB_TEST_SOURCE_STORE, storeDir({ HB_HOME: 'C:/hb-home' }), 'the store is still derived from the launching HB_HOME');
});

test('npm test gives a test process that never imports temp-root an isolated environment, and removes its run folder', () => {
  const probeRoot = fs.mkdtempSync(path.join(TEST_TMP, 'probe-root-'));
  const project = path.join(TEST_TMP, 'isolation-probe');
  fs.mkdirSync(path.join(project, 'test'), { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), `${JSON.stringify({ name: 'isolation-probe', version: '0.0.0', type: 'module', scripts: { test: testScript } }, null, 2)}\n`);
  // The runner and the module it imports, at the paths the repository uses (as npm-test-script.test.mjs copies them).
  fs.copyFileSync(path.join(repoRoot, 'test', 'run-suite.mjs'), path.join(project, 'test', 'run-suite.mjs'));
  fs.copyFileSync(path.join(repoRoot, 'test', 'test-root.mjs'), path.join(project, 'test', 'test-root.mjs'));
  fs.copyFileSync(path.join(repoRoot, 'test', 'process-leaks.mjs'), path.join(project, 'test', 'process-leaks.mjs'));
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  for (const file of ['util.mjs', 'names.mjs']) fs.copyFileSync(path.join(repoRoot, 'src', file), path.join(project, 'src', file));
  const lib = path.join(project, 'components', 'backlog', 'lib');
  fs.mkdirSync(lib, { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'components', 'backlog', 'lib', 'process-tree.mjs'), path.join(lib, 'process-tree.mjs'));
  // The probe imports only Node built-ins: it is isolated by the runner, not by temp-root.
  fs.writeFileSync(path.join(project, 'test', 'env.test.mjs'), `import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('the process runs isolated', () => {
  assert.equal(process.env.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(process.env.HB_OLD_NAMES_NOTICED, '1');
  assert.equal(process.env.HB_STILL_WORKING_MS, '86400000');
  assert.equal(fs.readFileSync(process.env.GIT_CONFIG_GLOBAL, 'utf8'), '');
  const global = spawnSync('git', ['config', '--global', '--includes', '--list'], { encoding: 'utf8', windowsHide: true });
  assert.equal(global.stdout, '');
  for (const k of ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'HB_HOME']) assert.deepEqual(fs.readdirSync(process.env[k]), [], k);
  assert.equal(path.dirname(process.env.HOME), path.dirname(process.env.GIT_CONFIG_GLOBAL));
  assert.equal(path.dirname(path.dirname(process.env.HOME)), process.env.HB_TEST_TMP);
  // DH-1183: the launcher's hb, Claude and provider settings do not reach this test; the suite protocol does.
  for (const k of ['HB_CLAUDE_CONFIG_DIR', 'HB_ACTOR', 'HB_READONLY', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL',
    'CLAUDE_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY']) assert.equal(process.env[k], undefined, k);
  assert.equal(process.env.HB_TEST_IN_SUITE, '1');
  assert.ok(process.env.HB_TEST_REAL_HOME);
});
`);
  const env = { ...process.env, npm_config_update_notifier: 'false', HB_TEST_TMP: probeRoot, HB_TEST_RESULTS: path.join(probeRoot, 'results.json') };
  for (const k of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'HB_ACTIVE_BUILDS', 'GIT_CONFIG_GLOBAL', 'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'HB_HOME', 'HB_OLD_NAMES_NOTICED', 'HB_STILL_WORKING_MS']) delete env[k];
  env.HB_TEST_REAL_HOME = process.env.HB_TEST_REAL_HOME;
  // The launching shell's hb, Claude and provider variables, as a build's own shell may hold them (DH-1183).
  Object.assign(env, {
    HB_CLAUDE_CONFIG_DIR: path.join(probeRoot, 'claude-work'), HB_ACTOR: 'claude:probe', HB_READONLY: '1', HB_HOME: path.join(probeRoot, 'hb-home'),
    CLAUDE_CONFIG_DIR: path.join(probeRoot, 'claude'), ANTHROPIC_API_KEY: 'made-up', ANTHROPIC_BASE_URL: 'https://example.invalid',
    CLAUDE_API_KEY: 'made-up', CLAUDE_CODE_OAUTH_TOKEN: 'made-up', DEEPSEEK_API_KEY: 'made-up', OPENAI_API_KEY: 'made-up', GEMINI_API_KEY: 'made-up',
  });
  const run = spawnSync('npm test', { cwd: project, encoding: 'utf8', shell: true, env, timeout: 120000, windowsHide: true });
  const out = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 0, out);
  assert.match(out, /^(?:ℹ|#) pass 1\s*$/m);
  assert.deepEqual(fs.readdirSync(probeRoot).filter((n) => n.startsWith('run-')), []);
});
