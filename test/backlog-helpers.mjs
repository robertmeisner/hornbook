// Test helpers: a project with a bare remote and the backlog script installed at .harness/bin.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSync } from '../components/backlog/task.mjs';
import { setField } from '../components/backlog/lib/format.mjs';
import { gitVersion } from '../src/git-version.mjs';

const COMPONENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../components/backlog');

export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

export function makeProject() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-backlog-'));
  const remote = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  quiet(remote);
  const project = clone(root, remote, 'p');
  fs.writeFileSync(path.join(project, 'app.txt'), 'v1\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'app');
  git(project, 'push', '-q', 'origin', 'main');
  return { root, remote, project };
}

// No background maintenance: git starts a detached 'maintenance run --auto' after a commit, fetch or push, and its lock
// file in objects/ can vanish while snapshot() copies the repository (ENOENT from cpSync).
const quiet = (dir) => { git(dir, 'config', 'maintenance.auto', 'false'); git(dir, 'config', 'receive.autoGc', 'false'); };

export function clone(root, remote, name) {
  const dir = path.join(root, name);
  git(root, 'clone', '-q', remote, dir);
  git(dir, 'config', 'user.name', 'tester');
  git(dir, 'config', 'user.email', 'tester@example.com');
  git(dir, 'config', 'core.autocrlf', 'false');
  quiet(dir);
  fs.cpSync(COMPONENT, path.join(dir, '.harness/bin'), { recursive: true });
  return dir;
}

// Set while viaProgram() runs: every helper call starts the program.
let program = false;
// Runs fn with every run() and task() call starting the program (.harness/bin/task.mjs) as a process.
export function viaProgram(fn) {
  program = true;
  try { return fn(); } finally { program = false; }
}

// Runs the task script in this process (runSync) and returns its exit status and both streams. It starts the program
// instead for `nodeArgs` (which go before the script path), groom, `cli: true` and inside viaProgram().
// Every read fetches unless the caller sets HB_FETCH_WINDOW.
export function run(project, args, { as, env = {}, nodeArgs = [], cli = false } = {}) {
  const full = [...args, ...(as ? ['--as', as] : [])];
  const e = { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_FETCH_WINDOW: '0', ...env };
  if (!nodeArgs.length && args[0] !== 'groom' && !cli && !program) return runSync(full, { project, cwd: project, env: e });
  return spawnSync(process.execPath, [...nodeArgs, path.join(project, '.harness/bin/task.mjs'), ...full], { cwd: project, encoding: 'utf8', env: e, windowsHide: true });
}

// Runs the task script; returns parsed JSON for --json calls.
export function task(project, args, { as, env = {}, fail = false, anyExit = false, cli = false } = {}) {
  const full = [...args, ...(as ? ['--as', as] : [])];
  const res = run(project, args, { as, env, cli });
  if (anyExit) return JSON.parse(res.stdout);
  if (fail) {
    if (res.status === 0) throw new Error(`expected failure: task ${full.join(' ')}\n${res.stdout}`);
    return res.stderr;
  }
  if (res.status !== 0) throw new Error(`task ${full.join(' ')} exited ${res.status}: ${res.stderr}${res.stdout}`);
  return args.includes('--json') ? JSON.parse(res.stdout) : res.stdout;
}

export function writeJsonFile(dir, name, data) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(data));
  return file;
}

// Fills a task's normative content in backlog/ and saves it.
export function refine(project, id, as, fields = {}) {
  const dir = path.join(project, 'backlog/tasks');
  const file = fs.readdirSync(dir).find((f) => f.toLowerCase().startsWith(`${id.toLowerCase()} - `));
  let text = fs.readFileSync(path.join(dir, file), 'utf8');
  const meta = {
    po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents',
    baseline: 'main', integration: 'main', environment: 'local', permissions: 'none', ...fields,
  };
  for (const [k, v] of Object.entries(meta)) text = text.replace(new RegExp(`^${k}:.*$`, 'm'), `${k}: ${v}`);
  text = text.replace(/^paths:.*$/m, `paths:\n  - ${fields.path ?? `src/${id.toLowerCase()}`}`);
  const body = (marker, content) => `<!-- ${marker}:BEGIN -->\n${content}\n<!-- ${marker}:END -->`;
  text = text.replace(/\n## [\s\S]*$/, '\n') + [
    `## Description\n\n${body('SECTION:DESCRIPTION', fields.description ?? `Do ${id}.`)}`,
    `## Scope\n\n${body('SECTION:HB_SCOPE', 'The change.')}`,
    `## Excluded\n\n${body('SECTION:HB_EXCLUDED', 'Everything else.')}`,
    `## Acceptance Criteria\n\n${body('AC', '- [ ] #1 It works')}`,
    `## Definition of Done\n\n${body('DOD', '- [ ] #1 Tests pass')}`,
    `## Implementation Plan\n\n${body('SECTION:PLAN', '1. Build it')}`,
  ].join('\n\n') + '\n';
  fs.writeFileSync(path.join(dir, file), text);
  return task(project, ['save', id, '--json'], { as });
}

export const taskPath = (project, id) => {
  const dir = path.join(project, 'backlog/tasks');
  return path.join(dir, fs.readdirSync(dir).find((f) => f.toLowerCase().startsWith(`${id.toLowerCase()} - `)));
};

// Sets a task's parent_task_id in backlog/ (removes it when parent is null) and saves the file.
export function link(project, id, parent, as = 'claude:coord') {
  const file = taskPath(project, id);
  const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  fs.writeFileSync(file, parent ? setField(text, 'parent_task_id', parent) : text.replace(/^parent_task_id:.*\n/m, ''));
  return run(project, ['save', id, '--json'], { as });
}

export const tmp = () => fs.mkdtempSync(path.join(TEST_TMP, 'hb-f-'));
export const gate = (project, id, into) => task(project, ['status', id, '--json']).gates.find((g) => g.into === into);

export function setup(n = 1) {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  for (let i = 1; i <= n; i++) {
    task(p.project, ['new', `Task ${i}`], { as: 'claude:coord' });
    refine(p.project, `DH-${i}`, 'claude:coord');
  }
  return p;
}

export function commitOnTaskBranch(project, id, file = 'src/x.txt') {
  git(project, 'fetch', '-q', 'origin');
  git(project, 'checkout', '-q', '-B', `work-${id}`, `origin/hb/task/${id}`);
  fs.mkdirSync(path.join(project, path.dirname(file)), { recursive: true });
  fs.appendFileSync(path.join(project, file), `${id} ${Date.now()}\n`);
  git(project, 'add', file);
  git(project, 'commit', '-qm', `work on ${id}`);
  git(project, 'push', '-q', 'origin', `HEAD:refs/heads/hb/task/${id}`);
  git(project, 'fetch', '-q', 'origin');
  return git(project, 'rev-parse', 'HEAD');
}

// Takes a refined task through Grill, adjudication and PO approval.
export function makeReady(project, id) {
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-r-'));
  task(project, ['record', id, 'grill', '--file', writeJsonFile(tmp, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  const g = task(project, ['history', '--task', id, '--json']).history.find((r) => r.type === 'grill').receipt;
  task(project, ['record', id, 'adjudication', '--file', writeJsonFile(tmp, 'a.json', { subject: 'task', dispositions: [{ receipt: g, finding: 'F1', disposition: 'accepted', note: 'no change needed' }] })], { as: 'claude:coord' });
  task(project, ['ready', id, '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
}

export const stageOf = (project, id) => task(project, ['status', id, '--json']).stage;

// Moves a claimed task forward one stage at a time until it reaches `to`, the way the flow test does.
// Each commit gets a run receipt from the claimant, as hb run records it; `runs: false` follows the manual flow.
export function advance(project, id, to, { runs = true } = {}) {
  const t = tmp();
  const steps = {
    IMPLEMENTING: (s) => {
      // Read only when this step runs: an advance that starts past IMPLEMENTING has no use for the paths.
      const file = `${task(project, ['show', id, '--json']).meta.paths[0]}/${id}.txt`;
      const head = commitOnTaskBranch(project, id, file);
      const claimant = (s.claim ?? s.released).actor.id;
      if (runs) task(project, ['record', id, 'run', '--file', writeJsonFile(t, 'run.json', { run: `run-${head.slice(0, 8)}`, head, verdict: 'pass', claimant, role: 'implementer' })], { as: claimant });
    },
    REVIEW: (s) => {
      const base = s.batchBaseline;
      const head = git(project, 'rev-parse', `origin/hb/task/${id}`);
      task(project, ['record', id, 'review', '--file', writeJsonFile(t, 'r.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
    },
    VERIFY: () => {
      const reviewedHead = git(project, 'rev-parse', `origin/hb/task/${id}`);
      git(project, 'checkout', '-q', 'main');
      git(project, 'pull', '-q', 'origin', 'main');
      const before = git(project, 'rev-parse', 'HEAD');
      git(project, 'merge', '-q', '--squash', `origin/hb/task/${id}`);
      git(project, 'commit', '-qm', `integrate ${id}`);
      git(project, 'push', '-q', 'origin', 'main');
      const integrated = git(project, 'rev-parse', 'HEAD');
      task(project, ['record', id, 'verify', '--file', writeJsonFile(t, 'v.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead, checks: [{ name: 'test', exitCode: 0 }] })], { as: 'claude:coord' });
    },
    ACCEPTANCE: () => task(project, ['accept', id, '--channel', 'chat: accepted'], { as: 'human:robert' }),
  };
  // The first read fetches; later reads are made in the clone that just wrote, so they skip the fetch.
  for (let s = task(project, ['status', id, '--json']); s.stage !== to; s = task(project, ['status', id, '--json', '--no-fetch'])) {
    if (!steps[s.stage]) throw new Error(`cannot advance ${id} from ${s.stage} to ${to}`);
    steps[s.stage](s);
  }
}

export const ledgerTip = (remote) => git(remote, 'rev-parse', 'refs/heads/hb/backlog');

// A second clone of the same remote derives the same tasks and stages.
export function sameInClone(root, remote, project) {
  const other = clone(root, remote, `c${Date.now()}`);
  const rows = (p) => task(p, ['list', '--json']).tasks.map((r) => [r.id, r.stage]);
  return [rows(project), rows(other)];
}

// Fixture snapshots: `build()` runs once per name in this test-file process and returns an object whose `root`
// holds everything its other paths point to. Each call returns a fresh copy with its own bare remote, clones and
// repaired backlog/ worktrees, and the same object shape with every path under the snapshot root moved to the copy.
const snapshots = new Map();
const norm = (p) => path.resolve(p).replaceAll('\\', '/').toLowerCase();
const under = (p, root) => norm(p) === norm(root) || norm(p).startsWith(`${norm(root)}/`);
const move = (p, from, to) => {
  if (!under(p, from)) throw new Error(`${p} lies outside the snapshot root ${from}`);
  return path.join(to, path.relative(from, path.resolve(p)));
};
const clones = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== '.git')
  .flatMap((e) => clones(path.join(dir, e.name)))
  .concat(fs.statSync(path.join(dir, '.git'), { throwIfNoEntry: false })?.isDirectory() ? [dir] : []);

// A copy Git cannot make self-contained is refused, never returned. The Git release is named because
// `git worktree repair` on a copied worktree was observed to leave it on the original with Git 2.43.
export function snapshotCopyError({ name, from, to, cause, version }) {
  return new Error([
    `snapshot "${name}" is not a self-contained copy: ${cause instanceof Error ? cause.message : String(cause)}`,
    `source ${from}, copy ${to}`,
    `Git ${version ?? 'version unreadable'}: Git 2.43 was observed to leave a copied backlog worktree pointing at the original after "git worktree repair", and Git 2.56 was observed to pass. No other release was measured, so this is not a minimum version.`,
  ].join('\n'));
}

export function snapshot(name, build) {
  if (!snapshots.has(name)) snapshots.set(name, build());
  const from = snapshots.get(name);
  const to = fs.mkdtempSync(path.join(TEST_TMP, 'copy-'));
  // Timestamps are kept because the backlog cache picks its newest snapshot and prunes by mtime.
  fs.cpSync(from.root, to, { recursive: true, preserveTimestamps: true });
  try {
    for (const c of clones(to)) {
      git(c, 'remote', 'set-url', 'origin', move(git(c, 'remote', 'get-url', 'origin'), from.root, to));
      const admin = path.join(c, '.git/worktrees');
      for (const w of fs.existsSync(admin) ? fs.readdirSync(admin) : []) {
        const wt = move(path.dirname(fs.readFileSync(path.join(admin, w, 'gitdir'), 'utf8').trim()), from.root, to);
        // Piped: git prints "repair: gitdir incorrect" on stderr for every moved worktree.
        execFileSync('git', ['worktree', 'repair', wt], { cwd: c, stdio: 'pipe', windowsHide: true });
        const dir = git(wt, 'rev-parse', '--absolute-git-dir');
        if (!under(dir, to)) throw new Error(`worktree ${wt} still uses ${dir}, outside the copy ${to}`);
      }
    }
    return Object.fromEntries(Object.entries(from).map(([k, v]) => [k, typeof v === 'string' && path.isAbsolute(v) && under(v, from.root) ? move(v, from.root, to) : v]));
  } catch (e) {
    throw snapshotCopyError({ name, from: from.root, to, cause: e, version: gitVersion() });
  }
}

// Named states, each built by the same commands as the tests' own setup; each level starts from a copy of the one before.
export const fixtures = {
  tasks: (n) => snapshot(`tasks ${n}`, () => setup(n)),
  ready: () => snapshot('ready', () => {
    const p = fixtures.tasks(1);
    makeReady(p.project, 'DH-1');
    return p;
  }),
  claimed: () => snapshot('claimed', () => {
    const p = fixtures.ready();
    task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });
    return p;
  }),
  at: (stage) => snapshot(`at ${stage}`, () => {
    const p = fixtures.claimed();
    advance(p.project, 'DH-1', stage);
    return p;
  }),
};
