import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { commitOnTaskBranch, fixtures, git, task, writeJsonFile } from './backlog-helpers.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeWorkflows } from './release-fixture.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { lockFingerprint } from '../src/resolve.mjs';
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
const model = 'gpt-5.4';

test('protected admission refuses an ordinary profile, unsupported providers and unsupported platforms', () => {
  const home = fs.mkdtempSync(path.join(TEST_TMP, 'ordinary-'));
  fs.mkdirSync(path.join(home, '.codex'));
  writeJsonFile(path.join(home, '.codex'), 'auth.json', { synthetic: true });
  const env = { HOME: home, CODEX_HOME: path.join(home, '.codex') };
  const inspect = (provider = 'codex', platform = 'linux-x64', extra = {}) =>
    boundaryAdmission({ platform, steps: [{ node: 'review', provider }], env: { ...env, ...extra } });
  assert.match(inspect().reason, /HB_STEP_BOUNDARY_CODEX_HOME/);
  assert.match(inspect('codex', 'linux-x64', { HB_STEP_BOUNDARY_CODEX_HOME: env.CODEX_HOME }).reason, /distinct/);
  assert.match(inspect('claude').reason, /sole review step to Codex/);
  assert.equal(inspect('pi').providers.pi.available, false);
  assert.match(inspect('codex', 'darwin-arm64').reason, /Linux x64/);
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

// Only the model server is synthetic. The workflow, gates, Archon and its provider are the shipped versions.
const appServer = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const rl = require('node:readline');
const { execFileSync } = require('node:child_process');
if (process.argv.includes('--version')) { console.log('codex-cli 0.167.0 (offline fixture)'); process.exit(); }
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
    const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8'});
    const root = process.env.ARCHON_HOME;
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
    const inventory = {
      profile: JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME, 'auth.json'))).label,
      ambient: Boolean(process.env.ARBITRARY_SENTINEL),
      ordinary: fs.existsSync(path.join(cwd,'ordinary-profile')),
      sibling: fs.existsSync(path.join(cwd,'sibling-run')),
      outsideWrite, selectedRead: /selected proof file/.test(diff) && /selected proof file/.test(source),
      mergeRead: /resolved fixture merge/.test(mergeRead),
    };
    fs.writeFileSync(path.join(runDir, 'inventory.json'), JSON.stringify(inventory));
    if (source.includes('hold review')) {
      const child = require('node:child_process').spawn('sh', ['-c', 'exec cat'], {cwd, stdio:['pipe','ignore','ignore'], detached:true});
      fs.writeFileSync(path.join(runDir, 'held.json'), JSON.stringify({model:process.pid, grandchild:child.pid}));
      return;
    }
    const text = JSON.stringify({
      selected: selection.findings.map(({receipt,finding}) => ({receipt,finding,unresolved:false,note:'read in offline proof'})),
      newFindings: [], wholeChangeRead: inventory.selectedRead && inventory.mergeRead
    });
    const scope = {threadId:'offline-thread', turnId:turn.id, itemId:'offline-message'};
    send({method:'item/agentMessage/delta', params:{...scope, delta:text}});
    send({method:'item/completed', params:{...scope, item:{type:'agentMessage', id:scope.itemId, text}}});
    send({method:'turn/completed', params:{threadId:scope.threadId, turn:{...turn, status:'completed'}}});
  } else if (id !== undefined) send({id, error:{code:-32601,message:'Unexpected offline request ' + method}});
});
`;

function installRuntime(root) {
  const archonHome = path.join(root, 'archon');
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
  assert.equal(sha256(fs.readFileSync(path.join(archonHome, 'plugins/archon-provider-codex'))), receipt.files[0].sha256);
  fs.chmodSync(binary, 0o700);
  fs.chmodSync(path.join(archonHome, 'plugins/archon-provider-codex'), 0o700);
  const home = path.join(root, 'home');
  const ordinary = path.join(home, '.codex');
  const profile = path.join(root, 'dedicated');
  const codex = path.join(root, 'bin', 'codex');
  for (const dir of [ordinary, profile, path.dirname(codex)]) fs.mkdirSync(dir, { recursive: true });
  writeJsonFile(ordinary, 'auth.json', { label: 'ordinary' });
  writeJsonFile(profile, 'auth.json', { label: 'dedicated' });
  fs.writeFileSync(codex, appServer, { mode: 0o700 });
  const env = { ...process.env, HB_HOME: hbHome, HOME: home, ARCHON_HOME: archonHome, CODEX_HOME: ordinary,
    ARBITRARY_SENTINEL: 'synthetic', HB_STEP_BOUNDARY_CODEX_HOME: profile, HB_STEP_BOUNDARY_CODEX_BIN: codex,
    PATH: `${path.dirname(codex)}:${process.env.PATH}` };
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
    ...facts, tools: { archon: { ...tool, bin: { 'linux-x64': tool.assets['linux-x64'].name } } },
    archon: { provider: 'codex', model, models: { [WORKFLOW]: { review: { provider: 'codex', model } } } } });
  writeJsonFile(state, 'active.json', { release: id, content, lockFingerprint: fingerprint, builder });
  writeJsonFile(state, 'ledger.json', { release: id, files, preexisting: {}, reused: {} });
  const gitIgnore = path.join(state, '.gitignore');
  fs.writeFileSync(gitIgnore, 'releases/\nruns.jsonl\nlast-run*.log\n');
  installWorkflows(project, dir);
  git(project, 'add', '-f', '.harness/.gitignore', '.harness/active.json', '.harness/ledger.json', ...Object.keys(files));
  importHost(ROOT, builder, env);
}

test('pinned offline Archon and Codex provider run and confirm a protected code recheck', { skip: !PIN_DIR }, (t) => {
  assert.equal(`${process.platform}-${process.arch}`, 'linux-x64');
  assert.equal(probeBoundary(), true);
  const { root, project } = fixtures.claimed();
  const { env, binary, ordinary } = installRuntime(root);
  const version = spawnSync(binary, ['--version'], { env, encoding: 'utf8' });
  assert.match(version.stdout, /0\.14\.0/);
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
  const hb = (args, overrides) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args, '--project', project],
    { env: { ...env, ...overrides }, encoding: 'utf8', timeout: 45000 });
  const preflight = hb(['run', ...TARGET, FLAG, '--preflight']);
  assert.equal(preflight.status, 0, preflight.stderr + preflight.stdout);
  const launch = hb(['run', ...TARGET, FLAG, '--as', ACTOR]);
  assert.equal(launch.status, 0, launch.stderr + launch.stdout);
  const { run, launch: launchId } = JSON.parse(launch.stdout);
  const launchRoot = path.join(storeDir(env), 'step-boundary', launchId);
  const control = JSON.parse(fs.readFileSync(path.join(launchRoot, 'launch.json')));
  const checked = hb(['run', '--wait', run, '--as', ACTOR, '--json']);
  const errors = checked.status === 0 ? [] : boundaryStatus(control, run, '--verbose')?.nodes?.map(({ nodeId, state, error }) => ({ nodeId, state, error }));
  if (checked.error?.code === 'ETIMEDOUT') hb(['run', '--cancel', run]);
  assert.equal(checked.status, 0, checked.stderr + checked.stdout + JSON.stringify(errors));
  const digest = /sha256 ([a-f0-9]{64})/.exec(checked.stderr)?.[1];
  assert.ok(digest);
  const confirmed = hb(['run', '--check', run, '--digest', digest, '--as', ACTOR, '--json']);
  assert.equal(confirmed.status, 0, confirmed.stderr + confirmed.stdout);
  const { recorded } = JSON.parse(confirmed.stdout);
  assert.equal(recorded.target, head);
  assert.match(recorded.receipt, /-recheck-/);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'original');
  const { artifacts } = JSON.parse(fs.readFileSync(path.join(launchRoot, 'run.json')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(launchRoot, 'root', ...artifacts, 'inventory.json'))), {
    profile: 'dedicated', ambient: false, ordinary: false, sibling: false, outsideWrite: false, selectedRead: true, mergeRead: true,
  });
  t.diagnostic('Linux x64 namespace probe, pinned Archon 0.14.0 and matching Codex provider verified offline');
});
