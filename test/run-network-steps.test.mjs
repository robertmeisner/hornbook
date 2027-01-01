// One network trip per branch fetch, and a launch, a preflight or a check that says it is still working (DH-995).
import assert from 'node:assert/strict';
import cp, { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltins } from './runtime-fakes.cjs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { REMOTE_KEYS, remoteGitEnv } from '../components/backlog/lib/remotes.mjs';
import { archonTry } from '../src/archon.mjs';
import { fetchBranch } from '../src/task-branch.mjs';
import { builderIdentity } from '../src/build.mjs';
import { stillWorking, thresholdMs, withProgress } from '../src/progress.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { archonCommand } from './fixture-archon-command.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { saveSetup, sealRelease } from './release-fixture.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
const ROOT = fs.mkdtempSync(path.join(TEST_TMP, 'network-steps-'));
const remote = path.join(ROOT, 'remote.git');
git(ROOT, 'init', '-q', '--bare', '-b', 'main', remote);
// A project with a local bare origin: main, and the task branch hb/task/DH-1 one commit ahead of it.
const project = path.join(ROOT, 'project');
git(ROOT, 'clone', '-q', remote, project);
for (const [k, v] of Object.entries({ 'user.name': 'tester', 'user.email': 'tester@example.com', 'commit.gpgsign': 'false' })) git(project, 'config', k, v);
fs.writeFileSync(path.join(project, 'README.md'), 'readme\n');
git(project, 'add', '-A');
git(project, 'commit', '-qm', 'main');
git(project, 'push', '-q', 'origin', 'main');
const TASK = 'hb/task/DH-1';
git(project, 'push', '-q', 'origin', `main:refs/heads/${TASK}`);

const settingsLookup = ['config', '--null', '--get-regexp', REMOTE_KEYS];

// The git processes fetchBranch starts in this project, by subcommand.
function gitCalls(fn, cwd = project) {
  const calls = [];
  const originalSpawn = cp.spawnSync;
  cp.spawnSync = function (command, args, options) {
    if (command === 'git' && options?.cwd === cwd && !isDeepStrictEqual(args, settingsLookup)) calls.push(args[0]);
    return originalSpawn.call(this, command, args, options);
  };
  syncBuiltins();
  try { return { result: fn(), calls }; } finally { cp.spawnSync = originalSpawn; syncBuiltins(); }
}

test('Git trip accounting ignores only the remote settings lookup', (t) => {
  t.mock.method(os, 'release', () => '5.15.0-microsoft-standard-WSL2');
  const { calls } = gitCalls(() => {
    remoteGitEnv(['fetch'], { PATH: '/usr/bin:/mnt/c/bin' }, project);
    spawnSync('git', ['config', '--null', '--get-regexp', '^user'], { cwd: project, windowsHide: true });
  });
  assert.deepEqual(calls, ['config']);
});

test('a branch origin has takes one git fetch and no ls-remote, and gives its tracking ref', () => {
  const { result, calls } = gitCalls(() => fetchBranch(project, TASK));
  assert.deepEqual(result, { ref: `refs/remotes/origin/${TASK}` });
  assert.deepEqual(calls, ['check-ref-format', 'fetch']);
  assert.equal(git(project, 'rev-parse', result.ref), git(remote, 'rev-parse', `refs/heads/${TASK}`));
});

test('a branch origin lacks is missing, after the failed fetch and one ls-remote', () => {
  const { result, calls } = gitCalls(() => fetchBranch(project, 'hb/task/DH-404'));
  assert.deepEqual(result, { missing: true });
  assert.deepEqual(calls, ['check-ref-format', 'fetch', 'ls-remote']);
});

test('an unreachable origin is an error with ls-remote\'s own text, after the failed fetch and one ls-remote', () => {
  const lost = path.join(ROOT, 'unreachable');
  git(ROOT, 'clone', '-q', project, lost);
  git(lost, 'remote', 'set-url', 'origin', path.join(ROOT, 'no-such-origin.git'));
  const asked = spawnSync('git', ['ls-remote', '--exit-code', 'origin', `refs/heads/${TASK}`], { cwd: lost, encoding: 'utf8', windowsHide: true });
  assert.equal(asked.status, 128, 'an unreachable origin is not the missing-branch status');
  const { result, calls } = gitCalls(() => fetchBranch(lost, TASK), lost);
  assert.deepEqual(result, { error: asked.stderr.trim() });
  assert.match(result.error, /no-such-origin/);
  assert.deepEqual(calls, ['check-ref-format', 'fetch', 'ls-remote']);
});

test('an invalid branch name or a leading dash is refused before any refspec, naming the branch, and leaves origin untouched', () => {
  const before = git(remote, 'for-each-ref', '--format=%(refname) %(objectname)');
  for (const branch of ['bad:name', 'a..b', '', '-x']) {
    const { result, calls } = gitCalls(() => fetchBranch(project, branch));
    assert.deepEqual(result, { invalid: branch }, JSON.stringify(branch));
    assert.ok(!calls.includes('fetch') && !calls.includes('ls-remote'), `no fetch or ls-remote for ${JSON.stringify(branch)}: ${calls}`);
  }
  assert.equal(git(remote, 'for-each-ref', '--format=%(refname) %(objectname)'), before, 'origin holds the same refs');
  const valid = gitCalls(() => fetchBranch(project, TASK));
  assert.deepEqual(valid.calls, ['check-ref-format', 'fetch'], 'a valid branch still fetches');
  assert.equal(valid.result.ref, `refs/remotes/origin/${TASK}`);
});

test('the still-working line comes once the threshold has passed since the start or since the last line, and only inside an entry', () => {
  let t = 1000;
  const said = [];
  const opts = { now: () => t, say: (line) => said.push(line), env: {} };
  stillWorking('before any entry');
  withProgress(() => {
    t += 9999; stillWorking('a');
    assert.deepEqual(said, [], 'nine seconds in: nothing yet');
    t += 1; stillWorking('b');
    t += 3000; stillWorking('c');
    t += 7000; stillWorking('d');
    // An entry inside the first keeps its clock, and its own end does not switch the line off.
    withProgress(() => { t += 10000; stillWorking('e'); }, opts);
    t += 10000; stillWorking('f');
  }, opts);
  assert.deepEqual(said, [
    'hb: still working: b (10 s so far; 0 s since a began)',
    'hb: still working: d (20 s so far; 7 s since c began)',
    'hb: still working: e (30 s so far; 10 s since d began)',
    'hb: still working: f (40 s so far; 10 s since e began)',
  ]);
  t += 60000; stillWorking('after the entry');
  assert.equal(said.length, 4, 'off again when the entry ends');
});

test('a promise-returning entry stays on until it settles, and a failure switches it off too', async () => {
  let t = 0;
  const said = [];
  const opts = { now: () => t, say: (line) => said.push(line), env: {} };
  const settled = withProgress(async () => { await null; t += 10000; stillWorking('async step'); return 'done'; }, opts);
  assert.equal(await settled, 'done');
  assert.deepEqual(said, ['hb: still working: async step (10 s so far)']);
  await assert.rejects(withProgress(async () => { throw new Error('refused'); }, opts), /refused/);
  assert.throws(() => withProgress(() => { throw new Error('sync refusal'); }, opts), /sync refusal/);
  t += 60000; stillWorking('after');
  assert.equal(said.length, 1, 'off after the rejection and after the throw');
});

// DH-1611 AC1: the line names how long the step that began last has taken, not only the step about to start.
test('a line names the seconds since the previous named step began, and the entry hands over each step\'s time', () => {
  let t = 0;
  const said = [];
  let steps;
  withProgress(() => {
    stillWorking('archon workflow status');
    t += 38000; stillWorking('task show');
    t += 1000;
  }, { now: () => t, say: (line) => said.push(line), env: {}, onSteps: (list) => { steps = list; } });
  assert.deepEqual(said, ['hb: still working: task show (38 s so far; 38 s since archon workflow status began)']);
  assert.deepEqual(steps, [{ step: 'start', ms: 0 }, { step: 'archon workflow status', ms: 38000 }, { step: 'task show', ms: 1000 }]);
});

test('an entry inside another keeps the outer clock and list, and hands over only the steps named inside it', () => {
  let t = 0;
  let inner, outer;
  withProgress(() => {
    t += 500; stillWorking('task show');
    withProgress(() => { t += 1000; stillWorking('fetch main from origin'); t += 250; }, { onSteps: (list) => { inner = list; } });
    t += 2000;
  }, { now: () => t, say: () => {}, env: {}, onSteps: (list) => { outer = list; } });
  assert.deepEqual(inner, [{ step: 'start', ms: 1000 }, { step: 'fetch main from origin', ms: 250 }]);
  assert.deepEqual(outer, [{ step: 'start', ms: 500 }, { step: 'task show', ms: 1000 }, { step: 'fetch main from origin', ms: 2250 }]);
});

// DH-1611 AC2: each Archon command-line read is a named step, `archon` and its first two arguments.
test('an Archon call inside an entry names itself as a step before Archon starts', () => {
  const env = { ...process.env, ...archonCommand(ROOT) };
  const said = [];
  const answer = withProgress(() => archonTry(env.HB_ARCHON, project, ['workflow', 'status'], 30000, env), { say: (line) => said.push(line), env: { HB_STILL_WORKING_MS: '0' } });
  assert.equal(answer, true, 'the stub answers');
  assert.ok(said[0]?.startsWith('hb: still working: archon workflow status'), said.join('\n'));
});

test('HB_STILL_WORKING_MS is a whole number of milliseconds, ten seconds when unset, and anything else is refused', () => {
  assert.equal(thresholdMs({}), 10000);
  assert.equal(thresholdMs({ HB_STILL_WORKING_MS: '' }), 10000);
  assert.equal(thresholdMs({ HB_STILL_WORKING_MS: '0' }), 0);
  assert.equal(thresholdMs({ HB_STILL_WORKING_MS: '250' }), 250);
  for (const bad of ['abc', '1.5', '-1', '1e3', ' 5', '5 s']) {
    assert.throws(() => thresholdMs({ HB_STILL_WORKING_MS: bad }), /HB_STILL_WORKING_MS must be a whole number of milliseconds/, bad);
    assert.throws(() => withProgress(() => {}, { env: { HB_STILL_WORKING_MS: bad } }), /HB_STILL_WORKING_MS/, bad);
  }
  const said = [];
  withProgress(() => { stillWorking('x'); stillWorking('y'); }, { now: () => 5, say: (line) => said.push(line), env: { HB_STILL_WORKING_MS: '0' } });
  assert.deepEqual(said, ['hb: still working: x (0 s so far)', 'hb: still working: y (0 s so far; 0 s since x began)'], 'a zero threshold says it before every step');
});

// A release whose workflow has no AI step, a stub task script that answers `show`, and the project above as the checkout:
// hb run hornbook-groom --task DH-1 --preflight reads the task and fetches origin's main, all against the local origin.
const RELEASE = 'dev-harness-1.0.0';
writeJson(path.join(project, `.harness/releases/${RELEASE}/release.json`), { id: RELEASE, agents: [], skills: {}, components: {}, tools: {} });
sealRelease(path.join(project, `.harness/releases/${RELEASE}`));
writeJson(path.join(project, '.harness/active.json'), { release: RELEASE, builder: builderIdentity() });
saveSetup(project);
writeFile(path.join(project, '.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml'), 'name: hornbook-groom\nnodes:\n  - id: gather\n    bash: echo hi\n');
writeFile(path.join(project, '.harness/bin/task.mjs'), "console.log(JSON.stringify({ id: 'DH-1', derived: { stage: 'IDEA' }, meta: { po: 'human:po', integration: 'main' }, size: { class: 'S' } }));\n");
fs.writeFileSync(path.join(project, '.git/info/exclude'), '.harness/\n.archon/\n');

const preflight = (env) => spawnSync(process.execPath, [CLI, 'run', 'hornbook-groom', '--task', 'DH-1', '--preflight', '--as', 'claude:tester', '--project', project], {
  cwd: TEST_TMP, encoding: 'utf8', windowsHide: true,
  // A fixed free-space reading (DH-1552): the live one moves between calls on a busy machine and the stdouts are compared.
  env: { ...process.env, HB_HOME: path.join(ROOT, 'home'), HB_STILL_WORKING_MS: '', HB_TEST_DISK_FREE_BYTES: '50000000000', ...env },
});

test('hb run --preflight with a zero threshold prints still-working lines to stderr and the same stdout as without', () => {
  // A day: a busy machine can take longer than ten seconds, and hb then rightly says so.
  const quiet = preflight({ HB_STILL_WORKING_MS: '86400000' });
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.match(quiet.stdout, /^preflight hornbook-groom for DH-1$/m);
  assert.equal(quiet.stderr, '', 'a command that ends sooner than the threshold prints none');
  const loud = preflight({ HB_STILL_WORKING_MS: '0' });
  assert.equal(loud.status, 0, loud.stderr);
  assert.match(loud.stderr, /^hb: still working: (task show|fetch main from origin) \(\d+ s so far(; \d+ s since [^)]+ began)?\)$/m);
  assert.equal(loud.stdout, quiet.stdout);
  const unset = preflight({});
  assert.equal(unset.status, 0, unset.stderr);
  for (const line of unset.stderr.split(/\r?\n/).filter(Boolean)) {
    const seconds = /^hb: still working: .+ \((\d+) s so far(; \d+ s since .+ began)?\)$/.exec(line)?.[1];
    assert.ok(Number(seconds) >= 10, `ten seconds is the default: ${line}`);
  }
  assert.equal(unset.stdout, quiet.stdout);
});

test('hb run --preflight refuses a threshold that is not a whole number of milliseconds, before any work', () => {
  const refused = preflight({ HB_STILL_WORKING_MS: 'soon' });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /HB_STILL_WORKING_MS must be a whole number of milliseconds, not "soon"/);
  assert.equal(refused.stdout, '');
});
