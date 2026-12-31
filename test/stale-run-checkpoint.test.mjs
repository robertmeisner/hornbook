// DH-934: before hb names or runs `workflow abandon` on a run Archon reports active, a hornbook-task run's uncommitted edits
// are committed as a checkpoint on the run's own branch, what stays unsaved is listed, and the abandon is skipped unless
// the worktree is gone or clean. A run of another workflow gets the list and the hold without a checkpoint (DH-2995). Archon 0.14.0 abandon removes the worktree with its uncommitted files and keeps the branch.
// A temporary git repository with real worktrees, the Archon stand-in, and a task script that answers one status call; the
// stand-in's abandon removes the worktree as Archon 0.14.0 does, so a wrong order would lose the edits. The project and the
// run worktrees share one repository, as a managed run's do, and its origin holds the claimed hb/task/DH-7 branch.
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHmac, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import { localSocket } from '../src/local-socket.mjs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { TEST_TMP } from './temp-root.mjs';
import { publishStandInState, resetStandInDirectory, standInSource } from './archon-stand-in.mjs';
import { DEAD_PID, installDeadPid } from './dead-pid.mjs';
import { waitRun } from '../src/run-wait.mjs';
import { engineCommand } from '../src/engine-command.mjs';
import { abandonAdvice, cancelRun } from '../src/run-cancel.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { withRecordLock } from '../src/verdict-recording.mjs';
import { cancelDetached } from '../src/detach.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const EFFECT = 'Archon\'s workflow abandon removes the run\'s worktree with any uncommitted files and keeps its branch.';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'stale-run-checkpoint-'));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const repo = p; // the run worktrees share the project's repository, as a managed run's do
const origin = path.join(root, 'origin.git');
const STATE = path.join(root, 'state');
const bin = path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath));
// The same stand-in where hb looks for Archon 0.20.2, whose cancel refuses a paused run.
const operatorBin = path.join(home, '.dev-harness/tools/archon/0.20.2', path.basename(process.execPath));
const plat = `${process.platform}-${process.arch}`;

const sh = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (dir, rel, data) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };

// The project hb runs in: an active release with the stand-in Archon, and a task script that answers `status DH-7`.
fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
fs.mkdirSync(path.dirname(operatorBin), { recursive: true });
placeStandIn(operatorBin);
fs.mkdirSync(path.join(p, '.harness/releases/test'), { recursive: true });
fs.mkdirSync(path.join(p, '.harness/bin'), { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
sh(root, 'init', '-q', '-b', 'main', p);
const rel = path.join(p, '.harness/releases/test');
const gates = { 'hornbook-selftest': ['x'] };
const facts = writeWorkflows(rel, gates);
installWorkflows(p, rel);
const tools = { archon: { version: '0.14.0', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(rel, tools);
const content = releaseContent(rel);
const builder = builderIdentity();
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(rel), preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, tools }));
importHost(ROOT, builder, { HB_HOME: home });
write(p, '.harness/bin/task.mjs', `import fs from 'node:fs';
if (process.argv.slice(2).join(' ') !== 'status DH-7 --no-fetch --json' || fs.existsSync(${JSON.stringify(path.join(STATE, 'task.fail'))})) { process.stderr.write('the ledger cannot be read'); process.exit(1); }
process.stdout.write(fs.readFileSync(${JSON.stringify(path.join(STATE, 'claim.json'))}, 'utf8'));
`);

// The project's tracked files: two under src/. The state folder is left untracked, so a run worktree is cut without it.
sh(repo, 'config', 'user.name', 'Test');
sh(repo, 'config', 'user.email', 'test@example.invalid');
write(repo, 'src/a.txt', 'a\n');
write(repo, 'src/b.txt', 'b\n');
write(repo, 'docs/guide.md', 'guide\n');
sh(repo, 'add', 'src', 'docs');
sh(repo, 'commit', '-qm', 'init');

// Origin holds the claimed task branch; a run's commits are delivered there, and the project shares their objects.
sh(root, 'init', '-q', '--bare', origin);
sh(repo, 'remote', 'add', 'origin', origin);
sh(repo, 'push', '-q', 'origin', 'main');
sh(repo, 'branch', 'hb/task/DH-7', 'main');
sh(repo, 'push', '-q', 'origin', 'hb/task/DH-7');

// The stand-in, with two additions: `get --verbose` fails on get.fail-verbose, and abandon removes the run's worktree with
// its uncommitted files and keeps the branch, as Archon 0.14.0 does. Under tools/archon/0.20.2 a stop names its run with
// --run, and a cancel of a paused run is refused; with the flag cli.020 the stand-in's own 0.20 commands answer instead.
const PRELUDE = `(() => {
  const fs = require('fs'), path = require('path');
  if (!/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) return;
  const has = (n) => fs.existsSync(path.join(${JSON.stringify(STATE)}, n));
  const [sub, id] = process.argv.slice(2).filter((a) => a !== '--run');
  if (process.argv[3] === '--run' && !has('cli.020')) process.argv.splice(3, 1);
  if (sub === 'cancel' && !has('cli.020') && /[\\\\/]0\\.20\\.2[\\\\/]/.test(process.execPath)) {
    fs.writeSync(1, JSON.stringify({ ok: false, refusal: { code: 'not_running', message: "Cannot cancel run with status 'paused'." } }));
    process.exit(2);
  }
  if (sub === 'get' && process.argv.includes('--verbose') && has('get.fail-verbose')) process.exit(1);
  if (sub === 'abandon' && !has('abandon.keep')) {
    const run = JSON.parse(fs.readFileSync(path.join(${JSON.stringify(STATE)}, 'state.json'), 'utf8')).runs.find((r) => r.id === id);
    if (has('capture.task')) {
      const { execFileSync } = require('child_process');
      const edit = execFileSync('git', ['show', 'hb/task/DH-7:src/a.txt'], { cwd: ${JSON.stringify(origin)}, windowsHide: true });
      fs.writeFileSync(path.join(${JSON.stringify(STATE)}, 'capture.task'), edit);
    }
    if (run?.working_path) require('child_process').spawnSync('git', ['worktree', 'remove', '--force', run.working_path], { cwd: ${JSON.stringify(repo)}, windowsHide: true });
  }
})();
`;
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, PRELUDE + standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID, HELLO_GRANDCHILD: '' }));
const previous = Object.fromEntries(['HB_HOME', 'NODE_OPTIONS'].map((k) => [k, process.env[k]]));
Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
after(installDeadPid());

const flag = (...names) => { for (const n of names) fs.writeFileSync(path.join(STATE, n), ''); };
const calls = () => {
  const f = path.join(STATE, 'argv.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const subs = () => calls().map((a) => (a[0] === 'get' && a.includes('--verbose') ? 'get --verbose' : a[0]));
const claim = (value) => fs.writeFileSync(path.join(STATE, 'claim.json'), JSON.stringify(value));
// The launch proof a managed run records, and the artifacts folder its provenance is read from.
const RUNS_FILE = path.join(p, '.harness/runs.jsonl');
const ARTIFACTS = path.join(root, 'artifacts/runs', UUID);
const prove = (branch) => fs.writeFileSync(RUNS_FILE, JSON.stringify({ run: UUID, workflow: 'hornbook-task', deliveryLaunch: { task: 'DH-7', branch } }) + '\n');
const provenance = (branch, task = 'DH-7') => write(root, `artifacts/runs/${UUID}/provenance.json`, JSON.stringify({ run: UUID, workflow: 'hornbook-task', task: `Backlog task ${task} build it`, branch }));
const delivered = (line) => `hb delivered the run branch's commits to hb/task/DH-7: ${line}.`;
// The short head and subject of a commit, as the advice names it; a ref is read in the worktree that holds it.
const commitLine = (ref, cwd = repo) => sh(cwd, 'log', '-1', '--format=%h %s', ref);
// A commit on the task branch that the run branch lacks, so the two have diverged.
let divergent = 0;
function diverge() {
  divergent += 1;
  const taskwt = path.join(root, 'task-wt');
  sh(repo, 'worktree', 'add', '-q', taskwt, 'hb/task/DH-7');
  write(taskwt, `task-only-${divergent}.txt`, `task ${divergent}\n`);
  sh(taskwt, 'add', `task-only-${divergent}.txt`);
  sh(taskwt, 'commit', '-qm', `task branch work ${divergent}`);
  sh(taskwt, 'push', '-q', 'origin', 'hb/task/DH-7');
  sh(repo, 'worktree', 'remove', taskwt);
}
// A run Archon shows as running whose owner has gone, working in `wt`.
const taskRun = (wt, extra = {}) => ({ id: UUID, workflow_name: 'hornbook-task', status: 'running', user_message: 'Backlog task DH-7 build it', working_path: wt,
  metadata: { execution_owner: { host: os.hostname(), pid: DEAD_PID } }, transcript_path: path.join(root, 'logs', `${UUID}.jsonl`), ...extra });
const runs = (...list) => publishStandInState(fs, STATE, { runs: list });

// A worktree on a new hb/hornbook-task-<n> branch with the given edits, as a builder leaves it.
let counter = 0;
function worktree(edits = {}) {
  counter += 1;
  const branch = `hb/hornbook-task-${counter}`;
  const wt = path.join(root, `wt-${counter}`);
  sh(repo, 'worktree', 'add', '-q', '-b', branch, wt);
  for (const [name, data] of Object.entries(edits)) write(wt, name, data);
  return { wt, branch };
}
const head = (wt) => sh(wt, 'rev-parse', 'HEAD');
// The porcelain status of a worktree as sorted file names (the command's output is trimmed, which can eat the first line's space).
const dirty = (wt) => sh(wt, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).map((l) => l.replace(/^\s*\S+ /, '')).sort();
// The advice's result without the internal delivery note, which only a cancel answer carries.
const advise = () => { const { safe, text } = abandonAdvice(bin, p, UUID, process.env, 30000); return { safe, text }; };
const KEEP = 'hb does not save these: copy them out of that worktree, do not commit them by hand, before you run the command, because workflow abandon deletes them with it.';
const listed = (wt, files) => `Uncommitted in the run's worktree ${wt} (${files.length} file${files.length === 1 ? '' : 's'}): ${files.join(', ')}. ${KEEP}`;

beforeEach(() => {
  resetStandInDirectory(fs, STATE);
  claim({ claim: { paths: ['src/'], branch: 'hb/task/DH-7' } });
  fs.rmSync(RUNS_FILE, { force: true });
  fs.rmSync(ARTIFACTS, { recursive: true, force: true });
  // Each case starts from the same claimed branch, so a commit an earlier case delivered reaches neither this one nor
  // the divergence helper.
  const taskwt = path.join(root, 'task-wt');
  spawnSync('git', ['worktree', 'remove', '--force', taskwt], { cwd: repo, windowsHide: true });
  fs.rmSync(taskwt, { recursive: true, force: true });
  sh(repo, 'branch', '-f', 'hb/task/DH-7', 'main');
  sh(repo, 'push', '-q', '--force', 'origin', 'hb/task/DH-7');
  runs();
});

describe('abandonAdvice for a hornbook-task run', () => {
  test('edits inside the claim become a checkpoint on the run branch; edits outside stay and are named with the worktree path', () => {
    const { wt, branch } = worktree({ 'src/a.txt': 'changed\n', 'src/new.txt': 'new\n', 'notes.txt': 'outside\n', 'docs/guide.md': 'outside too\n' });
    prove(branch);
    runs(taskRun(wt));
    const before = head(wt);
    const { safe, text } = advise();
    const commit = head(wt);
    assert.notEqual(commit, before);
    assert.equal(sh(repo, 'rev-parse', branch), commit, 'the checkpoint is on the run branch');
    assert.equal(sh(wt, 'log', '-1', '--format=%s'), `hb checkpoint: uncommitted work of run ${UUID}`);
    assert.deepEqual(sh(wt, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['src/a.txt', 'src/new.txt']);
    assert.deepEqual(dirty(wt), ['docs/guide.md', 'notes.txt']);
    assert.equal(safe, false);
    assert.equal(text, `hb committed the run's uncommitted work as ${commit} on branch ${branch}. ${delivered(commitLine(commit))} ${listed(wt, ['docs/guide.md', 'notes.txt'])} ${EFFECT}`);
  });

  test('edits only inside the claim leave nothing to lose: safe, with the commit and the sentence', () => {
    const { wt, branch } = worktree({ 'src/a.txt': 'changed\n' });
    prove(branch);
    runs(taskRun(wt));
    const { safe, text } = advise();
    assert.equal(safe, true);
    assert.deepEqual(dirty(wt), []);
    assert.equal(text, `hb committed the run's uncommitted work as ${head(wt)} on branch ${branch}. ${delivered(commitLine(head(wt)))} ${EFFECT}`);
  });

  test('a released claim commits nothing: every file is listed with the reason', () => {
    claim({ claim: null });
    const { wt } = worktree({ 'src/a.txt': 'changed\n', 'notes.txt': 'outside\n' });
    runs(taskRun(wt));
    const before = head(wt);
    const { safe, text } = advise();
    assert.equal(head(wt), before);
    assert.equal(safe, false);
    assert.equal(text, `hb made no checkpoint; uncommitted work was not committed: only changes outside the task's paths are there. ${listed(wt, ['src/a.txt', 'notes.txt'])} ${EFFECT}`);
  });

  test('a changed harness surface commits nothing, even inside the claim', () => {
    const { wt } = worktree({ 'src/a.txt': 'changed\n', '.archon/workflows/hornbook/x.yaml': 'name: x\n' });
    runs(taskRun(wt));
    const before = head(wt);
    const { safe, text } = advise();
    assert.equal(head(wt), before);
    assert.equal(safe, false);
    assert.match(text, /hb made no checkpoint; uncommitted work was not committed: the run changed a harness surface\./);
    assert.deepEqual(dirty(wt), ['.archon/workflows/hornbook/x.yaml', 'src/a.txt']);
    assert.match(text, /Uncommitted in the run's worktree .* \(2 files\): src\/a\.txt, \.archon\/workflows\/hornbook\/x\.yaml\./);
  });

  test('a surface that cannot be read counts as changed', () => {
    const { wt } = worktree({ 'src/a.txt': 'changed\n', '.harness/ledger.json': '{not json' });
    runs(taskRun(wt));
    const before = head(wt);
    const { safe, text } = advise();
    assert.equal(head(wt), before);
    assert.equal(safe, false);
    assert.match(text, /the run changed a harness surface/);
  });

  test('a run whose message names no task is not checkpointed, its files are listed, and it is unsafe while any remain', () => {
    const { wt } = worktree({ 'src/a.txt': 'changed\n' });
    runs(taskRun(wt, { user_message: 'build it' }));
    const before = head(wt);
    const { safe, text } = advise();
    assert.equal(head(wt), before);
    assert.equal(safe, false);
    assert.equal(text, `The run's message names no task, so hb could not tell which files its claim covers and saved nothing. ${listed(wt, ['src/a.txt'])} ${EFFECT}`);
    sh(wt, 'checkout', '-q', '--', 'src/a.txt');
    assert.deepEqual(advise(), { safe: true, text: EFFECT });
  });

  test('a clean worktree, a gone worktree and a run without a folder are safe and say only what abandon does', () => {
    const { wt, branch } = worktree();
    provenance(branch);
    runs(taskRun(wt));
    assert.deepEqual(advise(), { safe: true, text: EFFECT });
    runs(taskRun(path.join(root, 'no-such-folder')));
    assert.deepEqual(advise(), { safe: true, text: EFFECT });
    runs(taskRun(undefined));
    assert.deepEqual(advise(), { safe: true, text: EFFECT });
  });

  describe('the run branch\'s commits', () => {
    test('delivers an undelivered commit before it advises abandon', () => {
      const { wt, branch } = worktree();
      write(wt, 'src/a.txt', 'finished\n');
      sh(wt, 'add', 'src/a.txt');
      sh(wt, 'commit', '-qm', 'the finished step');
      const line = commitLine('HEAD', wt);
      prove(branch);
      runs(taskRun(wt));
      const { safe, text } = advise();
      assert.deepEqual(dirty(wt), [], 'the worktree was already clean');
      assert.equal(sh(repo, 'rev-parse', 'refs/remotes/origin/hb/task/DH-7'), head(wt), 'the commit is on the task branch');
      assert.equal(safe, true);
      assert.equal(text, `${delivered(line)} ${EFFECT}`);
    });

    test('names the commits it cannot deliver', () => {
      diverge();
      const { wt, branch } = worktree();
      write(wt, 'src/a.txt', 'finished\n');
      sh(wt, 'add', 'src/a.txt');
      sh(wt, 'commit', '-qm', 'the run commit');
      const line = commitLine('HEAD', wt);
      prove(branch);
      runs(taskRun(wt));
      const { safe, text } = advise();
      assert.equal(safe, false);
      assert.match(text, new RegExp(`^hb could not deliver the run branch's commits to hb/task/DH-7: origin hb/task/DH-7 is at [0-9a-f]+, which is not an ancestor of run head [0-9a-f]+; not pushed\\. hb/task/DH-7 lacks: ${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\. ${EFFECT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
      assert.equal(sh(repo, 'rev-parse', 'refs/remotes/origin/hb/task/DH-7') === head(wt), false, 'nothing was delivered');
    });

    test('a gone worktree reads the run branch from the provenance and delivers it', () => {
      const { wt, branch } = worktree();
      write(wt, 'src/a.txt', 'finished\n');
      sh(wt, 'add', 'src/a.txt');
      sh(wt, 'commit', '-qm', 'the finished step');
      const line = commitLine('HEAD', wt);
      const commit = head(wt);
      provenance(branch);
      prove(branch);
      sh(repo, 'worktree', 'remove', '--force', wt);
      runs(taskRun(wt));
      const { safe, text } = advise();
      assert.equal(sh(repo, 'rev-parse', 'refs/remotes/origin/hb/task/DH-7'), commit, 'the provenance named the delivered branch');
      assert.equal(safe, true);
      assert.equal(text, `${delivered(line)} ${EFFECT}`);
    });

    test('a run branch that cannot be read is unsafe and named', () => {
      const { wt, branch } = worktree();
      provenance(branch);
      sh(repo, 'worktree', 'remove', '--force', wt);
      sh(repo, 'branch', '-D', branch);
      runs(taskRun(wt));
      const { safe, text } = advise();
      assert.equal(safe, false);
      assert.equal(text, `hb could not read the run branch ${branch}, so it cannot tell which commits hb/task/DH-7 lacks. ${EFFECT}`);
    });
  });

  test('a run of another workflow gets no checkpoint; what its worktree holds is named and holds it (DH-2995)', () => {
    const { wt } = worktree({ 'src/a.txt': 'changed\n', 'notes.txt': 'outside\n' });
    runs(taskRun(wt, { workflow_name: 'hornbook-groom' }));
    const before = head(wt);
    assert.deepEqual(advise(), { safe: false, text: `${listed(wt, ['src/a.txt', 'notes.txt'])} ${EFFECT}` });
    assert.equal(head(wt), before);
    assert.deepEqual(dirty(wt), ['notes.txt', 'src/a.txt']);
  });

  describe('what cannot be read is unsafe and named', () => {
    test('a task script that fails: nothing is committed, the files are still listed', () => {
      flag('task.fail');
      const { wt } = worktree({ 'src/a.txt': 'changed\n' });
      runs(taskRun(wt));
      const before = head(wt);
      const { safe, text } = advise();
      assert.equal(head(wt), before);
      assert.equal(safe, false);
      assert.match(text, /^hb could not read task DH-7's claim \(task status: the ledger cannot be read\), so it saved nothing\. Uncommitted in the run's worktree .* \(1 file\): src\/a\.txt\./);
      assert.ok(text.endsWith(EFFECT));
    });

    test('a task script that fails leaves even a clean worktree unsafe', () => {
      flag('task.fail');
      const { wt } = worktree();
      runs(taskRun(wt));
      assert.equal(advise().safe, false);
    });

    test('a git status that fails', () => {
      const { wt } = worktree({ 'src/a.txt': 'changed\n' });
      runs(taskRun(wt));
      fs.writeFileSync(path.resolve(wt, sh(wt, 'rev-parse', '--git-path', 'index')), 'not an index');
      const before = head(wt);
      const { safe, text } = advise();
      assert.equal(head(wt), before);
      assert.equal(safe, false);
      assert.match(text, new RegExp(`hb could not read the git status of the run's worktree ${wt.replace(/[.\\]/g, '\\$&')}, so it cannot tell what is uncommitted\\. ${EFFECT.replace(/[.']/g, '\\$&')}$`));
    });

    test('a run that Archon cannot give', () => {
      flag('get.fail-verbose');
      const { wt } = worktree({ 'src/a.txt': 'changed\n' });
      runs(taskRun(wt));
      assert.deepEqual(advise(), { safe: false, text: `hb could not read run ${UUID} from Archon, so it cannot tell whether its worktree holds uncommitted files. ${EFFECT}` });
      assert.deepEqual(dirty(wt), ['src/a.txt']);
    });
  });

  describe('the text is bounded', () => {
    test('30 undelivered commits: the first 20 are named, the rest counted, all within 4000 characters', () => {
      diverge();
      const { wt, branch } = worktree();
      for (let i = 0; i < 30; i += 1) {
        write(wt, `src/c${String(i).padStart(2, '0')}.txt`, `${i}\n`);
        sh(wt, 'add', `src/c${String(i).padStart(2, '0')}.txt`);
        sh(wt, 'commit', '-qm', `commit ${String(i).padStart(2, '0')} ${'x'.repeat(150)}`);
      }
      prove(branch);
      runs(taskRun(wt));
      const { safe, text } = advise();
      assert.equal(safe, false);
      assert.equal(text.length <= 4000, true);
      assert.match(text, /and 10 more/);
    });

    test('30 left-over files: the first 20 are named and the rest counted', () => {
      const names = Array.from({ length: 30 }, (_, i) => `extra/f${String(i + 1).padStart(2, '0')}.txt`);
      const { wt } = worktree(Object.fromEntries(names.map((n) => [n, 'x\n'])));
      runs(taskRun(wt));
      const { safe, text } = advise();
      assert.equal(safe, false);
      assert.equal(text, `hb made no checkpoint; uncommitted work was not committed: only changes outside the task's paths are there. Uncommitted in the run's worktree ${wt} (30 files): ${names.slice(0, 20).join(', ')}, and 10 more. ${KEEP} ${EFFECT}`);
    });

    test('very long names are cut to 4000 characters in all, the Archon sentence whole', () => {
      const names = Array.from({ length: 25 }, (_, i) => `extra/${String(i).padStart(2, '0')}-${'n'.repeat(200)}`);
      const { wt } = worktree(Object.fromEntries(names.map((n) => [n, 'x\n'])));
      runs(taskRun(wt));
      const { safe, text } = advise();
      assert.equal(safe, false);
      assert.equal(text.length, 4000);
      assert.ok(text.endsWith(`…. ${KEEP} ${EFFECT}`));
      assert.match(text, /\(25 files\): extra\/00-n+, extra\/01-/);
    });
  });
});

describe('cancelRun', () => {
  const abandon = () => cancelRun(bin, p, UUID, process.env, 30000);

  const explicit = () => cancelRun(bin, p, UUID, process.env, 30000, { explicit: true });

  test('explicit cancel delivers a paused build checkpoint before abandon removes the worktree', () => {
    flag('cancel.keep', 'capture.task');
    const { wt, branch } = worktree({ 'src/a.txt': 'paused edit\n' });
    prove(branch);
    runs(taskRun(wt, { status: 'paused' }));
    assert.deepEqual(explicit(), { status: 'cancelled', text: delivered(commitLine(branch)) });
    assert.equal(fs.readFileSync(path.join(STATE, 'capture.task'), 'utf8'), 'paused edit\n');
    assert.ok(!fs.existsSync(wt));
  });

  for (const workflow_name of ['hornbook-task', 'hornbook-groom']) {
    test(`explicit cancel keeps a dirty paused ${workflow_name} and names the file`, () => {
      flag('cancel.keep');
      const { wt, branch } = worktree({ 'notes.txt': 'outside\n' });
      if (workflow_name === 'hornbook-task') prove(branch);
      runs(taskRun(wt, { status: 'paused', workflow_name }));
      const result = explicit();
      assert.equal(result.status, 'paused');
      assert.ok(result.text.includes(listed(wt, ['notes.txt'])), result.text);
      assert.ok(!subs().includes('abandon'));
      assert.deepEqual(dirty(wt), ['notes.txt']);
    });
  }

  test('explicit cancel keeps a paused groom when git status fails', () => {
    flag('cancel.keep');
    const { wt } = worktree();
    runs(taskRun(wt, { status: 'paused', workflow_name: 'hornbook-groom' }));
    fs.writeFileSync(path.resolve(wt, sh(wt, 'rev-parse', '--git-path', 'index')), 'not an index');
    assert.match(explicit().text, /could not read the git status/);
    assert.ok(!subs().includes('abandon'));
  });

  test('only explicit cancel tries abandon on pause and keeps advice if still paused', () => {
    flag('cancel.keep', 'abandon.keep');
    runs(taskRun(worktree().wt, { status: 'paused', workflow_name: 'hornbook-groom' }));
    assert.deepEqual(abandon(), { status: 'paused', text: '' });
    assert.deepEqual(subs(), ['get', 'cancel', 'get']);
    assert.deepEqual(explicit(), { status: 'paused', text: EFFECT });
    assert.deepEqual(subs().slice(3), ['get', 'cancel', 'get', 'get --verbose', 'abandon', 'get']);
  });

  test('an engine that refuses to cancel a paused run still abandons it on an explicit cancel', () => {
    const { wt, branch } = worktree({ 'src/a.txt': 'paused edit\n' });
    prove(branch);
    runs(taskRun(wt, { status: 'paused' }));
    const cancel = (options) => cancelRun(operatorBin, p, UUID, process.env, 30000, options);
    // No person asked: the refusal is the answer and the run stays as it is.
    const refused = cancel();
    assert.equal(refused.status, 'paused');
    assert.match(refused.text, /^Archon refused: not_running/);
    assert.ok(!subs().includes('abandon'));
    assert.deepEqual(dirty(wt), ['src/a.txt']);
    assert.deepEqual(cancel({ explicit: true }), { status: 'cancelled', text: delivered(commitLine(branch)) });
    assert.ok(!fs.existsSync(wt));
  });

  // Cancels under Archon 0.20 that answer these refusal codes in turn: the result, the waits hb asked for and the stops it sent.
  function refusedCancel(...codes) {
    flag('cli.020');
    fs.writeFileSync(path.join(STATE, 'cancel.codes'), JSON.stringify(codes));
    const waits = [];
    const result = cancelRun(operatorBin, p, UUID, process.env, 30000, { wait: (ms) => waits.push(ms) });
    const stops = fs.readFileSync(path.join(STATE, 'operator.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)[1]).filter((verb) => verb !== 'get');
    return { result, waits, stops };
  }

  test('a cancel asks again and gives up a build whose process is gone, its edits on the task branch', () => {
    const { wt, branch } = worktree({ 'src/a.txt': 'unsaved edit\n' });
    prove(branch);
    runs(taskRun(wt));
    const { result, waits, stops } = refusedCancel('not_stopped', 'no_owner_answered');
    assert.deepEqual(result, { status: 'cancelled', text: delivered(commitLine(branch)) });
    assert.deepEqual(waits, [2000]);
    assert.deepEqual(stops, ['cancel', 'cancel', 'abandon']);
    assert.equal(sh(origin, 'show', 'hb/task/DH-7:src/a.txt'), 'unsaved edit');
    assert.ok(!fs.existsSync(wt));
  });

  test('a cancel keeps a running groom with an unsaved file and names the file', () => {
    const { wt } = worktree({ 'notes.txt': 'outside\n' });
    runs(taskRun(wt, { workflow_name: 'hornbook-groom' }));
    const { result, waits, stops } = refusedCancel('no_owner_answered');
    assert.equal(result.status, 'running');
    assert.ok(result.text.includes(listed(wt, ['notes.txt'])), result.text);
    assert.deepEqual(waits, []);
    assert.deepEqual(stops, ['cancel']);
    assert.deepEqual(dirty(wt), ['notes.txt']);
  });

  test('checkpoints before it abandons, and the branch keeps the work after the worktree is gone', () => {
    flag('cancel.keep');
    const { wt, branch } = worktree({ 'src/a.txt': 'changed\n', 'src/new.txt': 'new\n' });
    prove(branch);
    runs(taskRun(wt));
    assert.deepEqual(abandon(), { status: 'cancelled', text: delivered(commitLine(branch)) });
    assert.deepEqual(subs(), ['get', 'cancel', 'get', 'get --verbose', 'abandon', 'get']);
    assert.ok(!fs.existsSync(wt), 'the stand-in abandon removed the worktree, as Archon 0.14.0 does');
    assert.equal(sh(repo, 'log', '-1', '--format=%s', branch), `hb checkpoint: uncommitted work of run ${UUID}`);
    assert.equal(sh(repo, 'show', `${branch}:src/a.txt`), 'changed');
    assert.equal(sh(repo, 'show', `${branch}:src/new.txt`), 'new');
  });

  test('does not call abandon while files stay uncommitted: the run stays active and the text names them', () => {
    flag('cancel.keep');
    const { wt, branch } = worktree({ 'src/a.txt': 'changed\n', 'notes.txt': 'outside\n' });
    prove(branch);
    runs(taskRun(wt));
    const r = abandon();
    assert.equal(r.status, 'running');
    assert.equal(r.text, `hb committed the run's uncommitted work as ${head(wt)} on branch ${branch}. ${delivered(commitLine(head(wt)))} ${listed(wt, ['notes.txt'])} ${EFFECT}`);
    assert.deepEqual(subs(), ['get', 'cancel', 'get', 'get --verbose']);
    assert.deepEqual(dirty(wt), ['notes.txt']);
    assert.equal(fs.readFileSync(path.join(wt, 'notes.txt'), 'utf8'), 'outside\n');
  });

  test('does not call abandon when the run cannot be read', () => {
    flag('cancel.keep', 'get.fail-verbose');
    const { wt } = worktree({ 'src/a.txt': 'changed\n' });
    runs(taskRun(wt));
    const r = abandon();
    assert.equal(r.status, 'running');
    assert.match(r.text, /^hb could not read run abcdef01-2345-4789-abcd-ef0123456789 from Archon/);
    assert.ok(!subs().includes('abandon'));
    assert.deepEqual(dirty(wt), ['src/a.txt']);
  });

  test('a run that is no longer active after the cancel is not read, checkpointed or abandoned', () => {
    const { wt } = worktree({ 'src/a.txt': 'changed\n' });
    runs(taskRun(wt, { status: 'cancelled' }));
    const before = head(wt);
    assert.deepEqual(abandon(), { status: 'cancelled', text: '' });
    assert.deepEqual(subs(), ['get', 'cancel', 'get']);
    assert.equal(head(wt), before);
  });

  test('another workflow still active after the cancel is abandoned only once its worktree holds nothing unsaved (DH-2995)', () => {
    flag('cancel.keep');
    const { wt } = worktree({ 'notes.txt': 'outside\n' });
    runs(taskRun(wt, { workflow_name: 'hornbook-groom' }));
    assert.deepEqual(abandon(), { status: 'running', text: `${listed(wt, ['notes.txt'])} ${EFFECT}` });
    assert.deepEqual(subs(), ['get', 'cancel', 'get', 'get --verbose']);
    assert.ok(fs.existsSync(path.join(wt, 'notes.txt')));
    resetStandInDirectory(fs, STATE);
    flag('cancel.keep');
    fs.rmSync(path.join(wt, 'notes.txt'));
    runs(taskRun(wt, { workflow_name: 'hornbook-groom' }));
    assert.deepEqual(abandon(), { status: 'cancelled', text: '' });
    assert.deepEqual(subs(), ['get', 'cancel', 'get', 'get --verbose', 'abandon', 'get']);
  });

  test('a run still active after the abandon reports the text with it', () => {
    flag('cancel.keep', 'abandon.keep');
    const { wt } = worktree();
    runs(taskRun(wt));
    assert.deepEqual(abandon(), { status: 'running', text: EFFECT });
    assert.deepEqual(subs(), ['get', 'cancel', 'get', 'get --verbose', 'abandon', 'get']);
  });

  test('delivers before it cancels', () => {
    flag('cancel.succeeds');
    const { wt, branch } = worktree();
    write(wt, 'src/a.txt', 'finished\n');
    sh(wt, 'add', 'src/a.txt');
    sh(wt, 'commit', '-qm', 'the finished step');
    const line = commitLine('HEAD', wt);
    prove(branch);
    runs(taskRun(wt));
    const r = abandon();
    assert.equal(r.status, 'cancelled');
    assert.equal(sh(repo, 'rev-parse', 'refs/remotes/origin/hb/task/DH-7'), head(wt), 'the task branch holds the run commit when the cancel is reported');
    assert.equal(r.text, delivered(line));
    assert.deepEqual(subs(), ['get', 'cancel', 'get']);
  });

  test('still cancels when delivery fails', () => {
    flag('cancel.succeeds');
    diverge();
    const { wt, branch } = worktree();
    write(wt, 'src/a.txt', 'finished\n');
    sh(wt, 'add', 'src/a.txt');
    sh(wt, 'commit', '-qm', 'the run commit');
    const line = commitLine('HEAD', wt);
    prove(branch);
    runs(taskRun(wt));
    const r = abandon();
    assert.equal(r.status, 'cancelled');
    assert.match(r.text, new RegExp(`^hb could not deliver the run branch's commits to hb/task/DH-7: .*; not pushed\\. hb/task/DH-7 lacks: ${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.$`));
  });
});

describe('the messages that give the abandon command', () => {
  test('hb run --wait on a stale run: the checkpoint, the files left and the sentence follow the existing wording', async () => {
    const { wt, branch } = worktree({ 'src/a.txt': 'changed\n', 'notes.txt': 'outside\n' });
    prove(branch);
    runs(taskRun(wt));
    const r = await waitRun(p, UUID, 'claude:wait', { signals: new EventEmitter(), readMs: 30000, lineMs: 50, say: () => {} });
    assert.equal(r.verdict, 'stale');
    assert.equal(r.exitCode, 1);
    assert.equal(r.message, `hb: run ${UUID} (hornbook-task) is marked running but its owner, process ${DEAD_PID} on this machine, has gone; go on with it: hb run --resume ${UUID} --as <claimant>; or release it with: ${engineCommand(bin)} workflow abandon ${UUID}. hb committed the run's uncommitted work as ${head(wt)} on branch ${branch}. ${delivered(commitLine(head(wt)))} ${listed(wt, ['notes.txt'])} ${EFFECT}`);
    assert.ok(!subs().includes('abandon'), 'a wait releases nothing');
  });

  test('a stale run is delivered before the launch preflight refuses, so the launch reads the delivered base', () => {
    const { wt, branch } = worktree();
    write(wt, 'src/a.txt', 'finished\n');
    sh(wt, 'add', 'src/a.txt');
    sh(wt, 'commit', '-qm', 'the finished step');
    const commit = head(wt);
    prove(branch);
    runs(taskRun(wt));
    const said = [];
    const log = console.error;
    console.error = (m) => said.push(String(m));
    try {
      // No --as: preflight refuses before any Archon call, after the stale warning has already delivered.
      assert.throws(() => prepareRun(p, 'hornbook-selftest', 'x', { noWorktree: true, task: 'DH-7' }), /name who runs this with --as/);
    } finally { console.error = log; }
    assert.ok(said.some((m) => /marked running/.test(m)), said.join('\n'));
    assert.equal(sh(repo, 'rev-parse', 'refs/remotes/origin/hb/task/DH-7'), commit, 'the stale run was delivered before the refusal');
  });

  test('the stale warning at the start of hb run says the same', () => {
    const { wt, branch } = worktree({ 'src/a.txt': 'changed\n' });
    prove(branch);
    runs(taskRun(wt));
    const said = [];
    const log = console.error;
    console.error = (m) => said.push(String(m));
    try { prepareRun(p, 'hornbook-selftest', 'x', { noWorktree: true }); } finally { console.error = log; }
    assert.deepEqual(said.filter((m) => /marked running/.test(m)), [`hb: run ${UUID} (hornbook-task) is marked running but its owner, process ${DEAD_PID} on this machine, has gone; go on with it: hb run --resume ${UUID} --as <claimant>; or release it with: ${engineCommand(bin)} workflow abandon ${UUID}. hb committed the run's uncommitted work as ${head(wt)} on branch ${branch}. ${delivered(commitLine(head(wt)))} ${EFFECT}`]);
  });
});

// DH-2790: nobody listens on the run's socket any more, so hb run --cancel gives the paused run up itself.
describe('hb run --cancel on a paused run whose supervisor has ended', () => {
  const base = process.env.ARCHON_HOME;
  before(() => { process.env.ARCHON_HOME = path.join(root, 'archon-home'); });
  after(() => { if (base === undefined) delete process.env.ARCHON_HOME; else process.env.ARCHON_HOME = base; });
  beforeEach(() => flag('cancel.keep'));
  const started = (extra = {}) => fs.appendFileSync(RUNS_FILE, JSON.stringify({ launch: 'gone', run: UUID, host: os.hostname(), token: randomBytes(12).toString('hex'), ...extra }) + '\n');
  const cancel = () => cancelDetached(p, UUID, { actor: 'claude:coord' });
  const refusal = () => cancel().then((r) => assert.fail(`the run was given up: ${JSON.stringify(r)}`), (e) => e.message);
  const givenUpBy = () => fs.readFileSync(RUNS_FILE, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.cancelLaunch).map((l) => [l.run, l.cancelLaunch, l.cancelledBy]);

  test('a paused build whose supervisor has ended is given up, its edits on the task branch', async () => {
    const { wt, branch } = worktree({ 'src/a.txt': 'paused edit\n' });
    prove(branch);
    started();
    runs(taskRun(wt, { status: 'paused' }));
    const answer = await cancel();
    assert.equal(answer.status, 'cancelled');
    assert.equal(answer.text, delivered(commitLine(branch)));
    assert.equal(sh(origin, 'show', 'hb/task/DH-7:src/a.txt'), 'paused edit');
    assert.ok(!fs.existsSync(wt));
    assert.deepEqual(givenUpBy(), [[UUID, 'gone', 'claude:coord']]);
  });

  test('a paused build with a file outside its claim stays paused, and the answer names the file and what to do', async () => {
    const { wt, branch } = worktree({ 'src/a.txt': 'paused edit\n', 'notes.txt': 'outside\n' });
    prove(branch);
    started();
    runs(taskRun(wt, { status: 'paused' }));
    const message = await refusal();
    assert.ok(message.includes(listed(wt, ['notes.txt'])), message);
    assert.ok(message.includes(`workflow abandon ${UUID}`), message);
    assert.equal(message.split(EFFECT).length, 2, `what abandon does is said once: ${message}`);
    assert.equal(fs.readFileSync(path.join(wt, 'notes.txt'), 'utf8'), 'outside\n');
    assert.ok(!subs().includes('abandon'));
    assert.deepEqual(givenUpBy(), []);
  });

  test('a paused groom with a clean worktree is given up', async () => {
    const { wt } = worktree();
    started();
    runs(taskRun(wt, { status: 'paused', workflow_name: 'hornbook-groom' }));
    assert.equal((await cancel()).status, 'cancelled');
    assert.deepEqual(givenUpBy(), [[UUID, 'gone', 'claude:coord']]);
  });

  test('a run another hb command holds and sets running is waited for and left alone', async () => {
    const { wt, branch } = worktree();
    prove(branch);
    started();
    runs(taskRun(wt, { status: 'paused' }));
    // The holder lets go only after the cancel has read the run as paused.
    const held = withRecordLock(p, UUID, async () => {
      while (!subs().includes('get')) await delay(20);
      runs(taskRun(wt, { metadata: { execution_owner: { host: os.hostname(), pid: process.pid } } }));
    });
    await refusal();
    await held;
    assert.deepEqual(subs().filter((s) => s === 'cancel' || s === 'abandon'), []);
    assert.ok(fs.existsSync(wt));
    assert.deepEqual(givenUpBy(), []);
  });

  test('a paused run started on another computer is not touched', async () => {
    const { wt, branch } = worktree({ 'src/a.txt': 'paused edit\n' });
    prove(branch);
    started({ host: 'another-computer' });
    runs(taskRun(wt, { status: 'paused' }));
    assert.match(await refusal(), /^supervisor ownership is missing, ambiguous or remote/);
    assert.deepEqual(subs().filter((s) => s === 'cancel' || s === 'abandon'), []);
    assert.deepEqual(dirty(wt), ['src/a.txt']);
  });
});

// hb run --cancel prints what the supervisor answers: its text follows the message for a run still active, as a bounded string.
describe('the supervisor answer of hb run --cancel', () => {
  async function answer(t, reply, confirmed = false) {
    const token = randomBytes(12).toString('hex');
    const address = localSocket(token, { bind: true });
    const fake = net.createServer((socket) => { socket.on('data', (data) => {
      const { challenge } = JSON.parse(String(data));
      socket.end(JSON.stringify({ ...reply, proof: createHmac('sha256', token).update(`${challenge}:${reply.status}`).digest('hex') }));
    }); });
    await new Promise((resolve, reject) => { fake.once('error', reject); fake.listen(address, resolve); });
    t.after(() => fake.close());
    fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify({ launch: 'owned', run: UUID, host: os.hostname(), token }) + '\n');
    t.after(() => fs.rmSync(path.join(p, '.harness/runs.jsonl'), { force: true }));
    const result = cancelDetached(p, UUID);
    return confirmed ? result : result.then(() => assert.fail('an active run is not a confirmed cancellation'), (e) => e.message);
  }
  const base = `cannot confirm supervisor cancellation: Archon reports running; process cleanup unconfirmed; to look for leftovers run: ps -eo pid,ppid,etime,args; check run ${UUID}`;
  const cleanup = 'process cleanup unconfirmed; to look for leftovers run: ps -eo pid,ppid,etime,args';

  test('the text follows the message', async (t) => {
    assert.equal(await answer(t, { status: 'running', cleanup, text: `Uncommitted in the run's worktree /w (1 file): a. ${KEEP} ${EFFECT}` }), `${base}. Uncommitted in the run's worktree /w (1 file): a. ${KEEP} ${EFFECT}`);
  });

  test('an empty text adds nothing, and so does a text that is not a string of at most 4000 characters', async (t) => {
    assert.equal(await answer(t, { status: 'running', cleanup, text: '' }), base);
    assert.equal(await answer(t, { status: 'running', cleanup }), base);
    assert.equal(await answer(t, { status: 'running', cleanup, text: ['x'] }), base);
    assert.equal(await answer(t, { status: 'running', cleanup, text: 'x'.repeat(4001) }), base);
    assert.equal(await answer(t, { status: 'running', cleanup, text: 'x'.repeat(4000) }), `${base}. ${'x'.repeat(4000)}`);
  });

  test('a confirmed cancellation carries the delivery note, and an empty one adds nothing', async (t) => {
    const note = 'hb delivered the run branch\'s commits to hb/task/DH-7: abc1234 the finished step.';
    assert.deepEqual(await answer(t, { status: 'cancelled', cleanup, text: note }, true), { run: UUID, status: 'cancelled', cleanup, text: note });
    assert.deepEqual(await answer(t, { status: 'cancelled', cleanup, text: '' }, true), { run: UUID, status: 'cancelled', cleanup });
  });
});
