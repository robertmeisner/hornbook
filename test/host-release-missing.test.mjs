// The run-release refusal names what hb could not find: a release folder without its release.json (and the files it
// holds) or a baseline commit not in this checkout, and hb run --check names the retire command for an ended run.
// A release folder that a git pull removed comes back from the integration branch for hb run --check and --wait (DH-3179).
// hostRelease is called in-process; the CLI cases run bin/hb.mjs against the Archon stand-in, as run-wait does.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { restoreActiveRelease } from '../src/active-release-restore.mjs';
import { runRoute } from '../src/release-target.mjs';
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
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', flag, RUN, ...(flag === '--retire' ? ['--reason', 'cannot check the old build'] : []), '--as', 'claude:check', '--project', project], {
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
  at(desk, 'checkout', '-q', '--orphan', 'hb/backlog');
  at(desk, 'rm', '-q', '-rf', '--cached', '.');
  fs.writeFileSync(path.join(desk, 'hb.json'), JSON.stringify({ integration: 'main' }));
  at(desk, 'add', '-f', 'hb.json');
  at(desk, 'commit', '-qm', 'the integration branch');
  at(desk, 'push', '-q', 'origin', 'hb/backlog');
  at(laptop, 'fetch', '-q', 'origin', 'hb/backlog');
  return { project: laptop, folder, at, remote, dir, git: (...args) => at(laptop, ...args), status: () => at(laptop, 'status', '--porcelain'), provenance: { release: id, lockFingerprint: lock, builder, baseline: start } };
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

const bind = (f) => hostRelease(f.project, { provenance: f.provenance, baseline: f.provenance.baseline });

test('the run follows the ledger from a local branch and a detached checkout', () => {
  const f = pulled('side');
  f.git('checkout', '-qb', 'feature');
  const cli = hbRun(f.project, '--check', 'paused', f.provenance);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stderr, /release first.*brought back/);
  fs.rmSync(f.folder, { recursive: true });
  f.git('checkout', '-q', '--detach');
  assert.equal(bind(f).release.id, 'first');
  assert.equal(f.status(), '');
});

test('a checked-out and pushed task never supplies a run release instead of the ledger branch', () => {
  const f = pulled('pushed-task', { tracked: false });
  f.git('checkout', '-q', 'task');
  f.git('push', '-q', 'origin', 'task');
  fs.rmSync(f.folder, { recursive: true });
  assert.throws(() => bind(f), /^Error: release first is missing; restore the recorded release and its baseline before retrying$/);
  assert.ok(!fs.existsSync(f.folder));
});

test('a private route tries its ordinary ref, and a complete negative answer beats an absent ref', () => {
  const f = pulled('private');
  f.git('remote', 'rename', 'origin', 'hb-private');
  f.at(f.dir, 'init', '-q', '--bare', '-b', 'main', 'public.git');
  f.git('remote', 'add', 'origin', path.join(f.dir, 'public.git'));
  fs.writeFileSync(path.join(f.project, 'hornbook.json'), JSON.stringify({ workflowRemote: 'hb-private' }));
  const route = runRoute(f.project);
  f.git('update-ref', route.ref('hb/backlog'), 'refs/remotes/hb-private/hb/backlog');
  f.git('checkout', '-qb', 'side');
  assert.equal(bind(f).release.id, 'first');
  fs.rmSync(f.folder, { recursive: true });
  f.git('update-ref', route.ref('main'), route.ref('hb/backlog'));
  f.git('update-ref', '-d', 'refs/remotes/hb-private/main');
  assert.throws(() => bind(f), /^Error: release first is missing; restore the recorded release and its baseline before retrying$/);
});

test('the missing ref names the fetch and an unwritable releases folder gives the system error', () => {
  const f = pulled('no-ref');
  if (process.platform !== 'win32' && process.getuid() !== 0) {
    const parent = path.dirname(f.folder);
    fs.chmodSync(parent, 0o555);
    try { assert.throws(() => bind(f), /EACCES|EPERM/); } finally { fs.chmodSync(parent, 0o755); }
  }
  f.git('remote', 'remove', 'origin');
  assert.throws(() => bind(f), /refs\/remotes\/origin\/main.*git fetch origin/);
});

function limited(f, ...options) {
  const project = path.join(f.dir, 'limited');
  f.at(f.remote, 'config', 'uploadpack.allowFilter', 'true');
  f.at(f.dir, 'clone', '-q', ...options, pathToFileURL(f.remote).href, project);
  return { ...f, project, git: (...args) => f.at(project, ...args) };
}

test('retirement records a shallow boundary even when the baseline is here', () => {
  const f = limited(pulled('shallow'), '--depth=1');
  f.git('fetch', '-q', '--depth=1', 'origin', f.provenance.baseline);
  assert.throws(() => bind(f), /git fetch --unshallow origin/);
  const cli = hbRun(f.project, '--retire', 'failed', f.provenance);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(fs.readFileSync(path.join(f.project, '.harness/runs.jsonl'), 'utf8'), /history is cut off/);
});

test('absent ledger and release blobs in a partial clone are never fetched or mistaken for absent history', () => {
  const f = limited(pulled('partial'), '--filter=blob:none');
  const before = missing(f);
  assert.ok(before.length >= 2);
  for (const flag of ['--check', '--retire']) {
    const cli = hbRun(f.project, flag, 'failed', f.provenance);
    assert.deepEqual(missing(f), before, flag);
    assert.equal(cli.status, 1, cli.stderr + cli.stdout);
    assert.match(cli.stderr, /baseline.*git fetch --refetch --no-filter origin/);
    assert.doesNotMatch(cli.stderr, /hb run --retire/);
    assert.ok(!fs.existsSync(path.join(f.project, '.harness/runs.jsonl')));
  }
  for (const file of ['active', 'ledger']) f.git('show', f.provenance.baseline + ':.harness/' + file + '.json');
  const hydrated = missing(f);
  assert.throws(() => bind(f), /ledger.*git fetch --refetch --no-filter origin/);
  assert.deepEqual(missing(f), hydrated);
  f.git('show', 'origin/hb/backlog:hb.json');
  const rest = missing(f);
  for (const flag of ['--check', '--retire']) {
    const cli = hbRun(f.project, flag, 'failed', f.provenance);
    assert.equal(cli.status, 1, cli.stderr + cli.stdout);
    assert.match(cli.stderr, /files.*git fetch --refetch --no-filter origin/);
    assert.doesNotMatch(cli.stderr, /no commit|hb run --retire/);
    assert.ok(!fs.existsSync(path.join(f.project, '.harness/runs.jsonl')));
    assert.deepEqual(missing(f), rest);
  }
});

function missing(f) {
  return f.git('rev-list', '--objects', '--all', '--missing=print').split('\n').filter((s) => s.startsWith('?')).sort();
}

test('an available run payload cannot justify retirement when only its baseline ledger is missing offline', () => {
  const f = limited(pulled('offline'), '--filter=blob:none');
  f.git('show', 'origin/hb/backlog:hb.json');
  f.git('show', f.provenance.baseline + ':.harness/active.json');
  for (const file of f.git('ls-tree', '-r', '--name-only', f.provenance.baseline, '--', '.harness/releases/first').split('\n')) {
    f.git('show', f.provenance.baseline + ':' + file);
  }
  assert.equal(missing(f).length, 1);
  fs.renameSync(f.remote, f.remote + '.offline');
  const cli = hbRun(f.project, '--retire', 'failed', f.provenance);
  assert.equal(cli.status, 1, cli.stderr + cli.stdout);
  assert.match(cli.stderr, /baseline.*git fetch --refetch --no-filter origin/);
  assert.ok(!fs.existsSync(path.join(f.project, '.harness/runs.jsonl')));
});

test('the verified active copy can use the main checkout without downloading missing ledger settings', () => {
  const f = limited(pulled('active-filtered'), '--filter=blob:none');
  const before = missing(f);
  const target = path.join(f.project, '.harness/releases/second');
  const active = JSON.parse(fs.readFileSync(path.join(f.project, '.harness/active.json')));
  fs.renameSync(target, target + '.aside');
  assert.ok(restoreActiveRelease(f.project, active, target).restored);
  assert.deepEqual(missing(f), before);
});

test('the gate gives the command that restores the run release, including when a partial folder must move first', () => {
  const f = pulled('gate-help');
  const shared = path.join(f.project, '.archon/workflows/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true });
  fs.writeFileSync(path.join(shared, 'checks.json'), '{}');
  const identity = (release) => fs.writeFileSync(path.join(shared, 'identity.json'), JSON.stringify({ release }));
  const gate = () => spawnSync(process.execPath, [path.join(ROOT, 'components/workflows/.shared/gate.mjs'), 'checks', f.dir, 'verify'],
    { cwd: f.project, encoding: 'utf8', windowsHide: true, env: { ...process.env, WORKFLOW_ID: RUN } }).stderr;
  identity('first');
  const message = gate();
  assert.match(message, /release first.*hb run --check .*main checkout/);
  assert.doesNotMatch(message, /move .*aside/);
  fs.mkdirSync(f.folder);
  const partial = gate();
  assert.match(partial, /move .*aside.*hb run --check .*main checkout/i);
  fs.renameSync(f.folder, path.join(f.dir, 'aside'));
  const [, flag, id] = /hb run (--check) ([\w-]+)/.exec(partial);
  assert.equal(id, RUN);
  const cli = hbRun(f.project, flag, 'paused', f.provenance);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(gate(), /set checks in/);
  identity('second');
  fs.rmSync(path.join(f.project, '.harness/releases/second/release.json'));
  assert.match(gate(), /release second.*hb doctor/);
});
