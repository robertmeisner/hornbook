import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { writeJsonFile } from './backlog-helpers.mjs';
import { protectedControl } from '../src/archon.mjs';
import { boundaryAdmission, boundaryCommand, boundaryLine, boundaryRunEnv, finishBoundary, probeBoundary, stageBoundary } from '../src/step-boundary.mjs';
import { CLAUDE_BIN_VAR, KEY_VAR, keyHelperCount, startKeyHelper } from '../src/step-boundary-claude.mjs';
import { sha256 } from '../src/util.mjs';

// Synthetic only: no real credential, no provider session and no network beyond loopback.
const KEY = 'sk-ant-api03-SYNTHETICKEYONLYFORTHEOFFLINETEST0123456789';
const ROSTER_VAR = 'CORI_CLAUDE_API_KEY';
const release = { id: 'fixture', providerProfiles: { profiles: [{ id: 'claude-api', accounts: { claude: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: ROSTER_VAR } } } } }] } };
const steps = [{ node: 'review', provider: 'claude', model: 'opus' }];
const scratch = (name) => fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
const file = (dir, name, text, mode = 0o700) => { const f = path.join(dir, name); fs.writeFileSync(f, text, { mode }); return f; };

const bin = scratch('bin');
const standIn = file(bin, 'claude', '#!/bin/sh\nexit 0\n');
const pinned = () => ({ bin: file(bin, 'archon', 'archon'), pluginBin: file(bin, 'archon-provider-claude', 'plugin'), receipt: file(bin, 'receipt.json', '{}') });
const baseEnv = { [KEY_VAR]: KEY, [CLAUDE_BIN_VAR]: standIn };
const admit = (over = {}) => boundaryAdmission({ release, releaseDir: '/unused', steps, platform: 'linux-x64', enforce: () => true, pinned, ...over, env: { ...baseEnv, ...over.env } });

test('a dedicated key and a trusted executable admit the Claude route; each unsafe setup is refused without key text', () => {
  const open = file(bin, 'open-claude', '#!/bin/sh\n'); fs.chmodSync(open, 0o770);
  const refusals = [
    ['a missing key', { env: { [KEY_VAR]: undefined } }, /set HB_STEP_BOUNDARY_ANTHROPIC_API_KEY/],
    ['a blank key', { env: { [KEY_VAR]: '   ' } }, /is blank/],
    ['a short key', { env: { [KEY_VAR]: 'sk-ant-short' } }, /not a usable Anthropic API key/],
    ['a key of another shape', { env: { [KEY_VAR]: 'not-a-key-0123456789012345678901234567890' } }, /not a usable Anthropic API key/],
    ['a key with a quote and a space', { env: { [KEY_VAR]: `${KEY}" x` } }, /not a usable Anthropic API key/],
    ['the ordinary Anthropic key', { env: { ANTHROPIC_API_KEY: KEY } }, /must differ from ANTHROPIC_API_KEY/],
    ['the ordinary OAuth token', { env: { CLAUDE_CODE_OAUTH_TOKEN: KEY } }, /must differ from CLAUDE_CODE_OAUTH_TOKEN/],
    ['the roster profile key', { env: { [ROSTER_VAR]: KEY } }, /must differ from CORI_CLAUDE_API_KEY \(provider profile claude-api\)/],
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
    ['a tampered pin', { pinned: () => { throw new Error('the matching installed Archon 0.19.0 Claude provider is required'); } }, /Claude provider is required/],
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
  assert.equal(boundaryLine(ready), 'step boundary: available for a fresh Claude code recheck');
  assert.ok(!JSON.stringify(ready).includes(KEY));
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
const hookOut = hooks.map((h) => cp.spawnSync('/bin/sh', ['-c', h.command], { encoding: 'utf8' })).map((r) => r.stdout + r.stderr).join('');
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

const inside = (boundary, helper, args, stdin, extra = {}) => new Promise((resolve) => {
  const cmd = boundaryCommand(boundary.root, args, boundary.state, boundaryRunEnv('claude', { ...helper.env, ...extra }));
  const child = spawn(cmd.bin, cmd.args, { env: cmd.env, windowsHide: true });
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

function stageFixture() {
  const project = scratch('project');
  const git = (...args) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-C', project, ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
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
  const approved = { route: 'claude', key: { digest: sha256(KEY) }, claude: stand, ...files, workflowFile: file(bin, 'workflow.yaml', 'name: fixture\n') };
  const pins = { archon: sha256('archon'), codex: 'unused', claude: sha256('plugin') };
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
