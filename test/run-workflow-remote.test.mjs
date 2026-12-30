// DH-1074: managed runs start, read and deliver on the private workflow remote of DH-1073. A project whose manifest names
// workflowRemote keeps its ledger and task branches on a private bare remote and only code on its public origin. The
// pinned Archon cuts a run at the exact private tip, a step loads its task from the private ledger, a step's task CLI
// cannot write that ledger, and hb run --check fast-forwards the private task branch, all without public ref changes.
import { archon, pin, probe } from './archon-probe.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject, makeReady, refine, task, writeJsonFile } from './backlog-helpers.mjs';
import { readOnlyValue, runChildEnv } from '../src/run-prepare.mjs';
import { fetchBranch, runRoute } from '../src/task-branch.mjs';
import { restoreBaseView, workflowBaseView } from '../src/archon-gitconfig.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { hashFile } from '../src/util.mjs';
import { installWorkflows, ledgerFiles, legacyWorkflow, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const REMOTE = 'hb-private';
const COORD = { as: 'claude:coord' };
const GATES = ['provenance', 'verify', 'final-gate'];

// What a run must leave alone on the public side: origin's tracking refs, its configuration and the public remote's refs.
const publicState = (p, publicRepo) => ({
  tracking: git(p, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes/origin'),
  config: git(p, 'config', '--get-regexp', '^remote\\.origin\\.'),
  remote: git(publicRepo, 'for-each-ref', '--format=%(refname) %(objectname)'),
});

// A public origin with code only, a private bare remote named by workflowRemote, and DH-1 claimed there by codex:w1.
// `release` adds the active test release the run check verifies, committed to the private main before the claim.
function routed({ release = false } = {}) {
  const { root, project: p, remote: publicRepo } = makeProject();
  const privateRepo = path.join(root, 'private.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', privateRepo);
  git(privateRepo, 'config', 'receive.autoGc', 'false');
  git(p, 'remote', 'add', REMOTE, privateRepo);
  writeJsonFile(p, 'hornbook.json', { name: 'routing-fixture', version: '1.0.0', checks: 'none', workflowRemote: REMOTE });
  let lockFingerprint, builder, home;
  if (release) ({ lockFingerprint, builder, home } = activeRelease(root, p));
  git(p, 'push', '-q', REMOTE, 'main');
  task(p, ['init', '--prefix', 'DH'], COORD);
  task(p, ['new', 'Private task'], COORD);
  refine(p, 'DH-1', 'claude:coord');
  makeReady(p, 'DH-1');
  task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
  const route = runRoute(p);
  assert.ok(route.key, 'the manifest selects the private route');
  return { root, p, publicRepo, privateRepo, route, lockFingerprint, builder, home };
}

// The active test release a run is checked against, as test/deliver-check.test.mjs builds it.
function activeRelease(root, p) {
  const home = path.join(root, 'home');
  const plat = `${process.platform}-${process.arch}`;
  const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  placeStandIn(bin);
  const relDir = path.join(p, '.harness/releases/test');
  for (const f of git(p, 'ls-files', '.harness/bin').split('\n').filter(Boolean)) {
    const dest = path.join(relDir, 'bin', f.slice('.harness/bin/'.length));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(p, f), dest);
  }
  const facts = writeWorkflows(relDir, { 'hornbook-task': GATES }, { 'hornbook-task': legacyWorkflow(GATES) });
  installWorkflows(p, relDir);
  git(p, 'add', '-f', '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml');
  const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
  const lockFingerprint = writeLock(relDir, tools);
  const content = releaseContent(relDir);
  const builder = builderIdentity();
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', skills: {}, content, lockFingerprint, gates: facts.gates, sessions: facts.sessions, tools }));
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
  importHost(ROOT, builder, { HB_HOME: home });
  const preexisting = Object.fromEntries(git(p, 'ls-files', '.harness/bin').split('\n').map((f) => [f, hashFile(path.join(p, f))]));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(relDir), reused: {}, preexisting }));
  git(p, 'add', '.harness/ledger.json', '.harness/active.json');
  git(p, 'commit', '-qm', 'harness test');
  return { lockFingerprint, builder, home };
}

// A commit on the private task branch only: the public origin never holds it.
function privateCommit(f) {
  const wt = path.join(f.root, 'private-work');
  const fetched = fetchBranch(f.p, 'hb/task/DH-1', f.route);
  git(f.p, 'worktree', 'add', '-q', '--detach', wt, fetched.ref);
  fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'src/private.txt'), 'private\n');
  git(wt, 'add', '-A', 'src');
  git(wt, 'commit', '-qm', 'private work');
  git(wt, 'push', '-q', REMOTE, 'HEAD:refs/heads/hb/task/DH-1');
  const tip = git(wt, 'rev-parse', 'HEAD');
  git(f.p, 'worktree', 'remove', '--force', wt);
  return tip;
}

// The person's own Git config rewrites origin's configured URL, as a `url.<ssh>.insteadOf https://...` rule does.
function rewriteOrigin(f) {
  git(f.p, 'config', `url.${path.dirname(f.publicRepo)}/.insteadOf`, '/fake/');
  git(f.p, 'remote', 'set-url', 'origin', `/fake/${path.basename(f.publicRepo)}`);
}

// A second checkout inside the project, as a desktop agent app opens one for each session.
function linkedCheckout(f) {
  const linked = path.join(f.p, '.claude/worktrees/session');
  git(f.p, 'worktree', 'add', '-q', '-b', 'session', linked, 'main');
  return linked;
}

test('the Git view points origin at the private remote even when the person\'s config rewrites origin\'s URL', () => {
  const f = routed();
  privateCommit(f);
  rewriteOrigin(f);
  const heads = (env = {}) => spawnSync('git', ['ls-remote', 'origin', 'refs/heads/hb/task/DH-1'], { cwd: f.p, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env } });
  assert.equal(heads().stdout, '', 'the public origin has no task branch');
  const view = workflowBaseView(f.p, f.route, 'hb/task/DH-1', 'unused');
  try {
    assert.equal(heads(view.env).stdout.split('\t')[0], git(f.privateRepo, 'rev-parse', 'refs/heads/hb/task/DH-1'));
  } finally { restoreBaseView(f.p, view, null, true); }
});

test('pinned private checkout: the pinned Archon cuts the run worktree at the exact private tip and the public side stays as it was', { skip: !fs.existsSync(archon) && `the pinned Archon ${pin.version} is not cached at ${archon}` }, t => {
  const f = routed();
  const tip = privateCommit(f);
  fs.mkdirSync(path.join(f.p, '.archon/workflows'), { recursive: true });
  fs.writeFileSync(path.join(f.p, '.archon/workflows/probe.yaml'), 'name: probe\ndescription: print HEAD\nnodes:\n  - id: show\n    bash: "git rev-parse HEAD"\n');
  // A distinct public tracking ref for the base: the launch must leave it exactly as it was.
  git(f.p, 'update-ref', 'refs/remotes/origin/hb/task/DH-1', git(f.p, 'rev-parse', 'main'));
  rewriteOrigin(f);
  const before = publicState(f.p, f.publicRepo);
  const run = probe(t, f.p);
  const runArchon = (branch, env) => run(['--branch', branch, '--base', 'hb/task/DH-1', '--from', tip], env);
  // Without the view, Archon's origin is the public remote, which does not have the private task branch.
  const refused = runArchon('probe-public');
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.match(refused.launchError, /^\*\*Error:\*\* Base branch 'hb\/task\/DH-1' not found on remote 'origin'\./);
  const fetched = fetchBranch(f.p, 'hb/task/DH-1', f.route);
  assert.equal(git(f.p, 'rev-parse', fetched.ref), tip);
  const view = workflowBaseView(f.p, f.route, 'hb/task/DH-1', tip);
  const started = runArchon('probe-private', view.env);
  restoreBaseView(f.p, view, 'probe-private');
  assert.equal(started.status, 0, started.stdout + started.stderr);
  const wt = git(f.p, 'worktree', 'list', '--porcelain').split('\n\n').find((b) => b.includes('branch refs/heads/probe-private'))?.match(/^worktree (.+)$/m)?.[1];
  assert.ok(wt, 'Archon created the run worktree');
  assert.equal(git(wt, 'rev-parse', 'HEAD'), tip);
  // The run's own worktree keeps the shared configuration: origin stays the public remote there.
  assert.equal(path.normalize(git(wt, 'remote', 'get-url', 'origin')), f.publicRepo);
  assert.deepEqual(publicState(f.p, f.publicRepo), before);
  assert.equal(fs.existsSync(view.dir), false, 'the view file holding the private URL is removed');
});

test('launch from a linked worktree: origin is the private remote in both checkouts and stays public in a run worktree', () => {
  const f = routed();
  const tip = privateCommit(f);
  const linked = linkedCheckout(f);
  const runWorktree = path.join(f.root, 'run-worktree');
  git(f.p, 'worktree', 'add', '-q', '--detach', runWorktree, 'main');
  const view = workflowBaseView(linked, f.route, 'hb/task/DH-1', tip);
  const head = (cwd) => {
    const r = spawnSync('git', ['ls-remote', 'origin', 'refs/heads/hb/task/DH-1'], { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...view.env } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.split('\t')[0];
  };
  try {
    assert.equal(head(linked), tip, 'the linked worktree reads the private remote');
    assert.equal(head(f.p), tip, 'the main checkout reads the private remote');
    assert.equal(head(runWorktree), '', 'the run worktree still sees the public origin');
  } finally { restoreBaseView(linked, view, null, true); }
});

test('launch from a linked worktree: the pinned Archon cuts the run worktree at the exact private tip and never asks the public repository', { skip: !fs.existsSync(archon) && `the pinned Archon ${pin.version} is not cached at ${archon}` }, t => {
  const f = routed();
  const tip = privateCommit(f);
  const linked = linkedCheckout(f);
  fs.mkdirSync(path.join(linked, '.archon/workflows'), { recursive: true });
  fs.writeFileSync(path.join(linked, '.archon/workflows/probe.yaml'), 'name: probe\ndescription: print HEAD\nnodes:\n  - id: show\n    bash: "git rev-parse HEAD"\n');
  const before = publicState(f.p, f.publicRepo);
  const run = probe(t, linked);
  const view = workflowBaseView(linked, f.route, 'hb/task/DH-1', tip);
  // Git's own trace names the repository of every upload-pack the launch starts.
  const trace = path.join(f.root, 'git-trace.log');
  const started = run(['--branch', 'probe-linked', '--base', 'hb/task/DH-1', '--from', tip], { ...view.env, GIT_TRACE: trace });
  restoreBaseView(linked, view, 'probe-linked');
  assert.equal(started.status, 0, started.launchError ?? started.stdout + started.stderr);
  const wt = git(f.p, 'worktree', 'list', '--porcelain').split('\n\n').find((b) => b.includes('branch refs/heads/probe-linked'))?.match(/^worktree (.+)$/m)?.[1];
  assert.ok(wt, 'Archon created the run worktree');
  assert.equal(git(wt, 'rev-parse', 'HEAD'), tip);
  const asked = fs.readFileSync(trace, 'utf8').split('\n').filter((l) => l.includes('upload-pack'));
  assert.ok(asked.some((l) => l.includes(path.basename(f.privateRepo))), 'the trace shows the fetch from the private remote');
  assert.deepEqual(asked.filter((l) => l.includes(path.basename(f.publicRepo))), [], 'the public repository is never asked');
  assert.deepEqual(publicState(f.p, f.publicRepo), before);
});

test('node ledger lookup: a step loads its task from the private ledger at the pinned commit, not from origin', () => {
  const f = routed();
  task(f.p, ['new', 'Only on the private ledger'], COORD);
  refine(f.p, 'DH-2', 'claude:coord');
  const ledger = task(f.p, ['list', '--json']).ledger;
  const wt = path.join(f.root, 'run-worktree');
  git(f.p, 'worktree', 'add', '-q', '--detach', wt, 'main');
  const out = (name) => { const d = path.join(f.root, name); fs.mkdirSync(d); return d; };
  const step = (dir, env) => spawnSync(process.execPath, [GATE, 'load-task', dir, 'DH-2'], { cwd: wt, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env } });
  const before = publicState(f.p, f.publicRepo);
  // Before private routing, the step reads origin's ledger, which the public remote does not have.
  const originRead = step(out('origin-read'), { HB_WORKFLOW_REFS: '' });
  assert.notEqual(originRead.status, 0, originRead.stdout);
  assert.match(originRead.stderr, /GATE FAILED: cannot load DH-2/);
  const routedDir = out('routed-read');
  const routedRead = step(routedDir, runChildEnv({}, readOnlyValue(f.p, f.route), 'main', f.route.prefix, path.join(f.root, 'archon')));
  assert.equal(routedRead.status, 0, routedRead.stderr);
  const loaded = JSON.parse(fs.readFileSync(path.join(routedDir, 'task.json'), 'utf8'));
  assert.deepEqual([loaded.id, loaded.meta.title, loaded.ledger], ['DH-2', 'Only on the private ledger', ledger]);
  assert.equal(git(f.p, 'rev-parse', `${f.route.prefix}/hb/backlog`), ledger);
  assert.deepEqual(publicState(f.p, f.publicRepo), before);
});

test('workflow write guard: a run over the private route gives its steps a guard that refuses a task CLI write to the private ledger', () => {
  const f = routed();
  const env = runChildEnv({}, readOnlyValue(f.p, f.route), 'main', f.route.prefix, path.join(f.root, 'archon'));
  assert.equal(env.HB_READONLY, `hb-workflow:${f.route.key}`);
  assert.doesNotMatch(env.HB_READONLY, new RegExp(f.privateRepo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'no endpoint in the step environment');
  const wt = path.join(f.root, 'run-worktree');
  git(f.p, 'worktree', 'add', '-q', '--detach', wt, 'main');
  const tip = git(f.privateRepo, 'rev-parse', 'refs/heads/hb/backlog');
  const refs = git(f.p, 'for-each-ref', '--format=%(refname) %(objectname)');
  const written = spawnSync(process.execPath, [path.join(wt, '.harness/bin/task.mjs'), 'new', 'A step write', '--as', 'claude:step'],
    { cwd: wt, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env, HB_ACTOR: '', HB_FETCH_WINDOW: '0' } });
  assert.equal(written.status, 1, written.stdout);
  assert.match(written.stderr, /may only read the backlog \(HB_READONLY is set, as in workflow runs\)/);
  assert.equal(git(f.privateRepo, 'rev-parse', 'refs/heads/hb/backlog'), tip);
  assert.equal(git(f.p, 'for-each-ref', '--format=%(refname) %(objectname)'), refs, 'no ref changed');
  // A step's read still works under the same guard.
  const read = spawnSync(process.execPath, [path.join(wt, '.harness/bin/task.mjs'), 'show', 'DH-1', '--json'], { cwd: wt, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env } });
  assert.equal(read.status, 0, read.stderr);
});

test('terminal handoff: hb run --check fast-forwards the private task branch to the run head under the claim, and origin stays code-only', () => {
  const f = routed({ release: true });
  const shimDir = path.join(f.root, 'shim');
  fs.mkdirSync(shimDir);
  const fixture = path.join(shimDir, 'detail.json');
  const shim = path.join(shimDir, 'archon-shim.cjs');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(fixture)}, 'utf8')); process.exit(0); }`);
  const env = { ...process.env, HB_HOME: f.home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const fetched = fetchBranch(f.p, 'hb/task/DH-1', f.route);
  const base = git(f.p, 'rev-parse', fetched.ref);
  // A managed run's worktree, cut at the private tip, with one commit inside the claim's paths.
  const run = '00000000-0000-4000-8000-000000000001';
  const branch = 'hb/hornbook-task-1';
  const wt = path.join(f.root, 'wt-1');
  git(f.p, 'worktree', 'add', '-q', '-b', branch, wt, base);
  fs.mkdirSync(path.join(wt, 'src/dh-1'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'src/dh-1/run.txt'), 'run\n');
  git(wt, 'add', '-A', 'src');
  git(wt, 'commit', '-qm', 'run 1');
  const head = git(wt, 'rev-parse', 'HEAD');
  const tree = git(wt, 'rev-parse', 'HEAD^{tree}');
  fs.appendFileSync(path.join(f.p, '.harness/runs.jsonl'), `${JSON.stringify({ run, workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-1', branch, route: f.route.key } })}\n`);
  const art = path.join(f.root, 'arch/artifacts/runs', run);
  fs.mkdirSync(path.join(art, 'reviews'), { recursive: true });
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ branch, task: 'Backlog task DH-1 (version x): Task', release: 'test', lockFingerprint: f.lockFingerprint, builder: f.builder, baseline: base }));
  fs.writeFileSync(path.join(art, 'reviews/1.json'), JSON.stringify({ n: 1, head, tree, verdict: 'approve', findings: [] }));
  const states = { ...Object.fromEntries(GATES.map((g) => [g, 'completed'])), 'review-r1': 'completed' };
  fs.writeFileSync(fixture, JSON.stringify({ workflow_name: 'hornbook-task', status: 'completed', user_message: 'Backlog task DH-1 (version x): Task', working_path: wt, checkout_baseline: { commit: base },
    transcript_path: `${f.root.replaceAll('\\', '/')}/arch/logs/${run}.jsonl`, runs: [],
    events: [{ workflow_run_id: run, event_type: 'node_started', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' } } }, { workflow_run_id: run, event_type: 'node_completed', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' }, node_output: '{"verdict":"approve"}' } }],
    nodes: Object.entries(states).map(([nodeId, state]) => ({ nodeId, state, ...(nodeId === 'review-r1' ? { outputPreview: '{"verdict":"approve"}', execution: { attempt: { id: 'attempt-1' }, binding: { sessionOrigin: 'fresh' } } } : {}) })) }));
  const before = publicState(f.p, f.publicRepo);
  const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--check', run, '--as', 'claude:coord', '--json', '--project', f.p], { encoding: 'utf8', env, windowsHide: true });
  const out = JSON.parse(res.stdout.slice(0, res.stdout.lastIndexOf('}') + 1));
  assert.equal(out.verdict, 'passed', res.stderr);
  assert.deepEqual(out.recorded.delivery, { branch: 'hb/task/DH-1', from: base, to: head, outcome: 'pushed' }, res.stderr);
  assert.equal(git(f.privateRepo, 'rev-parse', 'refs/heads/hb/task/DH-1'), head);
  assert.equal(git(f.publicRepo, 'for-each-ref', 'refs/heads/hb'), '', 'the public origin holds no Hornbook branch');
  assert.deepEqual(publicState(f.p, f.publicRepo), before);
});
