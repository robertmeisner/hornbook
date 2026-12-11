// DH-1076: a plain project set up on a private workflow route by the documented steps. Its public origin keeps code
// only and refuses (and logs) every receive-pack; the private bare remote named by workflowRemote holds the integration
// branch, the ledger and the task branches. hb init, hb apply, the setup commit, a delivery with the stand-in Archon,
// hb upgrade and its activation commit all run through the CLI; the operator reads name the private task; an older
// candidate or retained host, and the commands that cannot tell the remotes apart, are refused before they run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { git, makeReady, refine, task } from './backlog-helpers.mjs';
import { useArchon } from './integrate-helpers.mjs';
import { standInBytes } from './stand-in-binary.mjs';
import { gateWorkflow, legacyWorkflow, PLATFORM } from './release-fixture.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { doctor } from '../src/doctor.mjs';
import { GUIDE_DIR } from '../src/guide.mjs';
import { isLicenceFile } from '../src/licences.mjs';
import { RELEASE_LOCK, statePath, stateRel } from '../src/names.mjs';
import { readProject } from '../src/ui-project.mjs';
import { sha256, treeHash, walk } from '../src/util.mjs';

// Doctor's machine probes, answered without starting Claude, Codex or RTK.
const probe = () => ({
  onPath: () => true, cli: () => ({ state: 'same' }), auth: () => ({ claude: true, codex: false }), plugins: () => [{ id: 'hb-core@skills-dir', enabled: true }],
  codexTrusted: () => false, claudeHook: () => null, local: () => ({ entries: [], skipped: [] }), toolInstalled: () => true, jevLauncher: () => null,
});

const ROOT = path.resolve(import.meta.dirname, '..');
const HB = path.join(ROOT, 'bin/hb.mjs');
// The stand-in Archon is this node binary (a launcher under Bun, DH-1911); its digest is the same for every case, and hashing the 126 MB file once per
// file instead of once per manifest costs less without changing what the lock records.
const NODE_SHA = sha256(standInBytes());
// This case checks the private route and the refs each command leaves, not check admission or the stop path, so the
// checks its delivery runs take the documented test settings: no heavy-check slot and no post-check grace. The
// product's limits and defaults stay as they are (docs/testing.md, "Time limits on a busy machine").
Object.assign(process.env, { HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' });
const REMOTE = 'hb-private';
const COORD = 'claude:coord';
const ID = 'SHOP-1';

const hb = (s, args, env = {}) => spawnSync(process.execPath, [HB, ...args, '--project', s.project],
  { cwd: s.project, encoding: 'utf8', env: { ...process.env, GIT_TRACE: s.trace, ...env }, windowsHide: true });
// The same call without blocking, for the independent read-only refusals a test starts together.
const hbStarted = (s, args) => new Promise((resolve) => {
  const child = spawn(process.execPath, [HB, ...args, '--project', s.project],
    { cwd: s.project, env: { ...process.env, GIT_TRACE: s.trace }, windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (status) => resolve({ status, stdout, stderr }));
});
const ok = (r) => { assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`); return r; };

// Every receive-pack the public endpoint was asked for, from Git's own trace of the commands it started.
const publicPushes = (s) => (fs.existsSync(s.trace) ? fs.readFileSync(s.trace, 'utf8') : '').split('\n')
  .filter((line) => /receive-pack/.test(line) && line.includes(s.publicRepo));
const publicRefs = (s) => git(s.publicRepo, 'for-each-ref', '--format=%(refname) %(objectname)');

// A plain project at a code tip: its public origin denies and logs every push, its private bare remote is empty.
function plainProject() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'private-project-'));
  const publicRepo = path.join(root, 'public.git');
  const privateRepo = path.join(root, 'private.git');
  for (const repo of [publicRepo, privateRepo]) {
    git(root, 'init', '-q', '--bare', '-b', 'main', repo);
    git(repo, 'config', 'receive.autoGc', 'false');
  }
  const log = path.join(root, 'public-receive.log');
  fs.writeFileSync(path.join(publicRepo, 'hooks/pre-receive'), `#!/bin/sh\ncat >> "${log}"\nexit 1\n`, { mode: 0o755 });
  const project = path.join(root, 'p');
  git(root, 'clone', '-q', publicRepo, project);
  for (const [key, value] of [['user.name', 'tester'], ['user.email', 'tester@example.com'], ['maintenance.auto', 'false']]) git(project, 'config', key, value);
  fs.writeFileSync(path.join(project, 'app.txt'), 'v1\n');
  fs.writeFileSync(path.join(project, 'check.cjs'), "process.exit(require('fs').existsSync('docs/change.md') ? 0 : 3);\n");
  // A small workflows component of the project's own: the two workflows hb deliver runs, with the gates the stand-in Archon reports.
  for (const [name, text] of [['hornbook-task', legacyWorkflow(['provenance', 'verify', 'final-gate'])], ['hornbook-integrate', gateWorkflow(['provenance', 'candidate', 'final-gate'], { name: 'hornbook-integrate' })]]) {
    fs.mkdirSync(path.join(project, 'flows', name), { recursive: true });
    fs.writeFileSync(path.join(project, 'flows', name, `${name}.yaml`), text);
  }
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'app');
  // The code tip is published before Hornbook exists: the fixture's own push, with the hook not yet denying.
  fs.renameSync(path.join(publicRepo, 'hooks/pre-receive'), path.join(publicRepo, 'hooks/pre-receive.off'));
  git(project, 'push', '-q', 'origin', 'main');
  fs.renameSync(path.join(publicRepo, 'hooks/pre-receive.off'), path.join(publicRepo, 'hooks/pre-receive'));
  return { root, project, publicRepo, privateRepo, log, trace: path.join(root, 'git.trace') };
}

// The manifest the operator writes after hb init: local components, the fixture's check and the private route.
function configure(s) {
  const file = path.join(s.project, 'hornbook.json');
  const init = JSON.parse(fs.readFileSync(file, 'utf8'));
  const bin = path.basename(process.execPath);
  const manifest = {
    name: 'shop', version: '1.0.0', agents: ['claude'], checks: { test: 'node check.cjs' }, limits: init.limits, integration: init.integration,
    archon: { provider: 'claude', model: 'test', effort: 'low' },
    components: {
      archon: { kind: 'tool', source: { type: 'github-release', repo: 'test/archon', constraint: 'test' }, assets: { [PLATFORM]: bin }, bin: { [PLATFORM]: bin } },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(ROOT, 'components/policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: path.join(ROOT, 'components/backlog') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: 'flows' } },
    },
    workflowRemote: REMOTE,
  };
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  const archon = { kind: 'tool', source: manifest.components.archon.source, version: 'test', tag: 'test', commit: 'a'.repeat(40), assets: { [PLATFORM]: { name: bin, sha256: NODE_SHA } } };
  fs.writeFileSync(path.join(s.project, 'hornbook.lock.json'), `${JSON.stringify({ components: { archon } }, null, 2)}\n`);
  git(s.project, 'remote', 'add', REMOTE, s.privateRepo);
}

// The commands hb apply or hb upgrade printed under "Setup files to save", run in the project, then one commit.
function saveSetup(s, out, message) {
  for (const line of out.split('\n').filter((l) => /^ {2}git (add|rm) /.test(l))) {
    const r = spawnSync('sh', ['-c', line.trim()], { cwd: s.project, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
  }
  git(s.project, 'commit', '-qm', message);
  git(s.project, 'push', '-q', REMOTE, 'main');
}

const refused = (r, why) => { assert.equal(r.status, 1, `${r.stderr}\n${r.stdout}`); assert.match(r.stderr, why); };
const activeOf = (s) => JSON.parse(fs.readFileSync(statePath(s.project, 'active.json'), 'utf8'));

// A copy of the active release that predates the split-routing marker: the same files without its line, rehashed as
// buildRelease would hash them, so only the missing marker can refuse it.
function olderCandidate(s) {
  const id = activeOf(s).release;
  const dir = statePath(s.project, 'releases', `${id}-old`);
  fs.cpSync(statePath(s.project, 'releases', id), dir, { recursive: true });
  const remotes = path.join(dir, 'bin/lib/remotes.mjs');
  fs.writeFileSync(remotes, fs.readFileSync(remotes, 'utf8').replace(/^export const SPLIT_ROUTING = .*$/m, ''));
  const release = JSON.parse(fs.readFileSync(path.join(dir, 'release.json'), 'utf8'));
  const guide = release.skills?.['hb-guide'] && !release.skills['hb-guide'].component;
  const files = walk(dir).filter((f) => f !== 'release.json' && f !== RELEASE_LOCK && !isLicenceFile(f) && !(guide && f.startsWith(GUIDE_DIR)));
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ ...release, id: `${id}-old`, content: treeHash(dir, files) }));
  return `${id}-old`;
}

// A retained host from before the split-routing marker: it still has the DH-1073 push guard, and it ignores the
// private route and pushes a ledger to origin. The active release is recorded as built by it.
function olderHost(s) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'older-host-'));
  for (const sub of ['bin', 'src', 'components/backlog/lib']) fs.cpSync(path.join(ROOT, sub), path.join(dir, sub), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  const remotes = path.join(dir, 'components/backlog/lib/remotes.mjs');
  fs.writeFileSync(remotes, fs.readFileSync(remotes, 'utf8').replace(/^export const SPLIT_ROUTING = .*$/m, ''));
  fs.writeFileSync(path.join(dir, 'bin/hb.mjs'), `const WORKFLOW_PUSH_GUARD = 2;
import { execFileSync } from 'node:child_process';
execFileSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog'], { windowsHide: true });
`);
  const builder = { hostFingerprint: treeHash(dir, walk(dir)) };
  importHost(dir, builder, { HB_HOME: process.env.HB_HOME });
  const file = statePath(s.project, 'active.json');
  fs.writeFileSync(file, `${JSON.stringify({ ...activeOf(s), builder }, null, 2)}\n`);
  git(s.project, 'commit', '-qm', 'recorded as built by the older host', '--', stateRel(s.project, 'active.json'));
}

test('documented private setup, delivery, activation and landing keep every Hornbook ref off the public origin', async () => {
  const s = plainProject();
  const archon = useArchon({});
  importHost(ROOT, builderIdentity(), { HB_HOME: process.env.HB_HOME });
  const before = publicRefs(s);
  const untouched = () => {
    assert.deepEqual(publicPushes(s), []);
    assert.equal(fs.existsSync(s.log), false, 'the public endpoint received nothing');
    assert.equal(publicRefs(s), before);
  };

  // Setup: hb init, the private remote and manifest, the known code tip on the private integration branch, hb apply.
  ok(hb(s, ['init', '--as', COORD]));
  configure(s);
  const guidance = ok(hb(s, ['init', '--as', COORD])).stderr;
  assert.match(guidance, /^private workflow route: origin: public code only; .*; hb-private: private workflow route: integration branch, backlog ledger and task branches\.$/m);
  assert.doesNotMatch(guidance, /warn: origin could be public/);
  git(s.project, 'push', '-q', REMOTE, 'main');
  const applied = ok(hb(s, ['apply', '--as', COORD]));
  assert.match(applied.stdout, /^Remotes: origin: public code only; .*hb-private: private workflow route/m);
  assert.match(applied.stdout, /^next: commit the setup and push it to the private route only: git push hb-private main;/m);
  for (const out of [guidance, applied.stdout]) assert.ok(!out.includes(s.privateRepo) && !out.includes(s.publicRepo), 'no remote URL is shown');
  saveSetup(s, applied.stdout, 'Set up Hornbook');
  untouched();

  // A later activation, saved to the private integration branch, before the task's branch is cut.
  const manifestFile = path.join(s.project, 'hornbook.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  fs.writeFileSync(manifestFile, `${JSON.stringify({ ...manifest, limits: { ...manifest.limits, runUsd: 12 } }, null, 2)}\n`);
  const upgraded = ok(hb(s, ['upgrade', '--bump', 'patch', '--locked', '--no-probe', '--as', COORD]));
  assert.match(upgraded.stdout, /^private push: commit the activation and run: git push hb-private main; origin is not pushed$/m);
  const release = activeOf(s).release;
  assert.equal(release, 'shop-1.0.1');
  saveSetup(s, upgraded.stdout, 'Activate shop-1.0.1');

  // A task that exists only on the private ledger.
  ok(hb(s, ['task', 'new', 'Private task', '--as', COORD]));
  const file = path.join(s.project, 'backlog/tasks', fs.readdirSync(path.join(s.project, 'backlog/tasks')).find((f) => f.startsWith('shop-1 - ')));
  refine(s.project, ID, COORD);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('It works', 'The documentation contains the small change; check docs/change.md.'));
  task(s.project, ['save', ID], { as: COORD });
  makeReady(s.project, ID);
  ok(hb(s, ['task', 'claim', ID, '--as', COORD]));
  assert.match(git(s.privateRepo, 'ls-tree', '-r', '--name-only', 'refs/heads/hb/backlog', 'tasks'), /shop-1 - /);

  // Private diagnostics: doctor, brief and the page's native selected-project read use the private ledger. The two
  // command-line reads are independent of the in-process read, so they run while it works.
  const briefRun = hbStarted(s, ['brief', '--json', '--as', COORD]);
  const listRun = hbStarted(s, ['task', 'list', '--json']);
  const report = doctor(s.project, { probe: probe(), external: { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] } });
  assert.equal(report.backlog.state, 'ok', report.backlog.reason);
  assert.deepEqual(report.backlog.claims.map((c) => [c.task, c.actor]), [[ID, COORD]]);
  assert.deepEqual(report.remotes.map((r) => r.alias), ['origin', REMOTE]);
  assert.equal(report.components.find((c) => c.kind === 'workflows').active, `pushed to ${REMOTE}/main`);
  assert.match(report.claimReleases.guidance, /^Comparison uses the refs last fetched from the private workflow route hb-private\. Before relying on it, run hb task list;/);
  assert.doesNotMatch(report.claimReleases.guidance, /origin/);
  const native = readProject(s.project);
  assert.match(native.ledger, /^[0-9a-f]{40}$/, 'the page pins one private ledger revision');
  const briefed = JSON.parse(ok(await briefRun).stdout);
  assert.ok(JSON.stringify(briefed.backlog).includes(ID), JSON.stringify(briefed.backlog));
  assert.equal(briefed.release.pushed, 'pushed');
  assert.ok(JSON.parse(ok(await listRun).stdout).tasks.some((t) => t.id === ID));
  untouched();

  // The delivery runs on the activated release.
  const delivered = ok(hb(s, ['deliver', ID, '--as', COORD, '--admission', 'isolated test capacity']));
  assert.equal(JSON.parse(delivered.stdout).outcome, 'acceptance-required');
  const runs = archon.argv().filter((a) => a[0] === 'run').map((a) => a[1]);
  assert.deepEqual(runs, ['hornbook-task', 'hornbook-integrate']);
  const artifacts = path.join(archon.state, 'arch/artifacts/runs');
  const provenance = fs.readdirSync(artifacts).sort().map((id) => JSON.parse(fs.readFileSync(path.join(artifacts, id, 'provenance.json'), 'utf8')));
  assert.deepEqual(provenance.map((p) => [p.workflow, p.release]), [['hornbook-task', release], ['hornbook-integrate', release]]);
  assert.equal(git(s.privateRepo, 'show', 'main:docs/change.md'), 'small change');
  task(s.project, ['accept', ID, '--channel', 'chat: "accepted"'], { as: 'human:robert' });
  untouched();

  // The owner's separate code-only publication, done by the fixture, then the landing record on the private ledger.
  const accepted = git(s.privateRepo, 'rev-parse', 'refs/heads/main');
  fs.renameSync(path.join(s.publicRepo, 'hooks/pre-receive'), path.join(s.publicRepo, 'hooks/pre-receive.off'));
  git(s.project, 'push', '-q', 'origin', `${accepted}:refs/heads/main`);
  fs.renameSync(path.join(s.publicRepo, 'hooks/pre-receive.off'), path.join(s.publicRepo, 'hooks/pre-receive'));
  const published = publicRefs(s);
  const ledger = git(s.privateRepo, 'rev-parse', 'refs/heads/hb/backlog');
  task(s.project, ['landed', ID, '--on', 'main', '--commit', accepted, '--channel', 'chat: "published"'], { as: COORD });
  assert.equal(Number(git(s.privateRepo, 'rev-list', '--count', `${ledger}..refs/heads/hb/backlog`)), 1);
  assert.deepEqual(task(s.project, ['show', ID, '--json']).landings.map((l) => l.commit), [accepted]);
  assert.equal(publicRefs(s), published);
  assert.equal(git(s.publicRepo, 'for-each-ref', 'refs/heads/hb'), '');

  // Commands that cannot tell the two remotes apart refuse with the route's reason before they act.
  const tip = git(s.privateRepo, 'for-each-ref', '--format=%(refname) %(objectname)');
  const check = () => { assert.equal(publicRefs(s), published); assert.equal(git(s.privateRepo, 'for-each-ref', '--format=%(refname) %(objectname)'), tip); };
  await Promise.all([[['clean', '--yes'], /hb clean is unavailable on the private workflow route hb-private: it deletes/], [['uninstall', '--all', '--yes'], /hb uninstall --all is unavailable on the private workflow route/],
    [['promote', ID, '--to', 'release'], /hb promote is unavailable on the private workflow route/], [['release'], /hb release is unavailable on the private workflow route/]]
    .map(async ([args, why]) => refused(await hbStarted(s, args), why)));
  check();

  // An older candidate or installed task script, and an older retained host, are refused before they run.
  const active = fs.readFileSync(statePath(s.project, 'active.json'), 'utf8');
  refused(hb(s, ['activate', olderCandidate(s)]), /release shop-1\.0\.1-old's backlog payload lacks the split-routing marker/);
  assert.equal(fs.readFileSync(statePath(s.project, 'active.json'), 'utf8'), active);
  const installed = statePath(s.project, 'bin/lib/remotes.mjs');
  const marked = fs.readFileSync(installed, 'utf8');
  fs.writeFileSync(installed, marked.replace(/^export const SPLIT_ROUTING = .*$/m, ''));
  refused(hb(s, ['task', 'list']), /the active release's task script .* lacks the split-routing marker/);
  fs.writeFileSync(installed, marked);
  olderHost(s);
  await Promise.all([['deliver', ID, '--as', COORD], ['lane', 'status'], ['run', 'hornbook-task', '--task', ID, '--as', COORD]]
    .map(async (args) => refused(await hbStarted(s, args), /workflowRemote routing refused: the retained host lacks the workflow push guard or the split-routing marker/)));
  check();
  assert.equal(fs.existsSync(s.log), false);
});

test('hb apply refuses an unmarked installed task script once a private route is set, even when the rebuild changes nothing', () => {
  const s = plainProject();
  useArchon({});
  // A project on the default route whose backlog component is a local copy from before the split-routing marker.
  const backlog = path.join(s.project, 'backlog-old');
  fs.cpSync(path.join(ROOT, 'components/backlog'), backlog, { recursive: true });
  const remotes = path.join(backlog, 'lib/remotes.mjs');
  fs.writeFileSync(remotes, fs.readFileSync(remotes, 'utf8').replace(/^export const SPLIT_ROUTING = .*$/m, ''));
  ok(hb(s, ['init', '--as', COORD]));
  configure(s);
  const file = path.join(s.project, 'hornbook.json');
  const { workflowRemote, ...manifest } = JSON.parse(fs.readFileSync(file, 'utf8'));
  manifest.components.backlog.source.path = 'backlog-old';
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  // On the default route origin holds the ledger, so the fixture lets this first apply write it there.
  fs.renameSync(path.join(s.publicRepo, 'hooks/pre-receive'), path.join(s.publicRepo, 'hooks/pre-receive.off'));
  ok(hb(s, ['apply', '--as', COORD]));
  fs.renameSync(path.join(s.publicRepo, 'hooks/pre-receive.off'), path.join(s.publicRepo, 'hooks/pre-receive'));
  const active = fs.readFileSync(statePath(s.project, 'active.json'), 'utf8');

  // The operator then sets the private route: workflowRemote is not part of the build, so apply rebuilds the active release.
  fs.writeFileSync(file, `${JSON.stringify({ ...manifest, workflowRemote }, null, 2)}\n`);
  git(s.project, 'push', '-q', REMOTE, 'main');
  fs.rmSync(s.trace, { force: true });
  const before = publicRefs(s);
  refused(hb(s, ['apply', '--as', COORD]), /release shop-1\.0\.0's backlog payload lacks the split-routing marker/);
  assert.equal(fs.readFileSync(statePath(s.project, 'active.json'), 'utf8'), active);
  assert.equal(git(s.privateRepo, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main', 'no private ledger was written');
  assert.equal(publicRefs(s), before);
  assert.deepEqual(publicPushes(s), []);
});
