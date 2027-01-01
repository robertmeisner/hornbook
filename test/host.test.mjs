import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { interrupt, spawnWait } from './interrupt-cli.mjs';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import cp, { spawnSync } from 'node:child_process';
import { archonTry } from '../src/archon.mjs';
import { verifyRun } from '../src/run-verify.mjs';
import { hostPath, hostRelease, importHost, recoveryBinding, verifyHost } from '../src/host.mjs';
import { hashFile, treeHash, walk } from '../src/util.mjs';
import { ledgerFiles, releaseContent, writeLock, writeWorkflow } from './release-fixture.mjs';
import { placeStandIn, standInBytes } from './stand-in-binary.mjs';
import { removeFolder } from './remove-folder.mjs';
import { madeHere } from './test-root.mjs';

const base = process.env.HB_TEST_TMP ?? path.join(os.tmpdir(), 'hb-test-tmp');
fs.mkdirSync(base, { recursive: true });
const root = fs.mkdtempSync(path.join(base, madeHere('host-')));
test.after(() => removeFolder(root));

test('imports and rechecks the complete host, including paths with spaces', (t) => {
  const source = path.join(root, 'source with spaces');
  for (const f of ['bin/hb.mjs', 'src/archon.mjs', 'src/util.mjs', 'components/backlog/lib/process-tree.mjs', 'package.json']) {
    fs.mkdirSync(path.dirname(path.join(source, f)), { recursive: true });
    fs.writeFileSync(path.join(source, f), f);
  }
  const builder = { hostFingerprint: treeHash(source, walk(source)) };
  const env = { HB_HOME: path.join(root, 'home with spaces') };
  const snapshot = importHost(source, builder, env);
  assert.equal(importHost(source, builder, env), snapshot);
  const read = t.mock.method(fs, 'readFileSync');
  assert.equal(verifyHost(snapshot, builder), snapshot);
  const reads = read.mock.calls.map((call) => path.relative(snapshot, String(call.arguments[0])).split(path.sep).join('/')).sort();
  read.mock.restore();
  assert.deepEqual(reads, walk(snapshot), 'an unchanged copy has each of its files read once');
  fs.chmodSync(path.join(snapshot, 'src/util.mjs'), 0o644);
  fs.writeFileSync(path.join(snapshot, 'src/util.mjs'), 'changed');
  assert.throws(() => verifyHost(snapshot, builder), /fingerprint differs/);
  assert.throws(() => importHost(source, builder, env), /fingerprint differs/);
  assert.throws(() => verifyHost(source, {}), /no complete host fingerprint/);
  // A copy that lost a file is refused by the name of that file.
  fs.writeFileSync(path.join(source, 'bin/hb.mjs'), "import '../src/lost.mjs';\n");
  fs.writeFileSync(path.join(source, 'src/lost.mjs'), 'export {};\n');
  const whole = { hostFingerprint: treeHash(source, walk(source)) };
  const damaged = importHost(source, whole, env);
  fs.rmSync(path.join(damaged, 'src/lost.mjs'), { force: true });
  assert.throws(() => verifyHost(damaged, whole), /missing host import src\/lost\.mjs/);
  // A source that never had the file matches its own fingerprint and still does not enter the store.
  fs.rmSync(path.join(source, 'src/lost.mjs'));
  const incomplete = { hostFingerprint: treeHash(source, walk(source)) };
  const kept = fs.readdirSync(path.dirname(snapshot));
  assert.throws(() => importHost(source, incomplete, env), /missing host import src\/lost\.mjs/);
  assert.deepEqual(fs.readdirSync(path.dirname(snapshot)), kept);
});


test('DH-3173: a copy brings the guide of its own code, outside its fingerprint', (t) => {
  const source = path.join(root, 'guide source');
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(source, f)), { recursive: true }); fs.writeFileSync(path.join(source, f), text); };
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: source, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  for (const f of ['bin/hb.mjs', 'src/archon.mjs', 'src/util.mjs', 'components/backlog/lib/process-tree.mjs', 'package.json']) write(f, f);
  const code = walk(source);
  const pages = ['docs/guide.md', 'docs/guide/runs.md'];
  for (const f of pages) write(f, 'recorded');
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const builder = { hostFingerprint: treeHash(source, code), fingerprint: treeHash(source, code.filter((f) => !f.startsWith('components/'))), revision: git('rev-parse', 'HEAD') };
  const env = { HB_HOME: path.join(root, 'guide home') };
  const read = (host) => pages.map((f) => fs.readFileSync(path.join(host, f), 'utf8'));
  const host = importHost(source, builder, env);
  assert.deepEqual(read(host), ['recorded', 'recorded']);
  assert.deepEqual(walk(host), [...code, ...pages].sort());

  // Its fingerprint holds without the pages, and a copy from before gets those of its own revision when the source moved on.
  fs.rmSync(path.join(host, 'docs'), { recursive: true });
  assert.equal(verifyHost(host, builder), host);
  write('src/util.mjs', 'later');
  for (const f of pages) write(f, 'later');
  importHost(source, builder, env);
  assert.deepEqual(read(host), ['recorded', 'recorded']);

  // Without a source for the pages the copy still works, and nothing stays behind in the store.
  fs.rmSync(path.join(host, 'docs'), { recursive: true });
  assert.equal(importHost(host, builder, env), host);
  assert.deepEqual(fs.readdirSync(path.dirname(host)), [path.basename(host)]);

  // A page that is a link is no page, and its target keeps its rights. A temporary folder that stays behind stops nothing.
  const own = { hostFingerprint: treeHash(source, code) };
  const env2 = { HB_HOME: path.join(root, 'guide home 2') };
  const target = path.join(root, 'linked page.md');
  fs.writeFileSync(target, 'elsewhere');
  const mode = fs.statSync(target).mode;
  if (process.platform !== 'win32') fs.symlinkSync(target, path.join(source, 'docs/guide/linked.md'));
  const remove = fs.rmSync;
  t.mock.method(fs, 'rmSync', (...args) => {
    if (fs.existsSync(path.join(hostPath(own, env2), 'docs'))) throw Object.assign(new Error('read-only'), { code: 'EACCES' });
    return remove(...args);
  });
  const copy = importHost(source, own, env2);
  t.mock.restoreAll();
  assert.deepEqual(walk(copy), [...code, ...pages].sort());
  assert.deepEqual(read(copy), ['later', 'later']);
  assert.equal(fs.statSync(target).mode, mode);

  // This hb holds other code than the copy, and no revision is recorded: that is known without a walk of its checkout.
  const checkout = path.resolve(import.meta.dirname, '..');
  fs.rmSync(path.join(copy, 'docs'), { recursive: true });
  const listed = t.mock.method(fs, 'readdirSync');
  importHost(checkout, own, env2);
  const folders = listed.mock.calls.map((call) => path.resolve(String(call.arguments[0])));
  t.mock.restoreAll();
  assert.ok(!folders.includes(checkout), 'the checkout was walked for pages it cannot give');
  assert.equal(fs.existsSync(path.join(copy, 'docs')), false);
});

test('retains the complete host from a locally recorded legacy revision', (t) => {
  const source = path.join(root, 'recorded source');
  fs.mkdirSync(source);
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: source, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  fs.writeFileSync(path.join(source, 'earlier.txt'), 'earlier');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'earlier');
  for (const f of ['bin/hb.mjs', 'src/archon.mjs', 'src/util.mjs', 'components/backlog/lib/process-tree.mjs', 'package.json']) {
    fs.mkdirSync(path.dirname(path.join(source, f)), { recursive: true });
    fs.writeFileSync(path.join(source, f), f);
  }
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');
  const builder = { revision: git('rev-parse', 'HEAD'), fingerprint: treeHash(source, walk(source).filter((f) => /^(bin|src)\/|^package\.json$/.test(f))) };
  const env = { HB_HOME: path.join(root, 'legacy home') };
  const snapshot = importHost(source, builder, env);
  const length = path.join(hostPath(builder, env), '.git').length;
  const longHome = path.join(env.HB_HOME, 'x'.repeat(120), 'y'.repeat(Math.max(1, 438 - length - 120)));

  const calls = [];
  const originalSpawnSync = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    const directory = args[args.indexOf('--git-dir') + 1];
    const repo = path.resolve(options.cwd ?? process.cwd(), directory);
    // The question to the source itself, for the guide's pages, opens no store.
    if (path.resolve(options.cwd ?? '.') !== source) calls.push({ args, options, repo, target: fs.existsSync(repo) && fs.realpathSync(repo) });
    return originalSpawnSync.call(this, command, args, options);
  };
  syncBuiltinESMExports();
  t.after(() => {
    cp.spawnSync = originalSpawnSync;
    syncBuiltinESMExports();
  });
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(() => Object.defineProperty(process, 'platform', { value: platform }));
  const longSnapshot = importHost(path.relative(process.cwd(), source), builder, { HB_HOME: longHome });
  const installed = fs.realpathSync(path.join(longSnapshot, '.git'));
  assert.ok(installed.length >= 350);
  const init = calls.find(({ args }) => args.includes('init'));
  assert.ok(init.target.length < 224, 'Git init resolves the physical directory before writing');
  assert.equal(fs.existsSync(init.target), false, 'remove the short import store');
  const reopened = calls.length;
  assert.equal(verifyHost(longSnapshot, builder), longSnapshot);
  for (const { repo } of calls) {
    assert.ok(repo.length < 260, 'Git must start below the Windows cwd limit');
    assert.ok(path.join(repo, 'objects', 'ab', '0'.repeat(38)).length < 260, 'loose objects need short paths');
  }
  for (const { args, options } of calls) {
    assert.equal(args[args.indexOf('--git-dir') + 1], '.', 'use a short Git directory for the private store');
    assert.equal(options.env.GIT_NO_REPLACE_OBJECTS, '1');
    assert.equal(options.env.GIT_TERMINAL_PROMPT, '0');
  }
  for (const command of ['ls-tree', 'cat-file']) {
    for (const phase of [calls.slice(0, reopened), calls.slice(reopened)]) {
      assert.ok(phase.some(({ args, target }) => target === installed && args.includes(command)));
    }
  }
  const changed = path.join(longSnapshot, 'src/util.mjs');
  fs.chmodSync(changed, 0o644);
  fs.writeFileSync(changed, 'changed');
  assert.throws(() => verifyHost(longSnapshot, builder), /recorded revision differs/);

  for (const { repo, target } of calls) {
    if (target === installed) assert.equal(fs.existsSync(path.dirname(repo)), false, 'remove temporary junction directory');
  }
  Object.defineProperty(process, 'platform', { value: platform });
  const cwd = path.join(root, 'retained');
  fs.symlinkSync(path.join(snapshot, '.git'), cwd, 'junction');
  t.after(() => fs.unlinkSync(cwd));
  const stored = (...args) => spawnSync('git', ['--git-dir', '.', ...args], { cwd, encoding: 'utf8', windowsHide: true }).stdout.trim();
  assert.equal(stored('rev-list', '--count', 'refs/hb/host'), '1', 'the import fetched the one recorded commit, not the history before it');
  fs.writeFileSync(path.join(source, 'src/util.mjs'), 'new source');
  const gc = spawnSync('git', ['-c', 'core.longpaths=true', '--git-dir', '.', 'gc', '--prune=now'], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(gc.status, 0, gc.stderr);
  assert.equal(verifyHost(snapshot, builder), snapshot);
  fs.chmodSync(path.join(snapshot, 'components/backlog/lib/process-tree.mjs'), 0o644);
  fs.writeFileSync(path.join(snapshot, 'components/backlog/lib/process-tree.mjs'), 'changed');
  assert.throws(() => verifyHost(snapshot, builder), /recorded revision differs/);
  assert.throws(() => importHost(source, { ...builder, revision: '0'.repeat(40) }, env), /recorded revision .* unavailable/);
});


test('selects a release and host from the recorded run baseline', () => {
  const project = path.join(root, 'release project');
  const rel = path.join(project, '.harness/releases/test');
  fs.mkdirSync(rel, { recursive: true });
  const run = (...args) => {
    const result = spawnSync('git', args, { cwd: project, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  run('init', '-q');
  const content = treeHash(rel);
  const active = { release: 'test', content, lockFingerprint: 'lock', builder: { hostFingerprint: 'a'.repeat(64) } };
  fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint: 'lock', skills: {}, gates: {} }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify(active));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: {}, preexisting: {}, reused: {} }));
  run('add', '-f', '.harness/active.json', '.harness/ledger.json');
  run('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release');
  const baseline = run('rev-parse', 'HEAD');
  const provenance = { release: active.release, lockFingerprint: active.lockFingerprint, builder: active.builder };
  assert.deepEqual(hostRelease(project).builder, active.builder);
  assert.deepEqual(hostRelease(project, { baseline, provenance }).builder, active.builder);
  assert.throws(() => hostRelease(project, { baseline, provenance: { ...provenance, builder: {} } }), /provenance differs/);
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ ...active, builder: {} }));
  assert.throws(() => hostRelease(project), /active release differs/);
  assert.deepEqual(hostRelease(project, { baseline, provenance }).builder, active.builder);
  fs.renameSync(path.join(rel, 'release.json'), path.join(project, 'saved-release.json'));
  assert.throws(() => hostRelease(project, { baseline, provenance }), /release test folder \.harness\/releases\/test has no release\.json/);
  fs.renameSync(path.join(project, 'saved-release.json'), path.join(rel, 'release.json'));
  fs.writeFileSync(path.join(rel, 'extra'), 'tampering');
  assert.throws(() => hostRelease(project, { baseline, provenance }), /release test is altered/);
});


test('ordinary CLI imports and invokes the recorded host while source differs', () => {
  const project = path.join(root, 'cli project');
  const source = path.join(root, 'cli host source');
  const rel = path.join(project, '.harness/releases/test');
  fs.mkdirSync(rel, { recursive: true });
  for (const f of ['bin/hb.mjs', 'src/archon.mjs', 'src/util.mjs', 'components/backlog/lib/process-tree.mjs', 'package.json']) {
    fs.mkdirSync(path.dirname(path.join(source, f)), { recursive: true });
    fs.writeFileSync(path.join(source, f), f === 'bin/hb.mjs' ? 'console.log("paired host invoked")' : f);
  }
  // The host entry point reads a release's rendered workflows with the parsers of the host recorded for it: only these
  // rules find this gate, and the rest of the copy's builder is not loaded for them.
  fs.writeFileSync(path.join(source, 'src/build.mjs'), "throw new Error('the kept builder was loaded');\n");
  fs.writeFileSync(path.join(source, 'src/models.mjs'), `export function parseNodes() { return { lines: [], nodes: [] }; }
export function checkGateRules() { return ['gate-of-the-kept-copy']; }
export function checkSessionRules() { return {}; }
`);
  writeWorkflow(rel, 'workflow', 'name: workflow\nnodes:\n  - id: only\n    bash: "true"\n');
  const builder = { hostFingerprint: treeHash(source, walk(source)) };
  const content = treeHash(rel);
  fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint: 'lock', skills: {}, gates: { workflow: ['gate-of-the-kept-copy'] } }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint: 'lock', builder }));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(rel), preexisting: {}, reused: {} }));
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: project, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
  };
  git('init', '-q');
  git('add', '-f', '.harness/active.json', '.harness/ledger.json');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release');
  const cli = path.resolve('bin/hb.mjs');
  const env = { ...process.env, HB_HOME: path.join(root, 'cli home') };
  const hb = (...args) => spawnSync(process.execPath, [cli, ...args, '--project', project], { encoding: 'utf8', env, windowsHide: true });
  const imported = hb('host', 'import', '--path', source);
  assert.equal(imported.status, 0, imported.stderr);
  for (const command of [['run', 'workflow'], ['deliver', 'DH-1']]) {
    const result = hb(...command);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /paired host invoked/);
  }
  fs.chmodSync(path.join(JSON.parse(imported.stdout).host, 'src/util.mjs'), 0o644);
  fs.writeFileSync(path.join(JSON.parse(imported.stdout).host, 'src/util.mjs'), 'tampered');
  const refused = hb('run', 'workflow');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /fingerprint differs/);
  assert.doesNotMatch(refused.stdout, /paired host invoked/);
});

test('unsupported checks refuse and waits use the historical host, preserving provenance checks', async () => {
  const project = path.join(root, 'historic project');
  const home = path.join(root, 'historic home');
  const tools = path.join(home, '.dev-harness/tools/archon/test');
  fs.mkdirSync(tools, { recursive: true });
  placeStandIn(path.join(tools, path.basename(process.execPath)));
  fs.mkdirSync(path.join(project, '.harness/releases'), { recursive: true });
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: project, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q');
  const install = (id, commit = true) => {
    const source = path.join(root, `${id} source`);
    for (const f of ['bin/hb.mjs', 'src/archon.mjs', 'src/util.mjs', 'components/backlog/lib/process-tree.mjs', 'package.json']) {
      fs.mkdirSync(path.dirname(path.join(source, f)), { recursive: true });
      fs.writeFileSync(path.join(source, f), f === 'bin/hb.mjs' ? `if (process.env.HB_HOST_SIGNAL_TEST) {
        process.on('SIGINT', () => { console.error('wait interrupted'); process.exit(130); });
        if (process.platform === 'win32') process.stdin.once('data', () => process.emit('SIGINT'));
        else process.stdin.resume();
        console.log('wait ready', process.pid);
      } else console.log(${JSON.stringify(`host ${id}`)})` : `${id} ${f}`);
    }
    fs.writeFileSync(path.join(source, 'src/build.mjs'), 'export function checkGateRules() { return []; }\nexport function checkSessionRules() { return {}; }\n');
    fs.writeFileSync(path.join(source, 'src/models.mjs'), 'export function parseNodes() { return { lines: [], nodes: [] }; }\n');
    const builder = { hostFingerprint: treeHash(source, walk(source)) };
    const dir = path.join(project, '.harness/releases', id);
    fs.mkdirSync(dir, { recursive: true });
    const content = releaseContent(dir);
    const tools = { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } };
    const lockFingerprint = writeLock(dir, tools);
    const release = { id, content, lockFingerprint, skills: {}, gates: {}, tools };
    fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify(release));
    fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: id, content, lockFingerprint, builder }));
    fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: id, files: {}, preexisting: {}, reused: {} }));
    if (commit) {
      git('add', '-f', '.harness/active.json', '.harness/ledger.json');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', id);
    }
    return { source, builder, baseline: git('rev-parse', 'HEAD'), lockFingerprint };
  };
  const old = install('old');
  install('current');
  const id = '12345678-1234-4123-8123-123456789abc';
  const doneId = 'abcdef01-2345-4789-abcd-ef0123456789';
  const groomId = '98765432-4321-4321-8321-cba987654321';
  const artifacts = path.join(root, 'historic artifacts', 'artifacts/runs', id);
  const doneArtifacts = path.join(root, 'historic artifacts', 'artifacts/runs', doneId);
  const groomArtifacts = path.join(root, 'historic artifacts', 'artifacts/runs', groomId);
  fs.mkdirSync(artifacts, { recursive: true });
  fs.mkdirSync(doneArtifacts, { recursive: true });
  fs.mkdirSync(groomArtifacts, { recursive: true });
  const provenance = { run: id, workflow: 'hornbook-task', release: 'old', lockFingerprint: old.lockFingerprint, builder: old.builder, baseline: old.baseline };
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify(provenance));
  fs.writeFileSync(path.join(doneArtifacts, 'provenance.json'), JSON.stringify({ ...provenance, run: doneId }));
  fs.writeFileSync(path.join(groomArtifacts, 'provenance.json'), JSON.stringify({ ...provenance, run: groomId, workflow: 'hornbook-groom' }));
  const receipt = path.join(artifacts, 'receipt.json');
  fs.writeFileSync(receipt, 'preserved');
  const detail = { id, workflow_name: 'hornbook-task', status: 'failed', nodes: [{ nodeId: 'implement', state: 'failed' }], checkout_baseline: { commit: old.baseline }, transcript_path: path.join(root, 'historic artifacts/logs', `${id}.jsonl`) };
  const done = { id: doneId, workflow_name: 'hornbook-task', status: 'passed', nodes: [{ nodeId: 'implement', state: 'completed' }], checkout_baseline: { commit: old.baseline }, transcript_path: path.join(root, 'historic artifacts/logs', `${doneId}.jsonl`) };
  const groomed = { id: groomId, workflow_name: 'hornbook-groom', status: 'failed', nodes: [{ nodeId: 'groom', state: 'failed' }], checkout_baseline: { commit: old.baseline }, transcript_path: path.join(root, 'historic artifacts/logs', `${groomId}.jsonl`) };
  const runs = { [id]: detail, [doneId]: done, [groomId]: groomed };
  const shim = path.join(root, 'historic-shim.cjs');
  fs.writeFileSync(shim, `const runs=${JSON.stringify(runs)};if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { const hit=Object.keys(runs).find((k) => process.argv.includes(k)); process.stdout.write(JSON.stringify(hit ? runs[hit] : ${JSON.stringify(detail)})); process.exit(0); }`);
  const env = { ...process.env, HB_HOME: home, NODE_OPTIONS: `--require=${JSON.stringify(shim)}` };
  const cli = path.resolve('bin/hb.mjs');
  const hb = (...args) => spawnSync(process.execPath, [cli, ...args, '--project', project], { encoding: 'utf8', env, windowsHide: true });
  // A changed active-release executable must be refused before Archon can inspect the run or write receipts.
  const currentFile = path.join(project, '.harness/releases/current/release.json');
  const current = JSON.parse(fs.readFileSync(currentFile, 'utf8'));
  const marker = path.join(root, 'unexpected-tool-launch');
  fs.writeFileSync(path.join(tools, 'other-executable'), `#!/bin/sh\nprintf launched > "${marker}"\n`, { mode: 0o755 });
  const modified = structuredClone(current);
  modified.tools.archon.bin[`${process.platform}-${process.arch}`] = 'other-executable';
  fs.writeFileSync(currentFile, JSON.stringify(modified));
  const badTool = hb('run', '--check', id, '--as', 'test:me');
  assert.equal(badTool.status, 1);
  assert.match(badTool.stderr, /executable.*pinned asset bytes/);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(fs.readFileSync(receipt, 'utf8'), 'preserved');
  const badImport = hb('host', 'import', '--check', id, '--path', old.source);
  assert.equal(badImport.status, 1);
  assert.equal(fs.existsSync(marker), false, 'unverified engine must not execute');
  assert.match(badImport.stderr, /executable.*pinned asset bytes/);
  assert.equal(fs.readFileSync(receipt, 'utf8'), 'preserved');
  fs.writeFileSync(currentFile, JSON.stringify(current));
  const imported = hb('host', 'import', '--check', id, '--path', old.source);
  assert.equal(imported.status, 0, imported.stderr);
  // The current activation may be newer than HEAD and must survive historical checks.
  install('newer', false);
  const activeFile = path.join(project, '.harness/active.json');
  const activation = fs.readFileSync(activeFile, 'utf8');
  // A self-consistent forged activation and lock must not authorize its executable.
  const newerFile = path.join(project, '.harness/releases/newer/release.json');
  const newer = JSON.parse(fs.readFileSync(newerFile, 'utf8'));
  const treeHashFile = hashFile(path.join(tools, 'other-executable'));
  const forgedTools = { archon: { version: 'evil', bin: { [`${process.platform}-${process.arch}`]: 'evil' }, assets: { [`${process.platform}-${process.arch}`]: { sha256: treeHashFile } } } };
  const evilDir = path.join(home, '.dev-harness/tools/archon/evil');
  fs.mkdirSync(evilDir, { recursive: true });
  fs.copyFileSync(path.join(tools, 'other-executable'), path.join(evilDir, 'evil'));
  const forgedLock = writeLock(path.dirname(newerFile), forgedTools);
  fs.writeFileSync(newerFile, JSON.stringify({ ...newer, lockFingerprint: forgedLock, tools: forgedTools }));
  fs.writeFileSync(activeFile, JSON.stringify({ ...JSON.parse(activation), lockFingerprint: forgedLock }));
  const forged = hb('run', '--check', id, '--as', 'test:me');
  assert.equal(forged.status, 1);
  assert.match(forged.stderr, /recovery requires a verified Archon record contract .*0\.20\.2 or 0\.21\.2\)/);
  assert.equal(fs.existsSync(marker), false);
  writeLock(path.dirname(newerFile), newer.tools);
  fs.writeFileSync(newerFile, JSON.stringify(newer));
  fs.writeFileSync(activeFile, activation);
  const unsupported = hb('run', '--check', id, '--as', 'test:me');
  assert.equal(unsupported.status, 1);
  assert.match(unsupported.stderr, /recovery requires a verified Archon record contract .*0\.20\.2 or 0\.21\.2\)/);
  // An older correctly completed run is not the recovery case: its recorded host is delegated, and it records nothing here.
  const completed = hb('run', '--check', doneId, '--as', 'test:me');
  assert.equal(completed.status, 0, completed.stderr);
  assert.match(completed.stdout, /host old/);
  assert.equal(fs.existsSync(path.join(doneArtifacts, 'run-record.json')), false);
  // A finished historical groom needs a verified recording engine before its gates can be checked.
  const otherWorkflow = hb('run', '--check', groomId, '--as', 'test:me');
  assert.equal(otherWorkflow.status, 1);
  assert.match(otherWorkflow.stderr, /recovery requires a verified Archon record contract .*0\.20\.2 or 0\.21\.2\)/);
  assert.equal(fs.existsSync(path.join(groomArtifacts, 'run-record.json')), false);
  const waited = hb('run', '--wait', id, '--as', 'test:me');
  assert.equal(waited.status, 0, waited.stderr);
  assert.match(waited.stdout, /host old/);
  assert.equal(fs.readFileSync(activeFile, 'utf8'), activation);
  const savedEnv = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  Object.assign(process.env, env);
  try {
    const failed = verifyRun(project, id, 'hornbook-task');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.verdict, 'blocked');
    assert.equal(failed.provenance.release, 'old');
    assert.equal(JSON.parse(fs.readFileSync(path.join(artifacts, 'run-record.json'))).verdict, 'blocked');
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) value === undefined ? delete process.env[key] : process.env[key] = value;
  }
  const waiting = spawnWait([cli, 'run', '--wait', id, '--as', 'test:me', '--project', project], { env: { ...env, HB_HOST_SIGNAL_TEST: '1' } });
  let output = '', errors = '', hostPid;
  waiting.stderr.on('data', (bytes) => { errors += bytes; });
  waiting.stdout.on('data', (bytes) => {
    output += bytes;
    const ready = output.match(/wait ready (\d+)\r?\n/);
    if (ready && !hostPid) { hostPid = Number(ready[1]); interrupt(waiting); }
  });
  waiting.once('exit', (code) => { if (code !== 130 && hostPid) { try { process.kill(hostPid, 'SIGTERM'); } catch { /* already exited */ } } });
  const status = await new Promise((resolve, reject) => { waiting.once('error', reject); waiting.once('close', resolve); });
  assert.equal(status, 130, errors);
  assert.match(errors, /wait interrupted/);
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({ ...provenance, builder: { hostFingerprint: 'b'.repeat(64) } }));
  const refused = hb('run', '--check', id, '--as', 'test:me');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /provenance differs/);
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify(provenance));
  fs.writeFileSync(path.join(project, '.harness/releases/old/tampered'), 'changed');
  const releaseRefused = hb('run', '--wait', id, '--as', 'test:me');
  assert.equal(releaseRefused.status, 1);
  assert.match(releaseRefused.stderr, /release old is altered/);
  fs.rmSync(path.join(project, '.harness/releases/old/tampered'));
  // release.json is outside the content hash, so its fields are refused when the release's own files do not prove them.
  const releaseFile = path.join(project, '.harness/releases/old/release.json');
  const original = JSON.parse(fs.readFileSync(releaseFile, 'utf8'));
  fs.writeFileSync(releaseFile, JSON.stringify({ ...original, gates: { tampered: ['gate'] } }));
  const metadataRefused = hb('run', '--check', id, '--as', 'test:me');
  assert.equal(metadataRefused.status, 1);
  assert.match(metadataRefused.stderr, /gates cannot be verified from its recorded release files .*nothing was started and no receipt was written/);
  assert.equal(fs.readFileSync(receipt, 'utf8'), 'preserved');
  fs.writeFileSync(releaseFile, JSON.stringify(original));
  const retained = JSON.parse(imported.stdout).host;
  fs.chmodSync(path.join(retained, 'src/util.mjs'), 0o644);
  fs.writeFileSync(path.join(retained, 'src/util.mjs'), 'changed');
  const hostRefused = hb('run', '--check', id, '--as', 'test:me');
  assert.equal(hostRefused.status, 1);
  assert.match(hostRefused.stderr, /fingerprint differs/);
  fs.rmSync(path.join(artifacts, 'provenance.json'));
  const missing = hb('run', '--wait', id, '--as', 'test:me');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no readable provenance/);
  assert.equal(fs.readFileSync(receipt, 'utf8'), 'preserved');
});


test('recovery binding detects a changed activation or engine identity', () => {
  const project = path.join(root, 'binding project');
  // The real path: on macOS the temporary folder is a link, and the engine is asked for by both of its paths.
  const home = path.join(fs.realpathSync(root), 'binding home');
  const previous = process.env.HB_HOME;
  process.env.HB_HOME = home;
  const { readFileSync, openSync } = fs;
  try {
    const tool = { version: '0.14.0', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } };
    const bin = path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath));
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    // Its own copy, never a link: this case appends bytes to the stand-in, which through a link would change the Node executable
    // itself. It holds the bytes the release fixture pins (the launcher under Bun, DH-1911).
    fs.writeFileSync(bin, standInBytes(), { mode: 0o755 });
    const make = (id, archon = tool) => {
      const dir = path.join(project, '.harness/releases', id);
      fs.mkdirSync(dir, { recursive: true });
      const lockFingerprint = writeLock(dir, { archon });
      const content = releaseContent(dir);
      const release = { id, content, lockFingerprint, tools: { archon } };
      fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify(release));
      return { dir, release };
    };
    const query = make('old'), active = make('new', { ...tool, version: '0.21.2' });
    const activation = { release: 'new', content: active.release.content, lockFingerprint: active.release.lockFingerprint };
    fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify(activation));
    const historical = make('candidate', { ...tool, version: '0.20.2' });
    const [candidate, pinned] = ['0.20.2', '0.21.2'].map((version) => path.join(home, '.dev-harness/tools/archon', version, path.basename(bin)));
    for (const file of [candidate, pinned]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      placeStandIn(file);
    }
    // Counts the readings of the engine file; a whole-file read and the opening inside it are one.
    let readings = 0, whole = false;
    fs.readFileSync = (file, ...rest) => {
      if (file === bin) readings++;
      whole = true;
      try { return readFileSync(file, ...rest); } finally { whole = false; }
    };
    fs.openSync = (file, ...rest) => {
      if (file === bin && !whole) readings++;
      return openSync(file, ...rest);
    };
    const reader = recoveryBinding(project, query, active, historical);
    const record = { id: '12345678-1234-4123-8123-123456789abc', workflow_name: 'probe', status: 'completed' };
    const args = ['workflow', 'get', record.id, '--verbose', '--json'];
    // Exercise NODE_OPTIONS escaping even on POSIX, where a backslash is a filename character.
    const shim = path.join(home, process.platform === 'win32' ? 'read-record.cjs' : 'read\\record.cjs');
    fs.writeFileSync(shim, `require('node:assert/strict').deepEqual([require('node:path').basename(process.argv[1]), ...process.argv.slice(2)], ${JSON.stringify(args)});
      console.log(JSON.stringify(${JSON.stringify(record)})); process.exit(0);`);
    assert.equal(reader.bin, fs.realpathSync(candidate));
    assert.deepEqual(archonTry(reader.bin, project, args, 10000, {
      ...process.env, ARCHON_HOME: reader.home, NODE_OPTIONS: `--require=${JSON.stringify(shim)}`,
    }), record);
    const binding = recoveryBinding(project, query, active);
    assert.equal(binding.bin, fs.realpathSync(bin));
    binding.verify();
    binding.verify();
    assert.equal(readings, 1, 'an unchanged engine is read once for two bindings and two checks');
    fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ ...activation, release: 'old' }));
    assert.throws(() => binding.verify(), /binding invalidated.*active release changed/);
    fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify(activation));
    fs.appendFileSync(bin, 'changed');
    assert.throws(() => binding.verify(), /binding invalidated.*run engine changed/);
  } finally {
    Object.assign(fs, { readFileSync, openSync });
    if (previous === undefined) delete process.env.HB_HOME; else process.env.HB_HOME = previous;
  }
});
