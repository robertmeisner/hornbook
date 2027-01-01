// The two gates every hb command passes in a project (src/session.mjs): gate 1, the project's release against the hb
// that runs; gate 2, an agent session that has not run hb start on this hb and release. hb changes lists what a release
// changed for agents, from the install ledger; hb projects lists the projects this hb ran in; doctor states the versions.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { compareHb, compareVersions, hbId, partsOf, projectsFile, projectsList, releaseChanges, thisHb, touchProject, versionsOf } from '../src/changes.mjs';
import { unknownWhy } from '../src/identity.mjs';
import { activate } from '../src/project.mjs';
import { agentSession, clearSession, markOriented, orientation, readsOnly, releaseGate, workflowStep } from '../src/session.mjs';
import { hashFile, sha256, treeHash, walk } from '../src/util.mjs';
import { fixtures, importCommits, makeProject } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { projectArg } from './project-arg.mjs';
import { noHbPath } from './path-tools.mjs';
import { writeRelease } from './release-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const HB = path.join(ROOT, 'bin/hb.mjs');
const HOOK = path.join(ROOT, 'components/core/hooks/session-start.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, `hb-orient-${name}-`));
const gitIn = (cwd) => (...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };

// A process tree under a fake /proc: each entry [pid, ppid, argv, start time, name] (start time is stat field 22; the
// name, stat's second field, defaults to the program's base name).
function fakeProc(chain) {
  const root = tmp('proc');
  for (const [pid, ppid, argv, start, name = path.basename(argv[0])] of chain) {
    fs.mkdirSync(path.join(root, String(pid)));
    fs.writeFileSync(path.join(root, String(pid), 'cmdline'), `${argv.join('\0')}\0`);
    fs.writeFileSync(path.join(root, String(pid), 'stat'), `${pid} (${name}) ${['S', String(ppid), ...Array(17).fill('0'), String(start)].join(' ')} 0 0\n`);
  }
  return root;
}
// WSL 2 with systemd, as measured: a Windows program's `wsl -d <distro> -- bash -l script` runs the script's bash
// under Relay(<its pid>) (cmdline /init), under SessionLeader (/init), under init-systemd (pid 2), under systemd (pid 1).
const WSL = [[100, 50, ['/init'], 5, 'Relay(300)'], [50, 2, ['/init'], 4, 'SessionLeader'], [2, 1, ['/init'], 2, 'init-systemd(Ub']];
const INIT = [1, 0, ['/sbin/init'], 1, 'systemd'];
// The seams count only under the test runner, which sets NODE_TEST_CONTEXT for every process it starts.
const seam = (root, extra = {}) => ({ NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: root, HB_PROC_START: '300', ...extra });
// An agent (Claude Code) that runs hb through bash: the usual tree of an agent's command.
const agentTree = () => fakeProc([[300, 200, ['bash', '-c', 'hb x'], 9], [200, 1, ['claude'], 777]]);
const session = (root, opts = {}) => agentSession({ env: seam(root, opts.env), isTty: () => opts.tty ?? false });

test('the agent is the first program past the shells; a script, a folder or an argument named claude or codex is not', () => {
  assert.deepEqual(session(agentTree()), { pid: 200, start: '777' });
  assert.equal(session(fakeProc([[300, 250, ['bash'], 9], [250, 200, ['node', '--test', 'x.test.mjs'], 8], [200, 1, ['claude'], 777]])), null);
  const npx = fakeProc([[300, 250, ['node', '/usr/lib/node_modules/npm/bin/npx-cli.js', 'hb'], 9], [250, 200, ['bash'], 8], [200, 1, ['codex'], 55]]);
  assert.deepEqual(session(npx), { pid: 200, start: '55' });
  assert.deepEqual(session(fakeProc([[300, 200, ['sh'], 9], [200, 1, ['node', '/opt/lib/node_modules/@anthropic-ai/claude-code/cli.js'], 42]])), { pid: 200, start: '42' });
  // The command text of a shell, a folder named claude and an option value codex: only the program counts.
  const quoted = fakeProc([[300, 250, ['bash', '-c', "hb task note X 'move reviews to codex now'"], 9], [250, 1, ['node', 'script.mjs'], 8]]);
  assert.equal(session(quoted), null);
  assert.equal(session(fakeProc([[300, 250, ['/home/u/claude/bin/tool'], 9], [250, 1, ['claude'], 8]])), null);
  assert.equal(session(fakeProc([[300, 250, ['node', '/x/bin/hb.mjs', 'run', '--provider', 'codex'], 9], [250, 1, ['codex'], 8]])), null);
  assert.deepEqual(session(agentTree(), { env: { HB_PROC_START: '404' } }), { unknown: true });
});

test('an agent behind a relay: the walk passes only shells and ends at the WSL relay or a terminal-less sshd, with no terminal', () => {
  const relay = fakeProc([[300, 100, ['bash', '-l', 'script.sh'], 9], ...WSL]);
  assert.deepEqual(session(relay), { pseudo: true });
  // A command the agent left in the background is adopted by the same relay (its parent is the relay itself).
  assert.deepEqual(session(relay, { env: { HB_PROC_START: '100' } }), { pseudo: true });
  // A person at a terminal on the same route is not checked; /init is no relay by its command line, only by its name.
  assert.equal(session(relay, { tty: true }), null);
  assert.equal(session(fakeProc([[300, 100, ['bash'], 9], [100, 50, ['/init'], 5, 'init'], [50, 1, ['/init'], 4, 'SessionLeader']])), null);
  assert.equal(session(fakeProc([[300, 100, ['bash'], 9], [100, 50, ['/init'], 5, 'Relay(300)'], [50, 1, ['/init'], 4, 'init']])), null);
  assert.deepEqual(session(fakeProc([[300, 120, ['bash'], 9], [120, 1, ['sshd: hb@notty'], 4, 'sshd']])), { pseudo: true });
  assert.equal(session(fakeProc([[300, 120, ['bash'], 9], [120, 1, ['sshd: hb@pts/0'], 4, 'sshd']])), null);
  // A script or a test runner: its walk stops at node.
  assert.equal(session(fakeProc([[300, 250, ['bash'], 9], [250, 100, ['node', 'run.mjs'], 8], ...WSL])), null);
});

// DH-2860
test('the agent is found behind flock and setsid, as behind timeout', () => {
  for (const argv of [['timeout', '60', 'hb', 'x'], ['flock', '/tmp/hb.lock', 'hb', 'x'], ['/usr/bin/setsid', '--wait', 'hb', 'x']]) {
    assert.deepEqual(session(fakeProc([[300, 250, argv, 9], [250, 200, ['bash'], 8], [200, 1, ['claude'], 777]])), { pid: 200, start: '777' }, argv[0]);
  }
});

test('no session at the top of the tree or at an unlisted program: a background command, docker exec, a service', () => {
  // nohup hb ... & whose shell exited: adopted by pid 1 (or 0 under docker exec); or a walk that reaches it.
  assert.equal(session(fakeProc([[300, 1, ['bash'], 9]])), null);
  assert.equal(session(fakeProc([[300, 0, ['bash'], 9]])), null);
  assert.equal(session(fakeProc([[250, 1, ['bash'], 9]]), { env: { HB_PROC_START: '1' } }), null);
  // On a desktop, a user's systemd adopts orphans (a pid above 1, named systemd): no relay, so no session.
  assert.equal(session(fakeProc([[300, 1, ['/usr/lib/systemd/systemd', '--user'], 9, 'systemd']])), null);
});

test('the test seams count only under the test runner', () => {
  const env = { HB_PROC_ROOT: agentTree(), HB_PROC_START: '300' };
  assert.deepEqual(agentSession({ env: { ...env, NODE_TEST_CONTEXT: 'child' }, isTty: () => false }), { pid: 200, start: '777' });
  // Outside the runner the real parent is Node, or unknown on hosts without procfs.
  assert.deepEqual(agentSession({ env, isTty: () => false }), fs.existsSync('/proc/self') ? null : { unknown: true });
});

test('an unoriented session: a read gets the notice, a write refuses; hb start silences both until hb or the release changes', () => {
  const env = seam(agentTree(), { HB_HOME: tmp('home') });
  const s = { pid: 200, start: '777' };
  const check = (reads, release = 'p-1.0.1', hb = '1.0.0 (aaa)') => orientation({ project: '/p', release, hb, reads, env, session: s });
  assert.equal(check(true).refuse, undefined);
  assert.match(check(true).lines[0], /^hb: this agent session does not know this project's harness at p-1\.0\.1 with hb 1\.0\.0 \(aaa\) \(it has not run hb start here\)/);
  assert.match(check(false).lines[0], /nothing was written\. Run hb start --as <host>:<name> first/);
  assert.deepEqual(markOriented(s, { project: '/p', hb: '1.0.0 (aaa)', release: 'p-1.0.1', actor: 'claude:coord', env }), { before: null, error: null });
  assert.deepEqual([check(true).lines, check(false).lines, check(false).refuse], [[], [], undefined]);
  assert.match(check(false, 'p-1.0.1', '1.1.0 (bbb)').lines[0], /\(hb changed from 1\.0\.0 \(aaa\)\)/);
  assert.match(check(false, 'p-1.0.2').lines[0], /Run hb start --as <host>:<name> first/);
  // No off switch: HB_ORIENTATION means nothing.
  assert.equal(orientation({ project: '/p', release: 'p-1.0.2', hb: 'x', reads: false, env: { ...env, HB_ORIENTATION: 'off' }, session: s }).refuse, true);
});

test('an unwritable hb home neither crashes hb start nor leaves writes refused: the notice is said instead', () => {
  const home = tmp('home-file');
  fs.writeFileSync(path.join(home, '.hornbook'), 'a file where the folder should be');
  const env = seam(agentTree(), { HB_HOME: home });
  const s = { pid: 200, start: '777' };
  assert.match(markOriented(s, { project: '/p', hb: 'h', release: 'r', env }).error, /\S/);
  const write = orientation({ project: '/p', release: 'r', hb: 'h', reads: false, env, session: s });
  assert.deepEqual([write.state, write.refuse], ['unrecordable', undefined]);
});

test('marks are kept per project by its git common dir: every worktree shares them', () => {
  const { project } = fixtures.ready();
  const wt = path.join(tmp('wt'), 'w');
  gitIn(project)('worktree', 'add', '-q', '--detach', wt);
  const env = seam(agentTree(), { HB_HOME: tmp('home') });
  const s = { pid: 200, start: '777' };
  markOriented(s, { project, hb: 'h', release: 'r', env });
  assert.equal(orientation({ project: wt, release: 'r', hb: 'h', reads: false, env, session: s }).state, 'oriented');
});

test('one session in two worktrees at different releases stays oriented in both; a lost context clears every pair', () => {
  const { project } = fixtures.ready();
  const wt = path.join(tmp('wt'), 'w');
  gitIn(project)('worktree', 'add', '-q', '--detach', wt);
  const env = seam(agentTree(), { HB_HOME: tmp('home') });
  const s = { pid: 200, start: '777' };
  // A subagent shares its parent's session: the coordinator orients on r-2 in the main checkout, the subagent on r-1
  // in a worktree cut before r-2, and each goes on writing in its own checkout.
  markOriented(s, { project, hb: 'h', release: 'r-2', actor: 'claude:coord', env });
  markOriented(s, { project: wt, hb: 'h', release: 'r-1', actor: 'claude:sub', env });
  const state = (dir, release) => orientation({ project: dir, release, hb: 'h', reads: false, env, session: s }).state;
  assert.deepEqual([state(project, 'r-2'), state(wt, 'r-1'), state(project, 'r-2')], ['oriented', 'oriented', 'oriented']);
  assert.equal(state(wt, 'r-3'), 'refused');
  clearSession(s, env);
  assert.deepEqual([state(project, 'r-2'), state(wt, 'r-1')], ['refused', 'refused']);
});

test('a workflow step is exempt only with the value its run sets; the run forms that wait for, check or cancel a run read', () => {
  const { project, remote } = fixtures.ready();
  assert.equal(workflowStep(project, { HB_READONLY: remote }), true);
  assert.equal(workflowStep(project, { HB_READONLY: 'anything' }), false);
  assert.equal(workflowStep(project, {}), false);
  assert.deepEqual(orientation({ project, release: 'r', hb: 'h', reads: false, env: { HB_READONLY: remote }, session: { pid: 1, start: '1' } }), { state: 'exempt', lines: [] });
  assert.equal(orientation({ project, release: 'r', hb: 'h', reads: false, env: { HB_READONLY: '1', HB_HOME: tmp('home') }, session: { pid: 1, start: '1' } }).refuse, true);
  for (const flag of ['wait', 'check', 'cancel']) assert.equal(readsOnly('run', [], { [flag]: 'run-1' }), true, flag);
  // A check that confirms a proposal, settles or closes an integration, and resume, adopt and recover write.
  for (const extra of [{ digest: 'd' }, { reconcile: true }, { close: true }]) assert.equal(readsOnly('run', [], { check: 'run-1', ...extra }), false, Object.keys(extra)[0]);
  for (const flag of ['resume', 'adopt', 'recover-launch']) assert.equal(readsOnly('run', [], { [flag]: 'run-1' }), false, flag);
  assert.equal(readsOnly('run', ['hornbook-task'], {}), false);
  assert.equal(readsOnly('task', ['new', 'x']), false);
  assert.equal(readsOnly('pump', []), false);
  // DH-886: hb uninstall --all lists and reads; --yes, a plain uninstall and --remove-records write.
  assert.equal(readsOnly('uninstall', [], { all: true }), true);
  assert.equal(readsOnly('uninstall', [], { all: true, yes: true }), false);
  assert.equal(readsOnly('uninstall', [], {}), false);
  assert.equal(readsOnly('uninstall', [], { 'remove-records': true }), false);
});

// DH-2848: an option counts the same with an equals sign and with a space.
test('the start check reads both ways of writing an option of a backlog command', () => {
  for (const [reads, ...args] of [
    [false, 'evidence', 'DH-1', '--file=x'], [false, 'evidence', 'DH-1', '--file', 'x'],
    [true, 'evidence', 'DH-1'], [true, 'evidence', 'DH-1', '--show=abc'], [true, 'evidence', 'DH-1', '--show', 'abc'],
    [true, 'next', '--parallel=2'], [true, 'next', '--parallel', '2'], [false, 'next'],
    [true, 'retarget', 'DH-1', '--from', 'main', '--to', 'release/next', '--expect-ledger', 'REV', '--as', 'claude:coord', '--json'],
    [false, 'retarget', 'DH-1', '--confirm=digest'], [false, 'retarget', 'DH-1', '--confirm', 'digest'],
    [true, 'retarget', 'DH-1', '--confirm=digest', '--dry-run'],
    [true, 'record', '--example=review'], [true, 'record', '--example', 'review'], [false, 'record', 'DH-1', 'review', '--file=x'],
  ]) assert.equal(readsOnly('task', args), reads, args.join(' '));
  // A switch takes no value, so --dry-run=x is no dry run and never passes a write as a read.
  assert.equal(readsOnly('task', ['save', 'DH-1', '--dry-run']), true);
  assert.equal(readsOnly('task', ['save', 'DH-1', '--dry-run=false']), false);
});

// The fixture project with a release record and a ledger of the task script, as hb apply leaves them.
function releasedProject(builder, activatedBy, { project, remote } = fixtures.ready()) {
  writeRelease(path.join(project, '.harness/releases/fx-1.0.0'), {}, { agents: ['claude'], skills: {}, components: {}, tools: {}, archon: { provider: 'claude' } });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'fx-1.0.0', ...(builder && { builder }), ...(activatedBy && { activatedBy }) }));
  const files = Object.fromEntries(walk(path.join(project, '.harness/bin')).map((f) => [`.harness/bin/${f}`, hashFile(path.join(project, '.harness/bin', f))]));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'fx-1.0.0', files, preexisting: {}, reused: {} }));
  return { project, remote };
}
const OLD = { version: '0.0.1', fingerprint: 'a'.repeat(64) };
const NEW = { version: '99.0.0', fingerprint: 'c'.repeat(64) };
// The environment without the hb variables these tests depend on, which a workflow run or a shell may have set.
const cleanEnv = () => {
  const env = { ...process.env };
  for (const name of ['HB_INTEGRATION_BRANCH', 'HB_ACTOR', 'HB_READONLY', 'HB_PASS_OLD_RELEASE', 'HB_PROJECT', 'HB_PROC_ROOT', 'HB_PROC_START']) delete env[name];
  return env;
};
// No agent above the command: gate 2 stays out of these tests.
const noAgent = () => ({ ...cleanEnv(), ...seam(fakeProc([[300, 250, ['bash'], 9], [250, 1, ['node', 'script.mjs'], 8], INIT])), HB_HOME: tmp('home') });
const withAgent = () => ({ ...cleanEnv(), ...seam(agentTree()), HB_HOME: tmp('home') });
const hbIn = (project, env) => (...args) => spawnSync(process.execPath, [HB, ...args, '--project', project], { encoding: 'utf8', env, windowsHide: true, timeout: 60000 });
const tipOf = (remote) => spawnSync('git', ['rev-parse', 'refs/heads/hb/backlog'], { cwd: remote, encoding: 'utf8', windowsHide: true }).stdout.trim();
const GATES = /nothing runs until|refuse until the project is updated|has not read how the harness works/;

test('a project behind this hb keeps working on its active release', () => {
  const { project, remote } = releasedProject(OLD);
  const hb = hbIn(project, noAgent());
  const body = path.join(tmp('idea'), 'idea.md');
  fs.writeFileSync(body, 'A fixture improvement.');
  let tip = tipOf(remote);
  const improvement = hb('task', 'improvement', '--title', 'An improvement while behind', '--body', body, '--cause', 'fixture', '--as', 'claude:coord');
  assert.equal(improvement.status, 0, improvement.stderr);
  assert.match(improvement.stdout, /filed DH-/);
  assert.notEqual(tipOf(remote), tip, 'the installed task script wrote a ledger commit');
  for (const args of [['run', 'hornbook-task', '--task', 'DH-1', '--as', 'codex:w1'], ['deliver', 'DH-1', '--as', 'claude:coord'], ['pump', '--once', '--as', 'claude:coord']]) {
    const res = hb(...args);
    assert.doesNotMatch(res.stderr, GATES, args.join(' ') + ': ' + res.stderr);
  }

  tip = tipOf(remote);
  const made = hb('task', 'new', 'A decision while behind', '--as', 'claude:coord');
  assert.equal(made.status, 0, made.stderr);
  assert.notEqual(tipOf(remote), tip, 'task new wrote a ledger commit');
  assert.doesNotMatch(made.stderr, GATES);
  tip = tipOf(remote);
  const claimed = hb('task', 'claim', 'DH-1', '--as', 'codex:w1');
  assert.equal(claimed.status, 0, claimed.stderr);
  assert.notEqual(tipOf(remote), tip, 'task claim wrote a ledger commit');
  const decline = hb('task', 'ready', 'DH-2', '--decline', '--channel', 'chat: "Not this one"', '--as', 'human:robert');
  assert.match(decline.stderr, /^task: human:robert may not decide DH-2/m, 'ready --decline reaches the task script');
  tip = tipOf(remote);
  for (const args of [['task', 'list'], ['task', 'show', 'DH-1'], ['task', 'status', 'DH-1']]) {
    const res = hb(...args);
    assert.equal(res.status, 0, `${args.join(' ')}: ${res.stderr}`);
    assert.doesNotMatch(res.stderr, GATES, args.join(' '));
  }
  assert.equal(tipOf(remote), tip, 'reads wrote nothing');

  // diff and validate look at release folders an update brings (here empty ones: each fails on its own terms).
  const folder = tmp('release');
  for (const args of [['changes'], ['help', 'task'], ['--version'], ['projects'], ['task', 'help'], ['start'], ['diff', folder, folder], ['validate', folder]]) {
    const res = hb(...args);
    assert.doesNotMatch(res.stderr, GATES, args.join(' '));
  }
  const doctor = hb('doctor', '--all');
  assert.match(doctor.stdout, /the project keeps working on its active release/);
  assert.match(doctor.stdout, /hb lane land can finish a checked lane through the verified active-release host/);
  assert.match(doctor.stdout, /its coordinator runs hb upgrade --bump patch when ready/);
  assert.doesNotMatch(doctor.stderr, GATES);
  assert.match(doctor.stdout, /\n {2}task script: older \(\d+ file\(s\)\)\n/);
  assert.match(doctor.stdout, /\n {2}hb compares everything a release takes from it \(its code, components\/, profiles\/ and the guide, .*\); hb tells a newer hb from an older one by the version in package\.json and, at the same version, by git ancestry/);
});

const DECISIONS = ['accept', 'reject', 'ready', 'close', 'reopen', 'lesson', 'goal-fit', 'claim', 'release', 'heartbeat', 'interpret', 'delegate', 'role-default', 'set', 'save', 'new'];
const NEWER_NOTICE = /a newer hb is available/;
// DH-3173: hb guide <page> prints the page of the hb that is called, and says in one line when another hb built the release.
const PAGE_NOTICE = /^hb: this page describes the hb you called, .*fx-1\.0\.0 .*, so the page can differ from what the project has$/gm;
const guidePage = (hb) => {
  const res = hb('guide', 'soak');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, fs.readFileSync(path.join(ROOT, 'docs/guide/soak.md'), 'utf8'));
  return { stderr: res.stderr, notices: (res.stderr.match(PAGE_NOTICE) ?? []).length };
};

test('a project behind this hb: gate 1 refuses no command', () => {
  const project = tmp('gate');
  const env = cleanEnv();
  const gate = (cmd, args) => releaseGate({
    project, active: { release: 'fx-1.0.0', builder: OLD }, cmd, args,
    me: { version: '0.8.0', fingerprint: 'b'.repeat(64) }, env, terminal: () => false,
  });
  const taskCommands = [...DECISIONS, 'list', 'show', 'status', 'history', 'who', 'findings', 'next-step', 'record', 'scope-change', 'paths', 'acceptx'];
  for (const [cmd, args] of [
    ...taskCommands.map((sub) => ['task', [sub, 'DH-1']]),
    ['run', ['hornbook-task']], ['lane', ['status']], ['lane', ['prep', 'DH-1']], ['lane', ['check']],
    ['lane', ['drop']], ['lane', ['split']], ['deliver', ['DH-1']], ['pump', []], ['brief', []],
  ]) {
    assert.equal(gate(cmd, args).refuse, undefined, `${cmd} ${args[0] ?? ''}`);
  }
  env.HB_HOME = tmp('notice');
  const retained = (...opts) => releaseGate({
    project, active: { release: 'fx-1.0.0', builder: { ...OLD, version: '0.12.304' } },
    cmd: 'task', args: ['next-step', 'DH-1', ...opts], me: { version: '0.12.841' }, env, terminal: () => true,
  }).lines.join('\n');
  assert.doesNotMatch(retained('--json'), /handover/);
  const help = retained();
  for (const term of ['handover', 'hb doctor', 'hb task show', 'meta', 'roles', 'hb task status', 'task script', 'READY',
    'host', 'workflow', 'coordinator', 'main checkout', 'hb upgrade --bump patch', 'base', 'recheck']) assert.ok(help.includes(term), term + ' missing from ' + help);
  assert.doesNotMatch(help, NEWER_NOTICE);
  const landing = gate('lane', ['land']);
  assert.equal(landing.state, 'landing');
  assert.equal(landing.refuse, undefined);
  assert.ok(landing.lines.some((line) => NEWER_NOTICE.test(line)));
});

test('a project behind this hb is told once that a newer hb is available', () => {
  const { project } = releasedProject(OLD);
  const env = withAgent();
  const agent = hbIn(project, env);
  const start = agent('start', '--as', 'claude:coord');
  assert.equal(start.status, 0, start.stderr);
  assert.doesNotMatch(start.stderr, NEWER_NOTICE);

  const read = (hb) => {
    const res = hb('task', 'list');
    assert.equal(res.status, 0, res.stderr);
    return res.stderr;
  };
  const assertNotice = (stderr) => {
    assert.equal(stderr.split('\n').filter((line) => NEWER_NOTICE.test(line)).length, 1, stderr);
    assert.ok(stderr.includes('release fx-1.0.0, built by hb 0.0.1 (aaaaaaaaaaaa)'));
    assert.ok(stderr.includes(`the hb you called is ${hbId(thisHb())}`));
    assert.match(stderr, /project's coordinator.*hb upgrade --bump patch/);
  };

  const unattended = hbIn(project, { ...noAgent(), HB_HOME: env.HB_HOME });
  assertNotice(read(unattended));
  assertNotice(read(unattended));
  const changes = agent('changes');
  assert.equal(changes.status, 0, changes.stderr);
  assertNotice(changes.stderr);
  assert.doesNotMatch(read(agent), NEWER_NOTICE);
  assertNotice(read(unattended));
  // A guide page: the notice of a session's first command says it already, later calls say it in a line of their own.
  const reader = hbIn(project, withAgent());
  const first = guidePage(reader), later = guidePage(reader);
  assertNotice(first.stderr);
  assert.doesNotMatch(later.stderr, NEWER_NOTICE);
  assert.deepEqual([first.notices, later.notices], [0, 1]);

  const terminalEnv = { ...cleanEnv(), HB_HOME: tmp('terminal-home') };
  const terminalGate = (project, version, release, cmd = 'task') => releaseGate({
    project, active: { release, builder: OLD }, cmd, args: cmd === 'task' ? ['list'] : [],
    me: { version }, env: terminalEnv, terminal: () => true,
  }).lines.join('\n');
  assert.match(terminalGate(project, '1.0.0', 'fx-1.0.0', 'start'), NEWER_NOTICE);
  assert.doesNotMatch(terminalGate(project, '1.0.0', 'fx-1.0.0', 'changes'), NEWER_NOTICE);
  const alias = path.join(tmp('alias'), 'project');
  fs.symlinkSync(project, alias, 'junction');
  assert.doesNotMatch(terminalGate(alias, '1.0.0', 'fx-1.0.0'), NEWER_NOTICE);
  assert.match(terminalGate(project, '1.0.1', 'fx-1.0.0'), NEWER_NOTICE);
  assert.match(terminalGate(project, '1.0.0', 'fx-1.0.1'), NEWER_NOTICE);
  assert.match(terminalGate(tmp('another-project'), '1.0.0', 'fx-1.0.0'), NEWER_NOTICE);
  assert.doesNotMatch(terminalGate(project, '1.0.0', 'fx-1.0.0'), NEWER_NOTICE);

  const blocked = withAgent();
  fs.writeFileSync(path.join(blocked.HB_HOME, '.hornbook'), 'a file where the store should be');
  const unrecordable = hbIn(project, blocked);
  assertNotice(read(unrecordable));
  assertNotice(read(unrecordable));

  const waitGate = () => releaseGate({
    project, active: { release: 'fx-1.0.0', builder: OLD },
    cmd: 'run', opts: { wait: 'run-id' }, me: thisHb(), env: cleanEnv(), terminal: () => false,
  });
  const waiting = waitGate();
  assert.equal(waiting.refuse, undefined);
  assertNotice(waiting.lines.join('\n'));
  const archon = path.join(project, '.harness/releases/fx-1.0.0/archon');
  fs.mkdirSync(archon, { recursive: true });
  fs.writeFileSync(path.join(archon, 'harness'), 'unreadable workflow layout');
  assert.equal(waitGate().refuse, undefined);
});

test('the decisions pass only the behind state of gate 1: ahead and branch refuse them, and an agent session needs hb start first', () => {
  const me = { version: '0.8.0', fingerprint: 'b'.repeat(64) };
  // ahead: the release was built by a newer hb than this one.
  const ahead = releaseGate({ project: tmp('gate'), active: { release: 'fx-1.0.0', builder: { version: '9.0.0', fingerprint: 'c'.repeat(64) } }, cmd: 'task', args: ['new', 'x'], me, env: cleanEnv(), origin: () => ({}), terminal: () => false });
  assert.deepEqual([ahead.state, ahead.refuse], ['ahead', true]);
  const aheadLand = releaseGate({ project: tmp('gate'), active: { release: 'fx-1.0.0', builder: { version: '9.0.0', fingerprint: 'c'.repeat(64) } }, cmd: 'lane', args: ['land'], me, env: cleanEnv(), origin: () => ({}), terminal: () => false });
  assert.deepEqual([aheadLand.state, aheadLand.refuse], ['ahead', true]);
  const unknownLand = releaseGate({ project: tmp('gate'), active: { release: 'fx-1.0.0' }, cmd: 'lane', args: ['land'], me, env: cleanEnv() });
  assert.equal(unknownLand.state, 'unknown');
  assert.match(unknownLand.lines[0], /nothing is refused/);
  // branch: the integration branch holds a release this hb built that this checkout lacks.
  const { project } = releasedProject(OLD);
  const git = gitIn(project);
  git('checkout', '-q', '-b', 'main2');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'work');
  const wt = tmp('wt');
  fs.rmSync(wt, { recursive: true });
  git('worktree', 'add', '-q', '-b', 'side', wt, 'HEAD~0');
  fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'fx-2.0.0', builder: thisHb(), activatedBy: thisHb() }));
  git('add', '-f', '.harness/active.json');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'activate fx-2.0.0');
  fs.mkdirSync(path.join(wt, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.harness/active.json'), JSON.stringify({ release: 'fx-1.0.0', builder: OLD }));
  const branch = hbIn(wt, noAgent())('task', 'new', 'x', '--as', 'claude:coord');
  assert.equal(branch.status, 1, branch.stderr);
  assert.match(branch.stderr, /git merge /);
  // Only a page passes: the short guide without one is the release's own text, and the refusal names the way to the pages.
  assert.equal(guidePage(hbIn(wt, noAgent())).notices, 1);
  const branchGuide = hbIn(wt, noAgent())('guide');
  assert.equal(branchGuide.status, 1);
  assert.match(branchGuide.stderr, /git merge .*\n.*hb guide <page>/);
  const branchLand = hbIn(wt, noAgent())('lane', 'land', '--as', 'claude:coord');
  assert.equal(branchLand.status, 1);
  assert.match(branchLand.stderr, /git merge /);
  // gate 2 is unchanged: without hb start an agent session is refused a decision in a project behind; after it, accepted.
  const behind = releasedProject(OLD).project;
  const hb = hbIn(behind, withAgent());
  const refused = hb('task', 'new', 'Before', '--as', 'claude:coord');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /has not read how the harness works/);
  assert.equal(hb('start', '--as', 'claude:coord').status, 0);
  const accepted = hb('task', 'new', 'Before', '--as', 'claude:coord');
  assert.equal(accepted.status, 0, accepted.stderr);
});

test('the way out of a project behind, with a run in progress: every command until the first write passes', () => {
  const { project } = releasedProject(OLD);
  const hb = hbIn(project, withAgent());
  assert.match(hb('task', 'record', 'DH-1', 'grill', '--as', 'claude:coord').stderr, /has not read how the harness works/);
  const start = hb('start', '--as', 'claude:coord');
  assert.equal(start.status, 0, start.stderr);
  assert.match(start.stdout, /this agent session now knows hb .* at fx-1\.0\.0/);
  // Following, finishing or cancelling the run that holds the update, and the update itself, pass both gates.
  // (--wait, --resume, --adopt and --recover-launch take the same route: readsOnly and wayOut are checked above.)
  for (const args of [['run', '--check', 'run-x', '--as', 'claude:coord'], ['run', '--cancel', 'run-x'], ['upgrade', '--bump', 'patch']]) {
    assert.doesNotMatch(hb(...args).stderr, GATES, args.join(' '));
  }
  // The update lands: a new release by this hb. The session is asked to read it, then the write passes.
  const me = thisHb();
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'fx-2.0.0', builder: me, activatedBy: me }));
  const ledger = JSON.parse(fs.readFileSync(path.join(project, '.harness/ledger.json'), 'utf8'));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ ...ledger, release: 'fx-2.0.0' }));
  assert.match(hb('task', 'new', 'After', '--as', 'claude:coord').stderr, /has not read how the harness works at fx-2\.0\.0 .*\(the active release changed from fx-1\.0\.0\)/);
  assert.equal(hb('start', '--as', 'claude:coord').status, 0);
  const write = hb('task', 'new', 'After', '--as', 'claude:coord');
  assert.equal(write.status, 0, write.stderr);
});

test('after a rollback by this hb, the older release counts as current: the command that files the failure works', () => {
  const { project } = releasedProject(OLD, thisHb());
  const res = hbIn(project, noAgent())('task', 'new', 'The upgrade failed', '--as', 'claude:coord');
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stderr, GATES);
});

test('a real hb repository at one version: a later commit is newer, an earlier one older', () => {
  const repo = tmp('hbrepo');
  const git = gitIn(repo);
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'a');
  const a = git('rev-parse', 'HEAD');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'b');
  const b = git('rev-parse', 'HEAD');
  const at = (revision, fingerprint) => ({ version: '0.8.0', fingerprint, revision });
  assert.equal(compareHb(at(b, 'y'), at(a, 'x'), repo), 'newer');
  assert.equal(compareHb(at(a, 'x'), at(b, 'y'), repo), 'older');
  // Without a commit (an install without git, a dirty build) the same version is undecided, never refused.
  assert.equal(compareHb(at(null, 'y'), at(a, 'x'), repo), 'unknown');
  assert.equal(compareVersions('0.10.0', '0.9.9') > 0, true);
});

test('a workflow step passes with the value its run sets, and only with it', () => {
  const { project, remote } = releasedProject(NEW);
  const env = noAgent();
  const step = hbIn(project, { ...env, HB_READONLY: remote })('task', 'list');
  assert.equal(step.status, 0, step.stderr);
  assert.equal(step.stderr, '');
  assert.match(hbIn(project, { ...env, HB_READONLY: 'anything' })('task', 'record', 'DH-1').stderr, /nothing runs until hb itself is updated/);
});

test("HB_PASS_OLD_RELEASE: exactly 1, a person's at a terminal, recorded or refused; never for an agent, a command without a terminal or one that starts a run", () => {
  const { project } = releasedProject(NEW);
  const env = noAgent();
  const refused = (extra, args, why) => { const r = hbIn(project, { ...env, ...extra })(...args); assert.equal(r.status, 1); assert.match(r.stderr, why); };
  // No agent session is found here, but the command has no terminal either (as an agent behind an unlisted wrapper).
  refused({ HB_PASS_OLD_RELEASE: '1' }, ['task', 'record', 'DH-1'], /^hb: HB_PASS_OLD_RELEASE is a person's override and needs a terminal; this command has none/);
  assert.equal(fs.existsSync(path.join(project, '.git/hb-overrides.jsonl')), false, 'nothing recorded');
  refused({ HB_PASS_OLD_RELEASE: '0' }, ['task', 'record', 'DH-1'], /HB_PASS_OLD_RELEASE takes exactly 1/);
  refused({ HB_PASS_OLD_RELEASE: '1' }, ['run', 'hornbook-task', '--task', 'DH-1', '--as', 'codex:w1'], /cannot be used with a command that starts a run/);
  refused({ ...withAgent(), HB_PASS_OLD_RELEASE: '1' }, ['task', 'record', 'DH-1'], /a person's override; this command comes from an agent session/);
  // A person at a terminal: passed, printed and recorded in the clone; refused when the record cannot be written.
  const gate = () => releaseGate({ project, active: { release: 'fx-1.0.0', builder: NEW }, cmd: 'task', args: ['record', 'DH-1'], me: thisHb(), env: { HB_PASS_OLD_RELEASE: '1' }, terminal: () => true });
  const passed = gate();
  assert.equal(passed.state, 'passed');
  const file = passed.lines[0].match(/recorded in (.+hb-overrides\.jsonl):/)[1];
  assert.deepEqual(fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l).command), ['task record DH-1']);
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.match(gate().lines[0], /used only when it can be recorded/);
});

test('an unknown builder gives a notice only; an older hb against a newer release refuses with its own message', () => {
  const unknown = hbIn(releasedProject(null).project, noAgent())('task', 'list');
  assert.equal(unknown.status, 0, unknown.stderr);
  assert.match(unknown.stderr, /does not record which hb built it, so hb cannot tell whether it is older than this hb .*; nothing is refused/);
  const { project } = releasedProject(NEW);
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ devDependencies: { hornbook: 'file:../hornbook' } }));
  const ahead = hbIn(project, { ...noAgent(), PATH: noHbPath(tmp('tools')) })('task', 'list');
  assert.equal(ahead.status, 1);
  const clone = path.dirname(path.dirname(HB));
  assert.ok(ahead.stderr.includes(`nothing runs until hb itself is updated; nothing was written. The update: git -C '${clone}' fetch --tags, then git -C '${clone}' checkout '99.0.0' (or a newer version tag). Check with node '${HB}' --version`), ahead.stderr);
  assert.ok(ahead.stderr.includes(`hb: who: whoever keeps the clone at ${clone}; then node '${HB}' start`), ahead.stderr);
  assert.doesNotMatch(ahead.stderr, /npm install/);
  assert.equal(guidePage(hbIn(project, noAgent())).notices, 1);
  const short = hbIn(project, noAgent())('guide');
  assert.equal(short.status, 1);
  assert.match(short.stderr, /nothing runs until hb itself is updated[^]*hb guide <page>/);
  // Neither version is newer when the release names no builder: a page says so once; the hb that built the release says nothing.
  assert.equal(guidePage(hbIn(releasedProject(null).project, noAgent())).stderr.match(/so hb cannot tell|so the page can differ/g).length, 1);
  assert.equal(guidePage(hbIn(releasedProject(thisHb(), thisHb()).project, noAgent())).stderr, '');
});

test('an hb older than the active release refuses to make a release over it', () => {
  const { project } = releasedProject(NEW);
  const records = () => ['active.json', 'ledger.json'].map((f) => fs.readFileSync(path.join(project, '.harness', f), 'utf8'));
  const before = records();
  const refusal = /nothing runs until hb itself is updated; nothing was written/;
  const ask = (cmd, args = [], opts = {}) => releaseGate({ project, active: { release: 'fx-1.0.0', builder: NEW }, cmd, args, opts, me: thisHb(), env: {} });
  for (const cmd of ['build', 'apply', 'upgrade', 'release']) {
    const res = ask(cmd);
    assert.equal(res.refuse, true, cmd);
    assert.match(res.lines.join('\n'), refusal, cmd);
  }
  // The ways a person chooses on purpose, the reads and a command's help.
  for (const [cmd, args, opts] of [['rollback'], ['activate', ['fx-0.9.0']], ['install', ['folder']], ['doctor'], ['changes'], ['sync'], ['start'], ['build', [], { help: true }]]) {
    assert.equal(ask(cmd, args, opts).refuse, undefined, cmd);
  }
  const program = hbIn(project, noAgent())('build');
  assert.equal(program.status, 1, program.stderr);
  assert.match(program.stderr, refusal);
  assert.deepEqual(records(), before);
});

test('the older-hb refusal moves a shared clone on a tag by its tag', async () => {
  // A copy of this hb in a clone whose folder name holds a space, so the activation refusal speaks of that clone too.
  const clone = path.join(tmp('shared'), 'hornbook clone');
  for (const p of ['bin', 'src', 'components', 'package.json']) fs.cpSync(path.join(ROOT, p), path.join(clone, p), { recursive: true });
  const git = gitIn(clone);
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'a');
  const project = tmp('activate-shared');
  const dir = path.join(project, '.harness/releases/x-2.0.0');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id: 'x-2.0.0', content: sha256(''), builder: NEW }));
  const copy = await import(pathToFileURL(path.join(clone, 'src/project.mjs')).href);
  const advice = () => {
    const gate = releaseGate({ project, active: { release: 'x-2.0.0', builder: NEW }, cmd: 'task', args: ['list'], me: OLD, env: {}, origin: () => ({ kind: 'shared', path: clone }) });
    let refused = 'no refusal';
    try { copy.activate(project, 'x-2.0.0'); } catch (e) { refused = e.message; }
    return [gate.lines.join('\n'), refused];
  };
  for (const text of advice()) assert.ok(text.includes(`git -C ${projectArg(clone)} pull, then npm install -g ${projectArg(clone)}; hb --version checks it`), text);
  git('checkout', '-q', '--detach');
  for (const text of advice()) {
    assert.doesNotMatch(text, /\bpull\b/);
    assert.ok(text.includes(`git -C '${clone}' fetch --tags, then git -C '${clone}' checkout '99.0.0' (or a newer version tag), then npm install -g '${clone}'; hb --version checks it`), text);
  }
});

test('the older-hb refusal quotes a clone directory containing spaces in each command', () => {
  const clone = path.join(TEST_TMP, 'project tools', 'hornbook clone');
  const script = path.join(clone, 'bin', 'hb.mjs');
  const result = releaseGate({
    project: TEST_TMP, cmd: 'task', args: ['list'], env: {}, as: 'codex:builder',
    active: { release: 'fixture-1.0.0', builder: { version: '99.0.0' } }, me: OLD,
    origin: () => ({ kind: 'path', path: clone }),
  });
  assert.equal(result.refuse, true);
  assert.ok(result.lines[1].includes(`git -C '${clone}' fetch --tags, then git -C '${clone}' checkout '99.0.0' (or a newer version tag). Check with node '${script}' --version`), result.lines[1]);
  assert.ok(result.lines[2].includes(`then node '${script}' start --as codex:builder. Before updating,`), result.lines[2]);
});

test('the older-hb refusal keeps the shared install and pinned-project update texts', () => {
  const active = { release: 'fixture-1.0.0', builder: { version: '99.0.0' } };
  const sharedAt = (folder) => releaseGate({
    project: TEST_TMP, cmd: 'task', args: ['list'], env: {}, as: 'codex:builder', active, me: OLD,
    origin: () => ({ kind: 'shared', path: folder }),
  });
  const shared = sharedAt('/opt/hornbook');
  assert.equal(shared.refuse, true);
  for (const [folder, printed] of [['/opt/hornbook', '/opt/hornbook'], ['/opt/hornbook tools', projectArg('/opt/hornbook tools')], [undefined, '<the newer hornbook folder>']]) {
    const [, line] = sharedAt(folder).lines;
    assert.ok(line.includes(`npm install -g ${printed}; hb --version checks it`), line);
  }
  assert.ok(shared.lines[2].startsWith('hb: who: the person who installed hb on this machine'), shared.lines[2]);
  const pinned = releaseGate({
    project: TEST_TMP, cmd: 'task', args: ['list'], env: {}, as: 'codex:builder', active, me: OLD,
    origin: () => ({ kind: 'shared', path: '/opt/hornbook', chosen: 'project', pinned: 'file:../hornbook' }),
  });
  assert.equal(pinned.refuse, true);
  assert.ok(pinned.lines[1].includes('npm install --save-dev'), pinned.lines[1]);
  assert.ok(pinned.lines[2].startsWith('hb: who: whoever changes this project, since its package.json pins hb'), pinned.lines[2]);
});

test('the older-hb refusal quotes an apostrophe for both Git Bash and PowerShell on Windows', () => {
  const clone = path.join(TEST_TMP, "O'Connor's tools", 'hornbook clone');
  const script = path.join(clone, 'bin', 'hb.mjs');
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  let result;
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    result = releaseGate({
      project: TEST_TMP, cmd: 'task', args: ['list'], env: {}, as: 'codex:builder',
      active: { release: 'fixture-1.0.0', builder: { version: '99.0.0' } }, me: OLD,
      origin: () => ({ kind: 'path', path: clone }),
    });
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
  assert.equal(result.refuse, true);
  for (const [shell, escape] of [['Git Bash', "'\\''"], ['PowerShell', "''"]]) {
    const folder = clone.replaceAll("'", escape);
    const entry = script.replaceAll("'", escape);
    assert.ok(result.lines[1].includes(`In ${shell}, git -C '${folder}' fetch --tags, then git -C '${folder}' checkout '99.0.0' (or a newer version tag). Check with node '${entry}' --version`), result.lines[1]);
    assert.ok(result.lines[2].includes(`in ${shell}, node '${entry}' start --as codex:builder`), result.lines[2]);
  }
});

// A project whose main worktree is on develop while tasks start on hb/integration; a worktree is
// cut from the commit of the first release. develop's release is built by `builder`.
function longLivedBranch(builder) {
  const { project } = releasedProject(OLD);
  const git = gitIn(project);
  git('add', '-f', '.harness/active.json', '.harness/ledger.json', '.harness/bin');
  git('commit', '-qm', 'release fx-1.0.0');
  const old = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'develop');
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'fx-2.0.0', builder }));
  writeRelease(path.join(project, '.harness/releases/fx-2.0.0'));
  git('commit', '-qam', 'release fx-2.0.0 on develop');
  const wt = path.join(tmp('wt'), 'w');
  git('worktree', 'add', '-q', '-b', 'topic', wt, old);
  const ledger = 'refs/remotes/origin/hb/backlog';
  const settings = JSON.parse(git('show', ledger + ':hb.json'));
  importCommits(project, ledger, [{ files: { 'hb.json': JSON.stringify({ ...settings, integration: 'hb/integration' }) } }]);
  git('push', '-q', 'origin', ledger + ':refs/heads/hb/backlog', old + ':refs/heads/hb/integration');
  return { project, wt };
}

test("the checkout check names the main worktree branch separately from the default task base", () => {
  const { wt } = longLivedBranch(thisHb());
  const res = hbIn(wt, noAgent())('task', 'list');
  assert.equal(res.status, 1);
  const lines = res.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 3, res.stderr);
  assert.match(lines[0], /^hb: this checkout is at release fx-1\.0\.0, .*; checkout check.*fx-2\.0\.0 on develop.*origin\/hb\/integration/);
  assert.match(lines[1], /checkout needs fx-2\.0\.0 from develop.*git merge refs\/heads\/develop \(do not build or activate a release here/);
  assert.doesNotMatch(res.stderr, /hb upgrade|origin\/main/);
  const doctor = hbIn(wt, noAgent())('doctor', '--all');
  assert.match(doctor.stdout, /^versions: .*git merge refs\/heads\/develop/m);
  assert.match(doctor.stdout, /^next: confirm the checkout update.*git merge refs\/heads\/develop/m);
  assert.doesNotMatch(doctor.stdout, /^next: hb upgrade --bump patch/m);
  assert.doesNotMatch(doctor.stdout, /the project keeps working on its active release/i);
});

for (const [holds, builder, next] of [
  ['holds the release', thisHb(), /^next: confirm the checkout update.*git merge refs\/heads\/develop/m],
  ['lacks such a release', { version: '0.0.2', fingerprint: 'd'.repeat(64) }, /^next: workflowRemote routing refused: hb-private must have one fetch and one push destination/m],
]) test(`with a private remote that has two push addresses, hb doctor says what a copy needs when the local integration branch ${holds}`, () => {
  const { project, wt } = longLivedBranch(builder);
  const remote = path.join(tmp('private'), 'p.git');
  const git = gitIn(project);
  git('init', '-q', '--bare', remote);
  git('remote', 'add', 'hb-private', remote);
  for (const url of [remote, git('remote', 'get-url', 'origin')]) git('remote', 'set-url', '--add', '--push', 'hb-private', url);
  for (const dir of [project, wt]) fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify({ name: 'fx', version: '1.0.0', checks: 'none', workflowRemote: 'hb-private' }));
  const { stdout, stderr } = hbIn(wt, noAgent())('doctor', '--all');
  assert.match(stdout, /^remotes unavailable: .*hb-private must have one fetch and one push destination/m, stderr);
  assert.match(stdout, next);
});

test('when the long-lived branch is behind this hb too, the worktree is told where the upgrade runs, not to merge', () => {
  const { project, wt } = longLivedBranch({ version: '0.0.2', fingerprint: 'd'.repeat(64) });
  fs.mkdirSync(path.join(wt, '.archon/workflows/harness'), { recursive: true });
  const behind = hbIn(wt, noAgent())('task', 'list');
  assert.equal(behind.status, 0, behind.stderr);
  assert.match(behind.stderr, /checkout check.*develop.*origin\/hb\/integration/);
  assert.doesNotMatch(behind.stderr, /main checkout on develop/);
  assert.match(behind.stderr, /Workflow rename: finish or stop affected runs before switching releases/);
  assert.doesNotMatch(behind.stderr, /git merge|origin\/main|refuse until the project is updated/);
  // The primary checkout also needs to check the ledger target before upgrading.
  const main = hbIn(project, noAgent())('task', 'list');
  assert.equal(main.status, 0, main.stderr);
  assert.match(main.stderr, /origin\/hb\/integration/);
  assert.doesNotMatch(main.stderr, /git merge|main checkout/);
});

test('through the CLI: a write refuses with nothing written, hb start orients the session, the hook of a summarised context clears it', () => {
  const { project } = releasedProject(thisHb(), thisHb());
  // The role skill the project has installed is read from the project, not from .harness/releases/.
  fs.rmSync(path.join(project, '.harness/releases'), { recursive: true, force: true });
  fs.mkdirSync(path.join(project, '.agents/skills/hb-coordinator'), { recursive: true });
  fs.writeFileSync(path.join(project, '.agents/skills/hb-coordinator/SKILL.md'), '---\nname: hb-coordinator\n---\n# Coordinating\n\nDuty one of the coordinator.\n');
  const env = withAgent();
  const hb = hbIn(project, env);
  for (const verb of ['start', 'stop']) {
    const write = hb('events', 'listen', verb, '--as', 'claude:coord');
    assert.equal(write.status, 1);
    assert.match(write.stderr, /nothing was written/);
  }
  const refused = hb('pump', '--as', 'claude:coord', '--once');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^hb: this agent session has not read how the harness works at fx-1\.0\.0 .*nothing was written/m);
  const read = hb('task', 'list');
  assert.equal(read.status, 0, read.stderr);
  assert.match(read.stderr, /does not know this project's harness at fx-1\.0\.0/);
  const start = hb('start', '--as', 'claude:coord');
  assert.equal(start.status, 0, start.stderr);
  assert.match(start.stdout, /\n\d+\. \.agents\/skills\/hb-coordinator\/SKILL\.md\n/, 'a first start lists the skill to be read in full');
  assert.doesNotMatch(start.stdout, /Duty one of the coordinator/, 'and prints none of it');
  assert.match(start.stdout, /this agent session now knows hb .* at fx-1\.0\.0; after an hb update or a lost context, run hb start --as claude:coord again/);
  assert.doesNotMatch(hb('task', 'list').stderr, /does not know/);
  // The plain session-start hook reads no stdin and clears nothing; the compact|clear hook (--forget) reads whose context
  // went: a helper agent's (agent_id) keeps the mark it shares with its lead, anything else clears it.
  const plain = spawnSync(process.execPath, [HOOK], { encoding: 'utf8', env: { ...env, CLAUDE_PROJECT_DIR: tmp('none') }, windowsHide: true, timeout: 10000 });
  assert.equal(plain.status, 0, plain.stderr);
  assert.doesNotMatch(hb('task', 'list').stderr, /does not know/);
  const forget = (input) => {
    const res = spawnSync(process.execPath, [HOOK, '--forget'], { encoding: 'utf8', env, input, windowsHide: true, timeout: 10000 });
    assert.deepEqual([res.status, res.stdout, res.stderr], [0, '', '']);
    return hb('pump', '--as', 'claude:coord', '--once').stderr;
  };
  const input = (fields) => JSON.stringify({ hook_event_name: 'SessionStart', ...fields });
  assert.doesNotMatch(forget(input({ source: 'compact', agent_id: 'a1b2', agent_type: 'general-purpose' })), /has not read how the harness works/);
  for (const text of [input({ source: 'compact', agent_type: 'reviewer' }), input({ source: 'clear' }), '', 'not JSON']) {
    assert.match(forget(text), /has not read how the harness works at fx-1\.0\.0 .*\(it has not run hb start here\)/, text);
    assert.equal(hb('start', '--as', 'claude:coord').status, 0);
  }
});

test('an agent behind the WSL relay is kept per project: one hb start, then its background commands under the relay write too', () => {
  const { project } = releasedProject(thisHb(), thisHb());
  const env = { ...cleanEnv(), ...seam(fakeProc([[300, 100, ['bash', '-l', 'script.sh'], 9], ...WSL])), HB_HOME: tmp('home') };
  const hb = hbIn(project, env);
  assert.match(hb('task', 'new', 'X', '--as', 'claude:coord').stderr, /has not read how the harness works/);
  const start = hb('start', '--as', 'claude:coord');
  assert.match(start.stdout, /a lost context is not seen, so run it again yourself/);
  assert.equal(hb('task', 'new', 'X', '--as', 'claude:coord').status, 0);
  // ( hb ... & ) or nohup hb ... &: the shell is gone and the relay adopted the command.
  const orphan = hbIn(project, { ...env, HB_PROC_START: '100' })('task', 'new', 'Y', '--as', 'claude:coord');
  assert.equal(orphan.status, 0, orphan.stderr);
  assert.doesNotMatch(orphan.stderr, GATES);
});

test('an agent inside WSL: its hb start also marks the relay session, so its background command the relay adopts writes', () => {
  const { project } = releasedProject(thisHb(), thisHb());
  // Claude Code started from a WSL terminal: its command's bash, claude, the terminal's shell, then the relay.
  const tree = fakeProc([[300, 200, ['bash', '-c', 'hb x'], 9], [200, 150, ['claude'], 777], [150, 100, ['-bash'], 7, 'bash'], ...WSL.map(([pid, ppid, argv, start, name]) => [pid, ppid, argv, start, pid === 100 ? 'Relay(150)' : name])]);
  const env = { ...cleanEnv(), ...seam(tree), HB_HOME: tmp('home') };
  assert.equal(session(tree).pid, 200);
  assert.equal(hbIn(project, env)('start', '--as', 'claude:coord').status, 0);
  // nohup hb deliver ... &: the shell exited and the relay adopted hb.
  const orphan = hbIn(project, { ...env, HB_PROC_START: '100' })('task', 'new', 'Background', '--as', 'claude:coord');
  assert.equal(orphan.status, 0, orphan.stderr);
  assert.doesNotMatch(orphan.stderr, GATES);
});

test('legacy start guidance permits a decision, and another activation requires it again', () => {
  const { project } = releasedProject(thisHb(), thisHb());
  const hb = hbIn(project, withAgent());
  const script = path.join(project, '.harness/bin/task.mjs');
  const original = fs.readFileSync(script, 'utf8');
  const help = original.match(/const HELP = `(usage: task\.mjs <command> \[args\][^`]*?)`;/)[1];
  const usage = `process.stdout.write(${JSON.stringify(help + '\n')});`;
  fs.writeFileSync(script, original.replace(/^(#![^\n]*\n)?/, `$1if (process.argv[2] === 'start') { ${usage} process.exit(1); }\n`));
  const stale = path.join(project, '.agents/skills/hb-guide/SKILL.md');
  fs.mkdirSync(path.dirname(stale), { recursive: true });
  fs.writeFileSync(stale, 'Stale unrelated guidance');
  const missing = hb('start', '--as', 'claude:coord');
  assert.notEqual(missing.status, 0);
  assert.doesNotMatch(missing.stdout, /Stale unrelated guidance/);
  fs.writeFileSync(script, original);
  assert.match(hb('task', 'new', 'Unoriented', '--as', 'claude:coord').stderr, /has not read how the harness works/);
  fs.writeFileSync(script, original.replace(/^(#![^\n]*\n)?/, `$1if (process.argv[2] === 'start') { ${usage} process.exit(1); }\n`));
  const guide = path.join(project, '.harness/releases/fx-1.0.0/skills/hb-guide/SKILL.md');
  fs.mkdirSync(path.dirname(guide), { recursive: true });
  fs.writeFileSync(guide, '---\nname: hb-guide\n---\nLegacy guidance');
  const releaseDir = path.join(project, '.harness/releases/fx-1.0.0');
  fs.writeFileSync(path.join(releaseDir, 'release.json'), JSON.stringify({ skills: { 'hb-guide': {} }, content: treeHash(releaseDir, []) }));
  for (const failure of [
    // Windows can report SIGTERM as exit 1. Leave a diagnostic there to distinguish it from clean legacy help.
    "if (process.platform === 'win32') process.getBuiltinModule('fs').writeSync(2, 'interrupted'); process.kill(process.pid, 'SIGTERM');",
    "process.exit(2);",
    "console.error('unrelated failure'); process.exit(1);",
    "console.log('fatal: ledger corrupt'); process.exit(1);",
  ]) {
    fs.writeFileSync(script, original.replace(/^(#![^\n]*\n)?/, `$1if (process.argv[2] === 'start') { ${usage} ${failure} }\n`));
    const failed = hb('start', '--as', 'claude:coord');
    assert.notEqual(failed.status, 0);
    assert.doesNotMatch(failed.stdout, /Legacy guidance/);
    fs.writeFileSync(script, original);
    assert.match(hb('task', 'new', 'Still unoriented', '--as', 'claude:coord').stderr, /has not read how the harness works/);
  }
  const crlfLegacy = original.replace(/const HELP = `(usage: task\.mjs <command> \[args\][^`]*?)`;/, `$&\nif (process.argv[2] === 'start') { console.log(HELP); process.exit(1); }`).replace(/\r?\n/g, '\r\n');
  fs.writeFileSync(script, crlfLegacy);
  const start = hb('start', '--as', 'claude:coord');
  assert.equal(start.status, 0, start.stderr);
  assert.match(start.stdout, /active release: fx-1\.0\.0/);
  assert.match(start.stdout, /Legacy guidance/);
  assert.match(start.stdout, /^model plan: unavailable \(release fx-1\.0\.0 records no model per step\)/m);
  assert.doesNotMatch(start.stdout, /Stale unrelated guidance/);
  fs.writeFileSync(script, original);
  const decision = hb('task', 'new', 'Legacy decision', '--as', 'claude:coord');
  assert.equal(decision.status, 0, decision.stderr);
  const activePath = path.join(project, '.harness/active.json');
  const active = JSON.parse(fs.readFileSync(activePath, 'utf8'));
  active.history = [{ release: active.release, action: 'rollback', at: '9999-01-01T00:00:00.000Z' }];
  fs.writeFileSync(activePath, JSON.stringify(active));
  assert.match(hb('task', 'new', 'Again', '--as', 'claude:coord').stderr, /has not read how the harness works/);
});

test('after a rollback to a release the session marked before, it is asked again: it learnt newer rules since', () => {
  const { project } = releasedProject(thisHb(), thisHb());
  const hb = hbIn(project, withAgent());
  const me = thisHb();
  const ledger = JSON.parse(fs.readFileSync(path.join(project, '.harness/ledger.json'), 'utf8'));
  const history = [{ release: 'fx-1.0.0', action: 'activate', at: '2026-01-01T00:00:00.000Z' }];
  const activateNow = (release) => {
    history.push({ release, action: 'activate', at: new Date().toISOString() });
    fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release, builder: me, activatedBy: me, history }));
    fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ ...ledger, release }));
  };
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'fx-1.0.0', builder: me, activatedBy: me, history }));
  assert.equal(hb('start', '--as', 'claude:coord').status, 0);
  activateNow('fx-2.0.0');
  assert.equal(hb('start', '--as', 'claude:coord').status, 0);
  assert.equal(hb('task', 'new', 'On two', '--as', 'claude:coord').status, 0);
  activateNow('fx-1.0.0');
  const write = hb('task', 'new', 'Back on one', '--as', 'claude:coord');
  assert.equal(write.status, 1);
  assert.match(write.stderr, /\(fx-1\.0\.0 was made active again, by a rollback or an activation, after this session's hb start on it\); nothing was written/);
  assert.equal(hb('start', '--as', 'claude:coord').status, 0);
  assert.equal(hb('task', 'new', 'Back on one', '--as', 'claude:coord').status, 0);
});

test('a background agent command orphaned to the top of the tree after a foreground hb start passes: no session, no question', () => {
  const { project } = releasedProject(thisHb(), thisHb());
  const env = withAgent();
  assert.equal(hbIn(project, env)('start', '--as', 'claude:coord').status, 0);
  // nohup hb deliver ... &: its shell exited before hb looked, so hb's parent is pid 1 (or a user's systemd).
  for (const tree of [[[300, 1, ['bash'], 9]], [[300, 1, ['/usr/lib/systemd/systemd', '--user'], 9, 'systemd']]]) {
    const res = hbIn(project, { ...env, HB_PROC_ROOT: fakeProc(tree) })('task', 'new', 'Background', '--as', 'claude:coord');
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stderr, GATES);
  }
});

test('hb start --json marks the session and keeps stdout JSON; a failed start says the session was NOT marked', () => {
  const { project } = releasedProject(thisHb(), thisHb());
  const env = withAgent();
  const hb = hbIn(project, env);
  const start = hb('start', '--as', 'claude:coord', '--json');
  assert.equal(start.status, 0, start.stderr);
  JSON.parse(start.stdout);
  assert.match(start.stderr, /this agent session now knows hb .* at fx-1\.0\.0/);
  assert.equal(hb('task', 'new', 'X', '--as', 'claude:coord').status, 0);
  // A start screen that exits non-zero: the task script fails here, and nothing is marked for a new session.
  const other = { ...env, HB_PROC_ROOT: fakeProc([[300, 200, ['bash'], 9], [200, 1, ['claude'], 778]]) };
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), "process.stderr.write('offline\\n'); process.exit(3);\n");
  const failed = hbIn(project, other)('start', '--as', 'claude:coord', '--no-fetch');
  assert.equal(failed.status, 3);
  assert.match(failed.stderr, /^hb: this session was NOT marked as knowing release fx-1\.0\.0: the start screen failed \(exit 3, above\); run hb start --as claude:coord again$/m);
});

test('hb start of an agent that is cut off from its chat fails, and its first line says that nothing was recorded, why and what to do', () => {
  const { project } = releasedProject(thisHb(), thisHb());
  const CUT = /^hb: nothing was recorded: .*cut off from the chat.*run hb start --as claude:coord in the chat itself/;
  const orphan = { ...withAgent(), HB_PROC_ROOT: fakeProc([[300, 1, ['bash'], 9], INIT]) };
  const start = (env, ...args) => hbIn(project, env)('start', '--as', 'claude:coord', ...args);
  // A script under node, and a background command adopted at the top of the tree, each with the chat's id.
  for (const env of [{ ...noAgent(), CLAUDE_CODE_SESSION_ID: 'chat-id-7f3a' }, { ...orphan, CODEX_THREAD_ID: 'chat-id-7f3a' }]) {
    const res = start(env);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stdout.split('\n')[0], CUT);
    assert.doesNotMatch(res.stdout + res.stderr, /chat-id-7f3a/);
  }
  const json = start({ ...noAgent(), CODEX_SESSION_ID: 'chat-id-7f3a' }, '--json');
  assert.equal(json.status, 1);
  JSON.parse(json.stdout);
  assert.match(json.stderr.split('\n')[0], CUT);
  // The chat itself, and a person or a script without a named chat, start as before.
  for (const env of [{ ...withAgent(), CLAUDE_CODE_SESSION_ID: 'chat-id-7f3a' }, noAgent(), orphan]) {
    const res = start(env);
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stdout + res.stderr, /nothing was recorded/);
  }
});

test('hb start in a sandbox or container, whose first process is not the system\'s own, is not called cut off from the chat', () => {
  const { project } = releasedProject(thisHb(), thisHb());
  // Codex's Linux sandbox as measured (its process list starts at the sandbox program), and an agent that is process 1 of a container.
  for (const first of [[1, 0, ['codex-linux-sandbox', '--sandbox-policy-cwd', '/p'], 1, 'codex'], [1, 0, ['claude'], 1]]) {
    const res = hbIn(project, { ...noAgent(), HB_PROC_ROOT: fakeProc([[300, 1, ['bash'], 9], first]), CODEX_THREAD_ID: 'chat-id-7f3a' })('start', '--as', 'claude:coord');
    assert.equal(res.status, 0, `${first[2][0]}: ${res.stdout.split('\n')[0]}${res.stderr}`);
    assert.doesNotMatch(res.stdout + res.stderr, /nothing was recorded/);
  }
});

test('a guest and a release without a start screen: hb start cut off from the chat fails there too', () => {
  const env = { ...noAgent(), CLAUDE_CODE_SESSION_ID: 'chat-id-7f3a' };
  const { project } = publicClone();
  const old = releasedProject(thisHb(), thisHb()).project;
  fs.writeFileSync(path.join(old, '.harness/bin/task.mjs'), "const HELP = `usage: task.mjs <command> [args]`;\nconsole.log(HELP); process.exit(1);\n");
  const release = path.join(old, '.harness/releases/fx-1.0.0');
  fs.mkdirSync(path.join(release, 'skills/hb-guide'), { recursive: true });
  fs.writeFileSync(path.join(release, 'skills/hb-guide/SKILL.md'), '---\nname: hb-guide\n---\nInstalled legacy guidance');
  fs.writeFileSync(path.join(release, 'release.json'), JSON.stringify({ skills: { 'hb-guide': {} }, content: treeHash(release, []) }));
  for (const dir of [project, old]) {
    const res = hbIn(dir, env)('start', '--as', 'claude:guest');
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stdout.split('\n')[0], /^hb: nothing was recorded: /, res.stderr);
  }
});

// The last line of a failed hb start: the session is not marked, and the line names the command that leads on (DH-2703).
const failedStart = (project) => {
  const env = withAgent();
  const res = hbIn(project, env)('start', '--as', 'claude:coord');
  assert.equal(res.status, 1, res.stderr);
  assert.match(hbIn(project, env)('task', 'new', 'X', '--as', 'claude:coord').stderr, GATES);
  const last = res.stderr.trim().split('\n').at(-1);
  assert.match(last, /^hb: this session was NOT marked as knowing release fx-1\.0\.0: the start screen failed \(exit 1, above\)/);
  return last;
};

test('a start without a backlog names hb apply', () => {
  const last = failedStart(releasedProject(thisHb(), thisHb(), makeProject()).project);
  assert.match(last, /hb apply --as claude:coord\b/);
  assert.doesNotMatch(last, /--no-fetch/);
});

// The project of a clone that has only the public remote: its backlog is kept on hb-private, which it lacks (DH-2862).
function publicClone() {
  const made = releasedProject(thisHb(), thisHb(), makeProject());
  fs.writeFileSync(path.join(made.project, 'harness.json'), JSON.stringify({ name: 'fx', version: '1.0.0', checks: 'none', workflowRemote: 'hb-private' }));
  return made;
}

test('a guest without the private remote starts informed, and nothing it writes reaches a remote', () => {
  const { project, remote } = publicClone();
  const git = gitIn(project), refs = () => gitIn(remote)('for-each-ref', '--format=%(refname) %(objectname)');
  const before = refs(), env = withAgent(), hb = hbIn(project, env);
  assert.match(hb('tools').stderr, /has not read how the harness works/);
  // Without --as the same screen, and no mark.
  const shown = hb('start');
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(hb('tools').stderr, /has not read how the harness works/);

  const start = hb('start', '--as', 'claude:guest');
  assert.equal(start.status, 0, start.stderr);
  assert.doesNotMatch(start.stdout + start.stderr, /--no-fetch|NOT marked|routing refused/);
  const [, first, second] = start.stdout.split('\n');
  assert.match(first, /backlog cannot be reached.*hb-private.*hb task show <id>/);
  assert.match(second, /git remote add hb-private <URL>.*hb sync.*hb start --as claude:guest/);
  assert.match(start.stdout, /workflows do not run in this clone/);
  assert.match(start.stdout, /this agent session now knows hb .* at fx-1\.0\.0/);
  assert.match(start.stdout, /this session has not run hb start in this project, so release fx-1\.0\.0 is all new to it/);
  assert.doesNotMatch(hb('tools').stderr, GATES);
  const write = hb('task', 'new', 'X', '--as', 'claude:guest');
  assert.equal(write.status, 1);
  assert.match(write.stderr, /workflowRemote routing refused/);
  assert.doesNotMatch(write.stderr, GATES);

  // The same in a linked worktree of the clone, here as JSON.
  git('add', '-A', '-f');
  git('commit', '-qm', 'the setup, published');
  const worktree = path.join(tmp('guest'), 'w');
  git('worktree', 'add', '-q', '--detach', worktree);
  const json = hbIn(worktree, env)('start', '--as', 'claude:guest', '--json');
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout).backlog, { reachable: false, remote: 'hb-private' });
  assert.equal(refs(), before);
});

test('a start without the private remote names it', () => {
  const { project } = publicClone();
  const git = gitIn(project);
  // A clone that has read the private backlog keeps its refs when the remote is removed or renamed: it is no guest.
  git('update-ref', 'refs/hb/workflow/key/hb/backlog', 'HEAD');
  const last = failedStart(project);
  assert.match(last, /git remote add hb-private <URL>.*hb sync.*hb start --as claude:coord/);
  assert.match(last, /hb guide, hb changes and the project's own files and tests work without it/);
  assert.doesNotMatch(last, /--no-fetch/);
  git('update-ref', '-d', 'refs/hb/workflow/key/hb/backlog');
  // A remote that is there but wrong: without a URL, which gives the refusal of a missing remote, or no repository.
  git('config', 'remote.hb-private.fetch', '+refs/heads/*:refs/remotes/hb-private/*');
  failedStart(project);
  git('config', 'remote.hb-private.url', tmp('no-repository'));
  failedStart(project);
  // A missing origin gives the same refusal under its own name: it is not the remote the backlog is kept on.
  git('config', 'remote.hb-private.url', git('remote', 'get-url', 'origin'));
  git('remote', 'remove', 'origin');
  assert.match(failedStart(project), /offline, add --no-fetch; run hb start --as claude:coord again$/);
});

test('hb changes reads the install ledger and its history: each surface, the full guide, the rules and the policy text', () => {
  const project = tmp('changes');
  const git = gitIn(project);
  git('init', '-q', '-b', 'main');
  const install = (release, previous, files) => {
    for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true }); fs.writeFileSync(path.join(project, rel), text); }
    for (const rel of walk(project).filter((f) => /^\.(claude|agents)\//.test(f) && !(f in files))) fs.rmSync(path.join(project, rel));
    fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
    fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release, files: Object.fromEntries(Object.keys(files).map((rel) => [rel, hashFile(path.join(project, rel))])), preexisting: {}, reused: {} }));
    fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release, previous }));
  };
  const plugin = { '.claude/skills/hb-core/.claude-plugin/plugin.json': '{}', '.claude/skills/hb-delivery/.claude-plugin/plugin.json': '{}' };
  install('p-1', null, { ...plugin, '.claude/skills/hb-core/policy.md': '# Policy\n\nIntro.\n\n- Guide: read it\n- Gone: old rule\n',
    '.claude/skills/hb-delivery/skills/hb-po/SKILL.md': 'po v1', '.agents/skills/hb-po/SKILL.md': 'po v1', '.agents/skills/hb-old/SKILL.md': 'old',
    '.claude/skills/hb-guide/SKILL.md': '- Release: p-1\nguide', '.claude/skills/hb-guide/guide.md': 'full guide v1' });
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'p-1');
  install('p-2', 'p-1', { ...plugin, '.claude/skills/hb-core/policy.md': '# Policy\n\nIntro, changed.\n\n- Guide: read it again\n- New: a new rule\n',
    '.claude/skills/hb-delivery/skills/hb-po/SKILL.md': 'po v1', '.agents/skills/hb-po/SKILL.md': 'po v2', '.agents/skills/hb-new/SKILL.md': 'new',
    '.claude/skills/hb-guide/SKILL.md': '- Release: p-2\nguide', '.claude/skills/hb-guide/guide.md': 'full guide v2' });
  const c = releaseChanges(project);
  assert.equal(c.previousMissing, false);
  assert.deepEqual([c.rules.changed.map((r) => r.text), c.rules.added.map((r) => r.name), c.rules.removed.map((r) => r.name), c.policyText], [['- Guide: read it again'], ['New'], ['Gone'], '.claude/skills/hb-core/policy.md']);
  // The Codex copy changed while the Claude copy did not; the guide changed while hb-guide's header alone moved.
  assert.deepEqual(c.skills.changed.map((s) => s.path), ['.agents/skills/hb-po/SKILL.md', '.claude/skills/hb-guide/SKILL.md']);
  assert.deepEqual([c.skills.added.map((s) => s.name), c.skills.removed.map((s) => s.name)], [['hb-new'], ['hb-old']]);
  assert.equal(fs.existsSync(path.join(project, '.harness/releases')), false);
  const unknown = releaseChanges(project, { since: 'p-0' });
  assert.equal(unknown.previousMissing, true);
});

test('hb projects lists existing folders with behind or current; the list is updated, and an unwritable list fails no command', () => {
  const home = tmp('home');
  const me = { version: '2.0.0', fingerprint: 'f'.repeat(64) };
  const mk = (name) => { const dir = tmp(name); fs.mkdirSync(path.join(dir, '.harness')); fs.writeFileSync(path.join(dir, '.harness/active.json'), JSON.stringify({ release: `${name}-1` })); return dir; };
  const [a, b] = [mk('a'), mk('b')];
  assert.equal(touchProject(a, { env: { HB_HOME: home }, me }), null);
  assert.equal(touchProject(b, { env: { HB_HOME: home }, me: { version: '1.0.0', fingerprint: 'e'.repeat(64) } }), null);
  assert.deepEqual(projectsList({ env: { HB_HOME: home }, me }).map((p) => [p.release, p.state]).sort(), [['a-1', 'current'], ['b-1', 'behind']]);
  touchProject(b, { env: { HB_HOME: home }, me });
  assert.deepEqual(projectsList({ env: { HB_HOME: home }, me }).map((p) => p.state), ['current', 'current']);
  const env = { HB_HOME: home };
  const stored = fs.readFileSync(projectsFile(env), 'utf8');
  fs.rmSync(b, { recursive: true });
  assert.deepEqual(projectsList({ env, me }).map((p) => p.path), [a]);
  assert.equal(fs.readFileSync(projectsFile(env), 'utf8'), stored);
  fs.mkdirSync(b);
  assert.deepEqual(projectsList({ env, me }).map((p) => p.path), [a, b].sort());
  const blocked = tmp('blocked');
  fs.writeFileSync(path.join(blocked, '.hornbook'), 'a file where the folder should be');
  assert.match(touchProject(a, { env: { HB_HOME: blocked }, me }), /^cannot record this project in /);
});

test('doctor states the versions, what holds when they differ, and what the comparison cannot tell', () => {
  const dir = tmp('versions');
  fs.mkdirSync(path.join(dir, '.harness'));
  fs.writeFileSync(path.join(dir, '.harness/active.json'), JSON.stringify({ release: 'p-1.0.0', builder: { version: '0.0.1', fingerprint: 'a'.repeat(64) } }));
  const v = versionsOf(dir, { version: '0.8.0', fingerprint: 'b'.repeat(64) });
  assert.deepEqual([v.release, v.built, v.differs, v.order], ['p-1.0.0', '0.0.1 (aaaaaaaaaaaa)', true, 'newer']);
  assert.match(v.note, /the project keeps working on its active release\. Runs, deliveries and lanes use its verified retained host, and hb task uses its installed task script\. To take the newer hb, its coordinator runs hb upgrade --bump patch when ready/);
  assert.match(v.limit, /an hb installed without git, or a release built from uncommitted hb files, has no commit/);
  assert.equal(versionsOf(dir, { version: '0.0.1', fingerprint: 'a'.repeat(64) }).differs, false);
});

// A project whose active release this hb built, on a harness that extends the given Hornbook base; without one, on none.
const OWN_BASE = 'git:owner/hornbook@0.8//profiles/default';
function onBase(pin, { ref = OWN_BASE, source = '../../components/workflows' } = {}) {
  const dir = tmp('base');
  const put = (file, value) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), JSON.stringify(value)); };
  put('.hornbook/active.json', { release: 'p-1.0.0', builder: { version: '0.8.0', fingerprint: 'a'.repeat(64) } });
  put('.hornbook/ledger.json', { files: Object.fromEntries(['.claude/skills/hb-core/hooks/x.mjs', '.claude/skills/hb-core/policy.md', '.claude/skills/hb-po/SKILL.md', '.agents/skills/hb-po/SKILL.md',
    '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml', '.hornbook/bin/task.mjs', '.hornbook/rules/own/r.mjs'].map((f) => [f, 'x'])) });
  put('.hornbook/releases/p-1.0.0/harness.lock.json', { components: { workflows: { kind: 'workflows', source: { type: 'local', path: source } } } });
  // The harness between has a version of its own, which is no Hornbook version.
  if (pin) put('.hornbook/releases/p-1.0.0/bases.json', { 'git:owner/studio@0.3': { version: '0.3.0', tag: 'v0.3.0', commit: 'c'.repeat(40) }, [ref]: { commit: 'd'.repeat(40), ...pin } });
  return dir;
}
const ME = { version: '0.8.0', fingerprint: 'a'.repeat(64) };
const statesOf = (dir, options) => Object.fromEntries(partsOf(dir, { me: ME, ...options }).map((p) => [p.part, p.state]));

test('DH-2854: on a base of an older Hornbook, doctor names its version for the parts it supplies and says to move it', () => {
  const dir = onBase({ version: '0.7.2', tag: 'v0.7.2' });
  const from = 'from the base, version 0.7.2';
  assert.deepEqual(statesOf(dir), { hooks: 'current', policy: from, 'skills and plugins for Claude Code': from, 'skills for Codex': from, workflows: from, 'task script': from, rules: 'current' });
  assert.equal(statesOf(dir, { drift: ['modified: .hornbook/bin/task.mjs'] })['task script'], 'changed after activation (1 file(s))');
  const v = versionsOf(dir, ME);
  assert.match(v.base?.line ?? '', /0\.8\.0.*0\.7\.2.*move the base/);
  assert.doesNotMatch(v.base.line, /\n|update hb first/);
  assert.match(v.limit, /come from the base/);
});

test('DH-2854: on a base of a newer Hornbook, the line says to update hb first', () => {
  const v = versionsOf(onBase({ version: '0.9.0', tag: 'v0.9.0' }), ME);
  assert.match(v.base?.line ?? '', /0\.8\.0.*0\.9\.0.*update hb first/);
  assert.doesNotMatch(v.base.line, /move the base/);
});

test('DH-2854: the same version, no recorded version, no base and workflows of another source keep the output as it was', () => {
  const plain = onBase(null);
  const [versions, parts] = [versionsOf(plain, ME), partsOf(plain, { me: ME })];
  assert.ok(!('base' in versions));
  assert.ok(parts.every((p) => p.state === 'current'));
  for (const [name, dir] of Object.entries({
    same: onBase({ version: '0.8.0', tag: 'v0.8.0' }),
    'no version': onBase({ version: 'dddddddddddd', tag: null }),
    'a harness on hb:default': onBase({ version: '0.3.0', tag: 'v0.3.0' }, { ref: 'git:owner/other@0.3' }),
    'own workflows': onBase({ version: '0.7.2', tag: 'v0.7.2' }, { source: 'workflows' }),
  })) {
    assert.deepEqual(versionsOf(dir, ME), versions, name);
    assert.deepEqual(partsOf(dir, { me: ME }), parts, name);
  }
});

// A copy of this hb as a git checkout of its own, committed as 'a', whose identity a child process computes.
function hbCopy() {
  const copy = tmp('hbcopy');
  for (const p of ['bin', 'src', 'components', 'profiles', 'model-sets', 'package.json', 'docs/guide.md', 'docs/guide', 'docs/agent-guide.md', 'docs/model-guidance.json']) fs.cpSync(path.join(ROOT, p), path.join(copy, p), { recursive: true });
  const git = gitIn(copy);
  const commit = (m) => { git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', m); };
  git('init', '-q', '-b', 'main');
  commit('a');
  const home = tmp('home');
  const script = `import { builderIdentity } from ${JSON.stringify(pathToFileURL(path.join(copy, 'src/identity.mjs')).href)}; process.stdout.write(JSON.stringify(builderIdentity()))`;
  const identity = () => JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { ...cleanEnv(), HB_HOME: home }, windowsHide: true }).stdout);
  return { copy, git, commit, identity };
}

test('the source fingerprint: an hb change only in components/ is an update; a file git ignores is not; unknown says why', () => {
  const { copy, git, commit, identity } = hbCopy();
  const a = identity();
  assert.match(a.source, /^git:/);
  // An editor's swap file, which git does not track (and no .gitignore names), changes the code fingerprint but not
  // the source: the same hb.
  fs.writeFileSync(path.join(copy, 'src/.identity.mjs.swp'), 'swap');
  fs.writeFileSync(path.join(copy, 'components/policy/.policy.md.swp'), 'swap');
  const swap = identity();
  assert.notEqual(swap.fingerprint, a.fingerprint);
  assert.equal(compareHb(swap, a, copy), 'same');
  fs.rmSync(path.join(copy, 'src/.identity.mjs.swp'));
  fs.rmSync(path.join(copy, 'components/policy/.policy.md.swp'));
  // Only a policy rule changes, the code does not: uncommitted it is not the same hb, committed it is newer.
  fs.appendFileSync(path.join(copy, 'components/policy/policy.md'), '\n- Re-read: an agent re-reads the rules after an update.\n');
  const dirty = identity();
  assert.deepEqual([dirty.fingerprint, dirty.revision], [a.fingerprint, a.revision]);
  assert.match(dirty.source, /^files:/);
  assert.equal(compareHb(dirty, a, copy), 'unknown');
  assert.notEqual(hbId(dirty), hbId(a), 'a session oriented on the old hb is asked again');
  assert.match(unknownWhy(dirty, a, copy), /this hb ran from files git has not committed \(or without git\), so there is no commit to compare/);
  commit('b');
  const b = identity();
  assert.equal(b.fingerprint, a.fingerprint);
  assert.deepEqual([compareHb(b, a, copy), compareHb(a, b, copy)], ['newer', 'older']);
  // The other reasons for unknown: a commit this repository lacks, and commits on unrelated branches.
  const at = (revision, source) => ({ version: a.version, revision, source });
  assert.match(unknownWhy(at(b.revision, 'git:1'), at('f'.repeat(40), 'git:2'), copy), /does not have commit ffffffffffff that built the release \(a shallow clone, or a commit made in another clone\)/);
  git('checkout', '-q', '--orphan', 'other');
  commit('c');
  const c = git('rev-parse', 'HEAD');
  assert.equal(compareHb(at(c, 'git:3'), at(a.revision, 'git:1'), copy), 'unknown');
  assert.match(unknownWhy(at(c, 'git:3'), at(a.revision, 'git:1'), copy), /neither of which contains the other here \(different branches/);
});

test('the source fingerprint takes docs/guide/ in: absent it stays git:, and a committed change under it is another source', () => {
  const { copy, commit, identity } = hbCopy();
  fs.rmSync(path.join(copy, 'docs/guide'), { recursive: true }); // the copy holds the guide's topic files; this case starts without them
  commit('no topic files');
  const a = identity();
  assert.match(a.source, /^git:/);
  const topic = path.join(copy, 'docs/guide/topic.md');
  fs.mkdirSync(path.dirname(topic));
  fs.writeFileSync(topic, 'one\n');
  commit('topic');
  const b = identity();
  fs.writeFileSync(topic, 'two\n');
  commit('edit');
  const c = identity();
  assert.deepEqual([b.source, c.source].map((s) => s.slice(0, 4)), ['git:', 'git:']);
  assert.equal(new Set([a.source, b.source, c.source]).size, 3);
  assert.ok(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).files.includes('docs/guide'));
});

test('an hb older than the hb that built a release cannot make it active: refused with nothing written, and how to update hb', () => {
  const project = tmp('activate');
  const dir = path.join(project, '.harness/releases/x-2.0.0');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id: 'x-2.0.0', content: sha256(''), builder: { version: '99.0.0', fingerprint: 'c'.repeat(64) } }));
  assert.throws(() => activate(project, 'x-2.0.0'), /^Error: release x-2\.0\.0 was built by hb 99\.0\.0 \(cccccccccccc\), which is newer than this hb .*; nothing was written\. Update hb itself first \(.*; hb --version checks it\), then run this again$/);
  assert.equal(fs.existsSync(path.join(project, '.harness/active.json')), false);
});

test('monitor status is a read', () => {
  assert.equal(readsOnly('events', ['listen', 'status']), true);
  for (const verb of ['read', 'wait', 'wake']) assert.equal(readsOnly('events', [verb]), true);
  // DH-1610: hb monitor status (plain or --json) reads; start and stop write and keep the refusal.
  assert.equal(readsOnly('monitor', ['status'], {}), true);
  assert.equal(readsOnly('monitor', ['status'], { json: true }), true);
  assert.equal(readsOnly('monitor', ['start'], {}), false);
  assert.equal(readsOnly('monitor', ['stop'], {}), false);
});
