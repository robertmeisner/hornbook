// The fixtures of the coordinator note tests: a project hb accepts writes in, an agent chat that runs hb there, and a bare
// repository for the rules checked in process. Not a test file itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { mock } from 'node:test';
import { dispatch } from '../bin/hb-main.mjs';
import { thisHb } from '../src/changes.mjs';
import { NOTE_FILE } from '../src/coordinator-note.mjs';
import { hashFile, walk } from '../src/util.mjs';
import { fixtures, git } from './backlog-helpers.mjs';
import { noHbPath } from './path-tools.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
export const COORD = 'claude:coord';
export const OTHER = 'claude:other';
export const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, `hb-note-${name}-`));

// An agent chat (pid 200) running hb through bash (pid 300) under a fake /proc; stat field 22 is the start time.
function fakeProc(agent) {
  const root = tmp('proc');
  for (const [pid, ppid, argv, start] of [[300, 200, ['bash'], 9], [200, 1, [agent], 777]]) {
    fs.mkdirSync(path.join(root, String(pid)));
    fs.writeFileSync(path.join(root, String(pid), 'cmdline'), `${argv.join('\0')}\0`);
    fs.writeFileSync(path.join(root, String(pid), 'stat'), `${pid} (${argv[0]}) ${['S', String(ppid), ...Array(17).fill('0'), String(start)].join(' ')} 0 0\n`);
  }
  return root;
}

// This process runs hb's handlers too, so the hb variables a workflow run or a shell may have set go for both.
for (const name of ['HB_INTEGRATION_BRANCH', 'HB_ACTOR', 'HB_READONLY', 'HB_PASS_OLD_RELEASE', 'HB_PROJECT', 'HB_PROC_ROOT', 'HB_PROC_START']) delete process.env[name];
Object.assign(process.env, { HB_HOME: tmp('home'), ARCHON_HOME: tmp('archon') });
// The environment of a chat in Claude Code, or in Codex with 'codex'. Its PATH has no hb: every hb start would otherwise run the machine's own installed hb once.
export const chatEnv = (agent = 'claude') => ({ ...process.env, NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: fakeProc(agent), HB_PROC_START: '300', PATH: noHbPath(tmp('tools')) });

// The fixture project, whose one open task names COORD, at a release this hb built and activated, so the write gates pass after hb start.
// With `coordinator`, that actor is the role default of the backlog too.
export function releasedProject({ coordinator } = {}) {
  const { project } = fixtures.tasks(1);
  if (coordinator) {
    const backlog = path.join(project, 'backlog');
    fs.appendFileSync(path.join(backlog, 'config.yml'), `role_defaults:\n  coordinator: ${coordinator}\n`);
    git(backlog, 'commit', '-qam', 'role default');
    git(backlog, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
  }
  const me = thisHb();
  fs.mkdirSync(path.join(project, '.harness/releases/fx-1.0.0'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'fx-1.0.0', builder: me, activatedBy: me }));
  const files = Object.fromEntries(walk(path.join(project, '.harness/bin')).map((f) => [`.harness/bin/${f}`, hashFile(path.join(project, '.harness/bin', f))]));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'fx-1.0.0', files, preexisting: {}, reused: {} }));
  return project;
}

export async function hb(project, env, ...args) {
  const child = spawn(process.execPath, [HB, ...args, '--project', project], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000, windowsHide: true });
  const [stdout, stderr, [status]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, 'close')]);
  return { status, stdout, stderr };
}
export async function ok(...call) {
  const r = await hb(...call);
  assert.equal(r.status, 0, `${call.slice(2).join(' ')}: ${r.stderr}`);
  return r.stdout;
}

// A command's own handler run in this process: its exit code and what it printed, without a new hb.
export async function direct(project, cmd, args, opts = {}, env = {}) {
  const out = mock.method(console, 'log', () => {}), err = mock.method(console, 'error', () => {});
  const printed = (m) => m.mock.calls.map((c) => c.arguments.join(' ')).join('\n');
  Object.assign(process.env, env);
  try {
    await dispatch({ cmd, args, opts, project, validateOptions() {} });
    return { status: process.exitCode ?? 0, stdout: printed(out), stderr: printed(err) };
  } finally {
    process.exitCode = undefined;
    for (const name of Object.keys(env)) delete process.env[name];
    out.mock.restore();
    err.mock.restore();
  }
}

// An empty repository is enough for the rules checked in process; `roles` stands in for the ledger's answer.
export function repo() {
  const project = tmp('repo');
  git(project, 'init', '-q', '-b', 'main');
  return project;
}
export const noRoles = { coordinator: 0, delegations: [], defaults: [] };
export const as = (id, roles = { ...noRoles, coordinator: 1 }) => ({ as: id, env: {}, roles: () => roles });
export const noteFile = (project) => path.join(project, '.git', NOTE_FILE);
export const put = (project, content) => {
  fs.mkdirSync(path.dirname(noteFile(project)), { recursive: true });
  fs.writeFileSync(noteFile(project), content);
};
