import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { executableBin, fixtureEnv } from './fixture-program.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { preflightRun } from '../src/run-preflight.mjs';
import { stepEnv } from '../src/node-env.mjs';
import { hostPlatform, toolPath } from '../src/tools.mjs';
import { variant } from './profile-run-fixture.mjs';
import { variantFile } from '../src/provider-profiles.mjs';
import { hashFile, writeFile, writeJson } from '../src/util.mjs';
import { shellFolder } from '../src/claude-config.mjs';
import * as workflowPlugins from '../src/workflow-plugins.mjs';
import { saveSetup, sealRelease } from './release-fixture.mjs';

const { workflowPluginsProblem } = workflowPlugins;
const pluginListTimedOut = (text) => workflowPlugins.pluginListTimedOut(text);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const cli = path.resolve(import.meta.dirname, '../bin/hb.mjs');
function fixture({ list = ['read-guard'], provider = 'claude', nodes } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'plugin-preflight-'));
  const remote = path.join(root, 'origin.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const project = path.join(root, 'project');
  git(root, 'clone', '-q', remote, project);
  git(project, 'config', 'user.name', 'tester');
  git(project, 'config', 'user.email', 'tester@example.com');
  writeJson(path.join(project, 'harness.json'), { name: 'plugin-preflight', version: '1.0.0', components: {} });
  writeFile(path.join(project, '.gitignore'), '.harness/\n.archon/\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'initial');
  git(project, 'push', '-q', 'origin', 'main');
  const config = path.join(root, 'Claude folder $literal');
  fs.mkdirSync(config);
  const calls = path.join(root, 'calls.jsonl');
  const response = path.join(root, 'response.json');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const windows = process.platform === 'win32';
  if (!windows) executableBin(bin);
  const script = path.join(bin, windows ? 'claude.mjs' : 'claude');
  writeFile(script, [
    '#!' + process.execPath,
    "import fs from 'node:fs';",
    'const args = process.argv.slice(2);',
    'fs.appendFileSync(process.env.PLUGIN_CALLS, JSON.stringify({args,stub:import.meta.filename,cwd:process.cwd(),config:process.env.CLAUDE_CONFIG_DIR,hasConfig:"CLAUDE_CONFIG_DIR" in process.env,routing:process.env.ANTHROPIC_BASE_URL}) + "\\n");',
    "if (args[0] === 'plugin' && process.env.PLUGIN_SWITCH_ACTIVE) fs.writeFileSync(process.env.PLUGIN_SWITCH_ACTIVE, JSON.stringify({release:'next'}));",
    "if (process.env.PLUGIN_STALL_MS && args[0] === 'plugin') await new Promise((resolve) => setTimeout(resolve, Number(process.env.PLUGIN_STALL_MS)));",
    "if (args[0] === 'plugin' && process.env.ENABLED_FOLDER && process.env.CLAUDE_CONFIG_DIR !== process.env.ENABLED_FOLDER) { console.log('[]'); process.exit(0); }",
    "process.stdout.write(args[0] === 'auth' ? '{\"loggedIn\":true}' : fs.readFileSync(process.env.PLUGIN_RESPONSE, 'utf8'));",
  ].join('\n'));
  fs.chmodSync(script, 0o755);
  const codex = path.join(bin, windows ? 'codex.mjs' : 'codex');
  writeFile(codex, '#!/usr/bin/env node\nprocess.exit(1);');
  fs.chmodSync(codex, 0o755);
  writeJson(response, [{ id: 'hb-read-guard@skills-dir', enabled: true }]);
  const env = { ...fixtureEnv(bin, windows && { claude: script, codex }), HB_HOME: path.join(root, 'home'), HB_CLAUDE_CONFIG_DIR: config,
    ANTHROPIC_BASE_URL: 'https://invalid.test', PLUGIN_CALLS: calls, PLUGIN_RESPONSE: response };
  const release = { id: 'fixture', files: {}, archon: { provider, model: 'test', ...(list !== undefined && { workflowPlugins: list }) },
    plugins: [{ id: 'read-guard', name: 'hb-read-guard', dir: 'guard-dir' }] };
  const install = (dir) => {
    writeJson(path.join(dir, '.harness/active.json'), { release: 'fixture', history: [] });
    writeJson(path.join(dir, '.harness/ledger.json'), { release: 'fixture', files: {} });
    writeJson(path.join(dir, '.harness/releases/fixture/release.json'), release);
    sealRelease(path.join(dir, '.harness/releases/fixture'));
    writeFile(path.join(dir, '.archon/workflows/hornbook/demo/demo.yaml'),
      'name: demo\nprovider: ' + provider + '\nmodel: test\nnodes:\n' + (nodes ??
        '  - id: work\n    prompt: "do nothing"\n    plugins: ' + JSON.stringify(release.plugins.map((p) => p.name + '@skills-dir')) + '\n'));
  };
  install(project);
  saveSetup(project);
  const readCalls = () => fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map(JSON.parse) : [];
  const push = (...folders) => {
    for (const folder of folders.length ? folders : ['guard-dir']) {
      writeFile(path.join(project, '.claude/skills', folder, 'SKILL.md'), 'guard\n');
    }
    git(project, 'add', '.claude');
    git(project, 'commit', '-qm', 'plugin');
    git(project, 'push', '-q', 'origin', 'main');
  };
  return { root, project, config, bin, script, codex, response, env, release, install, readCalls, push };
}
// The preflight asks the program CLAUDE_BIN_PATH names first, and the runner names Node: here the fixture's own is meant (DH-3065).
const cliPreflight = (f, ...args) => spawnSync(process.execPath, [cli, 'run', 'demo', '--preflight', ...args], { cwd: f.project, env: { ...f.env, CLAUDE_BIN_PATH: '' }, encoding: 'utf8', windowsHide: true });
function prepareFixture(f, options) {
  const old = process.env;
  try {
    process.env = { ...f.env };
    return prepareRun(f.project, 'demo', '', options);
  } finally { process.env = old; }
}

test('a Claude review without declarations clears the launch gate and CLI preflight without listing plugins', () => {
  const f = fixture({ nodes: '  - id: review\n    prompt: Review the change.\n' });
  fs.writeFileSync(f.response, 'not JSON');
  const cliResult = cliPreflight(f);
  const launchRefusal = (() => {
    try { preflightRun(f.project, 'demo', '', { env: f.env }); } catch (error) { return error; }
  })();
  assert.deepEqual({
    launchRefusal: launchRefusal?.refusal,
    cliExit: cliResult.status,
    cliPluginRefusal: /unmet:.*claude plugin list --json is unreadable/.test(cliResult.stdout),
    pluginCalls: f.readCalls().filter((call) => call.args[0] === 'plugin').length,
  }, { launchRefusal: undefined, cliExit: 0, cliPluginRefusal: false, pluginCalls: 0 }, cliResult.stdout);
});

test('the guard checks the union of both Claude prompt declarations and ignores other nodes and text', () => {
  const f = fixture({ list: ['read-guard', 'second', 'ignored'], nodes: `
  - id: first
    prompt: |
      plugins: [ignored@skills-dir]
    plugins : ["hb-read-guard@skills-dir", third-party@skills-dir, ignored@skills-dir-extra, prefix ignored@skills-dir, other'ignored@skills-dir]
  - id: second
    provider: "claude" # Node override.
    prompt: Review again.
  # Comment at the list indentation before the plugin key.
    "plugins":
      - 'other@skills-dir' # ignored@skills-dir
  - id: codex
    provider: codex
    prompt: Review with Codex.
    plugins: [ignored@skills-dir]
  - id: script
    bash: echo ok
    plugins: [ignored@skills-dir]
  - id: loop
    loop: Review again.
    plugins: [ignored@skills-dir]
` });
  f.release.plugins.push({ id: 'second', name: 'other', dir: 'other-dir' }, { id: 'ignored', name: 'ignored', dir: 'ignored-dir' });
  f.install(f.project);
  f.push('guard-dir', 'other-dir');
  const first = { id: 'hb-read-guard@skills-dir', enabled: true };
  writeJson(f.response, [first, { id: 'other@skills-dir', enabled: true }]);
  assert.throws(() => {
    writeJson(f.response, [first]);
    preflightRun(f.project, 'demo', '', { env: f.env });
  }, { refusal: 'workflow-plugins', workflowPluginName: 'other' });
  writeJson(f.response, [{ id: 'other@skills-dir', enabled: true }]);
  assert.throws(() => preflightRun(f.project, 'demo', '', { env: f.env }), {
    refusal: 'workflow-plugins', workflowPluginName: 'hb-read-guard',
  });
  writeJson(f.response, [first, { id: 'other@skills-dir', enabled: true }]);
  assert.equal(preflightRun(f.project, 'demo', '', { env: f.env }).base, 'main');
  assert.equal(f.readCalls().length, 3);
});

test('an apostrophe in a bare flow scalar does not declare a release plugin', () => {
  const f = fixture({ nodes: "  - id: review\n    prompt: Review the change.\n    plugins: [other'hb-read-guard@skills-dir]\n" });
  writeJson(f.response, []);
  assert.doesNotThrow(() => preflightRun(f.project, 'demo', '', { env: f.env }));
  assert.deepEqual(f.readCalls(), []);
});

test('a multiline flow entry does not hide the next declared plugin', () => {
  const f = fixture({ nodes: `
  - id: review
    prompt: Review the change.
    plugins: [!!str
      third-party@skills-dir, hb-read-guard@skills-dir]
` });
  f.push();
  writeJson(f.response, []);
  assert.throws(() => preflightRun(f.project, 'demo', '', { env: f.env }), {
    refusal: 'workflow-plugins', workflowPluginName: 'hb-read-guard',
  });
});

test('plugin listing uses the pinned-release step PATH without writing shims or starting Archon', { skip: process.platform === 'win32' }, () => {
  const f = fixture();
  f.push();
  writeJson(f.response, []);
  const rtk = { version: 'fixture', bin: { [hostPlatform()]: 'rtk' } };
  f.release.tools = { rtk };
  writeFile(toolPath('rtk', rtk, f.env), '');
  f.install(f.project);
  // The CLI's step folder is named by the runtime of the hb under test: under npm run test:bin the binary (DH-1119), while
  // prepareFixture runs in this Node process. Under npm test the two folders are one.
  const runtime = process.env.HB_TEST_BIN ? { node: process.env.HB_TEST_BIN, compiled: true, bun: true } : {};
  const stepBin = stepEnv(f.env, { rtk, ...runtime }).PATH.split(path.delimiter)[0];
  const nodeBin = stepEnv(f.env, { rtk }).PATH.split(path.delimiter)[0];
  const [stepClaude, nodeClaude] = [stepBin, nodeBin].map((dir) => path.join(dir, 'claude'));
  for (const file of new Set([stepClaude, nodeClaude])) {
    writeFile(file, fs.readFileSync(f.script, 'utf8').replace(
      "fs.readFileSync(process.env.PLUGIN_RESPONSE, 'utf8')", `'${JSON.stringify([{ id: 'hb-read-guard@skills-dir', enabled: true }])}'`));
    fs.chmodSync(file, 0o755);
  }
  const [shim, nodeShim] = [stepBin, nodeBin].map((dir) => path.join(dir, 'hb'));
  for (const file of new Set([shim, nodeShim])) fs.unlinkSync(file);
  const result = cliPreflight(f);
  const lists = () => f.readCalls().filter((call) => call.args[0] === 'plugin').map((call) => call.stub);
  assert.deepEqual({ status: result.status, lists: lists() }, { status: 0, lists: [stepClaude] }, result.stdout);
  assert.ok(!fs.existsSync(shim));
  assert.ok(!fs.existsSync(f.env.ARCHON_HOME));
  assert.ok(!fs.existsSync(path.join(f.project, '.harness/runs.jsonl')));
  assert.throws(() => prepareFixture(f), /pins no Archon tool/);
  assert.deepEqual(lists(), [stepClaude, nodeClaude]);
  assert.ok(fs.existsSync(nodeShim));
});

test('preflight reports a step PATH setup failure before listing any plugin', () => {
  const f = fixture();
  f.push();
  writeFile(path.join(f.env.HB_HOME, '.hornbook/run-bin'), 'a file, so it cannot hold run shims');
  const result = cliPreflight(f);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /unmet:.*step PATH.*(?:ENOTDIR|EEXIST)/, result.stderr);
  assert.equal(f.readCalls().filter((call) => call.args[0] === 'plugin').length, 0);
  assert.throws(() => prepareFixture(f), /pins no Archon tool/);
  assert.deepEqual(f.readCalls().filter((call) => call.args[0] === 'plugin').map((call) => call.stub),
    [path.join(f.bin, process.platform === 'win32' ? 'claude.mjs' : 'claude')]);
});

test('preflight refuses a dangling shim ancestor before listing plugins', { skip: process.platform === 'win32' }, () => {
  const f = fixture();
  f.push();
  const runBin = path.join(f.env.HB_HOME, '.hornbook/run-bin');
  fs.mkdirSync(path.dirname(runBin), { recursive: true });
  fs.symlinkSync(path.join(f.root, 'absent'), runBin);
  assert.throws(() => preflightRun(f.project, 'demo', '', { env: f.env }), {
    refusal: 'workflow-plugins', message: /step PATH.*ENOENT.*run-bin/,
  });
  assert.deepEqual(f.readCalls(), []);
  assert.ok(fs.lstatSync(runBin).isSymbolicLink());
  assert.ok(!fs.existsSync(path.join(f.root, 'absent')));
});

test('launch preparation refuses when the active release changes during the plugin probe', () => {
  const f = fixture();
  f.push();
  f.env.PLUGIN_SWITCH_ACTIVE = path.join(f.project, '.harness/active.json');
  writeJson(path.join(f.project, '.harness/releases/next/release.json'), { ...f.release, id: 'next' });
  sealRelease(path.join(f.project, '.harness/releases/next'));
  assert.throws(() => prepareFixture(f), /active release changed from fixture to next.*Nothing launched/);
  assert.equal(f.readCalls().length, 1);
});
function refused(f, options = {}) {
  assert.throws(() => preflightRun(f.project, 'demo', '', { env: f.env, ...options }), (err) => {
    assert.equal(err.refusal, 'workflow-plugins');
    for (const text of ['hb-read-guard@skills-dir', f.config, 'trust', 'CLAUDE_CONFIG_DIR', 'Commit', 'push', 'archon.workflowPlugins', '[]']) assert.ok(err.message.includes(text), text + ': ' + err.message);
    return true;
  });
}

test('missing, disabled and errored plugins refuse with one useful coded message in the actual Claude folder', () => {
  const f = fixture();
  f.push();
  for (const rows of [[], [{ id: 'hb-read-guard@skills-dir', enabled: false }], [{ id: 'hb-read-guard@skills-dir', enabled: true, errors: ['load failed'] }]]) {
    writeJson(f.response, rows);
    refused(f);
  }
  assert.equal(f.readCalls().length, 3);
  for (const call of f.readCalls()) {
    assert.deepEqual(call.args, ['plugin', 'list', '--json']);
    assert.equal(call.cwd, f.project);
    assert.equal(call.config, f.config);
    assert.equal(call.routing, undefined);
  }
});

test('a legacy release still requires its unprefixed Claude plugin ID', () => {
  const f = fixture();
  f.release.plugins[0].name = 'read-guard';
  f.install(f.project);
  f.push();
  assert.throws(() => preflightRun(f.project, 'demo', '', { env: f.env }), /read-guard \(read-guard@skills-dir\) is missing/);
  writeJson(f.response, [{ id: 'read-guard@skills-dir', enabled: true }]);
  assert.doesNotThrow(() => preflightRun(f.project, 'demo', '', { env: f.env }));
});

test('the default and an ambient Claude folder leave the run environment as it is; only a named folder is added and printed', () => {
  const f = fixture();
  f.push();
  writeJson(f.response, []);
  const ambient = path.join(f.root, 'ambient');
  fs.mkdirSync(ambient);
  const base = { ...f.env };
  delete base.HB_CLAUDE_CONFIG_DIR;
  delete base.CLAUDE_CONFIG_DIR;
  const message = (env) => { try { preflightRun(f.project, 'demo', '', { env }); } catch (err) { assert.equal(err.refusal, 'workflow-plugins'); return err.message; } throw new Error('no refusal'); };
  const fix = message(base);
  // Default folder: the list command gets the run's environment unchanged, so it carries no CLAUDE_CONFIG_DIR and the Anthropic routing stays.
  assert.ok(fix.includes('hb-read-guard@skills-dir') && fix.includes('Commit') && fix.includes('archon.workflowPlugins'));
  assert.ok(!fix.includes('CLAUDE_CONFIG_DIR'), fix);
  // An ambient folder is the person's own: kept as they set it, and named in the fix.
  assert.ok(message({ ...base, CLAUDE_CONFIG_DIR: ambient }).includes('CLAUDE_CONFIG_DIR=' + shellFolder(ambient)));
  const [first, second] = f.readCalls();
  assert.deepEqual([first.hasConfig, first.config, first.routing], [false, undefined, 'https://invalid.test']);
  assert.deepEqual([second.hasConfig, second.config, second.routing], [true, ambient, 'https://invalid.test']);
});

test('uncommitted and unpushed folders refuse against the actual base; pushed files pass', () => {
  const f = fixture();
  writeFile(path.join(f.project, '.claude/skills/guard-dir/SKILL.md'), 'guard\n');
  refused(f);
  git(f.project, 'add', '.claude');
  git(f.project, 'commit', '-qm', 'plugin');
  refused(f);
  git(f.project, 'push', '-q', 'origin', 'main');
  assert.equal(preflightRun(f.project, 'demo', '', { env: f.env }).base, 'main');
  git(f.project, 'checkout', '-qb', 'without-plugin', 'HEAD~1');
  git(f.project, 'push', '-q', 'origin', 'without-plugin');
  assert.throws(() => preflightRun(f.project, 'demo', '', { env: f.env }), /origin\/without-plugin/);
});

test('a linked worktree lists plugins from its main checkout', () => {
  const f = fixture();
  f.push();
  const wt = path.join(f.root, 'worktree');
  git(f.project, 'worktree', 'add', '-q', '--detach', wt);
  f.install(wt);
  preflightRun(wt, 'demo', '', { env: f.env, noWorktree: true });
  assert.equal(f.readCalls()[0].cwd, f.project);
});

test('relative step PATH finds Claude in the linked worktree but lists from the main checkout', { skip: process.platform === 'win32' }, () => {
  const f = fixture();
  const wt = path.join(f.root, 'worktree');
  git(f.project, 'worktree', 'add', '-q', '--detach', wt);
  f.install(wt);
  const stepClaude = path.join(wt, 'bin/claude');
  writeFile(stepClaude, fs.readFileSync(f.script, 'utf8'));
  fs.chmodSync(stepClaude, 0o755);
  const mainClaude = path.join(f.project, 'bin/claude');
  writeFile(mainClaude, fs.readFileSync(f.script, 'utf8').replace(
    "fs.readFileSync(process.env.PLUGIN_RESPONSE, 'utf8')", "'[]'"));
  fs.chmodSync(mainClaude, 0o755);
  preflightRun(wt, 'demo', '', { env: { ...f.env, PATH: './bin:/usr/bin:/bin' }, noWorktree: true });
  assert.deepEqual(f.readCalls().map(({ stub, cwd }) => ({ stub, cwd })), [{ stub: stepClaude, cwd: f.project }]);
});

test('empty or absent requirements and non-Claude steps make no list call; no-worktree skips only the tree', () => {
  for (const args of [{ list: [] }, { list: null }, { provider: 'codex' }]) {
    const f = fixture(args);
    if (args.list === null) { delete f.release.archon.workflowPlugins; f.install(f.project); }
    preflightRun(f.project, 'demo', '', { env: f.env });
    assert.equal(f.readCalls().length, 0);
  }
  const f = fixture();
  preflightRun(f.project, 'demo', '', { env: f.env, noWorktree: true });
  assert.equal(f.readCalls().length, 1);
  writeJson(f.response, []);
  refused(f, { noWorktree: true });
});

test('unreadable lists and missing base refs fail closed, and all failing listed plugins are named', () => {
  const f = fixture();
  f.release.archon.workflowPlugins.push('second');
  f.release.plugins.push({ id: 'second', name: 'other', dir: 'other-dir' });
  f.install(f.project);
  fs.writeFileSync(f.response, 'not JSON');
  assert.throws(() => preflightRun(f.project, 'demo', '', { env: f.env }), /not JSON/);
  writeJson(f.response, {});
  assert.throws(() => preflightRun(f.project, 'demo', '', { env: f.env }), /array/);
  writeJson(f.response, []);
  assert.throws(() => preflightRun(f.project, 'demo', '', { env: f.env }), /other@skills-dir/);
  refused(f, { noWorktree: true, pluginList: () => ({ ok: false, error: new Error('claude ENOENT') }) });
  f.release.archon.workflowPlugins = ['read-guard'];
  f.install(f.project);
  writeJson(f.response, [{ id: 'hb-read-guard@skills-dir', enabled: true }]);
  git(f.project, 'update-ref', '-d', 'refs/remotes/origin/main');
  assert.throws(() => preflightRun(f.project, 'demo', '', { env: f.env }), /origin\/main/);
});

test('preflight report and real CLI print unmet and stop before Archon; prepareRun uses the same guard', () => {
  const f = fixture();
  writeJson(f.response, []);
  const report = preflightReport(f.project, 'demo', { env: f.env, auth: () => ({ claude: true }) });
  assert.equal(report.ok, false);
  assert.ok(report.lines.some((line) => line.startsWith('unmet:') && line.includes('hb-read-guard@skills-dir')));
  const result = cliPreflight(f);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /unmet:.*hb-read-guard@skills-dir/);
  // A real launch must refuse before looking for or starting Archon, not merely in the report.
  assert.throws(() => prepareFixture(f), (err) => err.refusal === 'workflow-plugins');
  assert.ok(!fs.existsSync(path.join(f.project, '.harness/runs.jsonl')));
});

test('the plugin list call ends after a fixed limit and a timeout alone is reported as a retry, not a setup fault', () => {
  const f = fixture();
  f.push();
  const problem = (options) => workflowPluginsProblem(f.project, f.release, f.release.plugins, { base: 'main', env: f.env, ...options })?.message;
  // DH-2216: a list that only timed out says so and that it is checked again, with no trust, per-plugin or commit advice.
  const noSetupAdvice = (message) => {
    for (const advice of ['workspace trust', 'Commit and push', 'missing, disabled or reports errors']) assert.ok(!message.includes(advice), message);
  };
  // The refusal names the 30 s limit when the list result reports a timeout, as run() does for a call that was ended.
  const timedOut = () => ({ ok: false, status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawnSync claude ETIMEDOUT'), { code: 'ETIMEDOUT' }) });
  const message = problem({ list: timedOut });
  assert.match(message, /^Workflow plugins are not ready: claude plugin list --json is unreadable: timed out after 30 s\. /);
  assert.match(message, /checks again/);
  assert.ok(pluginListTimedOut(message), message);
  noSetupAdvice(message);
  assert.ok(message.includes('Claude config folder: ' + f.config + '.') && message.endsWith('Or opt out with archon.workflowPlugins: []. Nothing launched.'), message);
  assert.throws(() => preflightRun(f.project, 'demo', '', { env: f.env, pluginList: timedOut }), (err) => err.refusal === 'workflow-plugins' && err.message.includes('timed out after 30 s'));
  // A Claude CLI that never answers is ended at the limit instead of blocking, and gets the same retry message.
  const stalled = problem({ env: { ...f.env, PLUGIN_STALL_MS: '20000' }, timeoutMs: 300 });
  assert.match(stalled, /claude plugin list --json is unreadable: timed out after 0\.3 s\. /);
  noSetupAdvice(stalled);
  // A timeout beside a folder missing from the base is today's refusal with today's advice.
  const withFolder = problem({ list: timedOut, base: 'main', baseRef: 'origin/main~1' });
  assert.ok(withFolder.includes('Commit and push') && !pluginListTimedOut(withFolder), withFolder);
});

test('a list unreadable for another reason keeps the trust and commit advice of before', () => {
  const f = fixture();
  f.push();
  const checkout = git(f.project, 'rev-parse', '--show-toplevel');
  const notTrusted = () => ({ ok: false, status: 1, stdout: '', stderr: 'workspace not trusted' });
  const message = workflowPluginsProblem(f.project, f.release, f.release.plugins, { base: 'main', env: f.env, list: notTrusted }).message;
  assert.equal(message, 'Workflow plugins are not ready: claude plugin list --json is unreadable: workspace not trusted; '
    + 'read-guard (hb-read-guard@skills-dir) is missing, disabled or reports errors. Claude config folder: ' + f.config + '. '
    + 'Accept Claude Code workspace trust once in the main checkout ' + JSON.stringify(checkout) + ' under this folder: start '
    + 'CLAUDE_CONFIG_DIR=' + shellFolder(f.config) + ' claude there and accept its trust dialog. '
    + 'Commit and push .claude/skills/guard-dir/ to the run base branch "main". '
    + 'Or opt out with archon.workflowPlugins: []. Nothing launched.');
});

test('an unusable Claude config folder is printed once by the preflight', () => {
  const f = fixture();
  f.push();
  const missing = path.join(f.root, 'no such Claude folder');
  const report = preflightReport(f.project, 'demo', { env: { ...f.env, HB_CLAUDE_CONFIG_DIR: missing }, auth: () => ({ claude: true }) });
  assert.equal(report.ok, false);
  const unmet = report.lines.join('\n').split('\n').filter((line) => line.startsWith('unmet:'));
  assert.equal(unmet.length, 1, unmet.join('\n'));
  assert.ok(unmet[0].includes('HB_CLAUDE_CONFIG_DIR is ' + missing + ', which does not exist'), unmet[0]);
});

for (const [name, provider, installed, enabled] of [
  ['Codex-only variant', 'codex', true, false],
  ['variant-only guard', 'claude', false, false],
  ['variant account', 'claude', true, true],
]) test(name + ' controls plugin readiness in CLI preflight and launch preparation', t => {
  const f = fixture(installed ? {} : { nodes: '  - id: work\n    prompt: plan\n' });
  f.push();
  const folder = path.join(f.root, 'selected');
  const rel = path.join(f.project, '.harness/releases/fixture');
  const codex = provider === 'codex';
  const model = { provider, model: codex ? 'gpt-5' : 'opus', effort: 'high' };
  const file = variantFile(rel, 'chosen', 'demo');
  const text = variant(model);
  writeFile(file, codex ? text : text.replace('prompt: plan', 'prompt: plan\n    plugins: [hb-read-guard@skills-dir]'));
  if (codex) {
    writeJson(path.join(folder, 'auth.json'), { tokens: { account_id: 'fixture', access_token: 'synthetic' } });
    writeFile(f.codex, `#!/usr/bin/env node
if (process.argv.slice(2).join(' ') !== 'login status') process.exit(1);
console.log('Logged in using ChatGPT');`);
  } else writeJson(path.join(folder, '.claude.json'), { oauthAccount: { accountUuid: 'fixture' } });
  if (enabled) f.env.ENABLED_FOLDER = folder;
  else writeJson(f.response, []);
  f.release.gates = { demo: ['final-gate'] };
  f.release.sessions = { demo: {} };
  f.release.providerProfiles = { runtime: 'profile-selection', failover: false, profiles: [{
    id: 'chosen', modelClass: 'chosen', providers: [provider], variants: { demo: hashFile(file) },
    accounts: codex ? { codex: { codexHome: folder } } : { claude: { claudeConfigDir: folder } },
    efforts: { demo: { plan: model.effort } }, models: { demo: { plan: model } },
    gates: f.release.gates, sessions: f.release.sessions, stepCaps: {},
  }] };
  writeJson(path.join(rel, 'provider-profiles.json'), f.release.providerProfiles);
  f.install(f.project);
  const result = cliPreflight(f, ...enabled ? [] : ['--profile', 'chosen']);
  const lists = () => f.readCalls().filter(c => c.args[0] === 'plugin').map(c => [c.args, c.config]);
  t.diagnostic(result.stdout.split('\n').filter(line => /^(step plan|launch checks|unmet:)/.test(line)).map(line => line.split('. Claude config folder')[0]).join('\n'));
  const cliCalls = lists();
  let launch;
  try { prepareFixture(f, enabled ? {} : { profile: 'chosen' }); }
  catch (err) { launch = err; }
  const expected = codex ? [] : [[['plugin', 'list', '--json'], folder]];
  const missing = !codex && !enabled;
  assert.deepEqual({
    exit: result.status, unmet: /unmet:.*hb-read-guard@skills-dir/.test(result.stdout),
    launch: launch?.refusal === 'workflow-plugins' ? launch.workflowPluginName : /pins no Archon tool/.test(launch?.message),
    cliCalls, launchCalls: lists().slice(cliCalls.length),
  }, { exit: missing ? 1 : 0, unmet: missing, launch: missing ? 'hb-read-guard' : true,
    cliCalls: expected, launchCalls: expected }, result.stdout + result.stderr + launch?.message);
});

test('a profile selecting the default Claude folder gets the same trust command as its probe', () => {
  const configDir = path.join(process.env.HOME, '.claude');
  fs.mkdirSync(configDir, { recursive: true });
  const selection = {
    configDir, accounts: [{ provider: 'claude', mode: 'config-dir', reference: configDir }],
    profile: { models: { demo: { plan: { provider: 'claude', model: 'opus' } } } },
  };
  let probe;
  const { message } = workflowPluginsProblem(TEST_TMP, {}, [{ id: 'read-guard', name: 'hb-read-guard', dir: 'guard-dir' }], {
    selection, noWorktree: true, env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(TEST_TMP, 'ambient') },
    list: (_, env) => { probe = env; return { ok: true, stdout: '[]' }; },
  });
  assert.equal('CLAUDE_CONFIG_DIR' in probe, false);
  assert.match(message, /start claude there and accept its trust dialog/);
  assert.match(message, /with CLAUDE_CONFIG_DIR unset/);
});
