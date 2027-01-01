// DH-1754: an empty run branch ref left by an interrupted start never breaks fetch or makes hb task status print nothing.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runWorkflow } from '../src/run-start.mjs';
import { git, run, setup, tmp } from './backlog-helpers.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { saveSetup, sealRelease } from './release-fixture.mjs';

const hbRefs = (project) => git(project, 'for-each-ref', '--format=%(refname)', 'refs/heads/hb/').split('\n').filter((r) => r.startsWith('refs/heads/hb/hornbook-'));
// A loose ref file written straight to disk, as an interrupted write leaves it.
const looseRef = (project, name, text) => {
  const file = path.join(project, '.git/refs/heads', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

test('a launch killed after its worktree step and before its run is recorded leaves no hb/hornbook-* ref', async (t) => {
  const root = tmp();
  const remote = path.join(root, 'remote.git');
  const project = path.join(root, 'p');
  const g = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8', windowsHide: true }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { windowsHide: true });
  execFileSync('git', ['clone', '-q', remote, project], { windowsHide: true });
  fs.writeFileSync(path.join(project, 'README.md'), 'readme\n');
  fs.mkdirSync(path.join(project, '.harness'));
  fs.writeFileSync(path.join(project, '.git/info/exclude'), '.harness/\n');
  g('add', '-A');
  g('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'one');
  g('push', '-q', 'origin', 'main');
  // The stand-in Archon: its `workflow run` cuts the run branch, as Archon's worktree step does, then is killed before
  // it records a run; every run list is empty.
  const home = path.join(root, 'home');
  const bin = placeStandIn(path.join(home, `.dev-harness/tools/archon/test/${path.basename(process.execPath)}`));
  const release = path.join(project, '.harness/releases/rel');
  fs.mkdirSync(release, { recursive: true });
  fs.writeFileSync(path.join(release, 'release.json'), JSON.stringify({ id: 'rel', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(bin) } } } }));
  sealRelease(release);
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'rel' }));
  saveSetup(project);
  const shim = path.join(root, 'shim.cjs');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const argv = process.argv.slice(2);
  if (argv[0] === 'run') {
    const at = argv.indexOf('--branch');
    require('child_process').execFileSync('git', ['branch', argv[at + 1], 'HEAD'], { windowsHide: true });
    process.kill(process.pid, 'SIGKILL');
  }
  require('fs').writeSync(1, JSON.stringify({ runs: [] }));
  process.exit(0);
}`);
  for (const [k, v] of Object.entries({ HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` })) {
    const was = process.env[k];
    process.env[k] = v;
    t.after(() => { if (was === undefined) delete process.env[k]; else process.env[k] = was; });
  }
  const errors = [];
  t.mock.method(console, 'error', (m) => errors.push(String(m)));
  await assert.rejects(runWorkflow(project, 'hornbook-groom', 'groom the backlog', {}), /cannot tell which run this was/);
  assert.deepEqual(hbRefs(project), []);
  assert.equal(errors.filter((e) => /^hb: removed refs\/heads\/hb\/hornbook-groom-\d+: its launch ended before a run was recorded/.test(e)).length, 1, errors.join('\n'));
});

test('an empty run ref no worktree uses is removed before the fetch: status prints the task and names it, and fetch works again', () => {
  const { project } = setup(1);
  looseRef(project, 'hb/hornbook-groom-1', '');
  // A run ref a worktree has checked out is left alone, however it reads.
  const head = git(project, 'rev-parse', 'HEAD');
  git(project, 'worktree', 'add', '-q', '-b', 'hb/hornbook-task-2', path.join(tmp(), 'wt'), head);
  const res = run(project, ['status', 'DH-1'], { env: { HB_FETCH_WINDOW: '0' } });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^DH-1 /);
  const named = res.stderr.split('\n').filter((l) => l.includes('refs/heads/hb/hornbook-'));
  assert.deepEqual(named, ['hb: removed refs/heads/hb/hornbook-groom-1: an empty or unreadable run branch ref that no worktree uses, left by an interrupted run start']);
  assert.deepEqual(hbRefs(project), ['refs/heads/hb/hornbook-task-2']);
  const fetched = spawnSync('git', ['fetch', 'origin', 'main'], { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(fetched.status, 0, fetched.stderr);
});

test('a broken ref outside the run branches is left, and status prints git\'s error and exits non-zero', () => {
  const { project } = setup(1);
  looseRef(project, 'feature', '');
  const res = run(project, ['status', 'DH-1'], { env: { HB_FETCH_WINDOW: '0' } });
  assert.equal(res.status, 1);
  assert.equal(res.stdout, '');
  assert.match(res.stderr, /^task: cannot fetch hb\/backlog from origin: fatal: bad object refs\/heads\/feature$/m);
  assert.ok(fs.existsSync(path.join(project, '.git/refs/heads/feature')));
});
