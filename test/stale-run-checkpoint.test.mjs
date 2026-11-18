// DH-934: before hb names or runs `workflow abandon` on a run Archon reports active, a harness-task run's uncommitted edits
// are committed as a checkpoint on the run's own branch, what stays unsaved is listed, and the abandon is skipped unless
// the worktree is gone or clean. Archon 0.14.0 abandon removes the worktree with its uncommitted files and keeps the branch.
// A temporary git repository with real worktrees, the Archon stand-in, and a task script that answers one status call; the
// stand-in's abandon removes the worktree as Archon 0.14.0 does, so a wrong order would lose the edits.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHmac, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { publishStandInState, resetStandInDirectory, standInSource } from './archon-stand-in.mjs';
import { DEAD_PID, installDeadPid } from './dead-pid.mjs';
import { abandonAdvice, cancelRun, prepareRun, waitRun } from '../src/archon.mjs';
import { cancelDetached } from '../src/detach.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const EFFECT = 'Archon 0.14.0 workflow abandon removes the run\'s worktree with any uncommitted files and keeps its branch.';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'stale-run-checkpoint-'));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const repo = path.join(root, 'repo');
const STATE = path.join(root, 'state');
const bin = path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath));
const plat = `${process.platform}-${process.arch}`;

const sh = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (dir, rel, data) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };

// The project hb runs in: an active release with the stand-in Archon, and a task script that answers `status DH-7`.
fs.mkdirSync(path.dirname(bin), { recursive: true });
fs.copyFileSync(process.execPath, bin);
fs.mkdirSync(path.join(p, '.harness/releases/test'), { recursive: true });
fs.mkdirSync(path.join(p, '.harness/bin'), { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
sh(root, 'init', '-q', '-b', 'main', p);
const rel = path.join(p, '.harness/releases/test');
const gates = { 'harness-selftest': ['x'] };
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

// The repository the run branches live in: three tracked files, two of them under src/.
sh(root, 'init', '-q', '-b', 'main', repo);
sh(repo, 'config', 'user.name', 'Test');
sh(repo, 'config', 'user.email', 'test@example.invalid');
write(repo, 'src/a.txt', 'a\n');
write(repo, 'src/b.txt', 'b\n');
write(repo, 'docs/guide.md', 'guide\n');
sh(repo, 'add', '.');
sh(repo, 'commit', '-qm', 'init');

// The stand-in, with two additions: `get --verbose` fails on get.fail-verbose, and abandon removes the run's worktree with
// its uncommitted files and keeps the branch, as Archon 0.14.0 does.
const PRELUDE = `(() => {
  const fs = require('fs'), path = require('path');
  if (!/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) return;
  const [sub, id] = process.argv.slice(2);
  const has = (n) => fs.existsSync(path.join(${JSON.stringify(STATE)}, n));
  if (sub === 'get' && process.argv.includes('--verbose') && has('get.fail-verbose')) process.exit(1);
  if (sub === 'abandon' && !has('abandon.keep')) {
    const run = JSON.parse(fs.readFileSync(path.join(${JSON.stringify(STATE)}, 'state.json'), 'utf8')).runs.find((r) => r.id === id);
    if (run?.working_path) require('child_process').spawnSync('git', ['worktree', 'remove', '--force', run.working_path], { cwd: ${JSON.stringify(repo)} });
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
// A run Archon shows as running whose owner has gone, working in `wt`.
const taskRun = (wt, extra = {}) => ({ id: UUID, workflow_name: 'harness-task', status: 'running', user_message: 'Backlog task DH-7 build it', working_path: wt,
  metadata: { execution_owner: { host: os.hostname(), pid: DEAD_PID } }, transcript_path: path.join(root, 'logs', `${UUID}.jsonl`), ...extra });
const runs = (...list) => publishStandInState(fs, STATE, { runs: list });

// A worktree on a new hb/harness-task-<n> branch with the given edits, as a builder leaves it.
let counter = 0;
function worktree(edits = {}) {
  counter += 1;
  const branch = `hb/harness-task-${counter}`;
  const wt = path.join(root, `wt-${counter}`);
  sh(repo, 'worktree', 'add', '-q', '-b', branch, wt);
  for (const [name, data] of Object.entries(edits)) write(wt, name, data);
  return { wt, branch };
}
const head = (wt) => sh(wt, 'rev-parse', 'HEAD');
// The porcelain status of a worktree as sorted file names (the command's output is trimmed, which can eat the first line's space).
const dirty = (wt) => sh(wt, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).map((l) => l.replace(/^\s*\S+ /, '')).sort();
const advise = () => abandonAdvice(bin, p, UUID, process.env, 30000);
const listed = (wt, files) => `${files.length} uncommitted file${files.length === 1 ? '' : 's'} stay in the run's worktree ${wt}: ${files.join(', ')}. They are not saved: copy them out of that worktree, do not commit them by hand, before you run the command, because workflow abandon deletes them with it.`;

beforeEach(() => {
  resetStandInDirectory(fs, STATE);
  claim({ claim: { paths: ['src/'] } });
  runs();
});

describe('abandonAdvice for a harness-task run', () => {
  test('edits inside the claim become a checkpoint on the run branch; edits outside stay and are named with the worktree path', () => {
    const { wt, branch } = worktree({ 'src/a.txt': 'changed\n', 'src/new.txt': 'new\n', 'notes.txt': 'outside\n', 'docs/guide.md': 'outside too\n' });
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
    assert.equal(text, `hb committed the run's uncommitted work as ${commit} on branch ${branch}. ${listed(wt, ['docs/guide.md', 'notes.txt'])} ${EFFECT}`);
  });

  test('edits only inside the claim leave nothing to lose: safe, with the commit and the sentence', () => {
    const { wt, branch } = worktree({ 'src/a.txt': 'changed\n' });
    runs(taskRun(wt));
    const { safe, text } = advise();
    assert.equal(safe, true);
    assert.deepEqual(dirty(wt), []);
    assert.equal(text, `hb committed the run's uncommitted work as ${head(wt)} on branch ${branch}. ${EFFECT}`);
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
    const { wt } = worktree({ 'src/a.txt': 'changed\n', '.archon/workflows/harness/x.yaml': 'name: x\n' });
    runs(taskRun(wt));
    const before = head(wt);
    const { safe, text } = advise();
    assert.equal(head(wt), before);
    assert.equal(safe, false);
    assert.match(text, /hb made no checkpoint; uncommitted work was not committed: the run changed a harness surface\./);
    assert.deepEqual(dirty(wt), ['.archon/workflows/harness/x.yaml', 'src/a.txt']);
    assert.match(text, /2 uncommitted files stay in the run's worktree .*: src\/a\.txt, \.archon\/workflows\/harness\/x\.yaml\./);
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
    const { wt } = worktree();
    runs(taskRun(wt));
    assert.deepEqual(advise(), { safe: true, text: EFFECT });
    runs(taskRun(path.join(root, 'no-such-folder')));
    assert.deepEqual(advise(), { safe: true, text: EFFECT });
    runs(taskRun(undefined));
    assert.deepEqual(advise(), { safe: true, text: EFFECT });
  });

  test('a run of another workflow gets no checkpoint and no hold, however dirty its worktree', () => {
    const { wt } = worktree({ 'src/a.txt': 'changed\n', 'notes.txt': 'outside\n' });
    runs(taskRun(wt, { workflow_name: 'harness-groom' }));
    const before = head(wt);
    assert.deepEqual(advise(), { safe: true, text: EFFECT });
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
      assert.match(text, /^hb could not read task DH-7's claim \(task status: the ledger cannot be read\), so it saved nothing\. 1 uncommitted file stay/);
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
    test('30 left-over files: the first 20 are named and the rest counted', () => {
      const names = Array.from({ length: 30 }, (_, i) => `extra/f${String(i + 1).padStart(2, '0')}.txt`);
      const { wt } = worktree(Object.fromEntries(names.map((n) => [n, 'x\n'])));
      runs(taskRun(wt));
      const { safe, text } = advise();
      assert.equal(safe, false);
      assert.equal(text, `hb made no checkpoint; uncommitted work was not committed: only changes outside the task's paths are there. 30 uncommitted files stay in the run's worktree ${wt}: ${names.slice(0, 20).join(', ')}, and 10 more. They are not saved: copy them out of that worktree, do not commit them by hand, before you run the command, because workflow abandon deletes them with it. ${EFFECT}`);
    });

    test('very long names are cut to 4000 characters in all, the Archon sentence whole', () => {
      const names = Array.from({ length: 25 }, (_, i) => `extra/${String(i).padStart(2, '0')}-${'n'.repeat(200)}`);
      const { wt } = worktree(Object.fromEntries(names.map((n) => [n, 'x\n'])));
      runs(taskRun(wt));
      const { safe, text } = advise();
      assert.equal(safe, false);
      assert.equal(text.length, 4000);
      assert.ok(text.endsWith(`…. They are not saved: copy them out of that worktree, do not commit them by hand, before you run the command, because workflow abandon deletes them with it. ${EFFECT}`));
      assert.match(text, /25 uncommitted files stay in the run's worktree .*: extra\/00-n+, extra\/01-/);
    });
  });
});

describe('cancelRun', () => {
  const abandon = () => cancelRun(bin, p, UUID, process.env, 30000);

  test('checkpoints before it abandons, and the branch keeps the work after the worktree is gone', () => {
    flag('cancel.keep');
    const { wt, branch } = worktree({ 'src/a.txt': 'changed\n', 'src/new.txt': 'new\n' });
    runs(taskRun(wt));
    assert.deepEqual(abandon(), { status: 'cancelled', text: '' });
    assert.deepEqual(subs(), ['cancel', 'get', 'get --verbose', 'abandon', 'get']);
    assert.ok(!fs.existsSync(wt), 'the stand-in abandon removed the worktree, as Archon 0.14.0 does');
    assert.equal(sh(repo, 'log', '-1', '--format=%s', branch), `hb checkpoint: uncommitted work of run ${UUID}`);
    assert.equal(sh(repo, 'show', `${branch}:src/a.txt`), 'changed');
    assert.equal(sh(repo, 'show', `${branch}:src/new.txt`), 'new');
  });

  test('does not call abandon while files stay uncommitted: the run stays active and the text names them', () => {
    flag('cancel.keep');
    const { wt, branch } = worktree({ 'src/a.txt': 'changed\n', 'notes.txt': 'outside\n' });
    runs(taskRun(wt));
    const r = abandon();
    assert.equal(r.status, 'running');
    assert.equal(r.text, `hb committed the run's uncommitted work as ${head(wt)} on branch ${branch}. ${listed(wt, ['notes.txt'])} ${EFFECT}`);
    assert.deepEqual(subs(), ['cancel', 'get', 'get --verbose']);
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
    assert.deepEqual(subs(), ['cancel', 'get']);
    assert.equal(head(wt), before);
  });

  test('another workflow still active after the cancel is abandoned, whatever its worktree holds', () => {
    flag('cancel.keep');
    const { wt } = worktree({ 'notes.txt': 'outside\n' });
    runs(taskRun(wt, { workflow_name: 'harness-groom' }));
    assert.deepEqual(abandon(), { status: 'cancelled', text: '' });
    assert.deepEqual(subs(), ['cancel', 'get', 'get --verbose', 'abandon', 'get']);
  });

  test('a run still active after the abandon reports the text with it', () => {
    flag('cancel.keep', 'abandon.keep');
    const { wt } = worktree();
    runs(taskRun(wt));
    assert.deepEqual(abandon(), { status: 'running', text: EFFECT });
    assert.deepEqual(subs(), ['cancel', 'get', 'get --verbose', 'abandon', 'get']);
  });
});

describe('the messages that give the abandon command', () => {
  test('hb run --wait on a stale run: the checkpoint, the files left and the sentence follow the existing wording', async () => {
    const { wt, branch } = worktree({ 'src/a.txt': 'changed\n', 'notes.txt': 'outside\n' });
    runs(taskRun(wt));
    const r = await waitRun(p, UUID, 'claude:wait', { signals: new EventEmitter(), readMs: 30000, lineMs: 50, say: () => {} });
    assert.equal(r.verdict, 'stale');
    assert.equal(r.exitCode, 1);
    assert.equal(r.message, `hb: run ${UUID} (harness-task) is marked running but its owner, process ${DEAD_PID} on this machine, has gone; release it with: "${bin}" workflow abandon ${UUID}. hb committed the run's uncommitted work as ${head(wt)} on branch ${branch}. ${listed(wt, ['notes.txt'])} ${EFFECT}`);
    assert.ok(!subs().includes('abandon'), 'a wait releases nothing');
  });

  test('the stale warning at the start of hb run says the same', () => {
    const { wt, branch } = worktree({ 'src/a.txt': 'changed\n' });
    runs(taskRun(wt));
    const said = [];
    const log = console.error;
    console.error = (m) => said.push(String(m));
    try { prepareRun(p, 'harness-selftest', 'x', { noWorktree: true }); } finally { console.error = log; }
    assert.deepEqual(said.filter((m) => /marked running/.test(m)), [`hb: run ${UUID} (harness-task) is marked running but its owner, process ${DEAD_PID} on this machine, has gone; release it with: "${bin}" workflow abandon ${UUID}. hb committed the run's uncommitted work as ${head(wt)} on branch ${branch}. ${EFFECT}`]);
  });
});

// hb run --cancel prints what the supervisor answers: its text follows the message for a run still active, as a bounded string.
describe('the supervisor answer of hb run --cancel', () => {
  async function answer(t, reply) {
    const token = randomBytes(12).toString('hex');
    const address = process.platform === 'win32' ? `\\\\.\\pipe\\hb-${token}` : process.platform === 'linux' ? `\0hb-${token}` : path.join(os.tmpdir(), `hb-${token}.sock`);
    const fake = net.createServer((socket) => { socket.on('data', (data) => {
      const { challenge } = JSON.parse(String(data));
      socket.end(JSON.stringify({ ...reply, proof: createHmac('sha256', token).update(`${challenge}:${reply.status}`).digest('hex') }));
    }); });
    await new Promise((resolve, reject) => { fake.once('error', reject); fake.listen(address, resolve); });
    t.after(() => fake.close());
    fs.writeFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify({ launch: 'owned', run: UUID, host: os.hostname(), token }) + '\n');
    t.after(() => fs.rmSync(path.join(p, '.harness/runs.jsonl'), { force: true }));
    return cancelDetached(p, UUID).then(() => assert.fail('an active run is not a confirmed cancellation'), (e) => e.message);
  }
  const base = `cannot confirm supervisor cancellation: Archon reports running; process cleanup unconfirmed; to look for leftovers run: ps -eo pid,ppid,etime,args; check run ${UUID}`;
  const cleanup = 'process cleanup unconfirmed; to look for leftovers run: ps -eo pid,ppid,etime,args';

  test('the text follows the message', async (t) => {
    assert.equal(await answer(t, { status: 'running', cleanup, text: `1 uncommitted file stay in the run's worktree /w: a. ${EFFECT}` }), `${base}. 1 uncommitted file stay in the run's worktree /w: a. ${EFFECT}`);
  });

  test('an empty text adds nothing, and so does a text that is not a string of at most 4000 characters', async (t) => {
    assert.equal(await answer(t, { status: 'running', cleanup, text: '' }), base);
    assert.equal(await answer(t, { status: 'running', cleanup }), base);
    assert.equal(await answer(t, { status: 'running', cleanup, text: ['x'] }), base);
    assert.equal(await answer(t, { status: 'running', cleanup, text: 'x'.repeat(4001) }), base);
    assert.equal(await answer(t, { status: 'running', cleanup, text: 'x'.repeat(4000) }), `${base}. ${'x'.repeat(4000)}`);
  });
});
