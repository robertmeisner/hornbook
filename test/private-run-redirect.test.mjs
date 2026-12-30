// DH-2987: while Archon cuts a run's worktree, hb redirects origin to the private remote for that Archon process, and the
// run's steps inherit the redirect. A step's route check does not count hb's own redirect, still refuses every other way
// to the same place, and a foreground run gives the redirect up while it goes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { archon, pin, probe } from './archon-probe.mjs';
import { git, makeProject, refine, task, writeJsonFile } from './backlog-helpers.mjs';
import { fixture, integrate, ROOT, useArchon } from './integrate-helpers.mjs';
import { privateRoute } from './private-route-fixture.mjs';
import { readOnlyValue, runChildEnv } from '../src/run-prepare.mjs';
import { runRoute } from '../src/task-branch.mjs';
import { restoreBaseView, workflowBaseView } from '../src/archon-gitconfig.mjs';

const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const REMOTE = 'hb-private';
const COORD = { as: 'claude:coord' };
const DISTINCT = /must be distinct from origin/;

// A project whose code is on the bare remote `public` and whose ledger with DH-1 is on `private`, a linked checkout as a
// desktop app opens one, and a run's worktree, where the steps work.
function routed(names = { public: 'code.git', private: 'tasks.git' }) {
  const { root, project: p } = makeProject();
  const remote = (name) => { const dir = path.join(root, name); git(root, 'init', '-q', '--bare', '-b', 'main', dir); git(dir, 'config', 'receive.autoGc', 'false'); return dir; };
  const publicRepo = remote(names.public);
  const privateRepo = remote(names.private);
  git(p, 'remote', 'set-url', 'origin', publicRepo);
  git(p, 'remote', 'add', REMOTE, privateRepo);
  git(p, 'push', '-q', 'origin', 'main');
  writeJsonFile(p, 'hornbook.json', { name: 'redirect-fixture', version: '1.0.0', checks: 'none', workflowRemote: REMOTE });
  git(p, 'push', '-q', REMOTE, 'main');
  task(p, ['init', '--prefix', 'DH'], COORD);
  task(p, ['new', 'Private task'], COORD);
  refine(p, 'DH-1', 'claude:coord');
  const linked = path.join(root, 'linked');
  const runWorktree = path.join(root, 'run-worktree');
  git(p, 'worktree', 'add', '-q', '-b', 'session', linked, 'main');
  git(p, 'worktree', 'add', '-q', '--detach', runWorktree, 'main');
  const route = runRoute(p);
  const env = runChildEnv({}, readOnlyValue(p, route), 'main', route.prefix, path.join(root, 'archon'));
  return { root, p, linked, runWorktree, publicRepo, privateRepo, route, env };
}

// Runs fn with the environment Archon gets from hb for a launch from `cwd`: `base` and hb's own redirect on top of it.
function redirected(f, cwd, fn, base = {}) {
  const view = workflowBaseView(cwd, f.route, 'main', git(f.p, 'rev-parse', 'main'), base);
  try { return fn({ ...base, ...view.env }, view); } finally { restoreBaseView(cwd, view, null, true); }
}

// The first step of a groom: loads DH-1 from the ledger, in the run's worktree and with a temporary folder of its own.
function loadTask(f, env) {
  const out = fs.mkdtempSync(path.join(f.root, 'step-'));
  const res = spawnSync(process.execPath, [GATE, 'load-task', out, 'DH-1'], { cwd: f.runWorktree, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, ...f.env, ...env, TMPDIR: out, TMP: out, TEMP: out } });
  return { ...res, file: path.join(out, 'task.json') };
}
const loaded = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).meta.title;
const reads = (step) => { assert.equal(step.status, 0, step.stderr); assert.equal(loaded(step.file), 'Private task'); };

let shared;
before(() => { shared = routed(); });

test('a step the pinned Archon starts reads its task while the redirect is active', { skip: !fs.existsSync(archon) && `the pinned Archon ${pin.version} is not cached at ${archon}` }, (t) => {
  const f = shared;
  const slash = (file) => file.replaceAll('\\', '/');
  const out = path.join(f.root, 'engine-step');
  fs.mkdirSync(out);
  fs.mkdirSync(path.join(f.p, '.archon/workflows'), { recursive: true });
  fs.writeFileSync(path.join(f.p, '.archon/workflows/probe.yaml'), `name: probe
description: load the task
nodes:
  - id: load
    bash: |
      git -C "${slash(f.p)}" remote get-url origin > "${slash(out)}/origin.txt"
      "${slash(process.execPath)}" "${slash(GATE)}" load-task "${slash(out)}" DH-1 2> "${slash(out)}/error.txt"
`);
  const run = probe(t, f.p);
  redirected(f, f.p, (env) => {
    const res = run(['--branch', 'probe-redirect', '--base', 'main', '--from', git(f.p, 'rev-parse', 'main')], { ...f.env, ...env });
    const error = path.join(out, 'error.txt');
    assert.ok(fs.existsSync(error), `the step ran: ${res.launchError ?? res.stdout + res.stderr}`);
    assert.equal(path.normalize(fs.readFileSync(path.join(out, 'origin.txt'), 'utf8').trim()), f.privateRepo, 'the step has the redirect');
    assert.equal(fs.readFileSync(error, 'utf8'), '');
    assert.equal(res.status, 0, res.launchError ?? res.stdout + res.stderr);
    assert.equal(loaded(path.join(out, 'task.json')), 'Private task');
  });
});

for (const [place, at] of [['the main checkout', 'p'], ['a linked worktree', 'linked']]) {
  test(`a step reads its task during the redirect of a launch from ${place}`, () => {
    redirected(shared, shared[at], (env) => reads(loadTask(shared, env)));
  });
}

test('a step reads its task during the redirect when the private address begins with the public one', () => {
  const f = routed({ public: 'app', private: 'app-private' });
  redirected(f, f.p, (env) => reads(loadTask(f, env)));
});

test('a private remote at the same place as origin is refused, without and with the redirect', () => {
  const f = shared;
  git(f.p, 'remote', 'set-url', REMOTE, f.publicRepo);
  try {
    assert.match(loadTask(f, {}).stderr, DISTINCT);
    // The launch itself would refuse this setup, so the redirect is the one of the route before the change.
    redirected({ ...f, route: { fetchUrl: () => f.privateRepo } }, f.p, (env) => assert.match(loadTask(f, env).stderr, DISTINCT));
  } finally { git(f.p, 'remote', 'set-url', REMOTE, f.privateRepo); }
});

test('a redirect to the private remote that hb did not make is refused, without and with hb\'s own', () => {
  const f = shared;
  const setting = (key, value) => ({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: key, GIT_CONFIG_VALUE_0: value });
  // A copy of hb's own file kept elsewhere under the names hb gives it: only its place tells it from hb's.
  const copy = path.join(fs.mkdtempSync(path.join(f.root, 'hb-view-')), 'view.gitconfig');
  redirected(f, f.p, (_, view) => fs.copyFileSync(path.join(view.dir, 'view.gitconfig'), copy));
  for (const theirs of [setting(`url.${f.privateRepo}.insteadOf`, f.publicRepo), setting(`includeIf.gitdir:${git(f.p, 'rev-parse', '--absolute-git-dir')}.path`, copy)]) {
    assert.match(loadTask(f, theirs).stderr, DISTINCT);
    redirected(f, f.p, (env) => assert.match(loadTask(f, env).stderr, DISTINCT), theirs);
  }
  // hb's own file, changed by somebody after hb wrote it.
  redirected(f, f.p, (env, view) => {
    git(f.p, 'config', '--file', path.join(view.dir, 'view.gitconfig'), `url.${f.privateRepo}.pushInsteadOf`, f.publicRepo);
    assert.match(loadTask(f, env).stderr, DISTINCT);
  });
});

// A foreground run on a private route whose engine names the run first and cuts its branch later, as Archon 0.20.2 does.
const held = () => {
  const p = privateRoute(fixture());
  const engine = useArchon(p, 'held');
  return { p, go: (name) => fs.writeFileSync(path.join(engine.state, name), ''), cut: path.join(engine.state, 'cut.json') };
};
const until = async (done, what) => {
  for (const end = performance.now() + 40000; !done(); await delay(25)) assert.ok(performance.now() < end, what);
};
const hbFolder = (p) => path.join(p.project, '.git/hb');
const named = (dir, pattern) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => pattern.test(name)) : []);
const locks = (p) => named(hbFolder(p), /^view-.*\.lock$/);

test('a foreground run gives the redirect up while its engine still runs', async () => {
  const { p, go, cut } = held();
  let ended = false;
  const run = integrate(p, undefined, { onNamed: () => go('late.go') }).finally(() => { ended = true; });
  run.catch(() => {}); // Awaited below, after the engine is let go.
  try {
    await until(() => ended || fs.existsSync(cut), 'the engine never cut the run branch');
    const { view } = JSON.parse(fs.readFileSync(cut, 'utf8'));
    assert.ok(view, 'the engine had the redirect');
    await until(() => ended || (!fs.existsSync(view) && !locks(p).length), 'the settings file and its lock stay while the engine runs');
    assert.equal(ended, false, 'the engine still runs');
  } finally { go('late.go'); go('end.go'); }
  assert.equal((await run).verdict, 'passed');
});

test('a run leaves nothing of the redirect behind', async () => {
  const { p, go, cut } = held();
  const state = () => ({
    address: git(p.project, 'remote', 'get-url', '--all', 'origin'),
    tracking: git(p.project, 'rev-parse', 'refs/remotes/origin/main'),
    locks: locks(p),
    folders: named(hbFolder(p), /^hb-view-/),
  });
  const start = state();
  go('late.go');
  go('end.go');
  assert.equal((await integrate(p)).verdict, 'passed');
  const during = JSON.parse(fs.readFileSync(cut, 'utf8'));
  assert.ok(during.view && during.tracking !== start.tracking, 'the redirect was in use and moved the tracking ref');
  assert.deepEqual(state(), start);
  assert.equal(fs.existsSync(path.dirname(during.view)), false, 'the settings folder is gone');
});
