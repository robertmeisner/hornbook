// Test helpers: a project with a bare remote and the backlog script installed at .harness/bin.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runSync } from '../components/backlog/task.mjs';
import { lastFetch, recordFetch, recordGone } from '../components/backlog/lib/cache.mjs';
import { setField } from '../components/backlog/lib/format.mjs';
import { gitVersion } from '../src/git-version.mjs';
import { statePath } from '../src/names.mjs';
import { hashFile, walk } from '../src/util.mjs';

const COMPONENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../components/backlog');

export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

export const makeProject = () => sharedSnapshot('project', freshProject);

function freshProject() {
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

export function clone(root, remote, name, options = []) {
  const dir = path.join(root, name);
  // git takes --depth only from a URL, never from a plain local path. The URL holds the literal path: a private workflow
  // remote takes no percent escape, and the folder of a test has a space.
  git(root, 'clone', '-q', ...options, options.length ? decodeURI(pathToFileURL(remote).href) : remote, dir);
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
// A read reuses a fetch inside the product's 30 s window unless the caller sets HB_FETCH_WINDOW; a test that reads after
// a change made outside the project (another clone, a push to the remote, an hb child process) sets HB_FETCH_WINDOW=0.
export function run(project, args, { as, env = {}, nodeArgs = [], cli = false } = {}) {
  const full = [...args, ...(as ? ['--as', as] : [])];
  const e = { ...process.env, HB_ACTOR: '', HB_SESSION: '', ...env };
  if (!nodeArgs.length && args[0] !== 'groom' && !cli && !program) return runSync(full, { project, cwd: project, env: e });
  return spawnSync(process.execPath, [...nodeArgs, statePath(project, 'bin/task.mjs'), ...full], { cwd: project, encoding: 'utf8', env: e, windowsHide: true });
}

// Takes the line out of the project's installed script that lets hb answer reads in its own process (DH-2829), as an older
// release's script lacks it: for a test that watches or interrupts the starts of the program.
export function startedOnly(project) {
  const script = statePath(project, 'bin/task.mjs');
  fs.writeFileSync(script, fs.readFileSync(script, 'utf8').replace(/^export const IN_PROCESS_READS = 1;$/m, ''));
}

// Records the project's task script as the installed one of a release, so that hb itself (bin/hb.mjs) agrees to run it.
export function recordScript(project) {
  const files = Object.fromEntries(walk(statePath(project, 'bin')).map((f) => [`.harness/bin/${f}`, hashFile(statePath(project, `bin/${f}`))]));
  fs.writeFileSync(statePath(project, 'active.json'), JSON.stringify({ release: 'fx-1.0.0' }));
  fs.writeFileSync(statePath(project, 'ledger.json'), JSON.stringify({ release: 'fx-1.0.0', files, preexisting: {}, reused: {} }));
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

export const setup = (n = 1) => fixtures.tasks(n);

export function freshSetup(n = 1) {
  const p = freshProject();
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

// A lane candidate (DH-883): a merge of the lane base and the task's reviewed head, made in a scratch worktree and never
// pushed; `hb lane drop` removes the worktree and leaves the commit in the object store only.
export function scratch(project) {
  const wt = path.join(tmp(), 'lane');
  git(project, 'fetch', '-q', 'origin');
  const base = git(project, 'rev-parse', 'origin/main');
  git(project, 'worktree', 'add', '-q', '--detach', wt, base);
  return { wt, base };
}
export function laneCandidate(project, message) {
  const lane = scratch(project);
  git(lane.wt, 'merge', '-q', '--no-ff', '-m', message, 'origin/hb/task/DH-1');
  return { ...lane, head: git(lane.wt, 'rev-parse', 'HEAD') };
}
export const dropLane = (project, lane) => git(project, 'worktree', 'remove', '--force', lane.wt);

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
// `into` is the integration branch the task lands on.
export function advance(project, id, to, { runs = true, into = 'main' } = {}) {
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
      git(project, 'checkout', '-q', into);
      git(project, 'pull', '-q', 'origin', into);
      const before = git(project, 'rev-parse', 'HEAD');
      git(project, 'merge', '-q', '--squash', `origin/hb/task/${id}`);
      git(project, 'commit', '-qm', `integrate ${id}`);
      git(project, 'push', '-q', 'origin', into);
      const integrated = git(project, 'rev-parse', 'HEAD');
      task(project, ['record', id, 'verify', '--file', writeJsonFile(t, 'v.json', { integrated, integration: into, range: { base: before, head: integrated }, reviewedHead, checks: [{ name: 'test', exitCode: 0 }] })], { as: 'claude:coord' });
    },
    ACCEPTANCE: () => task(project, ['accept', id, '--channel', 'chat: accepted'], { as: 'human:robert' }),
  };
  // One status read: each step moves the stage one place and the facts a later step reads (the claimant and the batch
  // baseline) do not change while it does, so a read between steps adds nothing.
  const STAGES = ['REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE'];
  const s = task(project, ['status', id, '--json']);
  const from = STAGES.indexOf(s.stage), end = STAGES.indexOf(to);
  if (from < 0 || end < 0 || end < from) throw new Error(`cannot advance ${id} from ${s.stage} to ${to}`);
  for (let i = from; i < end; i++) {
    if (!steps[STAGES[i]]) throw new Error(`cannot advance ${id} from ${s.stage} to ${to}`);
    steps[STAGES[i]](s);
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

// A kept project may be hours old, and hb trusts a fetch for 30 seconds and a missing branch for ten minutes, so a copy
// would act differently from a project just made: the times hb kept in the clone become now. None is added.
function renewTimes(clone) {
  const common = path.join(clone, '.git');
  const workflow = path.join(common, 'hb/workflow');
  for (const route of [null, ...(fs.existsSync(workflow) ? fs.readdirSync(workflow) : [])]) if (lastFetch(common, route) !== null) recordFetch(common, route);
  const gone = path.join(common, 'hb/gone-branches.json');
  if (fs.existsSync(gone)) recordGone(common, Object.keys(JSON.parse(fs.readFileSync(gone, 'utf8'))).map((name) => [name, Date.now()]));
}

// Copies a snapshot's tree to `to` and points every clone and worktree at its new folder.
function relocate(name, from, to) {
  // Timestamps are kept because the backlog cache picks its newest snapshot and prunes by mtime. FICLONE makes the copy a
  // reflink on APFS, Btrfs and XFS and falls back to a plain copy elsewhere (ext4, NTFS).
  fs.cpSync(from.root, to, { recursive: true, preserveTimestamps: true, mode: fs.constants.COPYFILE_FICLONE });
  try {
    for (const c of clones(to)) {
      renewTimes(c);
      const config = path.join(c, '.git/config');
      const original = fs.readFileSync(config, 'utf8');
      let movedOrigin = false;
      const updated = original.replace(/^(\[remote "([^"]+)"\]\r?\n[ \t]*url = )(.+)$/gm, (line, prefix, remote, url) => {
        if (!path.isAbsolute(url) || !under(url, from.root)) return line;
        if (remote === 'origin') movedOrigin = true;
        return prefix + move(url, from.root, to).replaceAll('\\', '/');
      });
      if (updated !== original) fs.writeFileSync(config, updated);
      if (!movedOrigin) git(c, 'remote', 'set-url', 'origin', move(git(c, 'remote', 'get-url', 'origin'), from.root, to));
      const admin = path.join(c, '.git/worktrees');
      for (const w of fs.existsSync(admin) ? fs.readdirSync(admin) : []) {
        const entry = path.join(admin, w);
        const gitdir = path.join(entry, 'gitdir');
        const old = fs.readFileSync(gitdir, 'utf8').trim();
        const wt = move(path.dirname(old), from.root, to);
        const pointer = path.join(wt, '.git');
        const previous = move(entry, to, from.root).replaceAll('\\', '/');
        if (path.basename(old) === '.git' && fs.lstatSync(pointer, { throwIfNoEntry: false })?.isFile()
            && fs.readFileSync(pointer, 'utf8').trim() === `gitdir: ${previous}`) {
          fs.writeFileSync(gitdir, pointer.replaceAll('\\', '/') + '\n');
          // Windows rejects create and truncate flags on hidden pointers.
          const fd = fs.openSync(pointer, 'r+');
          try {
            fs.ftruncateSync(fd, 0);
            fs.writeFileSync(fd, `gitdir: ${entry.replaceAll('\\', '/')}\n`);
          } finally {
            fs.closeSync(fd);
          }
          continue;
        }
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

export function snapshot(name, build) {
  if (!snapshots.has(name)) snapshots.set(name, build());
  return relocate(name, snapshots.get(name), fs.mkdtempSync(path.join(TEST_TMP, 'copy-')));
}

// Fixture templates shared by every test file of a run, and by every run of the same program: a state is built once,
// kept under the test root, and copied from there. The key covers every source that shapes the state - the backlog
// component and this helper's own builders, and the state layout in src/names.mjs - and the Git release, so a code
// change or a different Git never reads an older template. A caller whose state also depends on its own files passes them
// as `sources` (see sharedSnapshot).
let fixtureKey;
const fixtureCache = new Map();
const hashDir = (hash, dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = path.join(dir, e.name);
    hash.update(`${path.relative(COMPONENT, p)}\0`);
    if (e.isDirectory()) hashDir(hash, p); else hash.update(fs.readFileSync(p));
  }
};
const sourceKey = () => {
  if (!fixtureKey) {
    const hash = createHash('sha256');
    hashDir(hash, COMPONENT);
    for (const file of [fileURLToPath(import.meta.url), path.resolve(COMPONENT, '../../src/names.mjs')]) { hash.update(path.basename(file)); hash.update(fs.readFileSync(file)); }
    hash.update(gitVersion() ?? 'unknown');
    // The UTC day keeps folders apart; loadTemplate bounds a template's age, which is what keeps a claim unexpired.
    fixtureKey = `${hash.digest('hex').slice(0, 20)}-${new Date().toISOString().slice(0, 10)}`;
  }
  return fixtureKey;
};
// A process starts from a template only while it is younger than two hours; one that already uses it goes on copying it
// past that age, until it exits. The 24-hour claim lease minus the furthest a test moves the clock forward (20 hours,
// test/dh-383-claims-and-capacity.test.mjs) leaves four, so a claim in a copy stays unexpired for about two hours
// after the process first used the template. An older template is rebuilt in place under the lock once no live process
// uses it; until then any other process that asks for it builds a private copy.
const TEMPLATE_MAX_AGE_MS = 2 * 3600000;
// HB_TEST_FIXTURES keeps the cache on disk when the scratch root is in memory (test/test-root.mjs, DH-1726).
export const fixturesRoot = () => (process.env.HB_TEST_FIXTURES ? path.resolve(process.env.HB_TEST_FIXTURES) : path.join(path.dirname(TEST_TMP), 'backlog-fixtures'));
const templateDir = (name) => path.join(fixturesRoot(), `${sourceKey()}-${name.replace(/[^a-z0-9]+/gi, '-')}`);
// A file a template names by absolute path (a path written into a hashed or committed file cannot be edited in a copy),
// kept at one place in the fixtures root, named by the hash of its text and rewritten by each build so the two-day prune
// never leaves a template pointing at a removed file. The rename is atomic, so a copy running it never sees a gap.
export function fixedFile(name, text) {
  const dir = path.join(fixturesRoot(), `file-${createHash('sha256').update(text).digest('hex').slice(0, 20)}`);
  const file = path.join(dir, name);
  fs.mkdirSync(dir, { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text);
  fs.renameSync(temp, file);
  return file;
}
// A template's map names each absolute path under its root relative to the root, so it reads in this process.
const encodeMap = (obj, root) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k,
  typeof v === 'string' && path.isAbsolute(v) && under(v, root) ? { p: path.relative(root, path.resolve(v)) } : { v }]));
// A process that reads a template copies it again on every later call, so it marks the template in use until it exits.
const marks = new Set();
function markInUse(dir) {
  const mark = path.join(dir, 'users', String(process.pid));
  if (marks.has(mark)) return;
  fs.mkdirSync(path.dirname(mark), { recursive: true });
  fs.writeFileSync(mark, '');
  if (!marks.size) process.once('exit', () => { for (const m of marks) fs.rmSync(m, { force: true }); });
  marks.add(mark);
}
const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const inUse = (dir) => { const users = path.join(dir, 'users'); return fs.existsSync(users) && fs.readdirSync(users).some(alive); };
const decodeMap = (map, root) => Object.fromEntries(Object.entries(map).map(([k, o]) => [k, o && typeof o === 'object' && 'p' in o ? path.join(root, o.p) : o?.v]));
function loadTemplate(name) {
  try {
    const dir = templateDir(name);
    const { map, built } = JSON.parse(fs.readFileSync(path.join(dir, 'map.json'), 'utf8'));
    if (!(Date.now() - built < TEMPLATE_MAX_AGE_MS)) return null;
    markInUse(dir);
    return decodeMap(map, path.join(dir, 'root'));
  } catch { return null; }
}
const waitCell = new Int32Array(new SharedArrayBuffer(4));
// Waits for another process to publish a template. The 60 s limit only turns a missing template into a private build
// (docs/testing.md, "Event waits"), and a lock older than 10 minutes is a builder that died, so it is removed and the
// waiter builds a private copy rather than rebuilding a folder a live reader may be copying.
function waitForTemplate(name) {
  const dir = templateDir(name);
  const lock = `${dir}.lock`;
  for (let end = performance.now() + 60000; performance.now() < end;) {
    const from = loadTemplate(name);
    if (from) return from;
    const held = fs.statSync(lock, { throwIfNoEntry: false });
    if (!held) return null;
    if (Date.now() - held.mtimeMs > 600000) { fs.rmSync(lock, { recursive: true, force: true }); return null; }
    Atomics.wait(waitCell, 0, 0, 20);
  }
  return null;
}
// A builder removes, to keep the test root small, every entry older than two days (the key holds the day; two days leaves
// a process that started just before midnight untouched), and every template past its age that no live process marked.
// The hour's margin covers the gap between a reader's age check and its mark, and readers of releases that wrote no mark.
const PRUNE_MARGIN_MS = 3600000;
let pruned = false;
function pruneTemplates() {
  if (pruned) return;
  pruned = true;
  const base = path.dirname(templateDir('prune'));
  for (const e of fs.readdirSync(base, { withFileTypes: true })) {
    const entry = path.join(base, e.name);
    try {
      if (fs.statSync(entry).mtimeMs < Date.now() - 2 * 86400000) { fs.rmSync(entry, { recursive: true, force: true }); continue; }
      if (fs.existsSync(`${entry}.lock`)) continue;
      const { built } = JSON.parse(fs.readFileSync(path.join(entry, 'map.json'), 'utf8'));
      if (Date.now() - built < TEMPLATE_MAX_AGE_MS + PRUNE_MARGIN_MS) continue;
      if (!inUse(entry)) fs.rmSync(entry, { recursive: true, force: true });
    } catch { /* not a template (a lock or a fixed file), or another run owns it */ }
  }
}
// Builds the state in place under the lock and publishes the map in one rename; every other process copies it. Returns
// null, and the caller builds a private copy, when the template is past its age but a live process still copies it.
function template(name, build) {
  const dir = templateDir(name);
  const lock = `${dir}.lock`;
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  let held = true;
  try { fs.mkdirSync(lock); } catch (e) { if (e.code !== 'EEXIST') throw e; held = false; }
  if (!held) return waitForTemplate(name);
  try {
    pruneTemplates();
    const already = loadTemplate(name);
    if (already) return already;
    if (inUse(dir)) return null;
    // What is left here is an expired template no live process marked, or the partial folder of a builder that died
    // before writing its map.
    // shortcut: a reader that checks the age just before it passes and marks just after this look is missed, a gap of
    // milliseconds; mark before the age check if it is ever seen.
    fs.rmSync(dir, { recursive: true, force: true });
    const root = path.join(dir, 'root');
    fs.mkdirSync(root, { recursive: true });
    const mapped = relocate(name, build(), root);
    fs.writeFileSync(path.join(dir, 'map.tmp'), JSON.stringify({ built: Date.now(), map: encodeMap(mapped, root) }));
    fs.renameSync(path.join(dir, 'map.tmp'), path.join(dir, 'map.json'));
    markInUse(dir);
    return mapped;
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}
// `sources` are the caller's own inputs to the built state: a file path (its bytes) or { text } (a value such as a
// builder fingerprint). Their hash, the runtime's version and its path join the template's name, so a changed source or
// another runtime builds a new template and never reuses an older one (a stand-in Archon under Bun names its runtime's
// path, DH-1911).
export function sharedSnapshot(name, build, sources = []) {
  if (sources.length) {
    const hash = createHash('sha256').update(`${process.version}\0${process.execPath}`);
    for (const s of sources) hash.update(typeof s === 'string' ? `${path.basename(s)}\0${fs.readFileSync(s)}` : `\0${s.text}`).update('\0\0');
    name = `${name} ${hash.digest('hex').slice(0, 12)}`;
  }
  if (!fixtureCache.has(name)) fixtureCache.set(name, loadTemplate(name) ?? template(name, build) ?? build());
  return relocate(name, fixtureCache.get(name), fs.mkdtempSync(path.join(TEST_TMP, 'copy-')));
}

// Named states, each built by the same commands as the tests' own setup; each level starts from a copy of the one before.
// They are shared templates: built once and copied from the test root by every file and run of the same program.
export const fixtures = {
  tasks: (n) => sharedSnapshot(`tasks ${n}`, () => freshSetup(n)),
  ready: () => sharedSnapshot('ready', () => {
    const p = fixtures.tasks(1);
    makeReady(p.project, 'DH-1');
    return p;
  }),
  claimed: () => sharedSnapshot('claimed', () => {
    const p = fixtures.ready();
    task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });
    return p;
  }),
  at: (stage) => sharedSnapshot(`at ${stage}`, () => {
    const p = fixtures.claimed();
    advance(p.project, 'DH-1', stage);
    return p;
  }),
};

// Appends commits to `ref` with one git fast-import, the way a large ledger is built without a process per commit.
// Each commit is { files: { path: text | null }, message? } (null deletes); a commit with no files keeps its parent's tree.
// A ref that does not exist yet starts a history. Returns the commit ids in order.
export function importCommits(repo, ref, commits) {
  const parts = [];
  const text = (t) => parts.push(Buffer.from(t, 'utf8'));
  const data = (s) => { const b = Buffer.from(s, 'utf8'); text(`data ${b.length}\n`); parts.push(b); text('\n'); };
  let start = '';
  try { start = execFileSync('git', ['rev-parse', '--verify', '-q', ref], { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* the ref does not exist yet */ }
  commits.forEach((c, n) => {
    text(`commit ${ref}\nmark :${n + 1}\ncommitter t <t@example.com> ${1760000000 + n} +0000\n`);
    data(c.message ?? `commit ${n + 1}`);
    if (n) text(`from :${n}\n`); else if (start) text(`from ${start}\n`);
    for (const [p, content] of Object.entries(c.files ?? {})) {
      if (content === null) text(`D ${p}\n`);
      else { text(`M 100644 inline ${p}\n`); data(content); }
    }
    text('\n');
  });
  commits.forEach((_, n) => text(`get-mark :${n + 1}\n`));
  text('done\n');
  const out = execFileSync('git', ['fast-import', '--quiet', '--done'], { cwd: repo, input: Buffer.concat(parts), encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  return out.split('\n').filter(Boolean);
}

// A receipt file as [path, text]: the fields every receipt carries, then `fields`. `n` makes the file name unique.
export function receiptFile(taskId, type, actor, n, fields = {}, role = 'coordinator') {
  const at = new Date(Date.UTC(2026, 10, 1) + n * 1000).toISOString();
  const data = { at, harness: { release: 'test', scriptHash: 'test' }, ...fields, task: taskId, type, actor: { kind: actor.startsWith('human:') ? 'human' : 'agent', id: actor, host: 'test', model: 'm', session: 's' }, role };
  const stamp = at.replace(/[-:]/g, '').replace('.', '');
  return [`receipts/${taskId === '*' ? '_global' : taskId}/${stamp}-${type}-${String(n).padStart(8, '0')}.json`, `${JSON.stringify(data, null, 2)}\n`];
}

// A task file as `hb task new` and refine() write it, for the equivalence fixtures.
export const taskFile = (id, { title = `Task ${id}`, owner = 'human:robert', description = `Do ${id}.` } = {}) => [
  `tasks/${id.toLowerCase()} - ${title.replace(/ /g, '-')}.md`,
  `---\nid: ${id}\ntitle: ${title}\nstatus: REFINING\ncreated_date: '2026-11-14 13:40'\nlabels: []\ndependencies: []\nordinal: 1\npo: human:robert\nowner: ${owner}\ncoordinator: claude:coord\nimplementer: pool:agents\nbaseline: main\nintegration: main\nenvironment: local\npaths:\n  - src/${id.toLowerCase()}\npermissions: none\n---\n\n## Description\n\n<!-- SECTION:DESCRIPTION:BEGIN -->\n${description}\n<!-- SECTION:DESCRIPTION:END -->\n\n## Scope\n\n<!-- SECTION:HB_SCOPE:BEGIN -->\nThe change.\n<!-- SECTION:HB_SCOPE:END -->\n\n## Excluded\n\n<!-- SECTION:HB_EXCLUDED:BEGIN -->\nEverything else.\n<!-- SECTION:HB_EXCLUDED:END -->\n\n## Acceptance Criteria\n\n<!-- AC:BEGIN -->\n- [ ] #1 It works\n<!-- AC:END -->\n\n## Definition of Done\n\n<!-- DOD:BEGIN -->\n- [ ] #1 Tests pass\n<!-- DOD:END -->\n\n## Implementation Plan\n\n<!-- SECTION:PLAN:BEGIN -->\n1. Build it\n<!-- SECTION:PLAN:END -->\n`,
];

// Puts a large synthetic history on top of the ledger of `project` (a setup() project whose DH-1 is READY and which holds
// an owner-backed wildcard appointment of `appointee`) and publishes it: `tasks` task files, `receipts` receipts of about
// 2 KB on as many commits, `appointed` of them coordinator adjudications by the appointee (the rest are grills by a
// reviewer), and empty commits up to `commits` in all, spread through the history. Returns the tip.
export function bulkLedger(project, { tasks, receipts, appointed, commits, appointee = 'claude:appointee' }) {
  const ref = 'refs/remotes/origin/hb/backlog';
  const template = git(project, 'show', `${ref}:${git(project, 'ls-tree', '-r', '--name-only', ref).split('\n').find((f) => /^tasks\/dh-1 - /.test(f))}`);
  const filler = 'x'.repeat(1700);
  const list = [{ files: Object.fromEntries(Array.from({ length: tasks - 1 }, (_, i) => { const id = `DH-${i + 2}`; return [`tasks/dh-${i + 2} - Task-${i + 2}.md`, template.replaceAll('DH-1', id).replaceAll('dh-1', id.toLowerCase()).replace('Task 1', `Task ${i + 2}`)]; })), message: 'tasks' }];
  const gap = Math.floor((commits - 1 - receipts) / receipts);
  for (let i = 0; i < receipts; i++) {
    const id = `DH-${2 + (i % (tasks - 1))}`;
    const coordinator = appointed > 0 && i % Math.floor(receipts / appointed) === 0 && i / Math.floor(receipts / appointed) < appointed;
    const [file, content] = coordinator
      ? receiptFile(id, 'adjudication', appointee, i, { subject: 'task', dispositions: [], note: filler })
      : receiptFile(id, 'grill', 'claude:reviewer', i, { taskVersion: 'a'.repeat(64), findings: [{ id: 'F1', severity: 'nit', text: filler }] }, 'reviewer');
    list.push({ files: { [file]: content }, message: `receipt ${i}` });
    for (let k = 0; k < gap; k++) list.push({ message: 'padding' });
  }
  while (list.length < commits) list.push({ message: 'padding' });
  importCommits(project, ref, list);
  git(project, 'push', '-q', '-f', 'origin', `${ref}:refs/heads/hb/backlog`);
  return git(project, 'rev-parse', ref);
}
