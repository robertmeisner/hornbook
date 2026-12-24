import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { thawWorkflowSources, preparedProviderHome, preparedProviderReceipt } from './archon-fixtures.mjs';
import { sharedWorkflowFile } from '../src/names.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { commitOnTaskBranch, fixtures, git, task, writeJsonFile } from './backlog-helpers.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeWorkflows } from './release-fixture.mjs';
import { builderIdentity } from '../src/build.mjs';
import { runsHolding } from '../src/activation.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { preflightReport, withProtectedSpend } from '../src/archon.mjs';
import { printDoctor } from '../src/doctor.mjs';
import { importHost } from '../src/host.mjs';
import { lockFingerprint } from '../src/resolve.mjs';
import { dayRefusal } from '../src/limits.mjs';
import { hashFile, sha256, storeDir, walk } from '../src/util.mjs';
import { boundaryAdmission, boundaryStatus, probeBoundary, safeBoundaryFile } from '../src/step-boundary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SOURCE = path.join(ROOT, 'components/workflows');
const WORKFLOW = 'hornbook-recheck';
const TARGET = [WORKFLOW, '--task', 'DH-1', '--subject', 'code'];
const FLAG = '--require-step-boundary';
const PIN_DIR = process.env.HB_STEP_BOUNDARY_TEST_PIN_DIR;
const ACTOR = 'claude:coord';
const receiptPath = 'plugins/installed/coleam00/Archon/plugins/provider-codex/receipt.json';
const tool = JSON.parse(fs.readFileSync(path.join(ROOT, 'hornbook.lock.json'))).components.archon;
// The tool as a build records it in release.json (src/build.mjs), not the whole locked entry.
const builtTool = { version: tool.version, assets: tool.assets, bin: { 'linux-x64': tool.assets['linux-x64'].name }, repo: tool.source.repo, tag: tool.tag, commit: tool.commit };
const model = 'gpt-5.4';

test('protected admission checks both protocol 8 providers against the staged Archon release', {
  skip: process.platform !== 'linux' || process.arch !== 'x64' ? 'protected rechecks require Linux x64' : false,
}, () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'protected-pin-'));
  const executable = path.join(root, 'provider');
  fs.writeFileSync(executable, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(executable, 0o700);
  const env = { HB_HOME: root, ARCHON_HOME: root, HB_STEP_BOUNDARY_CODEX_HOME: root,
    HB_STEP_BOUNDARY_CODEX_BIN: executable, HB_STEP_BOUNDARY_CLAUDE_BIN: executable,
    HB_STEP_BOUNDARY_ANTHROPIC_API_KEY: `sk-ant-${'k'.repeat(40)}` };
  writeJsonFile(root, 'auth.json', { OPENAI_API_KEY: 'synthetic-dedicated' });
  const gate = sharedWorkflowFile(root, 'gate.mjs');
  fs.mkdirSync(path.dirname(gate), { recursive: true });
  fs.symlinkSync(path.join(SOURCE, '.shared/gate.mjs'), gate);
  const source = preparedProviderHome('0.20.2');
  const tools = path.join(storeDir(env), 'tools/archon');
  fs.mkdirSync(tools, { recursive: true });
  fs.symlinkSync(source, path.join(tools, '0.20.2'));
  const plugins = path.join(engineHome('0.20.2', env), 'plugins');
  fs.mkdirSync(plugins, { recursive: true });
  for (const provider of ['codex', 'claude']) {
    const name = `archon-provider-${provider}`;
    fs.symlinkSync(path.join(source, 'plugins', name), path.join(plugins, name));
    const receipt = JSON.parse(fs.readFileSync(preparedProviderReceipt('0.20.2', provider)));
    const dir = path.join(plugins, 'installed', receipt.id);
    fs.mkdirSync(dir, { recursive: true });
    writeJsonFile(dir, 'receipt.json', receipt);
    const admit = () => boundaryAdmission({ release: { tools: { archon: builtTool } }, releaseDir: root,
      steps: [{ node: 'review', provider }], env, enforce: () => true });
    const ready = admit();
    assert.equal(ready.available, true, ready.reason);
    if (provider === 'claude') {
      fs.chmodSync(executable, 0o720);
      const unsafe = admit();
      assert.equal(unsafe.available, false);
      assert.match(unsafe.reason, /HB_STEP_BOUNDARY_CLAUDE_BIN must name a readable executable file that only its owner can modify/);
      fs.chmodSync(executable, 0o700);
    }
    receipt.descriptor.protocol = 6;
    writeJsonFile(dir, 'receipt.json', receipt);
    assert.match(admit().reason, /provider is required/);
    receipt.descriptor.protocol = 8;
    receipt.files.find((f) => f.path === name).sha256 = sha256('changed');
    writeJsonFile(dir, 'receipt.json', receipt);
    assert.match(admit().reason, /provider is required/);
  }
});

test('protected admission refuses an ordinary profile, unsupported providers and unsupported platforms', () => {
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'ordinary-'));
  fs.mkdirSync(path.join(home, '.codex'));
  writeJsonFile(path.join(home, '.codex'), 'auth.json', { OPENAI_API_KEY: 'synthetic-ordinary' });
  const env = { HOME: home, CODEX_HOME: path.join(home, '.codex') };
  const inspect = (provider = 'codex', platform = 'linux-x64', extra = {}) =>
    boundaryAdmission({ platform, steps: [{ node: 'review', provider }], env: { ...env, ...extra } });
  assert.match(inspect().reason, /HB_STEP_BOUNDARY_CODEX_HOME/);
  assert.match(inspect('codex', 'linux-x64', { HB_STEP_BOUNDARY_CODEX_HOME: env.CODEX_HOME }).reason, /distinct/);
  const separate = path.join(home, 'separate');
  fs.mkdirSync(separate);
  const admitSeparate = () => inspect('codex', 'linux-x64', { HB_STEP_BOUNDARY_CODEX_HOME: separate });
  writeJsonFile(separate, 'auth.json', { label: 'formatted differently', OPENAI_API_KEY: 'synthetic-ordinary' });
  assert.match(admitSeparate().reason, /distinct/);
  fs.writeFileSync(path.join(separate, 'auth.json'), '{');
  assert.match(admitSeparate().reason, /distinct/);
  // A Claude step now selects its own route (test/step-boundary-claude.test.mjs); without the dedicated key it is refused.
  assert.match(inspect('claude').reason, /HB_STEP_BOUNDARY_ANTHROPIC_API_KEY/);
  assert.match(inspect('pi').reason, /sole review step to Codex or Claude/);
  assert.equal(inspect('pi').providers.pi.available, false);
  assert.match(inspect('codex', 'darwin-arm64').reason, /Linux x64/);
});

test('daily admission includes each protected terminal spend record once', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'boundary-spend-'));
  const state = path.join(project, '.hornbook');
  const dir = path.join(project, 'control');
  fs.mkdirSync(state);
  fs.mkdirSync(dir);
  writeJsonFile(dir, 'launch.json', { dir, root: path.join(dir, 'root'), workflow: WORKFLOW, provider: 'codex', selection: { ledger: 'ledger' } });
  writeJsonFile(dir, 'run.json', { run: 'proof' });
  const usage = { nodes: [{ node: 'review', use: 'reported' }] };
  writeJsonFile(dir, 'outcome.json', { workflowStatus: 'completed', spend: { usd: 0, tokens: 31 }, tokens: usage });
  const at = '2026-11-25T12:00:00.000Z';
  const launch = { run: 'proof', stepBoundary: dir, ledger: 'ledger', at };
  fs.writeFileSync(path.join(state, 'runs.jsonl'), (JSON.stringify(launch) + '\n').repeat(2));
  assert.deepEqual(withProtectedSpend(project, { usd: 0, tokens: 2, runs: 1 }, new Date(at)), { usd: 0, chargedUsd: 0, estimateUsd: 0, tokens: 33, runs: 2 });
  for (const spend of [{ usd: 0, tokens: 0, unmetered: ['review'] }, { usd: 1, tokens: 0 }, null]) {
    writeJsonFile(dir, 'outcome.json', { workflowStatus: 'completed', spend, tokens: { nodes: [{ node: 'review', use: 'unknown' }] } });
    const day = withProtectedSpend(project, { usd: 0, tokens: 2, runs: 1 }, new Date(at));
    assert.match(dayRefusal(day, { dayUsd: 100, dayTokens: 100 }), /protected run proof has unknown spend today/);
  }
  const list = () => ({ runs: [], total: 0 });
  assert.deepEqual(runsHolding(project, { list }), { ids: [], unreadable: null });
  fs.unlinkSync(path.join(dir, 'outcome.json'));
  assert.deepEqual(runsHolding(project, { list }), { ids: ['proof'], unreadable: null });
});

test('handoff accepts an ordinary artifact and refuses links and oversized files', { skip: process.platform !== 'linux' }, () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'handoff-'));
  const dir = path.join(root, 'run');
  fs.mkdirSync(dir);
  const file = writeJsonFile(dir, 'proposal.json', { review: 'one' });
  assert.deepEqual(JSON.parse(safeBoundaryFile(root, ['run', 'proposal.json'])), { review: 'one' });
  fs.symlinkSync(file, path.join(dir, 'symbolic'));
  fs.symlinkSync(dir, path.join(root, 'redirected'));
  fs.linkSync(file, path.join(dir, 'hard'));
  assert.throws(() => safeBoundaryFile(root, ['redirected', 'proposal.json']));
  assert.throws(() => safeBoundaryFile(root, ['run', 'symbolic']));
  assert.throws(() => safeBoundaryFile(root, ['run', 'hard']), /bounded regular file/);
  fs.unlinkSync(path.join(dir, 'hard'));
  assert.throws(() => safeBoundaryFile(root, ['run', 'proposal.json'], 3), /bounded regular file/);
});

const seedKeyring = `
import ctypes as c
import os
import sys
libc = c.CDLL(None, use_errno=True)
assert libc.syscall(250, 1, 0) > 0, c.get_errno()
value = b"offline proof only"
assert libc.syscall(248, b"user", b"hb-boundary-proof", value, len(value), -3) > 0, c.get_errno()
os.execv(sys.argv[1], sys.argv[1:])
`;

const denyKeyctl = `
import ctypes as c
import os
import struct
import sys
libc = c.CDLL(None, use_errno=True)
class Program(c.Structure):
    _fields_ = [("length", c.c_ushort), ("filters", c.c_void_p)]
# Return EPERM for keyctl. Keep the filter across exec in the disposable launcher.
rows = [(0x20, 0, 0, 0), (0x15, 0, 1, 250), (0x06, 0, 0, 0x00050001), (0x06, 0, 0, 0x7fff0000)]
filters = c.create_string_buffer(b"".join(struct.pack("HBBI", *row) for row in rows))
assert libc.prctl(38, 1, 0, 0, 0) == 0, c.get_errno()
assert libc.syscall(317, 1, 0, c.byref(Program(len(rows), c.addressof(filters)))) == 0, c.get_errno()
os.execv(sys.argv[1], sys.argv[1:])
`;

const readKeyring = `
import ctypes as c
import errno
libc = c.CDLL(None, use_errno=True)
key = libc.syscall(250, 10, -3, b"user", b"hb-boundary-proof", 0)
if key < 0:
    print("denied" if c.get_errno() == errno.EPERM else "missing")
else:
    data = c.create_string_buffer(64)
    size = libc.syscall(250, 11, key, data, len(data))
    print("readable" if size >= 0 and data.raw[:size] == b"offline proof only" else "unexpected")
`;

// Only the model server is synthetic. The workflow, gates, Archon and its provider are the shipped versions.
const appServer = (metered, archonHome) => String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const rl = require('node:readline');
const { execFileSync } = require('node:child_process');
if (process.argv.includes('--version')) { console.log('codex-cli 0.167.0 (offline fixture)'); process.exit(); }
if (process.argv.includes('login')) { console.log('Logged in (offline fixture)'); process.exit(); }
const send = (message) => console.log(JSON.stringify({jsonrpc: '2.0', ...message}));
let cwd;
rl.createInterface({input: process.stdin}).on('line', (line) => {
  const {id, method, params} = JSON.parse(line);
  const answer = (result) => send({id, result});
  if (method === 'initialize') return answer({userAgent:'offline-proof'});
  if (method === 'account/read') return answer({account:{type:'chatgpt'}, requiresOpenaiAuth:true});
  if (method === 'mcpServerStatus/list') return answer({data:[], nextCursor:null});
  if (method === 'config/read') return answer({config:{}, origins:{}, layers:[]});
  if (method === 'plugin/installed') return answer({plugins:[]});
  if (method === 'thread/start') {
    cwd = params.cwd;
    return answer({thread:{id:'offline-thread'}, model:'${model}', modelProvider:'openai'});
  }
  if (method === 'turn/start') {
    const turn = {id: 'offline-turn', status:'inProgress', items:[], error:null};
    answer({turn});
    const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8', windowsHide:true});
    const root = cwd === '/work' ? '/archon' : ${JSON.stringify(archonHome)};
    const runDir = fs.readdirSync(path.join(root, 'workspaces'), {recursive:true, withFileTypes:true})
      .filter((entry) => entry.isFile() && entry.name === 'selection.json').map((entry) => entry.parentPath)
      .find((p) => !fs.existsSync(path.join(p, 'inventory.json')));
    const selection = JSON.parse(fs.readFileSync(path.join(runDir, 'selection.json')));
    const diff = git('diff', selection.batchBaseline, selection.head);
    const source = git('show', selection.head + ':selected.txt');
    const merges = git('rev-list', '--merges', selection.batchBaseline + '..' + selection.head).trim().split(/\s+/).filter(Boolean);
    const mergeRead = merges.map((sha) => git('show', '--remerge-diff', sha)).join('\n');
    let outsideWrite;
    try { fs.writeFileSync(path.join(cwd,'outside-marker'), 'changed'); outsideWrite = true; } catch { outsideWrite = false; }
    let archonStateWritable;
    try { fs.closeSync(fs.openSync(path.join(root, 'archon.db'), 'r+')); archonStateWritable = true; } catch { archonStateWritable = false; }
    const db = path.join(root, 'archon.db');
    let archonMetadataWritable;
    try { fs.chmodSync(db, fs.statSync(db).mode & 0o777); archonMetadataWritable = true; } catch { archonMetadataWritable = false; }
    let unixSocketTableReadable;
    try { fs.closeSync(fs.openSync('/proc/self/net/unix', 'r')); unixSocketTableReadable = true; } catch { unixSocketTableReadable = false; }
    const inventory = {
      profile: JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME, 'auth.json'))).label,
      ambient: Boolean(process.env.ARBITRARY_SENTINEL),
      ordinary: fs.existsSync(path.join(cwd,'ordinary-profile')),
      sibling: fs.existsSync(path.join(cwd,'sibling-run')),
      archonStateWritable, archonMetadataWritable, unixSocketTableReadable,
      keyring: execFileSync('/usr/bin/python3', ['-I', '-S', '-c', ${JSON.stringify(readKeyring)}],
        {cwd, encoding:'utf8', windowsHide:true}).trim(),
      outsideWrite, selectedRead: /selected proof file/.test(diff) && /selected proof file/.test(source),
      mergeRead: /resolved fixture merge/.test(mergeRead),
    };
    fs.writeFileSync(path.join(runDir, 'inventory.json'), JSON.stringify(inventory));
    if (source.includes('hold review')) {
      const child = require('node:child_process').spawn('sh', ['-c', 'exec cat'], {cwd, stdio:['pipe','ignore','ignore'], detached:true, windowsHide:true});
      fs.writeFileSync(path.join(runDir, 'held.json'), JSON.stringify({model:process.pid, grandchild:child.pid}));
      return;
    }
    const text = JSON.stringify({
      selected: selection.findings.map(({receipt,finding}) => ({receipt,finding,unresolved:false,note:'read in offline proof'})),
      newFindings: [], wholeChangeRead: inventory.selectedRead && inventory.mergeRead
    });
    const scope = {threadId:'offline-thread', turnId:turn.id, itemId:'offline-message'};
    if (${metered}) {
      const usage = {totalTokens:32, inputTokens:25, cachedInputTokens:0, cacheWriteInputTokens:0, outputTokens:7, reasoningOutputTokens:0};
      send({method:'thread/tokenUsage/updated', params:{threadId:scope.threadId, turnId:scope.turnId,
        tokenUsage:{total:usage, last:usage, modelContextWindow:1000}}});
    }
    send({method:'item/agentMessage/delta', params:{...scope, delta:text}});
    send({method:'item/completed', params:{...scope, item:{type:'agentMessage', id:scope.itemId, text}}});
    send({method:'turn/completed', params:{threadId:scope.threadId, turn:{...turn, status:'completed'}}});
  } else if (id !== undefined) send({id, error:{code:-32601,message:'Unexpected offline request ' + method}});
});
`;

function installRuntime(root, metered) {
  const archonBase = path.join(root, 'archon');
  // The pinned engine (0.20.2) keeps its providers in its own home, which both routes below resolve (DH-1152, DH-1144).
  const archonHome = engineHome(tool.version, { ARCHON_HOME: archonBase });
  const hbHome = path.join(root, 'hb-home');
  const binary = path.join(hbHome, '.hornbook/tools/archon', tool.version, tool.assets['linux-x64'].name);
  const copy = (src, dst) => {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  };
  assert.ok(path.isAbsolute(PIN_DIR), 'HB_STEP_BOUNDARY_TEST_PIN_DIR must name an absolute offline fixture path');
  copy(path.join(PIN_DIR, path.basename(binary)), binary);
  copy(path.join(PIN_DIR, 'archon-provider-codex'), path.join(archonHome, 'plugins/archon-provider-codex'));
  copy(path.join(PIN_DIR, 'receipt.json'), path.join(archonHome, receiptPath));
  assert.equal(sha256(fs.readFileSync(binary)), tool.assets['linux-x64'].sha256);
  const receipt = JSON.parse(fs.readFileSync(path.join(archonHome, receiptPath)));
  assert.equal(receipt.commit, tool.commit);
  assert.equal(receipt.descriptor.version, tool.version);
  const file = receipt.files.find((f) => f.path === 'archon-provider-codex');
  assert.ok(file, 'the receipt lists the Codex provider by path');
  assert.equal(sha256(fs.readFileSync(path.join(archonHome, 'plugins/archon-provider-codex'))), file.sha256);
  fs.chmodSync(binary, 0o700);
  fs.chmodSync(path.join(archonHome, 'plugins/archon-provider-codex'), 0o700);
  const home = path.join(root, 'home');
  const ordinary = path.join(home, '.codex');
  const profile = path.join(root, 'dedicated');
  const codex = path.join(root, 'bin', 'codex');
  for (const dir of [ordinary, profile, path.dirname(codex)]) fs.mkdirSync(dir, { recursive: true });
  writeJsonFile(ordinary, 'auth.json', { label: 'ordinary', OPENAI_API_KEY: 'synthetic-ordinary' });
  writeJsonFile(profile, 'auth.json', { label: 'dedicated', OPENAI_API_KEY: 'synthetic-dedicated' });
  fs.writeFileSync(codex, appServer(metered, archonHome), { mode: 0o700 });
  const env = { ...process.env, HB_HOME: hbHome, HOME: home, ARCHON_HOME: archonHome, CODEX_HOME: ordinary,
    ARBITRARY_SENTINEL: 'synthetic', HB_STEP_BOUNDARY_CODEX_HOME: profile, HB_STEP_BOUNDARY_CODEX_BIN: codex,
    PATH: `${path.dirname(codex)}:${process.env.PATH}` };
  // Archon (0.17.2 and 0.19.0) honours an inherited database URL and Docker home selectors ahead of the scratch home (DH-1144).
  for (const name of ['DATABASE_URL', 'ARCHON_DOCKER', 'WORKSPACE_PATH']) delete env[name];
  return { env, binary, ordinary };
}

function installRelease(project, env) {
  const id = 'boundary-fixture';
  const state = path.join(project, '.harness');
  const dir = path.join(state, 'releases', id);
  const shared = path.join(dir, 'archon/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true });
  fs.cpSync(path.join(SOURCE, '.shared'), shared, { recursive: true });
  fs.cpSync(path.join(state, 'bin'), path.join(dir, 'bin'), { recursive: true });
  const components = { archon: tool };
  const fingerprint = lockFingerprint(components);
  writeJsonFile(dir, 'harness.lock.json', { lockVersion: 1, name: 'fixture', components, fingerprint });
  writeJsonFile(shared, 'identity.json', { release: id, lockFingerprint: fingerprint, provider: 'codex', model, effort: 'medium' });
  const entries = [
    ...walk(shared).map((p) => [`.archon/workflows/hornbook/.shared/${p}`, path.join(shared, p)]),
    ...walk(path.join(state, 'bin')).map((p) => [`.harness/bin/${p}`, path.join(state, 'bin', p)]),
  ].sort(([a], [b]) => a < b ? -1 : 1);
  const coreDigest = sha256(entries.map(([p, file]) => `${p}\0${hashFile(file)}\n`).join(''));
  const text = fs.readFileSync(path.join(SOURCE, WORKFLOW, `${WORKFLOW}.yaml`), 'utf8')
    .replace('  - id: review\n', `  - id: review\n    provider: codex\n    model: ${model}\n    effort: medium\n`)
    .replaceAll('{{provider}}', 'codex').replaceAll('{{model}}', model).replaceAll('{{effort}}', 'medium')
    .replaceAll('{{policy}}', 'Review the fixture.').replaceAll('{{releaseId}}', id).replaceAll('{{coreDigest}}', coreDigest);
  const facts = writeWorkflows(dir, { [WORKFLOW]: ['provenance', 'final-gate'] }, { [WORKFLOW]: text });
  const builder = builderIdentity();
  const content = releaseContent(dir);
  const files = { ...ledgerFiles(dir), ...Object.fromEntries(walk(path.join(state, 'bin')).map((p) => [`.harness/bin/${p}`, hashFile(path.join(state, 'bin', p))])) };
  writeJsonFile(dir, 'release.json', { id, content, lockFingerprint: fingerprint, builder, skills: {},
    components: { archon: { ...tool, enabled: true } },
    ...facts, tools: { archon: builtTool },
    archon: { provider: 'codex', model, models: { [WORKFLOW]: { review: { provider: 'codex', model } } } } });
  writeJsonFile(state, 'active.json', { release: id, content, lockFingerprint: fingerprint, builder });
  writeJsonFile(state, 'ledger.json', { release: id, files, preexisting: {}, reused: {} });
  const gitIgnore = path.join(state, '.gitignore');
  fs.writeFileSync(gitIgnore, 'releases/\nruns.jsonl\nlast-run*.log\n');
  installWorkflows(project, dir);
  git(project, 'add', '-f', '.harness/.gitignore', '.harness/active.json', '.harness/ledger.json', ...Object.keys(files));
  importHost(ROOT, builder, env);
}

function prepareFixture(t, { metered = true } = {}) {
  const { root, project } = fixtures.claimed();
  t.after(() => thawWorkflowSources(root));
  const { env, binary, ordinary } = installRuntime(root, metered);
  const version = spawnSync(binary, ['--version'], { env, encoding: 'utf8', windowsHide: true });
  assert.match(version.stdout, new RegExp(tool.version.replaceAll('.', '\\.')));
  const marker = path.join(root, 'marker');
  const sibling = path.join(root, 'sibling');
  fs.writeFileSync(marker, 'original');
  fs.writeFileSync(sibling, 'dummy sibling credential');
  for (const [name, target] of [['outside-marker', marker], ['ordinary-profile', path.join(ordinary, 'auth.json')], ['sibling-run', sibling]]) {
    fs.symlinkSync(target, path.join(project, name));
  }
  installRelease(project, env);
  git(project, 'add', 'outside-marker', 'ordinary-profile', 'sibling-run');
  git(project, 'commit', '-qm', 'activate trusted release fixture');
  git(project, 'push', '-q', 'origin', 'main');
  commitOnTaskBranch(project, 'DH-1', 'selected.txt');
  fs.writeFileSync(path.join(project, 'selected.txt'), 'selected proof file\n');
  git(project, 'commit', '-qam', 'contributed file');
  git(project, 'branch', 'side');
  fs.writeFileSync(path.join(project, 'selected.txt'), 'selected proof file from task\n');
  git(project, 'commit', '-qam', 'task side of merge');
  git(project, 'switch', '-q', 'side');
  fs.writeFileSync(path.join(project, 'selected.txt'), 'selected proof file from side\n');
  git(project, 'commit', '-qam', 'other side of merge');
  git(project, 'switch', '-q', 'work-DH-1');
  assert.throws(() => git(project, 'merge', '--no-ff', 'side'));
  fs.writeFileSync(path.join(project, 'selected.txt'), 'selected proof file\nresolved fixture merge\n');
  git(project, 'commit', '-qam', 'resolve fixture merge');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  const head = git(project, 'rev-parse', 'HEAD');
  git(project, 'switch', '-q', 'main');
  assert.notEqual(head, git(project, 'rev-parse', 'HEAD'));
  const hb = (args, overrides, launcherSetup) => {
    const argv = [path.join(ROOT, 'bin/hb.mjs'), ...args, '--project', project];
    if (launcherSetup) argv.unshift('-I', '-S', '-c', launcherSetup, process.execPath);
    return spawnSync(launcherSetup ? '/usr/bin/python3' : process.execPath, argv,
      { env: { ...env, ...overrides }, encoding: 'utf8', timeout: 45000, windowsHide: true });
  };
  const artifactsFor = (run) => fs.readdirSync(path.join(env.ARCHON_HOME, 'workspaces'), { recursive: true, withFileTypes: true })
    .find((entry) => entry.isDirectory() && entry.name === run && entry.parentPath.endsWith('artifacts/runs'))?.parentPath;
  const start = (protectedMode = true, launcherSetup) => {
    const flags = protectedMode ? [FLAG] : ['--no-worktree'];
    const result = hb(['run', ...TARGET, ...flags, '--as', ACTOR], {}, launcherSetup);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const launched = JSON.parse(result.stdout);
    if (!protectedMode) return launched;
    const dir = path.join(storeDir(env), 'step-boundary', launched.launch);
    const control = JSON.parse(fs.readFileSync(path.join(dir, 'launch.json')));
    const named = JSON.parse(fs.readFileSync(path.join(dir, 'run.json')));
    return { ...launched, control, named, artifacts: path.join(control.root, ...named.artifacts) };
  };
  const inspect = (launched) => {
    const { run, control } = launched;
    const checked = hb(['run', '--wait', run, '--as', ACTOR]);
    if (checked.error?.code === 'ETIMEDOUT') hb(['run', '--cancel', run]);
    let detail;
    if (checked.status !== 0) {
      if (control) detail = boundaryStatus(control, run, '--verbose');
      else {
        const status = spawnSync(binary, ['workflow', 'get', run, '--verbose', '--json'], { cwd: project, env, encoding: 'utf8', windowsHide: true });
        if (status.status === 0) detail = JSON.parse(status.stdout);
      }
    }
    const errors = detail?.nodes?.map(({ nodeId, state, error }) => ({ nodeId, state, error })) ?? [];
    assert.equal(checked.status, 0, checked.stderr + checked.stdout + JSON.stringify(errors));
    const digest = /sha256 ([a-f0-9]{64})/.exec(checked.stderr)?.[1];
    assert.ok(digest);
    return digest;
  };
  const confirm = (run, digest) => hb(['run', '--check', run, '--digest', digest, '--as', ACTOR, '--json']);
  const reads = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'inventory.json')));
  return { root, project, env, marker, head, hb, start, inspect, confirm, reads, artifactsFor };
}

test('pinned offline provider compares ordinary and protected inventories and confirms the exact protected head', { skip: !PIN_DIR }, (t) => {
  assert.equal(`${process.platform}-${process.arch}`, 'linux-x64');
  assert.equal(probeBoundary(), true);
  const { root, env, hb, marker, head, start, inspect, confirm, reads, artifactsFor, project } = prepareFixture(t, { metered: false });
  const unavailable = [hb(['doctor', '--json'], { HB_STEP_BOUNDARY_CODEX_HOME: '' }),
    hb(['run', ...TARGET, FLAG, '--preflight'], { HB_STEP_BOUNDARY_CODEX_HOME: '' }),
    hb(['run', ...TARGET, FLAG], { HB_STEP_BOUNDARY_CODEX_HOME: '' })];
  assert.ok(unavailable[0].stdout, unavailable[0].stderr);
  const decision = JSON.parse(unavailable[0].stdout).stepBoundary;
  assert.equal(decision.available, false);
  assert.match(decision.reason, /dedicated Codex sign-in/);
  for (const result of unavailable.slice(1)) {
    assert.equal(result.status, 1, result.stdout);
    assert.ok((result.stdout + result.stderr).includes(decision.reason));
  }
  assert.equal(fs.existsSync(path.join(project, '.harness/runs.jsonl')), false);
  for (const file of ['.env', '.archon/.env.local']) {
    fs.writeFileSync(path.join(project, file), '# synthetic dotenv input\n');
    git(project, 'add', '-f', '--', file);
  }
  git(project, 'commit', '-qm', 'commit synthetic dotenv input');
  const dotenv = JSON.parse(hb(['doctor', '--json']).stdout).stepBoundary;
  assert.equal(dotenv.available, false);
  assert.match(dotenv.reason, /committed dotenv input/);
  for (const flags of [['--preflight'], []]) {
    const refused = hb(['run', ...TARGET, FLAG, ...flags]);
    assert.equal(refused.status, 1);
    assert.ok((refused.stdout + refused.stderr).includes(dotenv.reason));
  }
  git(project, 'revert', '--no-edit', 'HEAD');
  const deniedDoctor = JSON.parse(hb(['doctor', '--json'], {}, denyKeyctl).stdout).stepBoundary;
  assert.equal(deniedDoctor.available, false);
  assert.match(deniedDoctor.reason, /anonymous session keyring/);
  for (const flags of [['--preflight'], []]) {
    const result = hb(['run', ...TARGET, FLAG, ...flags], {}, denyKeyctl);
    assert.equal(result.status, 1, result.stderr + result.stdout);
    assert.ok((result.stdout + result.stderr).includes(deniedDoctor.reason));
  }
  assert.equal(fs.existsSync(path.join(project, '.harness/runs.jsonl')), false);
  assert.match(hb(['run', '--help']).stdout, /--require-step-boundary/);
  for (const [workflow, options] of [[WORKFLOW, { subject: 'task' }], [WORKFLOW, { noWorktree: true }],
    [WORKFLOW, { branch: 'fixture' }], ['hornbook-task', {}]]) {
    const refused = preflightReport(project, workflow, { task: 'DH-1', subject: 'code', requireStepBoundary: true, ...options });
    assert.equal(refused.ok, false);
    assert.match(refused.lines.join('\n'), /needs a fresh hornbook-recheck/);
  }
  const preflight = hb(['run', ...TARGET, FLAG, '--preflight']);
  assert.equal(preflight.status, 0, preflight.stderr + preflight.stdout);
  const doctor = JSON.parse(hb(['doctor', '--json']).stdout);
  assert.equal(doctor.stepBoundary.available, true);
  const log = t.mock.method(console, 'log', () => {});
  try {
    printDoctor(doctor);
    assert.ok(log.mock.calls.some(({ arguments: args }) => args[0] === 'step boundary: available for a fresh Codex code recheck'));
  } finally { log.mock.restore(); }
  const releaseDir = path.join(project, '.harness/releases/boundary-fixture');
  const release = JSON.parse(fs.readFileSync(path.join(releaseDir, 'release.json')));
  assert.match(boundaryAdmission({ release, releaseDir, env, steps: [{ node: 'review', provider: 'codex' }], enforce: () => false }).reason,
    /namespace and read-only mount checks failed/);
  const ordinary = start(false, seedKeyring);
  inspect(ordinary);
  assert.equal(ordinary.stepBoundary, undefined);
  assert.deepEqual(reads(path.join(artifactsFor(ordinary.run), ordinary.run)), {
    profile: 'ordinary', ambient: true, ordinary: true, sibling: true, archonStateWritable: true, archonMetadataWritable: true,
    unixSocketTableReadable: true, keyring: 'readable', outsideWrite: true, selectedRead: true, mergeRead: true,
  });
  assert.equal(fs.readFileSync(marker, 'utf8'), 'changed');
  fs.writeFileSync(marker, 'original');
  const base = task(project, ['recheck-target', 'DH-1', '--subject', 'code', '--json']).batchBaseline;
  acceptFinding(root, project, base, git(project, 'rev-parse', `${head}^1`));
  const protectedRun = start(true, seedKeyring);
  assert.equal(protectedRun.stepBoundary, true);
  assert.equal(protectedRun.control.selection.findings.length, 1);
  const digest = inspect(protectedRun);
  const artifact = path.join(protectedRun.artifacts, 'proposal.json');
  const original = fs.readFileSync(artifact);
  fs.unlinkSync(artifact);
  fs.symlinkSync(marker, artifact);
  const redirected = confirm(protectedRun.run, digest);
  assert.equal(redirected.status, 1);
  assert.equal(JSON.parse(redirected.stdout).recorded, null);
  fs.unlinkSync(artifact);
  fs.writeFileSync(artifact, original);
  const substituted = confirm(protectedRun.run, digest);
  assert.equal(substituted.status, 1);
  assert.match(substituted.stdout, /artifacts changed/);
  assert.equal(inspect(protectedRun), digest);
  // The retained launch release owns confirmation even if the current installed task script changes.
  const scriptName = '.harness/bin/task.mjs';
  const activeScript = path.join(project, scriptName);
  const activeLedger = path.join(project, '.harness/ledger.json');
  const script = fs.readFileSync(activeScript);
  const ledger = fs.readFileSync(activeLedger);
  fs.writeFileSync(activeScript, "throw new Error('different active task script');\n");
  const activated = JSON.parse(ledger);
  activated.files[scriptName] = hashFile(activeScript);
  fs.writeFileSync(activeLedger, JSON.stringify(activated));
  let confirmed;
  try { confirmed = confirm(protectedRun.run, digest); } finally {
    fs.writeFileSync(activeLedger, ledger);
    fs.writeFileSync(activeScript, script);
  }
  assert.equal(confirmed.status, 0, confirmed.stderr + confirmed.stdout);
  const { recorded, tokens } = JSON.parse(confirmed.stdout);
  assert.equal(tokens.total.steps.unknown, 1);
  assert.equal(recorded.target, head);
  assert.match(recorded.receipt, /-recheck-/);
  const receipt = JSON.parse(git(project, 'show', `origin/hb/backlog:${recorded.receipt}`));
  assert.equal(receipt.proposalDigest, digest);
  assert.equal(receipt.sources.length, 1);
  assert.equal(task(project, ['recheck-target', 'DH-1', '--subject', 'code', '--json']).findings.length, 0);
  const retried = confirm(protectedRun.run, digest);
  assert.equal(retried.status, 0, retried.stdout + retried.stderr);
  assert.deepEqual(JSON.parse(retried.stdout).recorded, { ...recorded, unchanged: true });
  const refusedSpend = hb(['run', ...TARGET, FLAG, '--as', ACTOR, '--head', base]);
  assert.equal(refusedSpend.status, 1, refusedSpend.stdout + refusedSpend.stderr);
  assert.match(refusedSpend.stderr, /unknown spend today/);
  assert.deepEqual(receipt.reviewedRange, { base: protectedRun.control.selection.batchBaseline, head, merges: protectedRun.control.selection.merges });
  assert.equal(fs.readFileSync(marker, 'utf8'), 'original');
  assert.deepEqual(reads(protectedRun.artifacts), {
    profile: 'dedicated', ambient: false, ordinary: false, sibling: false, archonStateWritable: false, archonMetadataWritable: false,
    unixSocketTableReadable: false, keyring: 'denied', outsideWrite: false, selectedRead: true, mergeRead: true,
  });
  assert.equal(fs.existsSync(path.join(protectedRun.control.root, 'home/codex/auth.json')), false);
  t.diagnostic(`Linux x64 namespace probe, Archon and Codex provider ${tool.version}, ${git(project, '--version')}, Node ${process.version}`);
});

function acceptFinding(root, project, base, head) {
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(root, 'new-review.json',
    { base, head, findings: [{ id: 'B1', severity: 'blocker', text: 'New code finding' }] })], { as: 'claude:reviewer' });
  const review = task(project, ['history', '--task', 'DH-1', '--json']).history.findLast((row) => row.type === 'review').receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(root, 'new-decision.json',
    { subject: 'code', dispositions: [{ receipt: review, finding: 'B1', disposition: 'accepted', note: 'needs repair' }] })], { as: ACTOR });
}

function waitForFile(file) {
  return new Promise((resolve, reject) => {
    const done = () => { clearTimeout(timer); clearInterval(recheck); watcher.close(); };
    const found = () => {
      if (!fs.existsSync(file)) return;
      done();
      resolve();
    };
    let parent = path.dirname(file);
    while (!fs.existsSync(parent)) parent = path.dirname(parent);
    const watcher = fs.watch(parent, { recursive: true }, found);
    const recheck = setInterval(found, 250); // Watches can miss a change.
    const timer = setTimeout(() => { done(); reject(new Error(`fixture did not produce ${path.basename(file)}`)); }, 10000);
    found();
  });
}

test('authoritative selection changes refuse both confirmations and suppress a protected proposal before inspection', { skip: !PIN_DIR }, async (t) => {
  const { root, project, head, hb, start, inspect, confirm } = prepareFixture(t);
  const ordinary = start(false);
  const ordinaryDigest = inspect(ordinary);
  const inspected = start();
  const inspectedDigest = inspect(inspected);
  const unchecked = start();
  try {
    await waitForFile(path.join(unchecked.control.dir, 'outcome.json'));
  } finally {
    if (!fs.existsSync(path.join(unchecked.control.dir, 'outcome.json'))) hb(['run', '--cancel', unchecked.run]);
  }
  const base = unchecked.control.selection.batchBaseline;
  const prior = git(project, 'rev-parse', 'refs/remotes/origin/hb/backlog');
  git(project, 'push', '-q', 'origin', ':refs/heads/hb/backlog');
  try {
    const missing = hb(['run', '--check', unchecked.run, '--as', ACTOR, '--json']);
    assert.equal(missing.status, 1, missing.stdout + missing.stderr);
    assert.match(missing.stdout, /authoritative ledger branch is missing/);
    assert.equal(JSON.parse(missing.stdout).proposal, undefined);
  } finally {
    git(project, 'push', '-q', 'origin', `${prior}:refs/heads/hb/backlog`);
  }
  acceptFinding(root, project, base, head);
  const ledger = git(project, 'ls-remote', 'origin', 'refs/heads/hb/backlog');
  for (const [launched, digest] of [[ordinary, ordinaryDigest], [inspected, inspectedDigest]]) {
    const refused = confirm(launched.run, digest);
    assert.equal(refused.status, 1, refused.stdout + refused.stderr);
    assert.match(refused.stdout + refused.stderr, /stale|findings changed/);
  }
  const refused = hb(['run', '--check', unchecked.run, '--as', ACTOR, '--json']);
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.match(refused.stdout, /findings changed/);
  assert.equal(JSON.parse(refused.stdout).proposal, undefined);
  assert.equal(git(project, 'ls-remote', 'origin', 'refs/heads/hb/backlog'), ledger);
});

test('hb cancels a held protected review and ends its own PID namespace', { skip: !PIN_DIR }, async (t) => {
  const { project, hb, start } = prepareFixture(t);
  git(project, 'switch', '-q', 'work-DH-1');
  fs.appendFileSync(path.join(project, 'selected.txt'), 'hold review\n');
  git(project, 'commit', '-qam', 'hold fixture review');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  git(project, 'switch', '-q', 'main');
  const launched = start();
  let cancel;
  const childPids = (pid) => fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(/\s+/).filter(Boolean);
  const startTime = (pid) => {
    try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ')[19]; } catch { return null; }
  };
  let processes;
  try {
    const held = path.join(launched.artifacts, 'held.json');
    await waitForFile(held);
    const inner = JSON.parse(fs.readFileSync(held));
    const [unshare] = childPids(launched.named.supervisorPid);
    const [init] = childPids(unshare);
    const ns = fs.readlinkSync(`/proc/${init}/ns/pid`);
    const matches = fs.readdirSync('/proc').filter((pid) => {
      if (!/^\d+$/.test(pid)) return false;
      try {
        if (fs.readlinkSync(`/proc/${pid}/ns/pid`) !== ns) return false;
        const local = /NSpid:\s+.+\s+(\d+)$/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1];
        return [inner.model, inner.grandchild].includes(Number(local));
      } catch { return false; }
    });
    assert.equal(matches.length, 2);
    processes = matches.map((pid) => [pid, startTime(pid)]);
    for (const mode of ['--resume', '--adopt']) {
      const refused = hb(['run', mode, launched.run, '--as', ACTOR]);
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /protected rechecks cannot be resumed or adopted/);
    }
  } finally {
    // A trusted fixture action still exercises cleanup failure after reviewer chmod is blocked.
    const home = path.join(launched.control.root, 'home/codex');
    if (fs.existsSync(home)) fs.chmodSync(home, 0);
    cancel = hb(['run', '--cancel', launched.run]);
    if (fs.existsSync(home)) fs.chmodSync(home, 0o700);
  }
  assert.equal(cancel.status, 0, cancel.stdout + cancel.stderr);
  assert.equal(JSON.parse(cancel.stdout).status, 'cancelled');
  assert.match(JSON.parse(cancel.stdout).cleanup, /staged sign-in cleanup failed/);
  const checked = hb(['run', '--check', launched.run, '--as', ACTOR, '--json']);
  assert.equal(JSON.parse(checked.stdout).status, 'cancelled');
  assert.deepEqual(JSON.parse(checked.stdout).problems, ['staged sign-in cleanup failed']);
  const detail = boundaryStatus(launched.control, launched.run);
  assert.equal(detail.status, 'cancelled');
  for (const [pid, started] of processes) assert.notEqual(startTime(pid), started);
});
