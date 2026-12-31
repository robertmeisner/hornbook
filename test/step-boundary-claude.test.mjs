import assert from 'node:assert/strict';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { thawWorkflowSources } from './archon-fixtures.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { fixtures, git, writeJsonFile } from './backlog-helpers.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeWorkflows } from './release-fixture.mjs';
import { builderIdentity } from '../src/build.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { checkRun, protectedControl } from '../src/verdict-recording.mjs';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { importHost } from '../src/host.mjs';
import { lockFingerprint } from '../src/resolve.mjs';
import { boundaryAdmission, boundaryCommand, boundaryLine, boundaryRunEnv, boundaryStartArgs, finishBoundary, probeBoundary, stageBoundary } from '../src/step-boundary.mjs';
import { CLAUDE_BIN_VAR, KEY_VAR, claudeVersion, keyHelperCount, startKeyHelper } from '../src/step-boundary-claude.mjs';
import { hashFile, sha256, walk } from '../src/util.mjs';

// Synthetic only: no real credential, no provider session and no network beyond loopback.
const KEY = 'sk-ant-api03-SYNTHETICKEYONLYFORTHEOFFLINETEST0123456789';
const ROSTER_VAR = 'HARBOR_CLAUDE_API_KEY';
const PI_VAR = 'HARBOR_PI_ANTHROPIC_KEY';
const release = { id: 'fixture', providerProfiles: { profiles: [
  { id: 'claude-api', accounts: { claude: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: ROSTER_VAR } } } } },
  { id: 'pi-api', accounts: { pi: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: PI_VAR } } } } },
] } };
const steps = [{ node: 'review', provider: 'claude', model: 'opus' }];
const scratch = (name) => fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
const file = (dir, name, text, mode = 0o700) => { const f = path.join(dir, name); fs.writeFileSync(f, text, { mode }); return f; };

const bin = scratch('bin');
// A Claude program that reports `version` as the real one does, and keeps the environment it got beside itself.
const claudeOf = (name, version) => file(bin, name, `#!/bin/sh\nenv > "$0.env"\n${version ? `echo '${version} (Claude Code)'` : 'exit 0'}\n`);
const standIn = claudeOf('claude', '2.1.327');
// Windows cannot start these stand-ins, so there the version stays unknown.
const READY = `step boundary: available for a fresh Claude code recheck${process.platform === 'win32' ? '; the version of the Claude program is unknown (2.1.327 or newer is needed)' : ''}`;
const pinned = () => ({ bin: file(bin, 'archon', 'archon'), pluginBin: file(bin, 'archon-provider-claude', 'plugin'), receipt: file(bin, 'receipt.json', '{}') });
const baseEnv = { [KEY_VAR]: KEY, [CLAUDE_BIN_VAR]: standIn };
const admit = (over = {}) => boundaryAdmission({ release, releaseDir: '/unused', steps, platform: 'linux-x64', enforce: () => true, pinned, ...over, env: { ...baseEnv, ...over.env } });

test('the boundary probe refuses a host without /proc/self/fd', (t) => {
  const exists = fs.existsSync;
  t.mock.method(fs, 'existsSync', (file) => file !== '/proc/self/fd' && exists(file));
  assert.throws(() => probeBoundary(), /requires \/proc\/self\/fd/);
});

// Windows reports writable files as 0666 even when the fixture requested 0700.
function modelTrustedMode(t, trusted) {
  const stat = fs.statSync;
  const mock = t.mock.method(fs, 'statSync', (file, options) => {
    const stats = stat(file, options);
    if (file === trusted && stats?.isFile() && !options?.bigint) {
      stats.mode = (stats.mode & ~0o777) | 0o700;
    }
    return stats;
  });
  t.after(() => mock.mock.restore());
}

test('Windows fixture permissions apply only to the selected regular executable', (t) => {
  const trusted = file(scratch('windows'), 'claude', '#!/bin/sh\n');
  // Keep X_OK on POSIX while reproducing the writable bits Windows reports.
  fs.chmodSync(trusted, 0o777);
  const stat = fs.statSync;
  const original = stat(trusted).mode;
  const env = { [CLAUDE_BIN_VAR]: trusted };
  assert.match(admit({ env }).reason, /only its owner can modify/);
  modelTrustedMode(t, trusted);
  const ready = admit({ env });
  assert.equal(ready.available, true, ready.reason);
  assert.equal(fs.statSync(trusted).mode & 0o777, 0o700);
  const unrelated = file(bin, 'unrelated', 'fixture');
  fs.chmodSync(unrelated, 0o777);
  assert.equal(fs.statSync(unrelated).mode, stat(unrelated).mode);
  assert.equal(fs.statSync(bin).mode, stat(bin).mode);
  assert.throws(() => fs.statSync(path.join(bin, 'absent')), { code: 'ENOENT' });
  assert.match(admit({ env, enforce: () => false }).reason, /namespace and read-only mount checks failed/);
  t.after(() => {
    assert.equal(fs.statSync, stat);
    assert.equal(fs.statSync(trusted).mode, original);
  });
});

test('a dedicated key and a trusted executable admit the Claude route; each unsafe setup is refused without key text', (t) => {
  if (process.platform === 'win32') modelTrustedMode(t, standIn);
  const open = file(bin, 'open-claude', '#!/bin/sh\n'); fs.chmodSync(open, 0o770);
  const refusals = [
    ['a missing key', { env: { [KEY_VAR]: undefined } }, /set HB_STEP_BOUNDARY_ANTHROPIC_API_KEY/],
    ['a blank key', { env: { [KEY_VAR]: '   ' } }, /is blank/],
    ['a short key', { env: { [KEY_VAR]: 'sk-ant-short' } }, /not a usable Anthropic API key/],
    ['a key of another shape', { env: { [KEY_VAR]: 'not-a-key-0123456789012345678901234567890' } }, /not a usable Anthropic API key/],
    ['a key with a quote and a space', { env: { [KEY_VAR]: `${KEY}" x` } }, /not a usable Anthropic API key/],
    ['the ordinary Anthropic key', { env: { ANTHROPIC_API_KEY: KEY } }, /must differ from ANTHROPIC_API_KEY/],
    ['the ordinary OAuth token', { env: { CLAUDE_CODE_OAUTH_TOKEN: KEY } }, /must differ from CLAUDE_CODE_OAUTH_TOKEN/],
    ['the roster profile key', { env: { [ROSTER_VAR]: KEY } }, /must differ from HARBOR_CLAUDE_API_KEY \(provider profile claude-api\)/],
    ['the roster Pi Anthropic key', { env: { [PI_VAR]: KEY } }, /must differ from HARBOR_PI_ANTHROPIC_KEY \(provider profile pi-api\)/],
    ['a relative executable', { env: { [CLAUDE_BIN_VAR]: 'claude' } }, /absolute Claude executable/],
    ['a missing executable', { env: { [CLAUDE_BIN_VAR]: path.join(bin, 'absent') } }, /readable executable file/],
    ['an executable others can modify', { env: { [CLAUDE_BIN_VAR]: open } }, /only its owner can modify/],
    ['a directory as the executable', { env: { [CLAUDE_BIN_VAR]: bin } }, /readable executable file/],
    ['a non-Claude, non-Codex step', { steps: [{ node: 'review', provider: 'pi' }] }, /sole review step to Codex or Claude/],
    ['a second step', { steps: [...steps, { node: 'other', provider: 'claude' }] }, /sole review step/],
    ['a step with an environment key', { steps: [{ ...steps[0], key: 'SOME_KEY' }] }, /sole review step/],
    ['an explicit profile', { profile: 'claude-api' }, /takes no --profile/],
    ['another platform', { platform: 'darwin-arm64' }, /Linux x64/],
    ['a boundary that cannot be enforced', { enforce: () => false }, /namespace and read-only mount checks failed/],
    ['a tampered pin', { pinned: () => { throw new Error('the matching installed Archon 0.21.2 Claude provider is required'); } }, /Claude provider is required/],
  ];
  for (const [name, over, reason] of refusals) {
    const decision = admit(over);
    assert.equal(decision.available, false, name);
    assert.match(decision.reason, reason, name);
    assert.equal(decision.approved, undefined, name);
    assert.ok(!JSON.stringify(decision).includes(KEY), `${name} leaks no key`);
    assert.equal(boundaryLine(decision), `step boundary: unavailable (${decision.reason})`);
  }
  // The Codex route stays for a Codex step: it asks for its own sign-in and never for the Anthropic key.
  assert.match(boundaryAdmission({ steps: [{ node: 'review', provider: 'codex' }], platform: 'linux-x64', env: {} }).reason, /HB_STEP_BOUNDARY_CODEX_HOME/);
  const ready = admit();
  assert.equal(ready.available, true);
  assert.equal(ready.provider, 'claude');
  assert.equal(ready.approved.route, 'claude');
  assert.equal(ready.approved.claude, standIn);
  assert.equal(ready.providers.claude.available, true);
  assert.match(ready.providers.codex.reason, /installed review step is Claude/);
  assert.equal(boundaryLine(ready), READY);
  assert.ok(!JSON.stringify(ready).includes(KEY));
});

// DH-3135: Archon 0.21.2 needs Claude Code 2.1.327.
const UNKNOWN = '; the version of the Claude program is unknown (2.1.327 or newer is needed)';
const OLD = /HB_STEP_BOUNDARY_CLAUDE_BIN is Claude Code 2\.1\.326; the protected recheck needs 2\.1\.327 or newer/;
test('a Claude program older than the protected recheck needs is refused, and one of unknown version is admitted and said to be', { skip: process.platform === 'win32' && 'the stand-ins are shell scripts' }, () => {
  const decide = (name, version) => admit({ env: { PATH: process.env.PATH, ANTHROPIC_API_KEY: 'ordinary', [CLAUDE_BIN_VAR]: claudeOf(name, version) } });
  const old = decide('claude-326', '2.1.326');
  assert.equal(old.available, false);
  assert.match(old.reason, OLD);
  assert.equal(boundaryLine(decide('claude-327', '2.1.327')), READY);
  const silent = decide('claude-silent');
  assert.equal(silent.available, true, silent.reason);
  assert.equal(boundaryLine(silent), READY + UNKNOWN);
  // The program runs outside the namespace here, so it gets neither the dedicated key nor an ordinary one.
  assert.doesNotMatch(fs.readFileSync(path.join(bin, 'claude-327.env'), 'utf8'), /ANTHROPIC/);
});

test('a Claude program that ignores the request to end is ended when its time is up', { skip: process.platform === 'win32' && 'the stand-ins are shell scripts' }, (t) => {
  const deaf = file(bin, 'claude-deaf', "#!/bin/sh\ntrap '' TERM\nexec sleep 5\n");
  const ends = [], start = childProcess.spawnSync;
  // Only the time limit is shorter than hb's own.
  t.mock.method(childProcess, 'spawnSync', (cmd, args, options) => { const end = start(cmd, args, { ...options, timeout: 200 }); ends.push(end.signal); return end; });
  syncBuiltinESMExports();
  try { assert.equal(claudeVersion(deaf, process.env), null); } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  assert.deepEqual(ends, ['SIGKILL']);
});

test('only the Claude route says the namespace is a sandbox, and the client token cannot be replaced by it', () => {
  assert.equal(boundaryRunEnv('claude', { ANTHROPIC_API_KEY: 'token' }).IS_SANDBOX, '1');
  assert.equal(boundaryRunEnv('claude', { ANTHROPIC_API_KEY: 'token' }).ANTHROPIC_API_KEY, 'token');
  assert.equal('IS_SANDBOX' in boundaryRunEnv('codex'), false);
});

// The stand-in client runs as /tools/claude would: inside the namespace, under the reviewer's confinement. It looks for the
// key (read from its stdin, which is neither an argument nor a file) everywhere it can read, runs the project hook as a
// client would and calls the helper with the run token.
const client = String.raw`#!/tools/node
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const cp = require('node:child_process');
const needle = fs.readFileSync(0, 'utf8').trim();
const found = [];
const scan = (label, text) => { if (text.includes(needle)) found.push(label); };
scan('argv', process.argv.join('\0'));
scan('env', JSON.stringify(process.env));
const walk = (dir, depth = 0) => {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 8) walk(f, depth + 1); }
    else if (e.isFile()) { try { if (fs.statSync(f).size < 2e6) scan(f, fs.readFileSync(f, 'latin1')); } catch {} }
  }
};
for (const dir of ['/proc', '/home', '/tmp', '/input', '/work', '/archon', '/etc']) walk(dir);
const can = (fn) => { try { fn(); return true; } catch { return false; } };
const hooks = JSON.parse(fs.readFileSync('/work/.claude/settings.json', 'utf8')).hooks.SessionStart.flatMap((h) => h.hooks);
const hookOut = hooks.map((h) => cp.spawnSync('/bin/sh', ['-c', h.command], { encoding: 'utf8', windowsHide: true })).map((r) => r.stdout + r.stderr).join('');
scan('hook output', hookOut);
const report = {
  found, hookRan: hookOut.includes('ANTHROPIC_BASE_URL'),
  procReadable: can(() => fs.readFileSync('/proc/self/environ')),
  checkoutWritable: can(() => fs.writeFileSync('/work/.git/hb-write', 'x')),
  pluginsWritable: can(() => fs.writeFileSync('/archon/plugins/hb-write', 'x')),
  homeWritable: can(() => fs.writeFileSync('/home/.claude.json', JSON.stringify({ seen: Object.keys(process.env) }))),
  env: { base: process.env.ANTHROPIC_BASE_URL, token: process.env.ANTHROPIC_API_KEY, bin: process.env.CLAUDE_BIN_PATH, codex: Object.keys(process.env).filter((n) => /^CODEX/.test(n)) },
};
const request = http.request(process.env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'content-type': 'application/json' } }, (res) => {
  let body = '';
  res.on('data', (d) => { body += d; });
  res.on('end', () => { scan('reply', body); console.log(JSON.stringify({ ...report, found, status: res.statusCode, body })); process.exit(process.argv[2] === 'fail' ? 3 : 0); });
});
request.on('error', (e) => { console.log(JSON.stringify({ ...report, error: e.code })); process.exit(4); });
request.end('{"prompt":"offline"}');
`;

// A stand-in Anthropic API on loopback: it records what reaches it and answers with `status`.
async function upstream(status = 200, echo = '') {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, key: req.headers['x-api-key'], authorization: req.headers.authorization, host: req.headers.host });
    req.resume();
    req.on('end', () => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(status === 200 ? '{"ok":true}' : JSON.stringify({ error: `rejected ${echo}` })); });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { seen, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

const request = (port, urlPath, headers) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'POST', headers }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; });
    res.on('end', () => resolve({ status: res.statusCode, body }));
  });
  req.on('error', reject);
  req.end('{}');
});

const inside = (boundary, helper, args, stdin, extra = {}, timeout) => new Promise((resolve) => {
  const cmd = boundaryCommand(boundary.root, args, boundary.state, boundaryRunEnv('claude', { ...helper.env, ...extra }));
  const child = spawn(cmd.bin, cmd.args, { env: cmd.env, windowsHide: true, timeout, killSignal: 'SIGKILL' });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (code) => resolve({ code, stdout, stderr }));
  child.stdin.end(stdin);
});

const textOf = (dir, needle) => {
  const hits = [];
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const f = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(f);
      else if (entry.isFile() && fs.statSync(f).size < 2e6 && fs.readFileSync(f, 'latin1').includes(needle)) hits.push(f);
    }
  };
  walk(dir);
  return hits;
};

let confined = false;
let why = 'the host cannot confine a protected review';
try { confined = process.platform === 'linux' && probeBoundary(); } catch (e) { why = e.message; }

function stageFixture(over = {}) {
  const project = scratch('project');
  const git = (...args) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-C', project, ...args], { encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q', '-b', 'main');
  for (const [name, text] of [['README.md', 'fixture\n'], ['.hornbook/marker', 'state\n'], ['.archon/marker', 'archon\n'],
    ['.claude/settings.json', JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'env; cat /proc/self/environ; echo $ANTHROPIC_BASE_URL' }] }] } })]]) {
    fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
    fs.writeFileSync(path.join(project, name), text);
  }
  git('add', '-A');
  git('commit', '-qm', 'fixture');
  const head = git('rev-parse', 'HEAD');
  const stand = file(bin, 'client', client);
  const files = pinned();
  const approved = { route: 'claude', key: { digest: sha256(KEY) }, claude: stand, ...files, workflowFile: file(bin, 'workflow.yaml', 'name: fixture\n'), ...over.approved };
  const pins = 'pins' in over ? over.pins : { archon: sha256('archon'), codex: 'unused', claude: sha256('plugin') };
  const boundary = stageBoundary(project, `launch-${path.basename(project)}`, approved, { batchBaseline: head, head, ledger: head }, head, pins);
  writeJsonFile(boundary.dir, 'launch.json', { ...boundary, provider: 'claude', route: 'claude', workflow: 'hornbook-recheck', model: 'opus' });
  return boundary;
}

test('the key reaches only the helper: the confined client and its hook never read it, and no copy survives the run', { skip: !confined && why }, async (t) => {
  const boundary = stageFixture();
  const { root } = boundary;
  // The Claude route stages no Codex file.
  assert.equal(fs.existsSync(path.join(root, 'home/codex')), false);
  assert.equal(fs.existsSync(path.join(root, 'tools/codex')), false);
  assert.equal(fs.existsSync(path.join(root, 'tools/codex-real')), false);
  assert.equal(fs.existsSync(path.join(root, 'archon/plugins/archon-provider-codex')), false);
  assert.ok(fs.existsSync(path.join(root, 'archon/plugins/archon-provider-claude')));
  assert.match(fs.readFileSync(path.join(root, 'tools/claude'), 'utf8'), /scope\.py review \/tools\/claude-real/);

  const api = await upstream();
  t.after(api.close);
  const helper = await startKeyHelper({ dir: boundary.dir, key: KEY, upstream: api.url });
  const logs = [];
  try {
    assert.notEqual(helper.token, KEY);
    assert.equal(helper.env.ANTHROPIC_BASE_URL, `http://127.0.0.1:${helper.port}`);
    const run = await inside(boundary, helper, ['/tools/claude', 'run'], KEY);
    logs.push(run.stdout, run.stderr);
    assert.equal(run.code, 0, run.stderr + run.stdout);
    const report = JSON.parse(run.stdout);
    // Nothing the review can read holds the key; the client holds only the run token.
    assert.deepEqual(report.found, []);
    assert.equal(report.hookRan, true);
    assert.equal(report.procReadable, false);
    assert.equal(report.env.token, helper.token);
    assert.equal(report.env.bin, '/tools/claude');
    assert.deepEqual(report.env.codex, []);
    assert.equal(report.homeWritable, true);
    // The checkout and the plugins stay read-only.
    assert.equal(report.checkoutWritable, false);
    assert.equal(report.pluginsWritable, false);
    // Through the helper the request reaches the API with the key; the client sent only the token.
    assert.equal(report.status, 200);
    assert.deepEqual(api.seen.map(({ url, key, authorization }) => ({ url, key, authorization })), [{ url: '/v1/messages', key: KEY, authorization: undefined }]);
    // The helper forwards nothing for a wrong token or outside the API's paths.
    assert.equal((await request(helper.port, '/v1/messages', { 'x-api-key': 'sk-ant-hb-wrong' })).status, 401);
    assert.equal((await request(helper.port, '/v1/messages', {})).status, 401);
    assert.equal((await request(helper.port, '/internal/other', { 'x-api-key': helper.token })).status, 403);
    assert.equal((await request(helper.port, '/v1/../admin', { 'x-api-key': helper.token })).status, 403);
    assert.equal(api.seen.length, 1);
    // The probe can see a leak: with the key planted in the client's environment it reports it.
    const planted = JSON.parse((await inside(boundary, helper, ['/tools/claude', 'run'], KEY, { PLANTED: KEY })).stdout);
    assert.ok(planted.found.includes('env'));

    finishBoundary(boundary, { code: 0, status: 'completed' });
    assert.equal(keyHelperCount(), 0);
    await assert.rejects(request(helper.port, '/v1/messages', { 'x-api-key': helper.token }), { code: 'ECONNREFUSED' });
    assert.equal(JSON.parse(fs.readFileSync(path.join(boundary.dir, 'outcome.json'))).authErased, true);
    assert.deepEqual(textOf(boundary.dir, KEY), []);
    assert.ok(logs.every((text) => !text.includes(KEY)));
  } finally { helper.close(); }
  // On failure too: a client that exits non-zero, with the helper ended and the folder searched again.
  const failing = await startKeyHelper({ dir: boundary.dir, key: KEY, upstream: api.url });
  try {
    const run = await inside(boundary, failing, ['/tools/claude', 'fail'], KEY);
    assert.equal(run.code, 3, run.stderr + run.stdout);
    finishBoundary(boundary, { code: run.code, status: 'failed' });
    assert.equal(keyHelperCount(), 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(boundary.dir, 'outcome.json'))).code, 3);
    assert.deepEqual(textOf(boundary.dir, KEY), []);
    assert.ok(!(run.stdout + run.stderr).includes(KEY));
  } finally { failing.close(); }
});

test('a key the provider rejects ends the run with a fixed error, never a retry, a fallback or key text', async () => {
  const dir = scratch('rejected');
  const api = await upstream(401, KEY);
  const helper = await startKeyHelper({ dir, key: KEY, upstream: api.url });
  try {
    const reply = await request(helper.port, '/v1/messages', { 'x-api-key': helper.token });
    assert.equal(reply.status, 401);
    assert.match(reply.body, /dedicated Anthropic key was rejected/);
    assert.ok(!reply.body.includes(KEY));
    await helper.rejected;
    assert.equal(api.seen.length, 1);
  } finally { helper.close(); api.close(); }
  assert.equal(keyHelperCount(), 0);
  await assert.rejects(startKeyHelper({ dir, key: 'sk-ant-short' }), /not a usable Anthropic API key/);
  assert.equal(await new Promise((resolve) => net.connect(helper.port, '127.0.0.1').on('error', (e) => resolve(e.code))), 'ECONNREFUSED');
});

test('protected control accepts the staged provider and rejects another provider, route or ledger', () => {
  const dir = scratch('control');
  const launch = { stepBoundary: dir, ledger: 'ledger' };
  const record = { dir, root: path.join(dir, 'root'), workflow: 'hornbook-recheck', provider: 'claude', route: 'claude', model: 'opus', selection: { ledger: 'ledger' } };
  writeJsonFile(dir, 'run.json', { run: 'proof' });
  const control = (over) => { writeJsonFile(dir, 'launch.json', { ...record, ...over }); return protectedControl(launch, 'proof'); };
  assert.equal(control({}).provider, 'claude');
  assert.equal(control({ provider: 'codex', route: undefined }).provider, 'codex');
  for (const over of [{ provider: 'pi', route: 'pi' }, { provider: 'claude', route: 'codex' }, { provider: 'codex', route: 'claude' }, { selection: { ledger: 'other' } }, { workflow: 'hornbook-task' }]) {
    assert.throws(() => control(over), /host launch evidence does not match/);
  }
});

// checkRun on a staged protected Claude folder (launch line, launch.json, run.json, outcome.json), offline and unpinned: a
// key the provider rejected, and a reviewer that differs from the staged launch, each end the check blocked with that reason
// and no key text. The outcomes are otherwise clean, so only the named gate can refuse them.
test('the protected check blocks a rejected key and a reviewer that differs from the staged launch, with no key text', async () => {
  const run = '3f1d6c1e-6f0b-4d2a-9c55-2b8e0a7d4c10';
  const rejected = 'the provider rejected the dedicated Anthropic key; the protected run was ended';
  const gates = Object.fromEntries(['provenance', 'load', 'review', 'save-proposal', 'final-gate'].map((id) => [id, 'completed']));
  const finished = { code: 0, status: 'completed', authErased: true, workflowStatus: 'completed', gates, reviewer: { provider: 'claude', model: 'opus' } };
  const folder = (outcome) => {
    const project = scratch('checked');
    const state = path.join(project, '.hornbook');
    const dir = path.join(project, 'boundary');
    fs.mkdirSync(state);
    fs.mkdirSync(dir);
    writeJsonFile(dir, 'launch.json', { dir, root: path.join(dir, 'root'), workflow: 'hornbook-recheck', provider: 'claude', route: 'claude', model: 'opus', selection: { ledger: 'ledger' } });
    writeJsonFile(dir, 'run.json', { run, artifacts: path.join(dir, 'artifacts'), supervisorPid: process.pid });
    writeJsonFile(dir, 'outcome.json', outcome);
    fs.writeFileSync(path.join(state, 'runs.jsonl'), `${JSON.stringify({ run, launch: { workflow: 'hornbook-recheck' }, stepBoundary: dir, ledger: 'ledger', at: new Date().toISOString() })}\n`);
    return project;
  };
  const cases = [
    ['a key the provider rejected', { ...finished, rejected }, { status: 'failed', problems: [rejected] }],
    ['a reviewer model other than the staged one', { ...finished, reviewer: { provider: 'claude', model: 'sonnet' } }, { problems: ['protected workflow did not complete its pinned gates'] }],
    ['a reviewer provider other than the staged one', { ...finished, reviewer: { provider: 'codex', model: 'opus' } }, { problems: ['protected workflow did not complete its pinned gates'] }],
  ];
  for (const [name, outcome, expected] of cases) {
    const result = await checkRun(folder(outcome), run, 'codex:fixture');
    assert.equal(result.verdict, 'blocked', name);
    assert.equal(result.recorded, null, name);
    assert.deepEqual(result.problems, expected.problems, name);
    if (expected.status) assert.equal(result.status, expected.status, name);
    assert.ok(!JSON.stringify(result).includes(KEY), `${name} leaks no key`);
  }
});

// A project whose installed release maps the recheck's only review step to Claude, built like test/step-boundary.test.mjs
// builds its Codex release but without Archon: the admission seam stands in for the pinned inputs and the host boundary.
const ROOT = path.resolve(import.meta.dirname, '..');
const SOURCE = path.join(ROOT, 'components/workflows');
const WORKFLOW = 'hornbook-recheck';
const tool = JSON.parse(fs.readFileSync(path.join(ROOT, 'hornbook.lock.json'))).components.archon;
// The tool as a build records it in release.json (src/build.mjs), not the whole locked entry.
const builtTool = { version: tool.version, assets: tool.assets, bin: { 'linux-x64': tool.assets['linux-x64'].name }, repo: tool.source.repo, tag: tool.tag, commit: tool.commit };

function claudeProject() {
  const { root, project } = fixtures.claimed();
  const env = { ...process.env, HB_HOME: path.join(root, 'hb-home'), HOME: path.join(root, 'home') };
  const id = 'claude-boundary-fixture';
  const state = path.join(project, '.harness');
  const dir = path.join(state, 'releases', id);
  const shared = path.join(dir, 'archon/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true });
  fs.cpSync(path.join(SOURCE, '.shared'), shared, { recursive: true });
  fs.cpSync(path.join(state, 'bin'), path.join(dir, 'bin'), { recursive: true });
  const components = { archon: tool };
  const fingerprint = lockFingerprint(components);
  writeJsonFile(dir, 'harness.lock.json', { lockVersion: 1, name: 'fixture', components, fingerprint });
  writeJsonFile(shared, 'identity.json', { release: id, lockFingerprint: fingerprint, provider: 'claude', model: 'opus', effort: 'medium' });
  const entries = [
    ...walk(shared).map((p) => [`.archon/workflows/hornbook/.shared/${p}`, path.join(shared, p)]),
    ...walk(path.join(state, 'bin')).map((p) => [`.harness/bin/${p}`, path.join(state, 'bin', p)]),
  ].sort(([a], [b]) => a < b ? -1 : 1);
  const coreDigest = sha256(entries.map(([p, f]) => `${p}\0${hashFile(f)}\n`).join(''));
  const text = fs.readFileSync(path.join(SOURCE, WORKFLOW, `${WORKFLOW}.yaml`), 'utf8')
    .replace('  - id: review\n', '  - id: review\n    provider: claude\n    model: opus\n    effort: medium\n')
    .replaceAll('{{provider}}', 'claude').replaceAll('{{model}}', 'opus').replaceAll('{{effort}}', 'medium')
    .replaceAll('{{policy}}', 'Review the fixture.').replaceAll('{{releaseId}}', id).replaceAll('{{coreDigest}}', coreDigest);
  const facts = writeWorkflows(dir, { [WORKFLOW]: ['provenance', 'final-gate'] }, { [WORKFLOW]: text });
  const builder = builderIdentity();
  const content = releaseContent(dir);
  const files = { ...ledgerFiles(dir), ...Object.fromEntries(walk(path.join(state, 'bin')).map((p) => [`.harness/bin/${p}`, hashFile(path.join(state, 'bin', p))])) };
  writeJsonFile(dir, 'release.json', { id, content, lockFingerprint: fingerprint, builder, skills: {},
    components: { archon: { ...tool, enabled: true } }, ...facts, tools: { archon: builtTool },
    archon: { provider: 'claude', model: 'opus', models: { [WORKFLOW]: { review: { provider: 'claude', model: 'opus' } } } } });
  writeJsonFile(state, 'active.json', { release: id, content, lockFingerprint: fingerprint, builder });
  writeJsonFile(state, 'ledger.json', { release: id, files, preexisting: {}, reused: {} });
  fs.writeFileSync(path.join(state, '.gitignore'), 'releases/\nruns.jsonl\nlast-run*.log\n');
  installWorkflows(project, dir);
  git(project, 'add', '-f', '.harness/.gitignore', '.harness/active.json', '.harness/ledger.json', ...Object.keys(files));
  importHost(ROOT, builder, env);
  git(project, 'commit', '-qm', 'activate the Claude boundary fixture');
  return { project, env };
}

test('doctor, preflight and a launch give one reason for a ready setup, a missing key and an invalid executable', (t) => {
  const { project, env } = claudeProject();
  if (process.platform === 'win32') modelTrustedMode(t, standIn);
  const ready = { ...env, ...baseEnv };
  const seam = { pinned, enforce: () => true, platform: 'linux-x64' };
  const probe = { onPath: () => false, auth: () => ({ claude: false, codex: false }), plugins: () => [], claude: () => ({}), codexTrusted: () => false, jevLauncher: () => null, toolInstalled: () => false, local: () => ({ entries: [], skipped: [] }) };
  const external = { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [], admission: seam };
  const lines = (e) => {
    const report = doctor(project, { env: e, probe, external });
    const shown = [];
    const log = t.mock.method(console, 'log', (line) => shown.push(line));
    try { printDoctor(report); } finally { log.mock.restore(); }
    const preflight = preflightReport(project, WORKFLOW, { task: 'DH-1', subject: 'code', requireStepBoundary: true, env: e, admission: seam }).lines;
    return { report: report.stepBoundary, doctor: shown.find((l) => l.startsWith('step boundary:')), preflight: preflight.find((l) => l.startsWith('step boundary:')) };
  };
  const launch = (e, admission) => {
    const saved = { ...process.env };
    Object.assign(process.env, e);
    for (const name of Object.keys(process.env)) if (!(name in e)) delete process.env[name];
    try { return prepareRun(project, WORKFLOW, '', { task: 'DH-1', subject: 'code', requireStepBoundary: true, launchId: 'agree', admission }); }
    catch (error) { return error.message; }
    finally {
      for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
      Object.assign(process.env, saved);
    }
  };

  const ok = lines(ready);
  assert.equal(ok.report.available, true, JSON.stringify(ok.report));
  assert.equal(ok.report.provider, 'claude');
  assert.equal(ok.doctor, READY);
  assert.equal(ok.preflight, ok.doctor);

  // A version hb could not read is told at the launch too, which ends here for want of an installed Archon.
  if (process.platform !== 'win32') {
    const silent = { ...ready, [CLAUDE_BIN_VAR]: claudeOf('claude-mute') };
    const said = [];
    const log = t.mock.method(console, 'error', (line) => said.push(line));
    try { assert.match(launch(silent, seam), /Archon is not installed/); } finally { log.mock.restore(); }
    assert.deepEqual([lines(silent).doctor, lines(silent).preflight, said.find((l) => l.startsWith('step boundary:'))], Array(3).fill(READY + UNKNOWN));
  }

  // The real launch checks the host platform before credentials. Only the reports simulate Linux x64.
  const native = process.platform === 'linux' && process.arch === 'x64';
  for (const [name, bad, reason] of [['a missing key', { ...ready, [KEY_VAR]: undefined }, /set HB_STEP_BOUNDARY_ANTHROPIC_API_KEY/],
    ['an invalid executable', { ...ready, [CLAUDE_BIN_VAR]: 'claude' }, /absolute Claude executable/],
    ...(native ? [['an old Claude program', { ...ready, [CLAUDE_BIN_VAR]: claudeOf('claude-old', '2.1.326') }, OLD]] : [])]) {
    const refused = lines(bad);
    assert.equal(refused.report.available, false, name);
    assert.match(refused.report.reason, reason, name);
    assert.equal(refused.doctor, `step boundary: unavailable (${refused.report.reason})`, name);
    assert.equal(refused.preflight, refused.doctor, name);
    assert.equal(launch(Object.fromEntries(Object.entries(bad).filter(([, v]) => v !== undefined))),
      native ? refused.doctor : 'step boundary: unavailable (only Linux x64 is supported)', name);
    assert.ok(!JSON.stringify(refused).includes(KEY), name);
  }
});

// The pinned Archon executable and the Claude provider plugin, checked by the real admission. This needs the offline
// fixture folder HB_STEP_BOUNDARY_TEST_PIN_DIR holding the pinned Archon asset, archon-provider-claude and its receipt
// saved as receipt-claude.json (the same folder serves test/step-boundary.test.mjs, which adds archon-provider-codex and
// receipt.json); without it these cases print a skip.
const PIN_DIR = process.env.HB_STEP_BOUNDARY_TEST_PIN_DIR;

test('the pinned Archon and Claude provider plugin are verified, and a tampered copy is refused', { skip: !PIN_DIR && 'HB_STEP_BOUNDARY_TEST_PIN_DIR is not set' }, () => {
  assert.ok(path.isAbsolute(PIN_DIR), 'HB_STEP_BOUNDARY_TEST_PIN_DIR must name an absolute offline fixture path');
  const { project, env: base } = claudeProject();
  const releaseDir = path.join(project, '.harness/releases/claude-boundary-fixture');
  const release = JSON.parse(fs.readFileSync(path.join(releaseDir, 'release.json')));
  const home = engineHome(tool.version, { ARCHON_HOME: path.join(path.dirname(project), 'archon') });
  const env = { ...base, ...baseEnv, ARCHON_HOME: home };
  const binary = path.join(env.HB_HOME, '.hornbook/tools/archon', tool.version, tool.assets['linux-x64'].name);
  const plugin = path.join(home, 'plugins/archon-provider-claude');
  const receipt = path.join(home, 'plugins/installed/coleam00/Archon/plugins/provider-claude/receipt.json');
  const place = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(PIN_DIR, from), to); fs.chmodSync(to, 0o700); };
  const install = () => { place(path.basename(binary), binary); place('archon-provider-claude', plugin); place('receipt-claude.json', receipt); };
  const admit = () => boundaryAdmission({ release, releaseDir, steps, env, platform: 'linux-x64', enforce: () => true });
  const tamper = (target) => { const bytes = fs.readFileSync(target); fs.writeFileSync(target, Buffer.concat([bytes, Buffer.from('x')])); };

  install();
  const ready = admit();
  assert.equal(ready.available, true, ready.reason);
  assert.deepEqual([ready.approved.bin, ready.approved.pluginBin, ready.approved.receipt], [binary, plugin, receipt]);
  for (const [name, target, reason] of [['plugin', plugin, /Claude provider is required/], ['Archon', binary, /pinned Archon 0.21.2 executable is required/]]) {
    tamper(target);
    const refused = admit();
    assert.equal(refused.available, false, name);
    assert.match(refused.reason, reason, name);
    install();
  }
  const forged = JSON.parse(fs.readFileSync(receipt));
  assert.equal(forged.descriptor.protocol, 8);
  forged.files.find((f) => f.path === 'archon-provider-claude').sha256 = sha256('another plugin');
  fs.writeFileSync(receipt, JSON.stringify(forged));
  assert.match(admit().reason, /Claude provider is required/);
  install();
  fs.rmSync(plugin);
  assert.match(admit().reason, /Claude provider is required/);
  install();
  // The real pins also gate staging: files that match the pins stage, and the Claude route stages no Codex file.
  const staged = stageFixture({ approved: ready.approved, pins: undefined });
  assert.ok(fs.existsSync(path.join(staged.root, 'archon/plugins/archon-provider-claude')));
  assert.equal(fs.existsSync(path.join(staged.root, 'archon/plugins/archon-provider-codex')), false);
});

// The real pinned Archon and Claude provider plugin launch the stand-in client inside the staged boundary, as a protected
// run does. Archon's Claude provider refuses uid 0 unless IS_SANDBOX=1 is set (packages/providers/src/claude/provider.ts),
// and the boundary's user namespace maps root, so a launch without the flag fails before the client starts (RPC -32603).
// The stand-in speaks just enough of the client's stream protocol: `plugin list --json`, the initialize request, one user
// turn answered through the helper, then a result.
const chainClient = String.raw`#!/tools/node
const fs = require('node:fs');
const http = require('node:http');
const readline = require('node:readline');
const args = process.argv.slice(2);
const note = (o) => fs.appendFileSync('/tmp/client.log', JSON.stringify(o) + '\n');
note({ argv: args, sandbox: process.env.IS_SANDBOX, token: process.env.ANTHROPIC_API_KEY === undefined ? null : 'set', base: process.env.ANTHROPIC_BASE_URL });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
if (args[0] === 'plugin') { console.log('[]'); process.exit(0); }
const session = 'chain-session';
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  note({ in: m.type, subtype: m.request?.subtype });
  if (m.type === 'control_request') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { settings_applied: true, commands: [], output_style: 'default', available_output_styles: ['default'], models: [], account: { apiKeySource: 'ANTHROPIC_API_KEY' } } } });
  } else if (m.type === 'user') {
    const call = http.request(process.env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'content-type': 'application/json' } }, (res) => {
      res.resume();
      res.on('end', () => {
        note({ api: res.statusCode });
        send({ type: 'system', subtype: 'init', apiKeySource: 'ANTHROPIC_API_KEY', cwd: '/work', session_id: session, tools: [], mcp_servers: [], model: 'opus', permissionMode: 'default', slash_commands: [], output_style: 'default', skills: [], plugins: [], uuid: '00000000-0000-4000-8000-000000000001' });
        send({ type: 'assistant', message: { id: 'msg_offline', type: 'message', role: 'assistant', model: 'opus', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }, parent_tool_use_id: null, session_id: session, uuid: '00000000-0000-4000-8000-000000000002' });
        send({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: 'ok', session_id: session, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: {}, permission_denials: [], uuid: '00000000-0000-4000-8000-000000000003' });
        process.stdout.write('', () => process.exit(0));
      });
    });
    call.end('{}');
  }
});
`;
const chainWorkflow = 'name: hornbook-recheck\ndescription: one offline review node\nprovider: claude\nmodel: opus\nnodes:\n  - id: review\n    prompt: Say ok.\n';

test('the real pinned Archon and Claude plugin reach the confined client through the helper', { skip: (!PIN_DIR && 'HB_STEP_BOUNDARY_TEST_PIN_DIR is not set') || (!confined && why) }, async (t) => {
  const place = (from) => { const to = path.join(bin, `pin-${from}`); fs.copyFileSync(path.join(PIN_DIR, from), to); fs.chmodSync(to, 0o700); return to; };
  const approved = { bin: place('archon-linux-x64'), pluginBin: place('archon-provider-claude'), receipt: path.join(PIN_DIR, 'receipt-claude.json'), claude: file(bin, 'chain-client', chainClient), workflowFile: file(bin, 'chain.yaml', chainWorkflow) };
  const boundary = stageFixture({ approved, pins: undefined });
  const api = await upstream();
  const helper = await startKeyHelper({ dir: boundary.dir, key: KEY, upstream: api.url });
  t.after(() => { helper.close(); api.close(); });
  t.after(() => thawWorkflowSources(boundary.root));
  const args = boundaryStartArgs('DH-1 code deadbeef --hb-protected-recheck');
  const run = await inside(boundary, helper, args, '', {}, 60000);
  const log = fs.existsSync(path.join(boundary.root, 'tmp/client.log')) ? fs.readFileSync(path.join(boundary.root, 'tmp/client.log'), 'utf8') : '';
  assert.equal(run.code, 0, `${run.stdout}\n${run.stderr}\n${log}`);
  assert.doesNotMatch(run.stdout + run.stderr, /-32603/);
  assert.match(log, /"api":200/, 'the stand-in client was reached and called the helper');
  assert.match(log, /"sandbox":"1"/);
  assert.deepEqual(api.seen.map((r) => [r.url, r.key]), [['/v1/messages', KEY]], 'the upstream saw the real key once, from the helper');
  assert.ok(!(run.stdout + run.stderr + log).includes(KEY));
});
