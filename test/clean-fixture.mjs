import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject, task } from './backlog-helpers.mjs';
import { hbHere } from './hb-here.mjs';
import { TEST_TMP } from './temp-root.mjs';
const ROOT = path.resolve(import.meta.dirname, '..');
import { placeStandIn } from './stand-in-binary.mjs';
const EXE = path.basename(process.execPath);
const runId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// One HB_HOME for every fixture: the fake Archon (a link to node under tools/archon that loads SHIM) is placed once,
// and each fixture's bare origin lives under its remotes/ folder.
const HOME = path.join(TEST_TMP, 'home');
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));

// `workflow runs` prints <fixture>/runs.json; `workflow abandon <id> --json` records its arguments and releases the
// run's worktree like Archon does, leaving the branch, or refuses when <fixture>/abandon-refuses exists, or exits 0
// without releasing anything when <fixture>/abandon-retains exists. `complete <branch>` records its arguments, then
// removes that branch's worktree and the branch, or refuses when <fixture>/complete-refuses exists.
// With <fixture>/probe.json ({ lock, wait }) each call appends { call, locked, end } to <fixture>/probe.jsonl as it ends:
// whether the file lock existed when it started, and when it ended, in milliseconds of process.hrtime.bigint(), a clock that
// no setting of the time moves and that all processes of a computer share. A complete first waits `wait` ms.
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
  const root = process.env.CLEAN_FIXTURE;
  const args = [path.basename(process.argv[1]), ...process.argv.slice(2)];
  const probe = root && path.join(root, 'probe.json');
  if (probe && fs.existsSync(probe)) {
    const { lock, wait } = JSON.parse(fs.readFileSync(probe, 'utf8'));
    const locked = fs.existsSync(lock);
    process.on('exit', () => fs.appendFileSync(path.join(root, 'probe.jsonl'), JSON.stringify({ call: args.slice(0, 2).join(' '), locked, end: Number(process.hrtime.bigint() / 1000000n) }) + '\\n'));
    if (args[0] === 'complete' && wait) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
  }
  const key = (x) => (process.platform === 'win32' ? path.resolve(x).toLowerCase() : path.resolve(x));
  const blocks = () => execFileSync('git', ['worktree', 'list', '--porcelain'], { encoding: 'utf8', windowsHide: true }).split(/\\n\\n/).filter(Boolean);
  if (args[0] === 'workflow' && args[1] === 'runs') {
    require('node:assert/strict').deepEqual(args.slice(2), ['--limit', '100000', '--json']);
    process.stdout.write(fs.readFileSync(path.join(root, 'runs.json'), 'utf8')); process.exit(0);
  }
  if (args[0] === 'workflow' && args[1] === 'abandon') {
    fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify(args) + '\\n');
    if (fs.existsSync(path.join(root, 'abandon-refuses'))) { process.stderr.write('abandon refused by the fake\\n'); process.exit(1); }
    const run = JSON.parse(fs.readFileSync(path.join(root, 'runs.json'), 'utf8')).runs.find((r) => r.id === args[2]);
    if (!run) { process.stderr.write('no such run\\n'); process.exit(1); }
    const block = blocks().find((b) => key(b.split('\\n')[0].slice(9)) === key(run.working_path));
    if (!block) { process.stderr.write('worktree not found\\n'); process.exit(1); }
    if (fs.existsSync(path.join(root, 'abandon-retains'))) {
      process.stdout.write(JSON.stringify({ ok: true, runId: args[2], action: 'abandon', status: 'cancelled', cleanupWarnings: ['the owner could not be proven'] }) + '\\n');
      process.exit(0);
    }
    execFileSync('git', ['worktree', 'remove', run.working_path], { windowsHide: true });
    const line = block.split('\\n').find((l) => l.startsWith('branch '));
    const branch = line ? line.slice(7).replace('refs/heads/', '') : null;
    process.stdout.write(JSON.stringify({ ok: true, runId: args[2], action: 'abandon', status: 'cancelled', releasedWorktrees: [{ path: run.working_path, branch }] }) + '\\n');
    process.exit(0);
  }
  if (args[0] !== 'complete') process.exit(2);
  fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify(args) + '\\n');
  if (fs.existsSync(path.join(root, 'complete-refuses'))) { process.stderr.write('refused by the fake\\n'); process.exit(1); }
  const block = blocks().find((b) => b.includes('\\nbranch refs/heads/' + args[1]));
  execFileSync('git', ['worktree', 'remove', block.split('\\n')[0].slice(9)], { windowsHide: true });
  execFileSync('git', ['update-ref', '-d', 'refs/heads/' + args[1]], { windowsHide: true });
  process.exit(0);
}
`);

// The projects and their bare remotes are made once and copied for every fixture.
let made, madeBacklog;
// The backlog project: DH-1 DONE, DH-2 and DH-3 IDEA, all with integration main and an empty baseline.
function backlogProject() {
  const f = makeProject();
  task(f.project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  const md = path.join(f.root, 'backlog.md');
  fs.writeFileSync(md, [1, 2, 3].map((i) => `## DH-${i}: Task ${i}\n\n- **Outcome:** ${i}.\n`).join('\n'));
  task(f.project, ['migrate', md, '--stage', 'DH-1=DONE', '--stage', 'DH-2=IDEA', '--stage', 'DH-3=IDEA', '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
  return f;
}
// A project whose origin is a bare repository under <HOME>/.dev-harness/remotes/, with an active release pinning the
// fake Archon and run records. With `backlog`, the template carries the ledger; without it the project has no
// origin/hb/backlog.
function project({ backlog = false } = {}) {
  made ??= makeProject();
  if (backlog) madeBacklog ??= backlogProject();
  const source = backlog ? madeBacklog : made;
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'clean-'));
  const p = path.join(root, 'p');
  fs.cpSync(source.project, p, { recursive: true });
  const remote = path.join(HOME, '.dev-harness/remotes', `${path.basename(root)}.git`);
  fs.cpSync(source.remote, remote, { recursive: true });
  git(p, 'remote', 'set-url', 'origin', remote);
  fs.mkdirSync(path.join(p, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(p, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
  fs.writeFileSync(path.join(p, '.harness/last-run-x.log'), 'last run\n');
  for (const [dir, file] of [['artifacts/runs/x', 'plan.md'], ['logs', 'x.jsonl'], ['workflow-source', 'hornbook-task.yaml']]) {
    fs.mkdirSync(path.join(root, 'archon', dir), { recursive: true });
    fs.writeFileSync(path.join(root, 'archon', dir, file), `${dir}\n`);
  }
  fs.writeFileSync(path.join(root, 'runs.json'), JSON.stringify({ runs: [], total: 0, scopeFallback: false }));
  return { root, project: p, remote, wt: (w) => path.join(root, 'wt', w) };
}

// As Archon writes working paths on win32: backslashes and a lower-case drive letter.
const archonPath = (p) => (process.platform === 'win32' ? p.replace(/^[A-Z]:/, (d) => d.toLowerCase()) : p);
function writeRuns(f, runs) {
  const line = (r) => (r[3] === 'repaired' ? { verdict: 'passed', outcome: 'refusal-repaired' } : { verdict: r[3] });
  fs.writeFileSync(path.join(f.project, '.harness/runs.jsonl'), runs.filter((r) => r[3]).map((r) => `${JSON.stringify({ run: runId(r[1]), ...line(r) })}\n`).join(''));
  fs.writeFileSync(path.join(f.root, 'runs.json'), JSON.stringify({ runs: runs.map(([w, n, status, , owner]) => ({
    id: runId(n), status, working_path: archonPath(f.wt(w)), ...(owner && { metadata: { execution_owner: owner } }),
  })), total: runs.length, scopeFallback: false }));
}
function testEnv(f, extra = {}) {
  const env = { ...process.env, HB_HOME: HOME, ARCHON_HOME: path.join(f.root, 'archon'), CLEAN_FIXTURE: f.root, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` };
  delete env.HB_READONLY;
  delete env.HB_INTEGRATION_BRANCH;
  return { ...env, ...extra };
}

// What --json printed, or null for other output.
const parsed = (text) => { try { return JSON.parse(text); } catch { return null; } };

// The CLI, for the end-to-end cases: exit codes, the printed listing and --json.
function hb(f, args, extra) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'clean', ...args, '--project', f.project], { encoding: 'utf8', env: testEnv(f, extra), windowsHide: true });
  return { ...r, out: parsed(r.stdout) };
}

// The same command in this process, with the environment and folder the start above gets: here(f, { yes: true }).
async function here(f, opts = {}) {
  const r = await hbHere(ROOT, { cmd: 'clean', opts, project: f.project, cwd: process.cwd(), env: { HB_READONLY: undefined, HB_INTEGRATION_BRANCH: undefined, ...testEnv(f) } });
  return { ...r, out: parsed(r.stdout) };
}

// The module in this process, with the environment the CLI gets; results pass through JSON as --json prints them.
function inProcess(f, fn) {
  const saved = { ...process.env };
  Object.assign(process.env, testEnv(f));
  delete process.env.HB_READONLY;
  delete process.env.HB_INTEGRATION_BRANCH;
  try { return JSON.parse(JSON.stringify(fn())); } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

export { project, runId, writeRuns, hb, here, inProcess };

export function outcomeFixture() {
  const f = project();
  const rows = [['ok', 1, 'completed', 'passed'], ['ok', 2, 'completed', 'passed'],
    ['mixed', 3, 'completed', 'passed'], ['mixed', 4, 'failed', 'blocked'],
    ['missing', 5, 'completed'], ['cancel', 6, 'cancelled'], ['repair', 7, 'failed', 'repaired'],
    ['blocked', 8, 'completed', 'blocked'], ['failure', 9, 'failed', 'blocked']];
  for (const [w, n] of rows) if (!fs.existsSync(f.wt(w))) git(f.project, 'worktree', 'add', '-q', '-b', 'hb/hornbook-task-' + n, f.wt(w), 'main');
  git(f.project, 'branch', 'hb/hornbook-task-99', 'main');
  writeRuns(f, rows);
  return { ...f, rows };
}
