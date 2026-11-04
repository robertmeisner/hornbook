// Test helpers: a project with a bare remote and the backlog script installed at .harness/bin.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const COMPONENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../components/backlog');

export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

export function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-backlog-'));
  const remote = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const project = clone(root, remote, 'p');
  fs.writeFileSync(path.join(project, 'app.txt'), 'v1\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'app');
  git(project, 'push', '-q', 'origin', 'main');
  return { root, remote, project };
}

export function clone(root, remote, name) {
  const dir = path.join(root, name);
  git(root, 'clone', '-q', remote, dir);
  git(dir, 'config', 'user.name', 'tester');
  git(dir, 'config', 'user.email', 'tester@example.com');
  git(dir, 'config', 'core.autocrlf', 'false');
  fs.cpSync(COMPONENT, path.join(dir, '.harness/bin'), { recursive: true });
  return dir;
}

// Runs the task script and returns its exit status and both streams. Every read fetches unless the caller sets
// HB_FETCH_WINDOW; `nodeArgs` go before the script path.
export function run(project, args, { as, env = {}, nodeArgs = [] } = {}) {
  const full = [...args, ...(as ? ['--as', as] : [])];
  return spawnSync(process.execPath, [...nodeArgs, path.join(project, '.harness/bin/task.mjs'), ...full], {
    cwd: project, encoding: 'utf8', env: { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_FETCH_WINDOW: '0', ...env },
  });
}

// Runs the task script; returns parsed JSON for --json calls.
export function task(project, args, { as, env = {}, fail = false, anyExit = false } = {}) {
  const full = [...args, ...(as ? ['--as', as] : [])];
  const res = run(project, args, { as, env });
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

export const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hb-f-'));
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-r-'));
  task(project, ['record', id, 'grill', '--file', writeJsonFile(tmp, 'g.json', { findings: [{ id: 'F1', severity: 'should', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  const g = task(project, ['history', '--task', id, '--json']).history.find((r) => r.type === 'grill').receipt;
  task(project, ['record', id, 'adjudication', '--file', writeJsonFile(tmp, 'a.json', { subject: 'task', dispositions: [{ receipt: g, finding: 'F1', disposition: 'accepted', note: 'no change needed' }] })], { as: 'claude:coord' });
  task(project, ['ready', id, '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
}

export const stageOf = (project, id) => task(project, ['status', id, '--json']).stage;

// Moves a claimed task forward one stage at a time until it reaches `to`, the way the flow test does.
// Each commit gets a run receipt from the claimant, as hb run records it; `runs: false` follows the manual flow.
export function advance(project, id, to, { runs = true } = {}) {
  const t = tmp();
  const file = `${task(project, ['show', id, '--json']).meta.paths[0]}/${id}.txt`;
  const steps = {
    IMPLEMENTING: () => {
      const head = commitOnTaskBranch(project, id, file);
      const s = task(project, ['status', id, '--json']);
      const claimant = (s.claim ?? s.released).actor.id;
      if (runs) task(project, ['record', id, 'run', '--file', writeJsonFile(t, 'run.json', { run: `run-${head.slice(0, 8)}`, head, verdict: 'pass', claimant, role: 'implementer' })], { as: claimant });
    },
    REVIEW: () => {
      const base = task(project, ['status', id, '--json']).batchBaseline;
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
  for (let s = stageOf(project, id); s !== to; s = stageOf(project, id)) {
    if (!steps[s]) throw new Error(`cannot advance ${id} from ${s} to ${to}`);
    steps[s]();
  }
}

export const ledgerTip = (remote) => git(remote, 'rev-parse', 'refs/heads/hb/backlog');

// A second clone of the same remote derives the same tasks and stages.
export function sameInClone(root, remote, project) {
  const other = clone(root, remote, `c${Date.now()}`);
  const rows = (p) => task(p, ['list', '--json']).tasks.map((r) => [r.id, r.stage]);
  return [rows(project), rows(other)];
}
