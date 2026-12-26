// The fixture of the cut-off run tests (stale-run-release, cut-off-files): a project with an active release, the Archon
// stand-in (its calls are in argv.jsonl), a claimed hb/task/DH-7 on an origin and a task script that answers one status
// call. A run works in a real linked worktree, so Git answers for it as for a run's own folder.
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { publishStandInState, resetStandInDirectory, standInSource } from './archon-stand-in.mjs';
import { DEAD_PID, installDeadPid } from './dead-pid.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const UUID = 'fedcba01-2345-4789-abcd-ef0123456789';
export const root = fs.mkdtempSync(path.join(TEST_TMP, 'cut-off-project-'));
const home = path.join(root, 'home');
export const p = path.join(root, 'project');
export const STATE = path.join(root, 'state');
export const bin = path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath));
const plat = `${process.platform}-${process.arch}`;
export const RUNS_FILE = path.join(p, '.harness/runs.jsonl');

export const sh = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
export const write = (dir, rel, data) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };

// The project: an active release with the stand-in Archon, and a task script that answers `status DH-7` with a claim of src/.
fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
fs.mkdirSync(STATE, { recursive: true });
sh(root, 'init', '-q', '-b', 'main', p);
const rel = path.join(p, '.harness/releases/test');
fs.mkdirSync(rel, { recursive: true });
const facts = writeWorkflows(rel, { 'hornbook-selftest': ['x'] });
installWorkflows(p, rel);
const tools = { archon: { version: '0.14.0', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(rel, tools);
const content = releaseContent(rel);
const builder = builderIdentity();
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(rel), preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, tools }));
importHost(ROOT, builder, { HB_HOME: home });
write(p, '.harness/bin/task.mjs', `process.stdout.write(${JSON.stringify(JSON.stringify({ version: 'v-new', claim: { paths: ['src/'], branch: 'hb/task/DH-7' } }))});\n`);
sh(p, 'config', 'user.name', 'Test');
sh(p, 'config', 'user.email', 'test@example.invalid');
write(p, 'src/a.txt', 'a\n');
// What a project ignores: media, logs, packages, a Python environment, build output and hb's own folders.
write(p, '.gitignore', ['renders/', '*.log', 'node_modules/', '.venv/', '.hornbook/', 'dist/', 'coverage/', '/outside-link', ''].join('\n'));
sh(p, 'add', 'src', '.gitignore');
sh(p, 'commit', '-qm', 'init');
const origin = path.join(root, 'origin.git');
sh(root, 'init', '-q', '--bare', origin);
sh(p, 'remote', 'add', 'origin', origin);
sh(p, 'push', '-q', 'origin', 'main');
sh(p, 'branch', 'hb/task/DH-7', 'main');
sh(p, 'push', '-q', 'origin', 'hb/task/DH-7');

const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID, HELLO_GRANDCHILD: '' }));
const previous = Object.fromEntries(['HB_HOME', 'NODE_OPTIONS'].map((k) => [k, process.env[k]]));
Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
after(installDeadPid());

export const subs = () => {
  const f = path.join(STATE, 'argv.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)[0]) : [];
};
export const interruptedLines = () => (fs.existsSync(RUNS_FILE) ? fs.readFileSync(RUNS_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  .filter((r) => r.run === UUID && r.verdict === 'interrupted');
// A run Archon shows running whose owner process is gone, working in wt.
export const taskRun = (wt, extra = {}) => ({ id: UUID, workflow_name: 'hornbook-task', status: 'running', user_message: 'Backlog task DH-7 build it', ...(wt && { working_path: wt }),
  metadata: { execution_owner: { host: os.hostname(), pid: DEAD_PID } }, ...extra });
export const status = () => JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8')).runs.find((r) => r.id === UUID)?.status;

export const publish = (...runs) => publishStandInState(fs, STATE, { runs });

// A linked worktree on a new run branch with the given files; a number writes a file of that many bytes.
let counter = 0;
export function worktree(files = {}) {
  counter += 1;
  const branch = `hb/hornbook-task-${counter}`;
  const wt = path.join(root, `wt-${counter}`);
  sh(p, 'worktree', 'add', '-q', '-b', branch, wt);
  for (const [name, data] of Object.entries(files)) {
    write(wt, name, typeof data === 'number' ? '' : data);
    if (typeof data === 'number') fs.truncateSync(path.join(wt, name), data);
  }
  return { wt, branch };
}

// A run starts from an empty stand-in state and run journal; call it before each test.
export function reset() {
  resetStandInDirectory(fs, STATE);
  fs.rmSync(RUNS_FILE, { force: true });
}
