import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { parseArgs } from 'node:util';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { workflowSteps } from '../src/run-effort.mjs';
import { readRunInput } from '../src/run-preflight.mjs';
import { buildRelease, builderIdentity, estimateFromCosts } from '../src/build.mjs';
import { agentAuth } from '../src/doctor.mjs';
import { importHost } from '../src/host.mjs';
import { LIMITS_FILE } from '../src/limits.mjs';
import { OLD_WORKFLOW_LAYOUT, WORKFLOW_LAYOUT } from '../src/names.mjs';
import { codexState } from '../src/profile-status.mjs';
import { treeHash, writeFile, writeJson } from '../src/util.mjs';
import { hbHere } from './hb-here.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { fixtures, git, makeProject, makeReady, refine, task } from './backlog-helpers.mjs';
import { gateWorkflow, installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows, sealRelease } from './release-fixture.mjs';
import { publishStandInState, standInSource } from './archon-stand-in.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { aiPrograms } from './ai-programs.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const REPO = path.resolve(import.meta.dirname, '..');
const plat = `${process.platform}-${process.arch}`;
const accessibleState = process.platform === 'win32' ? 'unknown' : 'writable';
const RELEASE = 'dev-harness-1.0.0';

// Two renderings of the same one-node workflow: a mapped release writes provider/model next to the node, an unmapped
// one leaves only the file's top level, which Archon applies to every node.
const MAPPED = `name: demo
nodes:
  - id: plan
    provider: claude
    model: claude-sonnet-5-5
    effort: high
    prompt: plan it
  - id: write
    provider: codex
    model: gpt-5-codex
    prompt: write it
  - id: check
    provider: claude
    model: deepseek-flash
    prompt: check it
`;
const UNMAPPED = `name: demo
provider: codex
model: gpt-5-codex
nodes:
  - id: only
    prompt: go
`;
const DEEPSEEK = `name: demo
nodes:
  - id: think
    provider: claude
    model: deepseek-flash
    prompt: think
`;
// DH-786/DH-949: a capped Claude step, an uncapped Claude loop, Codex rounds and a Pi step; and a workflow whose AI steps are all capped.
const SPEND_GAP = `name: demo
nodes:
  - id: plan
    provider: claude
    model: claude-sonnet-5-5
    maxBudgetUsd: 10
    prompt: plan it
  - id: implement
    provider: claude
    model: claude-sonnet-5-5
    loop:
      prompt: build it
      until: DONE
      max_iterations: 3
  - id: review
    provider: codex
    model: gpt-5-codex
    prompt: review it
  - id: review-r2
    provider: codex
    model: gpt-5-codex
    prompt: review it again
  - id: polish
    provider: pi
    model: openai/gpt-5
    prompt: polish it
`;
const PI_ONLY = `name: demo
nodes:
  - id: write
    provider: pi
    model: openai/gpt-5
    prompt: write it
`;
const ALL_CAPPED = `name: demo
nodes:
  - id: plan
    provider: claude
    model: claude-sonnet-5-5
    maxBudgetUsd: 10
    prompt: plan it
  - id: review
    provider: claude
    model: claude-sonnet-5-5
    maxBudgetUsd: 10
    prompt: review it
`;
const NO_AI = `name: demo
nodes:
  - id: gather
    bash: echo hi
`;
// DH-2626: the only model step runs a saved command, on the provider and model of the workflow's top level.
const SAVED = `name: demo
provider: claude
model: sonnet
nodes:
  - id: review
    command: my-review
`;
const ESTIMATE = {
  label: 'estimate',
  source: 'docs/costs.md',
  workflows: { demo: { runs: 3, seconds: 930, usd: 7.33 }, solo: { runs: 1, seconds: 60, usd: 1.5 } },
  classes: { S: { tasks: 20, seconds: 1860, usd: 7.33 } },
};
function stubShow(w, data) {
  const calls = path.join(w.root, 'calls');
  writeFile(path.join(w.project, '.harness/bin/task.mjs'), `
    import fs from 'node:fs';
    import assert from 'node:assert/strict';
    fs.appendFileSync(${JSON.stringify(calls)}, 'show\\n');
    assert.deepEqual(process.argv.slice(2), ['show', 'DH-1', '--json']);
    console.log(JSON.stringify(${JSON.stringify({ id: 'DH-1', size: { class: 'S' }, ...data })}));
  `);
  return calls;
}

const role = (holder, proof = null) => ({ holder, actors: [holder], via: { [holder]: proof } });

function world({ yaml = MAPPED, estimate = ESTIMATE, tools = {}, agents = ['codex'], limits } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'preflight-'));
  const project = path.join(root, 'project');
  const home = path.join(root, 'home');
  const release = { id: RELEASE, agents, skills: {}, components: {}, tools, ...(estimate === undefined ? {} : { estimate }) };
  writeJson(path.join(project, `.harness/releases/${RELEASE}/release.json`), release);
  // Built by this hb, as hb apply records it, so hb's release check stays silent.
  writeJson(path.join(project, '.harness/active.json'), { release: RELEASE, builder: builderIdentity() });
  if (limits) writeJson(path.join(project, `.harness/releases/${RELEASE}`, LIMITS_FILE), limits);
  sealRelease(path.join(project, `.harness/releases/${RELEASE}`));
  writeFile(path.join(project, '.archon/workflows/hornbook/demo/demo.yaml'), yaml);
  return { root, project, home, release };
}

const lines = (result) => result.stdout.trim().split(/\r?\n/);
const authStub = path.join(TEST_TMP, 'auth-stub.cjs');
writeFile(authStub, `
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const access = fs.accessSync;
fs.accessSync = (dir, mode) => {
  if (process.env.HB_TEST_PROBES && mode & fs.constants.W_OK) {
    const state = path.join(process.env.HOME, '.codex');
    fs.appendFileSync(process.env.HB_TEST_PROBES, dir === state ? 'state\\n' : 'other folder\\n');
    if (dir === state && process.env.HB_TEST_DENY) throw Object.assign(new Error('fixture'), { code: 'EROFS' });
  }
  return access(dir, mode);
};
const original = cp.spawnSync;
cp.spawnSync = function spawnSync(file, args, options) {
  if (!options?.env?.HB_TEST_LOGIN && ((file === 'claude' && args.join(' ') === 'auth status') ||
      (file === 'codex' && args.join(' ') === 'login status'))) {
    if (options.env.HB_TEST_PROBES) {
      fs.appendFileSync(options.env.HB_TEST_PROBES, file + ' ' + args.join(' ') + '\\n');
      if (file === 'codex' && !options.env.CODEX_HOME) return { status: 0, stdout: '', stderr: 'Logged in using ChatGPT (private detail)' };
    }
    if (process.env.HB_TEST_SIGNED_IN) return { status: 0, stdout: file === 'claude' ? '{"loggedIn":true}' : 'Logged in', stderr: '' };
    return { status: 1, stdout: '', stderr: '' };
  }
  return original.call(this, file, args, options);
};
require('node:module').syncBuiltinESMExports();
`);
// The stand-in answers in this process too, so no preflight that runs here asks the machine's real programs.
createRequire(import.meta.url)(authStub);
const caseEnv = (w, env) => ({
  // The fixture has neither the parent run's claim nor its integration branch.
  HB_PUMP_CLAIM_RECEIPT: undefined, HB_INTEGRATION_BRANCH: undefined, HB_HOME: w.home, ...env,
  NODE_OPTIONS: [env.NODE_OPTIONS ?? process.env.NODE_OPTIONS, `--require="${authStub.replaceAll('\\', '/')}"`].filter(Boolean).join(' '),
});
const cli = (w, args, env = {}) => spawnSync(process.execPath, [CLI, 'run', ...args, '--project', w.project], {
  cwd: TEST_TMP, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...caseEnv(w, env) },
});
// The same words for a --preflight, answered by this checkout's hb in this process. Only a start shows a network call.
const [flag, text] = [{ type: 'boolean' }, { type: 'string' }];
const here = (w, args, env = {}) => {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { preflight: flag, 'no-worktree': flag, task: text, subject: text, head: text, as: text } });
  return hbHere(REPO, { args: positionals, opts: values, project: w.project, cwd: TEST_TMP, env: caseEnv(w, env) });
};

test('workflowSteps reads a mapped release per node and falls back to the unmapped top level', () => {
  assert.deepEqual(workflowSteps(world({ yaml: MAPPED }).project, 'demo'), [
    { node: 'plan', provider: 'claude', model: 'claude-sonnet-5-5', loop: false, capped: false },
    { node: 'write', provider: 'codex', model: 'gpt-5-codex', loop: false, capped: false },
    { node: 'check', provider: 'claude', model: 'deepseek-flash', loop: false, capped: false },
  ]);
  assert.deepEqual(workflowSteps(world({ yaml: UNMAPPED }).project, 'demo'), [{ node: 'only', provider: 'codex', model: 'gpt-5-codex', loop: false, capped: false }]);
});

test('AC 9: a mapped release names every AI step provider and the sign-in or key it needs, and reports when one is absent', (t) => {
  const w = world({ yaml: MAPPED });
  const override = path.join(w.root, 'state');
  fs.mkdirSync(override);
  const env = { CODEX_HOME: w.home, CODEX_SQLITE_HOME: override, DEEPSEEK_API_KEY: 'key' };
  const report = () => preflightReport(w.project, 'demo', { env, auth: () => ({ claude: true, codex: true }) });
  const ready = report();
  assert.equal(ready.ok, true);
  assert.ok(ready.lines.includes('step plan: claude/claude-sonnet-5-5; Claude login present'));
  assert.ok(ready.lines.includes(`Codex state directory: ${accessibleState}`), ready.lines.join('\n'));
  assert.ok(ready.lines.includes('step write: codex/gpt-5-codex; local Codex login present'));
  assert.ok(ready.lines.includes('step check: claude/deepseek-flash; DEEPSEEK_API_KEY present'));
  assert.ok(ready.lines.includes('launch checks: Archon run-state checks unknown without an Archon process'));

  const stat = fs.statSync;
  const blocked = t.mock.method(fs, 'statSync', (dir, ...args) => {
    if (dir === override) throw Object.assign(new Error('cannot traverse parent'), { code: 'EACCES' });
    return stat(dir, ...args);
  });
  const denied = report();
  blocked.mock.restore();
  assert.equal(denied.ok, true);
  assert.ok(denied.lines.includes('warning: Codex state directory: unwritable. Ask the operator to provide writable state for this profile.'), denied.lines.join('\n'));

  const config = path.join(w.home, 'config.toml');
  writeFile(config, `sqlite_home = '${w.home}'\n[features]\nexample = true\n`);
  const access = fs.accessSync;
  const targets = [];
  t.mock.method(fs, 'accessSync', (dir, mode) => {
    if (mode & fs.constants.W_OK) {
      targets.push(dir);
      throw Object.assign(new Error('private detail'), { code: 'EIO' });
    }
    return access(dir, mode);
  });
  const unknown = report();
  assert.equal(unknown.ok, true);
  assert.ok(unknown.lines.includes('Codex state directory: unknown'));
  assert.doesNotMatch(unknown.lines.join('\n'), /private detail|unwritable/);
  writeFile(config, 'sqlite_home = "relative"\n');
  assert.ok(report().lines.includes('Codex state directory: unknown'));
  writeFile(config, `sqlite_home = ${JSON.stringify(override)}\nsqlite_home = ${JSON.stringify(w.home)}\n`);
  assert.ok(report().lines.includes('Codex state directory: unknown'));
  writeFile(config, '# No home override\n');
  // An untrusted checkout must not redirect a configuration read to another folder.
  fs.symlinkSync(override, path.join(w.project, '.codex'), 'junction');
  assert.ok(report().lines.includes('Codex state directory: unknown'));
  assert.deepEqual(targets, [w.home], 'only a known absolute setting overrides the environment');

  const absent = preflightReport(w.project, 'demo', { env: { CODEX_HOME: w.home }, auth: () => ({ claude: false, codex: false }) });
  assert.equal(absent.ok, false);
  assert.ok(absent.lines.includes('unmet: Claude login is missing; run claude auth login'));
  assert.ok(absent.lines.includes('unmet: local Codex login is missing or unconfirmed; run codex login for this profile'));
  assert.ok(absent.lines.includes('unmet: DEEPSEEK_API_KEY is missing; set DEEPSEEK_API_KEY in the environment, not in a file'));

  const roles = {
    coordinator: role('codex:lead'),
    po: { holder: 'human:po', actors: ['human:po', 'codex:delegate'], via: { 'human:po': null, 'codex:delegate': 'receipts/DH-1/20260101T000000000Z-delegation-abcd1234.json' } },
    owner: role('claude:owner'), implementer: role('pool:agents'),
  };
  const roleSources = {
    coordinator: { source: 'flag', value: 'codex:lead' }, po: { source: 'flag', value: 'human:po' },
    owner: { source: 'default', value: 'claude:owner' }, implementer: { source: 'default', value: 'pool:agents' },
  };
  const calls = stubShow(w, { roles, roleSources });
  const result = cli(w, ['demo', '--task', 'DH-1', '--as', 'human:test', '--no-worktree', '--preflight', '--json'], {
    HOME: w.home, USERPROFILE: w.home, CODEX_HOME: path.join(w.home, '.codex'), CLAUDE_CONFIG_DIR: path.join(w.home, '.claude'),
    HB_TEST_SIGNED_IN: '1', HB_SIGN_IN_CHECK: '', CLAUDE_BIN_PATH: '', DEEPSEEK_API_KEY: 'test-key',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const taskReport = JSON.parse(result.stdout);
  assert.equal(taskReport.ok, true);
  assert.equal(fs.readFileSync(calls, 'utf8'), 'show\n');
  const steps = (r) => r.lines.filter((l) => l.startsWith('step '));
  assert.deepEqual(steps(taskReport), steps(ready));
  const output = taskReport.lines.join('\n');
  assert.match(output, /^coordinator: codex:lead .*--coordinator/m);
  assert.match(output, /^product owner \(PO\): human:po .*codex:delegate.*--po/m);
  assert.match(output, /^acceptance owner: claude:owner .*default/m);
  assert.match(output, /^implementer: pool:agents .*default/m);
  assert.match(output, /role hosts and step providers are independent.*hb task new --owner.*hb task role-default owner=/i);
});

test('Windows Codex state stays unknown without creating a directory that cannot be removed', (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  t.after(() => Object.defineProperty(process, 'platform', platform));
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.mock.method(path, 'isAbsolute', path.win32.isAbsolute);
  t.mock.method(fs, 'lstatSync', () => undefined);
  t.mock.method(fs, 'statSync', () => ({ isDirectory: () => true }));
  const access = t.mock.method(fs, 'accessSync', () => {});
  const create = t.mock.method(fs, 'mkdtempSync', (prefix) => prefix + 'fixture');
  t.mock.method(fs, 'rmdirSync', () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); });
  assert.equal(codexState('C:/project', { CODEX_HOME: 'C:/codex' }), 'unknown');
  assert.deepEqual(access.mock.calls.map((call) => call.arguments), [['C:/codex', fs.constants.W_OK | fs.constants.X_OK]]);
  assert.equal(create.mock.callCount(), 0);
});

test('AC 9: an unmapped release takes each step provider from the file top level', async () => {
  const w = world({ yaml: UNMAPPED });
  const state = path.join(w.home, '.codex');
  writeFile(path.join(state, 'state_5.sqlite'), 'untouched');
  const probes = path.join(TEST_TMP, 'codex-probes');
  const shim = path.join(w.root, 'probe.cjs');
  writeFile(shim, PROBE);
  const env = {
    // Keep hb's ordinary identity cache and project registry outside the provider and project snapshot.
    HB_HOME: path.join(TEST_TMP, 'cli-store'), HOME: w.home, USERPROFILE: w.home, CODEX_HOME: undefined, CODEX_SQLITE_HOME: undefined, HB_SIGN_IN_CHECK: '',
    ARCHON_HOME: path.join(w.root, 'archon'), HB_TEST_PROBES: probes,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require "${shim.replaceAll('\\', '/')}"`].filter(Boolean).join(' '),
    HB_ARCHON_MARKER: path.join(w.root, 'started'), HB_FETCH_LOG: path.join(w.root, 'fetch.log'),
  };
  const snapshot = () => [fs.readdirSync(w.root, { recursive: true }).sort(), treeHash(w.root),
    process.env.HOME, process.env.USERPROFILE, process.env.CODEX_HOME, process.env.CODEX_SQLITE_HOME];
  const before = snapshot();
  const args = ['demo', '--no-worktree', '--preflight'];
  const results = [];
  for (const deny of [undefined, '1']) {
    const settings = { ...env, HB_TEST_DENY: deny };
    writeFile(probes, '');
    const result = cli(w, [...args, '--json'], settings);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.ok, true);
    assert.deepEqual(snapshot(), before);
    const calls = fs.readFileSync(probes, 'utf8').trim().split('\n').sort();
    const plain = await here(w, args, settings);
    assert.equal(plain.status, result.status, plain.stderr);
    assert.deepEqual(lines(plain), report.lines);
    assert.deepEqual(snapshot(), before);
    results.push({ calls, report });
  }
  for (const { calls, report } of results) {
    assert.deepEqual(calls, ['codex login status', 'state'], JSON.stringify(results));
    assert.ok(report.lines.includes('step only: codex/gpt-5-codex; local Codex login present'));
    assert.ok(report.lines.includes('Codex network: untested'));
    assert.doesNotMatch(report.lines.join('\n'), /Claude login|private detail/);
  }
  assert.ok(results[0].report.lines.includes(`Codex state directory: ${accessibleState}`));
  assert.ok(results[1].report.lines.includes('warning: Codex state directory: unwritable. Ask the operator to provide writable state for this profile.'));
  const absent = preflightReport(w.project, 'demo', { env: { HOME: w.home, USERPROFILE: w.home }, auth: agentAuth });
  assert.equal(absent.ok, false);
  assert.ok(absent.lines.includes('unmet: local Codex login is missing or unconfirmed; run codex login for this profile'));
});

test('AC 9: a workflow with no AI step reports none and needs no sign-in', (t) => {
  const w = world({ yaml: NO_AI });
  fs.mkdirSync(w.home);
  const probes = path.join(w.root, 'probes');
  const access = t.mock.method(fs, 'accessSync');
  const report = preflightReport(w.project, 'demo', { env: { CODEX_HOME: w.home, HB_TEST_PROBES: probes }, auth: agentAuth });
  assert.equal(report.ok, true);
  assert.ok(report.lines.includes('steps: none; this workflow has no AI step that needs a sign-in or key'));
  assert.deepEqual(access.mock.calls.filter(({ arguments: [, mode] }) => mode & fs.constants.W_OK), []);
  assert.equal(fs.existsSync(probes) ? fs.readFileSync(probes, 'utf8') : '', '');
});

test('DH-2626: a step that runs a saved command is listed with its model and the sign-in it needs, and is never called free', () => {
  const w = world({ yaml: SAVED });
  const absent = preflightReport(w.project, 'demo', { env: {}, auth: () => ({ claude: false }) });
  assert.ok(absent.lines.includes('step review: claude/sonnet; Claude login missing'), absent.lines.join('\n'));
  assert.equal(absent.ok, false);
  assert.ok(absent.lines.includes('unmet: Claude login is missing; run claude auth login'));
  assert.equal(absent.lines.some((line) => line.includes('uses no model')), false);
  assert.ok(absent.lines.includes('estimate: demo about 16m per run, about $7.33 per run (sample: 3 completed runs; source: docs/costs.md)'));
  const own = world({ yaml: `${SAVED}    provider: codex\n    model: gpt-5-codex\n` });
  const ready = preflightReport(own.project, 'demo', { env: {}, auth: () => ({ codex: true }) });
  assert.equal(ready.ok, true, ready.lines.join('\n'));
  assert.ok(ready.lines.includes('step review: codex/gpt-5-codex; local Codex login present'), 'the lines of the step win over the top level');
});

test('DH-2626: a saved command with no provider named anywhere passes, and hb says it cannot check its sign-in', () => {
  const alone = 'name: demo\nnodes:\n  - id: review\n    command: my-review\n';
  for (const yaml of [alone, `${alone}  - id: plan\n    provider: claude\n    model: sonnet\n    prompt: plan it\n`]) {
    const report = preflightReport(world({ yaml }).project, 'demo', { env: {}, auth: () => ({ claude: true }) });
    const text = report.lines.join('\n');
    assert.equal(report.ok, true, text);
    assert.match(text, /^step review: .*hb cannot check its sign-in/m);
    assert.doesNotMatch(text, /unknown sign-in|uses no model|^unmet:/m);
    assert.equal(report.lines.includes('step plan: claude/sonnet; Claude login present'), yaml !== alone);
  }
});

test('AC 11: the worktree statement names the default and the --no-worktree request', () => {
  const w = world({ yaml: NO_AI });
  const report = preflightReport(w.project, 'demo', {});
  assert.ok(report.lines.includes('worktree: the run uses its own git worktree; the current checkout is left unchanged'));
  const plain = preflightReport(w.project, 'demo', { noWorktree: true });
  assert.ok(plain.lines.includes('worktree: --no-worktree was requested; the run works in the current checkout, which it may change'));
});

test('AC 10: the estimate is labelled, names its source and sample, and a task preflight adds its class', () => {
  const w = world({ yaml: UNMAPPED, estimate: ESTIMATE });
  const calls = stubShow(w, {});
  const report = preflightReport(w.project, 'demo', {});
  assert.equal(fs.existsSync(calls), false);
  assert.ok(report.lines.includes('estimate: demo about 16m per run, about $7.33 per run (sample: 3 completed runs; source: docs/costs.md)'));
  const withTask = preflightReport(w.project, 'demo', { task: 'DH-1', actor: 'human:test' });
  assert.ok(withTask.lines.includes('preflight demo for DH-1'));
  assert.ok(withTask.lines.includes('estimate: task class S about 31m per task, about $7.33 per task over all its runs, not this run (sample: 20 tasks; source: docs/costs.md)'));
  assert.ok(withTask.lines.includes('acceptance owner: unavailable'));
  stubShow(w, { roles: { owner: role('claude:old') } });
  const legacy = preflightReport(w.project, 'demo', { task: 'DH-1', actor: 'human:test' });
  assert.match(legacy.lines.join('\n'), /^acceptance owner: claude:old .*origin unknown/m);
  stubShow(w, {
    roles: { owner: role('codex:new', 'receipts/DH-1/20260101T000000000Z-handover-abcd1234.json'), po: role('human:now') },
    roleSources: { owner: { source: 'default', value: 'claude:old' }, po: { source: 'flag', value: 'human:first' } },
  });
  const moved = preflightReport(w.project, 'demo', { task: 'DH-1', actor: 'human:test' }).lines.join('\n');
  assert.match(moved, /^acceptance owner: codex:new .*handover.*default.*claude:old/m);
  assert.match(moved, /^product owner \(PO\): human:now .*--po.*human:first/m);
  assert.doesNotMatch(moved, /^product owner .*handover/m);
});

test('DH-2569: the preflight of a workflow with no AI step shows no price for the run and says it uses no model', () => {
  const w = world({ yaml: NO_AI, estimate: ESTIMATE });
  assert.deepEqual(preflightReport(w.project, 'demo', {}).lines.filter((line) => line.startsWith('estimate:')), [
    'estimate: demo about 16m per run (sample: 3 completed runs; source: docs/costs.md)',
    'estimate: demo uses no model, so it has no model cost; what its project checks cost outside hb is unknown',
  ]);
});

test('AC 10: a DeepSeek release prints no USD figure, and a release without evidence says so instead of a number', () => {
  const w = world({ yaml: DEEPSEEK, estimate: ESTIMATE });
  const report = preflightReport(w.project, 'demo', { env: { DEEPSEEK_API_KEY: 'key' }, auth: () => ({}) });
  assert.ok(report.lines.includes('estimate: demo about 16m per run (sample: 3 completed runs; source: docs/costs.md)'));
  assert.ok(report.lines.includes('estimate: no USD figure is shown because this release runs its AI steps on DeepSeek'));
  assert.equal(report.lines.some((line) => line.startsWith('estimate:') && line.includes('$')), false);

  const old = world({ yaml: NO_AI, estimate: null });
  assert.ok(preflightReport(old.project, 'demo', {}).lines.includes('estimate: no estimate is available for this release; original evidence is unavailable'));
  const empty = world({ yaml: NO_AI, estimate: { label: 'estimate', source: 'docs/costs.md', workflows: {}, classes: {} } });
  assert.ok(preflightReport(empty.project, 'demo', {}).lines.includes('estimate: no estimate is available for workflow demo'));
});

test('DH-786: a preflight names every AI step with no dollar cap inside it, once, with the limits that bind only after it', () => {
  const w = world({ yaml: SPEND_GAP, limits: { runUsd: 12.5, runTokens: 1000000 } });
  const spend = preflightReport(w.project, 'demo', { env: {}, auth: () => ({}) }).lines.filter((line) => line.startsWith('spend:'));
  assert.deepEqual(spend, ["spend: no dollar cap inside step implement (loop on claude), review (codex), polish (pi); hb reads a step's spend only when it ends, so one such step can take a run past its limits of $12.50 and 1000000 tokens by its whole cost (USD limits count provider-reported charges, and a DeepSeek step at its table price; a subscription login's list-price estimate counts only with limits.countEstimates; Codex reports tokens only; Pi reports cost from its price list, or $0 without prices); worst case: no ceiling"]);
  const unmarked = world({ yaml: SPEND_GAP });
  assert.match(preflightReport(unmarked.project, 'demo', { env: {}, auth: () => ({}) }).lines.find((line) => line.startsWith('spend:')), /limits of \$30\.00 and 400000000 tokens by/, 'a release without a limits file shows the defaults');
});

test('DH-949: a Pi-only preflight names its uncapped step and configured limits', () => {
  const w = world({ yaml: PI_ONLY, limits: { runUsd: 12.5, runTokens: 1000000 } });
  const spend = preflightReport(w.project, 'demo', { env: {}, auth: () => ({}) }).lines.filter((line) => line.startsWith('spend:'));
  assert.deepEqual(spend, ["spend: no dollar cap inside step write (pi); hb reads a step's spend only when it ends, so one such step can take a run past its limits of $12.50 and 1000000 tokens by its whole cost (USD limits count provider-reported charges, and a DeepSeek step at its table price; a subscription login's list-price estimate counts only with limits.countEstimates; Codex reports tokens only; Pi reports cost from its price list, or $0 without prices); worst case: no ceiling"]);
});

test('DH-786: no spend line when every AI step is a capped Claude step, or when a workflow has no AI step', () => {
  for (const yaml of [ALL_CAPPED, NO_AI]) {
    const w = world({ yaml });
    assert.deepEqual(preflightReport(w.project, 'demo', { env: { DEEPSEEK_API_KEY: 'key' }, auth: () => ({ claude: true }) }).lines.filter((line) => line.startsWith('spend:')), []);
  }
});

// DH-1223: a DeepSeek step has no in-step cap, and its table price is what the run limits count.
test('the spend line names a DeepSeek step and says it counts at its table price', () => {
  const w = world({ yaml: DEEPSEEK });
  const spend = preflightReport(w.project, 'demo', { env: { DEEPSEEK_API_KEY: 'key' }, auth: () => ({ claude: true }) }).lines.filter((line) => line.startsWith('spend:'));
  assert.equal(spend.length, 1);
  assert.match(spend[0], /^spend: no dollar cap inside step think \(claude\); .*a DeepSeek step at its table price.*worst case: no ceiling$/);
});

test('estimateFromCosts means completed runs and classes, and gives no USD mean when a sampled run has none', () => {
  const text = [
    '## Per run',
    '',
    '| Run | Started | Workflow | Task | Status | Time | Input | Cached | Non-cached | Output | USD |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
    '| r1 | x | hornbook-task | DH-1 | completed | 15m | 1 | 0 | 1 | 1 | $7.33 |',
    '| r2 | x | hornbook-task | DH-2 | completed | 1h 15m | 1 | 0 | 1 | 1 | – |',
    '| r3 | x | hornbook-task | DH-3 | failed | 2h | 1 | 0 | 1 | 1 | $1.00 |',
    '| r4 | x | hornbook-groom | DH-1 | completed | 30m | 1 | 0 | 1 | 1 | $1.00 |',
    '| r5 | x | hornbook-groom | DH-2 | completed | 1h 00m | 1 | 0 | 1 | 1 | $3.00 |',
    '',
    '## Size per class',
    '',
    '| Class | Tasks | Run text | Files | Lines | Runs | Time | Non-cached | USD |',
    '|---|---|---|---|---|---|---|---|---|',
    '| S | 20 | x | 1 | 1 | 20 | 31m | 1 | $7.33 |',
    '| M | 0 | x | 1 | 1 | 0 | 1h | 1 | – |',
  ].join('\n');
  assert.deepEqual(estimateFromCosts(text), {
    label: 'estimate',
    source: 'docs/costs.md',
    workflows: {
      'hornbook-task': { runs: 2, seconds: 2700, usd: null },
      'hornbook-groom': { runs: 2, seconds: 2700, usd: 2 },
    },
    classes: { S: { tasks: 20, seconds: 1860, usd: 7.33 } },
  });
});

test('AC 10: a release built by this change carries the estimate that docs/costs.md supports', async () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'preflight-build-'));
  writeJson(path.join(root, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: [], archon: { provider: 'codex', model: 'm', effort: 'low' }, checks: { ok: 'node -e 0' },
    components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(REPO, 'components/policy') } } },
  });
  const built = await buildRelease(root, { outDir: path.join(root, 'out') });
  const release = JSON.parse(fs.readFileSync(path.join(built.dir, 'release.json'), 'utf8'));
  const costs = path.join(REPO, 'docs/costs.md');
  assert.deepEqual(release.estimate, estimateFromCosts(fs.existsSync(costs) ? fs.readFileSync(costs, 'utf8') : ''));
  assert.equal(release.estimate.label, 'estimate');
  assert.equal(release.estimate.source, 'docs/costs.md');
});

// The shim runs in every Node process the CLI starts. It marks one started from the pinned Archon tool, and records a
// fetch from the CLI itself; a preflight must cause neither.
const PROBE = `
const fs = require('node:fs');
const norm = (p) => String(p ?? '').replaceAll('\\\\', '/');
if (norm(process.argv0).includes('/tools/archon/')) fs.writeFileSync(process.env.HB_ARCHON_MARKER, 'started');
if (norm(process.argv[1]).endsWith('/bin/hb.mjs')) {
  globalThis.fetch = async (url) => {
    fs.appendFileSync(process.env.HB_FETCH_LOG, String(url) + '\\n');
    return { ok: false, status: 500, headers: { get: () => null } };
  };
}
`;

test('AC 12: a preflight, including one that reports a missing requirement, starts no Archon, writes no run record and fetches nothing', () => {
  const exe = path.basename(process.execPath);
  const archon = { version: '9.9.9', repo: 'archon/archon', tag: 'v9.9.9', assets: { [plat]: { name: exe, sha256: '' } }, bin: { [plat]: exe } };
  const w = world({ yaml: DEEPSEEK, tools: { archon } });
  const installed = path.join(w.home, `.dev-harness/tools/archon/9.9.9/${exe}`);
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  placeStandIn(installed);
  const shim = path.join(w.root, 'probe.cjs');
  const marker = path.join(w.root, 'archon-started');
  const log = path.join(w.root, 'fetch.log');
  writeFile(shim, PROBE);
  const nodeOptions = [process.env.NODE_OPTIONS, `--require "${shim.replaceAll('\\', '/')}"`].filter(Boolean).join(' ');
  const result = cli(w, ['demo', '--preflight'], {
    DEEPSEEK_API_KEY: '', NODE_OPTIONS: nodeOptions, HB_ARCHON_MARKER: marker, HB_FETCH_LOG: log,
  });
  assert.equal(result.status, 1, 'the missing key is reported');
  assert.match(result.stdout, /unmet: DEEPSEEK_API_KEY is missing/);
  assert.equal(fs.existsSync(marker), false, 'no Archon process was started');
  assert.equal(fs.existsSync(log), false, 'nothing was fetched');
  assert.equal(fs.existsSync(path.join(w.project, '.harness/runs.jsonl')), false, 'no run record was written');
});

test('AC 9: the command exits 0 when the needed key is present and non-zero when it is absent', async () => {
  const w = world({ yaml: DEEPSEEK });
  const missing = await here(w, ['demo', '--preflight'], { DEEPSEEK_API_KEY: '' });
  assert.equal(missing.status, 1);
  assert.ok(lines(missing).includes('step think: claude/deepseek-flash; DEEPSEEK_API_KEY missing'));
  assert.ok(lines(missing).includes('unmet: DEEPSEEK_API_KEY is missing; set DEEPSEEK_API_KEY in the environment, not in a file'));
  assert.equal(missing.stderr, '');
  const present = await here(w, ['demo', '--preflight'], { DEEPSEEK_API_KEY: 'test-key' });
  assert.equal(present.status, 0, present.stdout + present.stderr);
  assert.ok(lines(present).includes('step think: claude/deepseek-flash; DEEPSEEK_API_KEY present'));
  assert.ok(lines(present).includes('launch checks: Archon run-state checks unknown without an Archon process'));
  assert.equal(present.stderr, '');
});

test('AC 11: the command names --no-worktree when it is requested', async () => {
  const w = world({ yaml: NO_AI });
  const result = await here(w, ['demo', '--preflight', '--no-worktree']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(lines(result).includes('worktree: --no-worktree was requested; the run works in the current checkout, which it may change'));
});

test('a preflight without a workflow, or for one the release does not ship, is refused in one line', async () => {
  const w = world({ yaml: NO_AI });
  const missing = await here(w, ['--preflight']);
  assert.equal(missing.status, 2);
  assert.equal(missing.stderr.trim().split(/\r?\n/).length, 1);
  assert.match(missing.stderr, /^hb: usage: hb run <workflow> --preflight/);
  const unknown = await here(w, ['nope', '--preflight']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /^hb: the active release has no workflow nope/);
});

test('preflight reports the subject restriction and integration admission', () => {
  const w = world({ yaml: NO_AI });
  const subject = preflightReport(w.project, 'demo', { subject: 'code', env: {} });
  assert.equal(subject.ok, false);
  assert.ok(subject.lines.some((line) => line.includes('--subject is only for')));
  writeFile(path.join(w.project, '.archon/workflows/hornbook/hornbook-integrate/hornbook-integrate.yaml'), NO_AI);
  const integration = preflightReport(w.project, 'hornbook-integrate', { env: {} });
  assert.equal(integration.ok, false);
  assert.ok(integration.lines.some((line) => line.includes('needs --task')));
});

const taskWorkflows = ['hornbook-task', 'hornbook-integrate', 'hornbook-adjudicate', 'hornbook-recheck'];

function launchWorld(workflows, layout = WORKFLOW_LAYOUT, { texts = {}, archon, base = makeProject } = {}) {
  const w = base();
  w.home = path.join(w.root, 'home');
  const dir = path.join(w.project, '.harness/releases', RELEASE);
  const facts = writeWorkflows(dir, Object.fromEntries(workflows.map((name) => [name, ['done']])), texts, layout);
  const exe = path.basename(process.execPath);
  const tools = { archon: { version: 'test', bin: { [plat]: exe } } };
  const lockFingerprint = writeLock(dir, tools);
  const content = releaseContent(dir);
  const builder = builderIdentity();
  installWorkflows(w.project, dir);
  writeJson(path.join(dir, 'release.json'), { id: RELEASE, content, lockFingerprint, tools, skills: {}, ...facts, ...(archon && { archon }) });
  writeJson(path.join(w.project, '.harness/active.json'), { release: RELEASE, content, lockFingerprint, builder });
  writeJson(path.join(w.project, '.harness/ledger.json'), { release: RELEASE, files: ledgerFiles(dir), preexisting: {}, reused: {} });
  git(w.project, 'add', '-f', '.harness/active.json', '.harness/ledger.json', layout.installed);
  git(w.project, 'commit', '-qm', 'activate fixture release');
  git(w.project, 'push', '-q', 'origin', 'main');
  const installed = path.join(w.home, '.dev-harness/tools/archon/test', exe);
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  placeStandIn(installed);
  importHost(REPO, builder, { HB_HOME: w.home });
  const shim = path.join(w.root, 'stand-in.cjs');
  writeFile(shim, `
if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('node:fs');
  fs.writeFileSync(process.env.HB_ARCHON_MARKER, 'invoked');
  if (process.env.HB_PAYLOAD && process.argv[2] === 'runs') {
    fs.writeSync(1, '{"runs":[],"total":0}');
    process.exit(0);
  }
  if (process.env.HB_PAYLOAD && process.argv[2] === 'run') {
    fs.writeFileSync(process.env.HB_PAYLOAD, process.argv.at(-1));
  }
  process.exit(1);
}
`);
  w.marker = path.join(w.root, 'archon-invoked');
  const launchEnv = (env) => ({ HB_ACTOR: '', HB_FETCH_WINDOW: '0', HB_ARCHON_MARKER: w.marker, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"`, ...env });
  // start always starts hb; invoke answers a --preflight in this process and starts hb for a launch.
  w.start = (args, env = {}) => cli(w, args, launchEnv(env));
  w.invoke = (args, env = {}) => (args.includes('--preflight') ? here : cli)(w, args, launchEnv(env));
  w.launchEnv = launchEnv;
  return w;
}

// DH-3065: a run whose AI program says it is signed out stops before anything starts; every other answer goes on.
const aiFlow = (provider) => `name: demo\nnodes:\n  - id: plan\n    provider: ${provider}\n    model: test-model\n    effort: high\n    context: fresh\n    prompt: plan it\n  - id: done # hb:gate\n    bash: "true"\n`;
test('DH-3065: hb run stops in one line that names the sign-in command when a program its steps use says signed out', () => {
  for (const [provider, login, command] of [['claude', 'claude=out,codex=in', 'claude auth login'], ['codex', 'claude=in,codex=out', 'codex login']]) {
    const w = launchWorld(['demo'], WORKFLOW_LAYOUT, { texts: { demo: aiFlow(provider) },
      archon: { provider, models: { demo: { plan: { provider, model: 'test-model', effort: 'high' } } } } });
    const start = (answer, args = [], env = {}) => {
      const ai = aiPrograms(w.root, { login: answer, nodeOptions: w.launchEnv({}).NODE_OPTIONS });
      return w.start(['demo', 'a note', '--no-worktree', ...args], { ...ai, ...env });
    };
    // The account folder does not exist: the program is asked all the same, and its answer decides.
    const gone = path.join(w.root, 'no-such-folder');
    // Archon removes the Foundry switch, so neither the launch nor its preflight shows it to the program (DH-3086).
    const foundry = { CLAUDE_CODE_USE_FOUNDRY: '1' };
    for (const env of [{}, { [provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME']: gone }, foundry]) {
      const out = start(login, [], env);
      assert.equal(out.status, 1, out.stdout + out.stderr);
      // Where hb cannot read a process table, on Windows and macOS, its reminder to run hb start stands beside the refusal.
      const said = out.stderr.trim().split(/\r?\n/).filter((line) => !line.includes('cannot tell which agent session calls it here'));
      assert.equal(said.length, 1, out.stderr);
      assert.match(said[0], /^hb: Sign in first: .* signed out/);
      assert.ok(said[0].includes(command), said[0]);
      assert.equal(out.stdout, '');
      assert.equal(fs.existsSync(w.marker), false, 'no Archon process started');
      assert.equal(fs.existsSync(path.join(w.project, '.harness/runs.jsonl')), false, 'no run recorded');
      assert.equal(fs.existsSync(gone), false);
    }
    for (const env of [{}, foundry]) assert.match(start(login, ['--preflight'], env).stdout, /^unmet: Sign in first: /m);
    // Only the program its steps use is asked.
    assert.doesNotMatch(fs.readFileSync(path.join(w.root, 'ai-asked'), 'utf8'), provider === 'claude' ? /^codex/m : /^claude/m);
    // Signed in, or an answer nobody can read: the launch reaches Archon.
    for (const answer of ['claude=in,codex=in', 'claude=odd,codex=odd']) {
      const payload = path.join(w.root, `payload-${answer.length}`);
      const out = start(answer, [], { HB_PAYLOAD: payload });
      assert.ok(fs.existsSync(payload), out.stdout + out.stderr);
    }
    // A sign-in the program does not count: the preflight, which the pump asks, and the launch both go on.
    if (provider === 'claude') writeFile(path.join(w.project, '.archon/.env'), 'ANTHROPIC_API_KEY=key\n');
    else writeFile(path.join(w.root, 'own-codex/config.toml'), 'model_provider = "gateway"\n');
    const env = { CODEX_HOME: path.join(w.root, 'own-codex') };
    const report = start(login, ['--preflight'], env);
    assert.equal(report.status, 0, report.stdout + report.stderr);
    assert.match(report.stdout, /login not asked about \(hb guide short-answers#sign-in-first\)/, 'hb does not call a login present that it never asked about');
    const payload = path.join(w.root, 'payload-own');
    const out = start(login, [], { ...env, HB_PAYLOAD: payload });
    assert.ok(fs.existsSync(payload), out.stdout + out.stderr);
  }
});

// DH-3086: a build of the claimed DH-1 that failed in its Claude step, with everything hb recorded of its launch. The Archon
// stand-in ends a continued run at once, and hb asks the AI programs' stand-ins, never the machine's.
function stoppedBuild() {
  const text = gateWorkflow(['provenance', 'verify', 'final-gate'], { name: 'hornbook-task', body: '  - id: implement\n    context: fresh\n    prompt: build\n' });
  const w = launchWorld(['hornbook-task'], WORKFLOW_LAYOUT, { texts: { 'hornbook-task': text }, base: fixtures.claimed });
  const run = '00000000-0000-4000-8000-000000000001', branch = 'hb/hornbook-task-1';
  const state = path.join(w.root, 'state'), engine = path.join(w.root, 'engine'), wt = path.join(w.root, 'wt'), shim = path.join(w.root, 'archon.cjs');
  const active = JSON.parse(fs.readFileSync(path.join(w.project, '.harness/active.json'), 'utf8'));
  const { claim, version } = task(w.project, ['status', 'DH-1', '--json']);
  git(w.project, 'fetch', '-q', 'origin');
  git(w.project, 'worktree', 'add', '-q', '-b', branch, wt, 'origin/hb/task/DH-1');
  const baseline = git(wt, 'rev-parse', 'HEAD');
  const message = `Backlog task DH-1 (version ${version.slice(0, 12)}): Task 1\nHost launch branch: ${branch}`;
  const shared = { branch, baseline, claimBaseline: claim.baseline, release: active.release };
  writeFile(path.join(w.project, '.harness/runs.jsonl'), JSON.stringify({ run, workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', taskBranch: 'hb/task/DH-1', actor: 'codex:w1', version,
    claimReceipt: claim.receipt, messageHash: createHash('sha256').update(message).digest('hex'), ...shared } }) + '\n');
  writeJson(path.join(engine, 'artifacts/runs', run, 'provenance.json'), { run, workflow: 'hornbook-task', task: message, builder: { fingerprint: active.builder.fingerprint },
    lockFingerprint: active.lockFingerprint, criteriaSnapshot: { id: 'DH-1', version: version.slice(0, 12) }, ...shared });
  fs.mkdirSync(state, { recursive: true });
  publishStandInState(fs, state, { runs: [{ id: run, workflow_name: 'hornbook-task', status: 'failed', user_message: message, working_path: wt, checkout_baseline: { commit: baseline },
    transcript_path: path.join(engine, 'logs', `${run}.jsonl`), started_at: '2026-11-10T00:00:00.000Z', completed_at: '2026-11-10T01:00:00.000Z', nodes: [{ nodeId: 'implement', state: 'failed' }] }] });
  for (const flag of ['resume.completes', 'adopt.completes']) writeFile(path.join(state, flag), '');
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\${path.basename(w.root)}` : path.join(w.root, 'ipc');
  writeFile(shim, standInSource({ STATE: state, PIPE: pipe, UUID: 'abcdef01-2345-4789-abcd-ef0123456789', HELLO_GRANDCHILD: '' }));
  const journal = () => fs.readFileSync(path.join(w.project, '.harness/runs.jsonl'), 'utf8');
  const programs = (login) => aiPrograms(w.root, { login, nodeOptions: `--require="${shim.replaceAll('\\', '/')}"` });
  return { journal,
    command: (mode, login, env = {}) => cli(w, [`--${mode}`, run, '--as', 'codex:w1'], { HB_ACTOR: '', HB_FETCH_WINDOW: '0', ARCHON_HOME: engine, ...programs(login), ...env }),
    // The printed command, as a person types it, with the stand-ins alone on PATH: never the machine's own program.
    type: (line) => spawnSync(line, { shell: true, cwd: w.root, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...programs(''), PATH: path.join(w.root, 'ai-bin') } }),
    // What Archon was told to start, and the tries hb recorded.
    started: () => fs.readFileSync(path.join(state, 'argv.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)[0]).filter((sub) => ['resume', 'run'].includes(sub)),
    tries: () => journal().trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.run === run && r.recovery && r.state).map((r) => [r.recovery, r.attempt, r.state]) };
}

for (const mode of ['resume', 'adopt']) {
  test(`DH-3086: hb run --${mode} of a stopped build names the missing sign-in, records no try, and goes on after the sign-in`, () => {
    const b = stoppedBuild();
    const before = b.journal();
    const out = b.command(mode, 'claude=out,codex=in');
    assert.deepEqual([out.status, b.started()], [1, []], out.stdout + out.stderr);
    assert.equal(b.journal(), before, 'nothing is recorded');
    assert.match(out.stderr, /^hb: Sign in first: Claude Code is signed out; run claude auth login, then run this again\. Nothing launched\./m);
    const login = b.type(/; run (.+?), then run this again/.exec(out.stderr)[1]);
    assert.equal(login.status, 0, login.stdout + login.stderr);
    const again = b.command(mode, 'claude=out,codex=in');
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.deepEqual([b.started(), b.tries()], [[mode === 'resume' ? 'resume' : 'run'], [[mode, 1, 'starting'], [mode, 1, 'started']]]);
  });
}

test('DH-3086: with HB_SIGN_IN_CHECK=off a stopped build is continued without the question', () => {
  const b = stoppedBuild();
  const out = b.command('resume', 'claude=out,codex=in', { HB_SIGN_IN_CHECK: 'off' });
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.deepEqual(b.tries(), [['resume', 1, 'starting'], ['resume', 1, 'started']]);
});

test('DH-3065: a key, a provider profile, a missing program, a timeout and a workflow without that provider do not stop a run', async () => {
  const { signInStop } = await import('../src/sign-in.mjs');
  const out = { status: 1, ok: false, stdout: '{"loggedIn":false}', stderr: 'Not logged in' };
  const ask = (res) => { const asked = []; return { asked, run: (cmd) => { asked.push(cmd); return res; } }; };
  const [claude, codex] = [{ provider: 'claude', model: 'm' }, { provider: 'codex', model: 'm' }];
  const stop = (steps, { env = {}, res = out, ...rest } = {}) => signInStop(steps, { project: TEST_TMP, env, run: ask(res).run, ...rest });
  assert.equal(stop([claude]).command, 'claude auth login');
  assert.equal(stop([codex]).command, 'codex login');
  assert.match(stop([claude, codex]).message, /claude auth login.*codex login/);
  assert.equal(stop([claude], { env: { ANTHROPIC_API_KEY: 'key' } }), null);
  assert.equal(stop([codex], { env: { CODEX_API_KEY: 'key' } }), null);
  assert.equal(stop([{ ...claude, key: 'SOME_KEY' }, { provider: 'claude', model: 'deepseek-flash' }]), null);
  assert.equal(stop([claude], { profile: true }), null);
  assert.equal(stop([claude], { res: { status: null, ok: false, stdout: '', stderr: '', error: Object.assign(new Error('no program'), { code: 'ENOENT' }) } }), null);
  assert.equal(stop([claude], { res: { ...out, status: null, error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) } }), null);
  const pi = ask(out);
  assert.equal(signInStop([{ provider: 'pi', model: 'openai/gpt-5' }], { project: TEST_TMP, env: {}, run: pi.run }), null);
  assert.deepEqual(pi.asked, []);
});

// DH-3065: a program answers for its own account only, so a sign-in it does not count, from any place a run reads one, lets
// the launch go on; and the program asked is the one the engine starts, in the project whose settings it reads.
test('DH-3065: a sign-in from a gateway, a Codex model provider, an .env file or project settings does not stop a run', async (t) => {
  const { signInStop } = await import('../src/sign-in.mjs');
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-sign-in-'));
  let n = 0;
  const [claude, codex] = [{ provider: 'claude', model: 'm' }, { provider: 'codex', model: 'm' }];
  // Every program says signed out, but Claude Code given the Foundry switch says signed in, as the real one does;
  // `files` lie under this case's own home, project and Archon home.
  const ask = (step, files = {}, env = {}) => {
    const dir = path.join(root, String(++n));
    const project = path.join(dir, 'project');
    fs.mkdirSync(project, { recursive: true });
    for (const [file, text] of Object.entries(files)) writeFile(path.join(dir, file), text);
    const asked = [];
    const stop = signInStop([step], { project, env: { HOME: dir, USERPROFILE: dir, ARCHON_HOME: path.join(dir, 'engine'), ...env },
      run: (cmd, args, opts) => { asked.push([cmd, opts.cwd]); if (opts.env.CLAUDE_CODE_USE_FOUNDRY) return { status: 0, ok: true, stdout: '{"loggedIn":true}', stderr: '' }; return { status: 1, ok: false, stdout: '{"loggedIn":false}', stderr: 'Not logged in' }; } });
    return { stop, asked, dir, project };
  };
  const goesOn = (...given) => assert.equal(ask(...given).stop, null, JSON.stringify(given));
  const stops = (...given) => assert.match(ask(...given).stop?.message ?? 'no stop', /signed out/, JSON.stringify(given));
  // Codex with a model provider of its own needs no OpenAI login.
  goesOn(codex, { '.codex/config.toml': 'model = "m"\nmodel_provider = "gateway"\n' });
  goesOn(codex, { 'elsewhere/config.toml': "model_provider='gateway'\n" }, { CODEX_HOME: path.join(root, String(n + 1), 'elsewhere') });
  goesOn(codex, { '.codex/config.toml': 'profile = "work"\n[profiles.work]\n  model_provider = "gateway"\n' });
  stops(codex, { '.codex/config.toml': 'model_provider = "openai"\n# model_provider = "gateway"\n[model_providers.gateway]\nname = "x"\n' });
  goesOn(codex, { '.codex/config.toml': 'developer_instructions = """\n[rules]\n"""\nmodel_provider = "gateway"\n' });
  // However the file around it is written: a comment that holds quotes, triple quotes, and lists over several lines.
  for (const text of ['# a text in """ quotes\nmodel_provider = "gateway"\n', 'model_provider = """gateway"""\n', "model_provider = '''gateway'''\r\n", 'notify = [\n  ["a", "]"],\n  ["b"]\n]\nmodel_provider = "gateway"\n',
    'notify = [["a"], # one\n["b"]\n]\nmodel_provider = "gateway"\n', '[[hooks]]\nname = "x"\n[profiles.work]\nmodel_provider = "gateway"\n[tools]\n[projects."/a[b]"]\n'.replace(/^/, 'profile = "work"\n')]) goesOn(codex, { '.codex/config.toml': text });
  stops(codex, { '.codex/config.toml': 'model = "m"\n[[hooks]]\nmodel_provider = "gateway"\n' });
  // DH-3086: a provider written in a form hb does not read for certain stops nothing either.
  const unread = {
    'a quoted profile name with a space': 'profile = "my work"\n[profiles."my work"]\nmodel_provider = "gateway"\n',
    'an inline table': 'profile = "work"\nprofiles = { work = { model_provider = "gateway" } }\n',
    'a continued multi-line text': 'model_provider = """\\\n  gateway"""\n',
    'an escaped triple quote': 'developer_instructions = """\na \\""" b\n"""\nmodel_provider = "gateway"\nnotes = """\nend\n"""\n',
  };
  for (const [name, text] of Object.entries(unread)) await t.test(`Codex settings with ${name}`, () => goesOn(codex, { '.codex/config.toml': text }));
  // A folder in the file's place: there, and unreadable on every system.
  await t.test('Codex settings that cannot be read', () => goesOn(codex, { '.codex/config.toml/x': '' }));
  await t.test('plain Codex settings without a provider', () => stops(codex, { '.codex/config.toml': 'model = "m"\nnotify = ["a", "b"]\n[tools]\nweb_search = true\n[projects."/a b"]\ntrust_level = "trusted"\n' }));
  // Archon takes this switch out of its environment before a step starts, so there it is no way in.
  await t.test('CLAUDE_CODE_USE_FOUNDRY in the environment only', () => stops(claude, {}, { CLAUDE_CODE_USE_FOUNDRY: '1' }));
  goesOn(claude, { 'engine/.env': 'CLAUDE_CODE_USE_FOUNDRY=1\n' }, { CLAUDE_CODE_USE_FOUNDRY: '1' });
  // Codex takes no provider from a profile nobody selects or from the project's config, and no key from OPENAI_API_KEY.
  stops(codex, { '.codex/config.toml': 'model = "m"\n[profiles.old]\nmodel_provider = "gateway"\n' });
  stops(codex, { '.codex/config.toml': 'profile = "work"\n[profiles.work]\nmodel = "m"\n[profiles.old]\nmodel_provider = "gateway"\n' });
  stops(codex, { 'project/.codex/config.toml': 'model_provider = "gateway"\n' });
  stops(codex, { 'engine/.env': 'OPENAI_API_KEY=key\n' }, { OPENAI_API_KEY: 'key' });
  goesOn(codex, {}, { CODEX_API_KEY: 'key' });
  // A key in one of Archon's own .env files reaches every step.
  goesOn(claude, { 'engine/.env': 'ANTHROPIC_API_KEY=key\n' });
  goesOn(claude, { 'project/.archon/.env': 'export CLAUDE_CODE_OAUTH_TOKEN="key"\n' });
  goesOn(codex, { 'engine/.env': 'CODEX_API_KEY=key\n' });
  stops(claude, { 'engine/.env': 'ANTHROPIC_API_KEY=\nCODEX_API_KEY=key\n' });
  // A gateway's key in a header, in the environment or in the settings Claude Code reads.
  goesOn(claude, {}, { ANTHROPIC_BASE_URL: 'http://gateway.example', ANTHROPIC_CUSTOM_HEADERS: 'x-key: key' });
  stops(claude, {}, { ANTHROPIC_CUSTOM_HEADERS: 'x-team: shop' });
  const settings = JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://gateway.example', ANTHROPIC_AUTH_TOKEN: 'key' } });
  goesOn(claude, { 'project/.claude/settings.json': settings });
  // A step reads the user's and the project's settings only, and a switch set to 0 or false is off.
  stops(claude, { 'project/.claude/settings.local.json': settings });
  goesOn(claude, {}, { CLAUDE_CODE_USE_BEDROCK: '1' });
  for (const off of ['0', 'false']) stops(claude, {}, { CLAUDE_CODE_USE_BEDROCK: off });
  goesOn(claude, { '.claude/settings.json': JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://gateway.example', ANTHROPIC_CUSTOM_HEADERS: 'x-key: key' } }) });
  stops(claude, { 'project/.claude/settings.json': '{ not json' });
  // Where places contradict each other the later one wins: the environment, Archon's .env files, the user's settings, the project's.
  const bedrock = (value) => JSON.stringify({ env: { CLAUDE_CODE_USE_BEDROCK: value } });
  stops(claude, { '.claude/settings.json': bedrock('1'), 'project/.claude/settings.json': bedrock('0') });
  stops(claude, { '.claude/settings.json': bedrock('0') }, { CLAUDE_CODE_USE_BEDROCK: '1' });
  stops(claude, { 'project/.claude/settings.json': bedrock('') }, { CLAUDE_CODE_USE_BEDROCK: '1' });
  goesOn(claude, { '.claude/settings.json': bedrock('0'), 'project/.claude/settings.json': bedrock('1') });
  goesOn(claude, { 'project/.claude/settings.json': JSON.stringify({ env: { OTHER: '1' } }) }, { CLAUDE_CODE_USE_BEDROCK: '1' });
  // The program the engine starts is asked, in the project's folder.
  const named = path.join(root, 'own', 'claude');
  assert.deepEqual(ask(claude, {}, { CLAUDE_BIN_PATH: named }).asked.map(([cmd]) => cmd), [named]);
  assert.deepEqual(ask(claude, { 'engine/.env': `CLAUDE_BIN_PATH=${named}\n` }).asked.map(([cmd]) => cmd), [named]);
  const plain = ask(claude);
  assert.deepEqual(plain.asked, [['claude', plain.project]]);
  // The documented way past the check, for a sign-in hb does not know.
  goesOn(claude, {}, { HB_SIGN_IN_CHECK: 'off' });
  assert.match(plain.stop.message, /HB_SIGN_IN_CHECK=off/);
});

test('DH-1065: the CLI catches positional task IDs before launching or checking readiness', async (t) => {
  const w = launchWorld([...taskWorkflows, 'hornbook-groom', 'hornbook-selftest', 'demo']);
  for (const mode of [[], ['--detach'], ['--preflight']]) {
    for (const workflow of mode[0] === '--detach' ? ['hornbook-task'] : taskWorkflows) {
      await t.test(`${workflow} ${mode[0] ?? 'default launch'}`, async () => {
        fs.rmSync(w.marker, { force: true });
        const subject = workflow === 'hornbook-recheck' ? ['--subject', 'task'] : [];
        const result = await w.invoke([workflow, 'APP-7', ...subject, ...mode]);
        const output = result.stdout + result.stderr;
        assert.equal(fs.existsSync(w.marker), false, `Archon was invoked: ${output}`);
        assert.equal(result.status, 1, output);
        assert.match(mode[0] === '--preflight' ? result.stdout : result.stderr, mode[0] === '--preflight' ? /^unmet: .*--task APP-7\b/m : /--task APP-7\b/);
      });
    }
  }
  await t.test('checks the first whitespace-delimited word, including in a quoted note', async () => {
    for (const words of [['  APP2-7\tmore words'], ['APP2-7', 'more words']]) {
      const result = await w.invoke(['hornbook-task', ...words, '--preflight']);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout, /^unmet: .*--task APP2-7\b/m);
    }
  });
  await t.test('a renamed alias gets the rename diagnostic on a current release', async () => {
    for (const mode of [[], ['--preflight']]) {
      const result = await w.invoke(['harness-task', 'APP-7', ...mode]);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /harness-task was renamed\. Run hb run hornbook-task/);
    }
  });
  await t.test('positional groom, self-test, custom and message-file input can pass preflight', async () => {
    task(w.project, ['init', '--prefix', 'APP'], { as: 'claude:coord' });
    for (let n = 1; n <= 7; n++) task(w.project, ['new', `Task ${n}`], { as: 'claude:coord' });
    // A positional groom is the --task groom (DH-2251), which needs the task's product owner.
    refine(w.project, 'APP-7', 'claude:coord');
    const note = path.join(w.root, 'note.txt');
    writeFile(note, 'APP-7 note from a file\n');
    for (const args of [
      ['hornbook-groom', 'APP-7', '--as', 'claude:coord'], ['hornbook-selftest', 'APP-7'], ['demo', 'APP-7'],
      ['hornbook-task', '--message-file', note], ['hornbook-task', 'Message mentioning APP-7'],
    ]) {
      const result = await (args.includes('--message-file') ? w.start : w.invoke)([...args, '--preflight']);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /^launch checks:/m);
    }
    // DH-2251: a plain-word groom is the --task groom; the disk reading is pinned so both reports read the same space.
    const disk = { HB_TEST_DISK_FREE_BYTES: String(1e12) };
    const plain = await w.invoke(['hornbook-groom', 'APP-7', '--preflight', '--as', 'claude:coord'], disk);
    const flagged = await w.invoke(['hornbook-groom', '--task', 'APP-7', '--preflight', '--as', 'claude:coord'], disk);
    assert.equal(plain.stdout.split('\n')[0], 'preflight hornbook-groom for APP-7', plain.stdout + plain.stderr);
    assert.deepEqual([plain.status, plain.stdout], [flagged.status, flagged.stdout]);
  });
  await t.test('an explicit task keeps the positional note in the launch payload', async () => {
    makeReady(w.project, 'APP-7');
    task(w.project, ['claim', 'APP-7'], { as: 'codex:w1' });
    const args = ['hornbook-task', '--task', 'APP-7', '--as', 'codex:w1', 'APP-8 follow-up'];
    const report = await w.invoke([...args, '--preflight']);
    assert.equal(report.status, 0, report.stdout + report.stderr);
    assert.match(report.stdout, /^preflight hornbook-task for APP-7\n[\s\S]*^launch checks:/m);
    const payload = path.join(w.root, 'payload.txt');
    const launch = await w.invoke([...args, '--no-worktree'], { HB_PAYLOAD: payload });
    assert.ok(fs.existsSync(payload), launch.stdout + launch.stderr);
    const message = fs.readFileSync(payload, 'utf8');
    assert.match(message, /^Backlog task APP-7 /);
    assert.deepEqual(readRunInput(message), ['APP-8 follow-up']);
  });
});

test('DH-1456: a name the release has no workflow for is refused before any supervisor or Archon process', async (t) => {
  const w = launchWorld(['demo']);
  const runLogs = () => fs.readdirSync(path.join(w.project, '.harness')).filter((name) => name.startsWith('last-run-'));
  await t.test('hb run status abc123 is refused with a hint', async () => {
    fs.rmSync(w.marker, { force: true });
    const result = await w.invoke(['status', 'abc123'], { HB_PROC_ROOT: w.root, HB_PROC_START: '1' });
    const output = result.stdout + result.stderr;
    assert.equal(fs.existsSync(w.marker), false, `Archon was invoked: ${output}`);
    assert.deepEqual(runLogs(), [], `a supervisor was started: ${output}`);
    assert.notEqual(result.status, 0, output);
    assert.match(result.stderr.split(/\r?\n/)[0], /^hb: status is not a workflow of the active release\b/);
    for (const hint of ['hb runs recent', 'hb run --check', 'hb brief']) assert.ok(result.stderr.includes(hint), `${hint} missing: ${output}`);
  });
  await t.test('a workflow the release installs is not refused and reaches Archon', async () => {
    fs.rmSync(w.marker, { force: true });
    const payload = path.join(w.root, 'demo-payload.txt');
    const result = await w.invoke(['demo', 'a note', '--no-worktree'], { HB_PAYLOAD: payload });
    assert.doesNotMatch(result.stderr, /is not a workflow of the active release/);
    assert.ok(fs.existsSync(payload), result.stdout + result.stderr);
  });
});

test('DH-1065: an admitted legacy workflow name gets the positional task hint', async () => {
  const w = launchWorld(['harness-task'], OLD_WORKFLOW_LAYOUT);
  for (const mode of [[], ['--preflight']]) {
    const result = await w.invoke(['harness-task', 'APP-7', ...mode]);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(mode.length ? result.stdout : result.stderr, /--task APP-7\b/);
  }
  assert.equal(fs.existsSync(w.marker), false, 'no Archon process started');
});


test('recheck CLI preflight validates subjects and code heads without launching or recording a run', async () => {
  const fx = fixtures.claimed();
  const w = { ...fx, home: path.join(fx.root, 'home') };
  const rel = path.join(w.project, '.harness/releases', RELEASE);
  const exe = path.basename(process.execPath);
  const archon = { version: '9.9.9', bin: { [plat]: exe } };
  writeJson(path.join(rel, 'release.json'), { id: RELEASE, agents: [], skills: {}, components: {}, tools: { archon } });
  sealRelease(rel);
  const installed = path.join(w.home, '.dev-harness/tools/archon/9.9.9', exe);
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  placeStandIn(installed);
  const shim = path.join(w.root, 'probe.cjs');
  const marker = path.join(w.root, 'archon-started');
  const log = path.join(w.root, 'fetch.log');
  writeFile(shim, PROBE);
  const nodeOptions = [process.env.NODE_OPTIONS, '--require "' + shim.replaceAll('\\', '/') + '"'].filter(Boolean).join(' ');
  writeJson(path.join(w.project, '.harness/active.json'), { release: RELEASE, builder: builderIdentity() });
  git(w.project, 'add', '-f', '.harness/active.json');
  git(w.project, 'commit', '-qm', 'set up');
  git(w.project, 'push', '-q', 'origin', 'HEAD:main');
  for (const workflow of ['hornbook-recheck', 'hornbook-adjudicate', 'demo']) {
    writeFile(path.join(w.project, '.archon/workflows/hornbook', workflow, workflow + '.yaml'), workflow === 'hornbook-recheck' ? DEEPSEEK : NO_AI);
  }
  git(w.project, 'fetch', '-q', 'origin', '+refs/heads/hb/*:refs/remotes/origin/hb/*');
  const head = git(w.project, 'rev-parse', 'HEAD');
  const preflight = (how) => (...args) => how(w, [...args, '--preflight'], { HB_ACTOR: '', HB_FETCH_WINDOW: '0', DEEPSEEK_API_KEY: 'fixture-key', NODE_OPTIONS: nodeOptions, HB_ARCHON_MARKER: marker, HB_FETCH_LOG: log });
  const [invoke, start] = [preflight(here), preflight(cli)];
  // The accepted --head starts hb: only its process logs a fetch for the last assertion but one.
  for (const [call, ...args] of [
    [invoke, 'hornbook-recheck', '--task', 'DH-1', '--subject', 'task'],
    [invoke, 'hornbook-recheck', '--task', 'DH-1', '--subject', 'code'],
    [start, 'hornbook-recheck', '--task', 'DH-1', '--subject', 'code', '--head', head],
  ]) {
    const result = await call(...args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /launch checks:/);
  }
  for (const [args, expected] of [
    [['hornbook-recheck', '--subject', 'task'], /needs --task/],
    [['hornbook-recheck', '--task', 'DH-1'], /needs --subject task or code/],
    [['hornbook-recheck', '--task', 'DH-1', '--subject', 'wrong'], /needs --subject task or code/],
    [['hornbook-recheck', '--task', 'DH-1', '--subject', 'task', '--head', head], /--head is only for --subject code/],
    [['hornbook-recheck', '--task', 'DH-1', '--subject', 'code', '--head', 'bad'], /--head must be a full commit id/],
    [['hornbook-recheck', '--task', 'DH-1', '--subject', 'code', '--head', '0'.repeat(40)], /is not a commit/],
    [['demo', '--subject', 'code'], /--subject is only for/],
    [['demo', '--head', head], /--head is only for/],
    [['hornbook-adjudicate', '--task', 'DH-1', '--head', head], /--head is only for/],
  ]) {
    const result = await invoke(...args);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, expected);
  }
  const adjudication = await invoke('hornbook-adjudicate', '--task', 'DH-1', '--subject', 'task');
  assert.equal(adjudication.status, 0, adjudication.stdout + adjudication.stderr);
  assert.equal(fs.existsSync(marker), false, 'no Archon process or provider started');
  assert.equal(fs.existsSync(log), false, 'no network fetch');
  assert.equal(fs.existsSync(path.join(w.project, '.harness/runs.jsonl')), false);
});

test('a repeated login problem gives one repair first, then names every affected step', () => {
  const w = world({ yaml: UNMAPPED + '  - id: two\n    prompt: second\n  - id: three\n    prompt: third\n' });
  const result = preflightReport(w.project, 'demo', { env: { CODEX_HOME: w.home }, auth: () => ({ codex: false }) });
  assert.equal(result.ok, false);
  assert.match(result.lines[1], /^unmet: .*run codex login/);
  assert.equal(result.lines.filter((l) => l.includes('run codex login')).length, 1);
  assert.equal(result.lines.filter((l) => l.includes('local Codex login missing')).length, 1);
  assert.ok(result.lines.some((l) => l.startsWith('steps only, two, three: codex/gpt-5-codex;')));
});
