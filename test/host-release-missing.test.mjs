// The run-release refusal names what hb could not find: a release folder without its release.json (and the files it
// holds) or a baseline commit not in this checkout, and hb run --check names the retire command for an ended run.
// A release folder that a git pull removed comes back from the integration branch for hb run --check and --wait (DH-3179).
// hostRelease is called in-process; the CLI cases run bin/hb.mjs against the Archon stand-in, as run-wait does.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { publishStandInState, standInSource } from './archon-stand-in.mjs';
import { builderIdentity } from '../src/build.mjs';
import { hostRelease } from '../src/host.mjs';
import { HARNESS_GITIGNORE } from '../src/util.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const RUN = 'dddddddd-4444-4444-8444-444444444444';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'host-release-missing-'));
after(() => removeFolder(root));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const STATE = path.join(root, 'state');
const plat = `${process.platform}-${process.arch}`;
const git = (...args) => spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: p, encoding: 'utf8', windowsHide: true }).stdout.trim();
placeStandIn(path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath)));
fs.mkdirSync(STATE, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main', p], { windowsHide: true });

// The release the checkout has active now, readable and complete, so the run is discovered with its engine.
const rel = path.join(p, '.harness/releases/test');
fs.mkdirSync(rel, { recursive: true });
const gates = { 'hornbook-selftest': ['x'] };
writeWorkflows(rel, gates);
installWorkflows(p, rel);
const tools = { archon: { version: '0.14.0', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(rel, tools);
const content = releaseContent(rel);
const builder = builderIdentity();
fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates, tools }));

// The run's own baseline names an old release whose folder kept its lock and settings but lost release.json.
const OLD = 'old-0.1.7';
const old = path.join(p, '.harness/releases', OLD);
fs.mkdirSync(old, { recursive: true });
fs.writeFileSync(path.join(old, 'harness.lock.json'), '{}');
fs.writeFileSync(path.join(old, 'harness-settings.json'), '{}');
const commit = (release, files, message) => {
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release, content, lockFingerprint, builder }));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release, files, preexisting: {}, reused: {} }));
  git('add', '-f', '.harness/active.json', '.harness/ledger.json');
  git('commit', '-qm', message);
  return git('rev-parse', 'HEAD');
};
const baseline = commit(OLD, {}, 'old release');
commit('test', ledgerFiles(rel), 'current release');
const provenance = { release: OLD, lockFingerprint, builder, baseline };

test('a release folder without release.json is named with the files it holds, not called missing', () => {
  assert.throws(() => hostRelease(p, { baseline, provenance }), (e) => {
    assert.doesNotMatch(e.message, /is missing/);
    assert.match(e.message, new RegExp(`\\.harness/releases/${OLD} has no release\\.json`));
    assert.match(e.message, /harness\.lock\.json/);
    assert.match(e.message, /harness-settings\.json/);
    assert.match(e.message, /restore the recorded release and its baseline before retrying$/);
    return true;
  });
});

test('a baseline commit absent from the checkout is named by its id', () => {
  const absent = 'deadbeef'.repeat(5);
  assert.throws(() => hostRelease(p, { baseline: absent, provenance: { ...provenance, baseline: absent } }), (e) => {
    assert.doesNotMatch(e.message, /has no active record/);
    assert.match(e.message, new RegExp(`${absent} is not in this checkout`));
    assert.match(e.message, /restore the recorded release and its baseline before retrying$/);
    return true;
  });
});

// Runs the real command on one run of `project` that Archon reports with `status`.
function hbRun(project, flag, status, record) {
  const artifacts = path.join(root, 'artifacts/runs', RUN);
  fs.rmSync(artifacts, { recursive: true, force: true });
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'provenance.json'), JSON.stringify({ run: RUN, workflow: 'hornbook-selftest', ...record }));
  publishStandInState(fs, STATE, { runs: [{ id: RUN, workflow_name: 'hornbook-selftest', status, metadata: {}, nodes: [],
    working_path: project, transcript_path: path.join(root, 'logs', `${RUN}.jsonl`), checkout_baseline: { commit: record.baseline } }] });
  const shim = path.join(root, 'shim.cjs');
  fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID: RUN, HELLO_GRANDCHILD: '' }));
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', flag, RUN, '--as', 'claude:check', '--project', project], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` } });
  return { ...cli, artifacts };
}

test('hb run --check on a failed run of such a release names the retire command and records nothing', () => {
  const cli = hbRun(p, '--check', 'failed', provenance);
  assert.equal(cli.status, 1, cli.stderr + cli.stdout);
  assert.match(cli.stderr, /has no release\.json/);
  assert.match(cli.stderr, new RegExp(`hb run --retire ${RUN} --reason`));
  assert.equal(fs.existsSync(path.join(cli.artifacts, 'run-record.json')), false);
  assert.equal(fs.existsSync(path.join(p, '.harness/runs.jsonl')), false);
});

// A computer that started a run on release `first` and then got release `second` with git pull, which deletes the folder
// of `first`. With `tracked` false the integration branch never held that folder; only a task branch here does.
function pulled(name, { tracked = true } = {}) {
  const dir = path.join(root, name), remote = path.join(dir, 'remote.git'), desk = path.join(dir, 'desk'), laptop = path.join(dir, 'laptop');
  const at = (cwd, ...args) => {
    const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', '-c', 'maintenance.auto=false', '-c', 'receive.autoGc=false', ...args], { cwd, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  fs.mkdirSync(dir);
  at(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  at(dir, 'clone', '-q', remote, desk);
  at(desk, 'checkout', '-q', '-B', 'main');
  const release = (id, gate) => {
    const folder = path.join(desk, '.harness/releases', id);
    fs.mkdirSync(folder, { recursive: true });
    const own = { 'hornbook-selftest': [gate] };
    writeWorkflows(folder, own);
    installWorkflows(desk, folder);
    const record = { release: id, content: releaseContent(folder), lockFingerprint: writeLock(folder, tools), builder };
    fs.writeFileSync(path.join(folder, 'release.json'), JSON.stringify({ id, content: record.content, lockFingerprint: record.lockFingerprint, skills: {}, gates: own, tools }));
    fs.writeFileSync(path.join(desk, '.harness/active.json'), JSON.stringify(record));
    fs.writeFileSync(path.join(desk, '.harness/ledger.json'), JSON.stringify({ release: id, files: ledgerFiles(folder), preexisting: {}, reused: {} }));
    return record;
  };
  const push = (message, ...releases) => {
    at(desk, 'add', '-A');
    if (releases.length) at(desk, 'add', '-f', ...releases.map((id) => `.harness/releases/${id}`));
    at(desk, 'commit', '-qm', message);
    at(desk, 'push', '-q', 'origin', 'main');
    return at(desk, 'rev-parse', 'HEAD');
  };
  fs.mkdirSync(path.join(desk, '.harness'));
  fs.writeFileSync(path.join(desk, '.harness/.gitignore'), HARNESS_GITIGNORE);
  const first = release('first', 'x');
  const start = push('activate first', ...(tracked ? ['first'] : []));
  at(dir, 'clone', '-q', remote, laptop);
  at(laptop, 'config', 'core.autocrlf', 'false');
  const folder = path.join(laptop, '.harness/releases/first');
  if (!tracked) {
    at(laptop, 'checkout', '-q', '-b', 'task');
    fs.cpSync(path.join(desk, '.harness/releases/first'), folder, { recursive: true });
    at(laptop, 'add', '-f', '.harness/releases/first');
    at(laptop, 'commit', '-qm', 'the release on a task branch only');
    at(laptop, 'checkout', '-q', 'main');
  }
  if (tracked) at(desk, 'rm', '-r', '-q', '--cached', '.harness/releases/first');
  release('second', 'y');
  push('activate second', 'second');
  at(laptop, 'pull', '-q', '--ff-only');
  assert.equal(fs.existsSync(folder), false, 'the pull removed the older release');
  assert.equal(at(laptop, 'status', '--porcelain'), '');
  const { release: id, lockFingerprint: lock } = first;
  return { project: laptop, folder, status: () => at(laptop, 'status', '--porcelain'), provenance: { release: id, lockFingerprint: lock, builder, baseline: start } };
}

for (const flag of ['--check', '--wait']) {
  test(`hb run ${flag} on a paused run brings back the release a git pull removed and says so once`, () => {
    const f = pulled(`pulled${flag}`);
    const cli = hbRun(f.project, flag, 'paused', f.provenance);
    assert.equal(cli.status, 0, cli.stderr + cli.stdout);
    // A paused run's next step follows the JSON on stdout.
    assert.equal(JSON.parse(cli.stdout.slice(0, cli.stdout.lastIndexOf('}') + 1)).status, 'paused');
    assert.equal(cli.stderr.split('\n').filter((line) => /release first\b.*brought back/.test(line)).length, 1, cli.stderr);
    assert.ok(fs.existsSync(path.join(f.folder, 'release.json')));
    assert.equal(f.status(), '', 'Git shows no change');
  });
}

test('hb run --check keeps its refusal when only a task branch, not the integration branch, holds the release', () => {
  const f = pulled('never-held', { tracked: false });
  const cli = hbRun(f.project, '--check', 'paused', f.provenance);
  assert.equal(cli.status, 1, cli.stderr + cli.stdout);
  assert.match(cli.stderr, /^(?:hb: )?release first is missing; restore the recorded release and its baseline before retrying$/m);
  assert.doesNotMatch(cli.stderr, /brought back/);
  assert.equal(fs.existsSync(f.folder), false);
});
