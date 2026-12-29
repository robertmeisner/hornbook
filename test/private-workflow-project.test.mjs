// DH-1076: a plain project set up on a private workflow route by the documented steps. Its public origin keeps code
// only and refuses (and logs) every receive-pack; the private bare remote named by workflowRemote holds the integration
// branch, the ledger and the task branches. hb init, hb apply, the setup commit, a delivery with the stand-in Archon,
// hb upgrade and its activation commit all run through the CLI; the operator reads name the private task; an older
// candidate or retained host, and the commands that cannot tell the remotes apart, are refused before they run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { git, makeReady, refine, task } from './backlog-helpers.mjs';
import { useArchon } from './integrate-helpers.mjs';
import { assertSetupSteps, commitSetup, configure, COORD, HB, hb, ok, plainProject, publicPushes, publicRefs, refused, REMOTE, ROOT, saveSetup } from './private-project-fixture.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { doctor } from '../src/doctor.mjs';
import { GUIDE_DIR } from '../src/guide.mjs';
import { isLicenceFile } from '../src/licences.mjs';
import { RELEASE_LOCK, statePath, stateRel } from '../src/names.mjs';
import { readProject } from '../src/ui-project.mjs';
import { treeHash, walk } from '../src/util.mjs';

// Doctor's machine probes, answered without starting Claude, Codex or RTK.
const probe = () => ({
  onPath: () => true, cli: () => ({ state: 'same' }), auth: () => ({ claude: true, codex: false }), plugins: () => [{ id: 'hb-core@skills-dir', enabled: true }],
  codexTrusted: () => false, claudeHook: () => null, local: () => ({ entries: [], skipped: [] }), toolInstalled: () => true, jevLauncher: () => null,
});

// This case checks the private route and the refs each command leaves, not check admission or the stop path, so the
// checks its delivery runs take the documented test settings: no heavy-check slot and no post-check grace. The
// product's limits and defaults stay as they are (docs/testing.md, "Time limits on a busy machine").
Object.assign(process.env, { HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' });
// hb clean --yes refuses inside a workflow step, and this suite can run in one.
delete process.env.HB_READONLY;
const ID = 'SHOP-1';

// The same call without blocking, for the independent read-only refusals a test starts together.
const hbStarted = (s, args) => new Promise((resolve) => {
  const child = spawn(process.execPath, [HB, ...args, '--project', s.project],
    { cwd: s.project, env: { ...process.env, GIT_TRACE: s.trace }, windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (status) => resolve({ status, stdout, stderr }));
});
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
  assert.match(guidance, /^private workflow route: origin: public, Hornbook reads it and never writes to it, and only the owner publishes there, by hand; hb-private: private workflow route: integration branch, backlog ledger and task branches\.$/m);
  assert.doesNotMatch(guidance, /warn: origin could be public/);
  git(s.project, 'push', '-q', REMOTE, 'main');
  const applied = ok(hb(s, ['apply', '--as', COORD]));
  assert.match(applied.stdout, /^Remotes: origin: public, Hornbook reads it and never writes to it, and only the owner publishes there, by hand; hb-private: private workflow route/m);
  assert.match(applied.stdout, /^next: commit the setup and push it to the private route only: git push hb-private main; hb and agents never push to origin: only the owner publishes there, by hand \(guide: A private workflow remote\)$/m);
  for (const out of [guidance, applied.stdout]) assert.ok(!out.includes(s.privateRepo) && !out.includes(s.publicRepo), 'no remote URL is shown');
  const privateAdvice = (text) => {
    assert.match(text, /commit only the reviewed setup on work/);
    assert.match(text, /only .*setup.*hb-private\/main.*only the owner publishes.*hb doctor/s);
    assert.doesNotMatch(text, /git push |commit and push them|commit the setup and push/);
  };
  git(s.project, 'checkout', '-qb', 'work');
  privateAdvice(ok(hb(s, ['apply', '--as', COORD])).stdout);
  git(s.project, 'checkout', '-q', 'main');
  saveSetup(s, applied.stdout, 'Set up Hornbook');
  untouched();

  // A later activation, saved to the private integration branch, before the task's branch is cut.
  const manifestFile = path.join(s.project, 'hornbook.json');
  const upgradeLimit = (runUsd) => {
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    fs.writeFileSync(manifestFile, `${JSON.stringify({ ...manifest, limits: { ...manifest.limits, runUsd } }, null, 2)}\n`);
    return ok(hb(s, ['upgrade', '--bump', 'patch', '--locked', '--no-probe', '--as', COORD]));
  };
  git(s.project, 'checkout', '-qB', 'work', 'main');
  const upgraded = upgradeLimit(12);
  privateAdvice(upgraded.stdout);
  // The next step ends the output: what the release changed for agents and its limits come before the result.
  assert.match(upgraded.stdout.trimEnd().split('\n').at(-1), /^private push: .*hb-private\/main/);
  const [changesAt, resultAt] = ['release shop-1.0.1 against shop-1.0.0: read these before you go on', 'shop-1.0.1 is active.'].map((words) => upgraded.stdout.indexOf(words));
  assert.ok(changesAt >= 0 && changesAt < resultAt, upgraded.stdout);
  assert.equal(activeOf(s).release, 'shop-1.0.1');
  git(s.project, 'checkout', '-q', 'main');
  commitSetup(s, upgraded.stdout, 'Activate shop-1.0.1');
  git(s.project, 'checkout', '-qb', 'hb/work');
  git(s.project, 'push', '-q', REMOTE, 'hb/work');
  git(s.project, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const work = JSON.parse(ok(hb(s, ['brief', '--json', '--as', COORD])).stdout).release;
  assert.equal(work.pushed, 'pushed');
  assert.equal(work.target?.name, 'hb-private/main', JSON.stringify(work));
  assert.equal(work.target.release, 'shop-1.0.0');
  assert.match(work.next, /hb-private\/main/);
  assert.doesNotMatch(work.next, /origin/);
  untouched();
  git(s.project, 'checkout', '-q', 'main');
  git(s.project, 'push', '-q', REMOTE, 'main');

  const matching = upgradeLimit(13);
  assert.match(matching.stdout.trimEnd().split('\n').at(-1), /^private push: commit only the reviewed setup and if authorized, run git push hb-private main\. Only the owner publishes to origin by hand\. Verify with hb doctor$/);
  assert.doesNotMatch(matching.stdout, /git push origin|commit and push them/);
  const release = activeOf(s).release;
  assert.equal(release, 'shop-1.0.2');
  saveSetup(s, matching.stdout, 'Activate shop-1.0.2');
  untouched();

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
  // The owner's command, git push "$(git remote get-url origin)" <commit>:refs/heads/<branch>: a push to origin by name is off.
  git(s.project, 'push', '-q', git(s.project, 'remote', 'get-url', 'origin'), `${accepted}:refs/heads/main`);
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
  await Promise.all([[['clean', '--archive', '--yes'], /hb clean( --archive)? is unavailable on the private workflow route hb-private: /], [['uninstall', '--all', '--yes'], /hb uninstall --all is unavailable on the private workflow route/],
    [['promote', ID, '--to', 'release'], /hb promote is unavailable on the private workflow route/], [['release'], /hb release is unavailable on the private workflow route hb-private: [\s\S]*hb upgrade --locked --bump patch --as [\s\S]*private integration branch on hb-private only/]]
    .map(async ([args, why]) => refused(await hbStarted(s, args), why)));
  check();

  // DH-2562: hb clean --yes works on this route and takes landing folders only. The folder of another finished run, a
  // merged local run branch and the older saved release, which it removes in a project without a private remote, stay.
  const db = path.join(archon.state, 'db.json');
  const engine = JSON.parse(fs.readFileSync(db, 'utf8'));
  const other = { id: 'a'.repeat(32), workflow_name: 'hornbook-task', status: 'completed', working_path: path.join(s.root, 'finished-run') };
  fs.writeFileSync(db, JSON.stringify({ ...engine, runs: [...engine.runs, other], details: { ...engine.details, [other.id]: other } }));
  fs.appendFileSync(statePath(s.project, 'runs.jsonl'), `${JSON.stringify({ run: other.id, workflow: 'hornbook-task', verdict: 'passed', at: '2026-12-01T10:00:00Z' })}\n`);
  git(s.project, 'worktree', 'add', '-q', '-b', 'hb/hornbook-task-901', other.working_path, 'origin/main');
  git(s.project, 'branch', 'hb/hornbook-task-902', 'origin/main');
  const releases = fs.readdirSync(statePath(s.project, 'releases')).sort();
  assert.ok(releases.length > 1, releases.join(', '));
  const cleaned = ok(hb(s, ['clean', '--yes']));
  assert.match(cleaned.stdout, /^private workflow route hb-private: .*nothing else is cleaned/m);
  assert.doesNotMatch(cleaned.stdout, /^removed /m);
  assert.ok(fs.existsSync(other.working_path), 'the folder of another finished run stays');
  assert.deepEqual(['hb/hornbook-task-901', 'hb/hornbook-task-902'].filter((b) => !git(s.project, 'branch', '--list', b)), []);
  assert.deepEqual(fs.readdirSync(statePath(s.project, 'releases')).sort(), releases);
  check();

  // An older candidate or installed task script, and an older retained host, are refused before they run.
  const active = fs.readFileSync(statePath(s.project, 'active.json'), 'utf8');
  refused(hb(s, ['activate', olderCandidate(s)]), /release shop-1\.0\.2-old's backlog payload lacks the split-routing marker/);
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

test('DH-3065: on a private route the missing commit, then the missing push, is named for that remote and never for origin', () => {
  const s = plainProject();
  useArchon({});
  importHost(ROOT, builderIdentity(), { HB_HOME: process.env.HB_HOME });
  ok(hb(s, ['init', '--as', COORD]));
  configure(s);
  git(s.project, 'push', '-q', REMOTE, 'main');
  const applied = ok(hb(s, ['apply', '--as', COORD])).stdout;
  assertSetupSteps(s, REMOTE, () => commitSetup(s, applied, 'Set up Hornbook'));
  assert.deepEqual(publicPushes(s), []);
  // A push to the public origin that is open again is work for the person, so the short screen says so from its first line.
  const doctor = () => hb(s, ['doctor']).stdout.trimEnd().split('\n');
  assert.ok(!doctor().some((l) => l.startsWith('origin: ')), 'nothing to do while that push is off');
  git(s.project, 'config', '--unset-all', 'remote.origin.pushurl');
  const open = doctor();
  assert.ok(open.some((l) => /^origin: pushing to origin is not off in this clone.*run hb sync/.test(l)), open.join('\n'));
  assert.match(open[0], /^hb doctor: .*a push to origin is still open/);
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
  // The origin route's backlog/ is not the private route's checkout: apply's early check refuses it (DH-2223), so the
  // operator moves it aside as that refusal advises, and the marker check is what refuses next.
  fs.renameSync(path.join(s.project, 'backlog'), path.join(s.root, 'backlog-aside'));
  fs.rmSync(s.trace, { force: true });
  const before = publicRefs(s);
  refused(hb(s, ['apply', '--as', COORD]), /release shop-1\.0\.0's backlog payload lacks the split-routing marker/);
  assert.equal(fs.readFileSync(statePath(s.project, 'active.json'), 'utf8'), active);
  assert.equal(git(s.privateRepo, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main', 'no private ledger was written');
  assert.equal(publicRefs(s), before);
  assert.deepEqual(publicPushes(s), []);
});
