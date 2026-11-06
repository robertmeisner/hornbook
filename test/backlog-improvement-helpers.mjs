// DH-32: the fixtures the hb task improvement tests share: a ledger of 41 open ideas, the helper calls and the Jev stand-in.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { STATUSES, renderTask, taskFileName } from '../components/backlog/lib/format.mjs';
import { git, makeProject, snapshot, task, tmp } from './backlog-helpers.mjs';

export const STUB = path.join(import.meta.dirname, 'fixtures/jev/stub.mjs');
export const AS = 'hb:retrospective';

// Ends one call's whole process tree, then waits a bounded time for the call to close. On Windows taskkill /T takes the
// descendants (the Jev launcher, Git) down with the call; elsewhere the call is its own process group, which is signalled.
// The wait is bounded so a stuck call cannot hang the test, and it returns at once when the call has already exited.
export const CLEANUP_MS = 20_000;
export function endTree(call) {
  const { child } = call;
  if (child.exitCode === null && child.signalCode === null) {
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
      else process.kill(-child.pid, 'SIGKILL');
    } catch { /* the call or its group has already gone */ }
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, CLEANUP_MS);
    call.exited.then(() => { clearTimeout(timer); resolve(); });
  });
}

// A ledger with 41 open IDEA tasks, DH-1 to DH-41, pushed as one commit holding the files hb task init writes; init
// then only checks it out. Ledger writes are the slow part of these tests, so the fixture makes none. Every idea filed
// later sits beyond the first 40, where Jev's choices end but the duplicate check does not. DH-1 already has a note.
export const base = () => snapshot('improvement 41 tasks', () => {
  const p = makeProject();
  const dir = fs.mkdtempSync(path.join(p.root, 'ledger-'));
  fs.mkdirSync(path.join(dir, 'tasks'));
  fs.writeFileSync(path.join(dir, 'config.yml'), `task_prefix: DH\nstatuses: [${STATUSES.join(', ')}]\ndefault_status: IDEA\nremote_operations: false\ncheck_active_branches: false\n`);
  fs.writeFileSync(path.join(dir, 'hb.json'), `${JSON.stringify({ leaseHours: 24, staleDays: 14, maxCriteria: 15, maxPlanSteps: 20, maxRunChars: 20000 }, null, 2)}\n`);
  for (let n = 1; n <= 41; n++) {
    const meta = { id: `DH-${n}`, title: `Task ${n}`, status: 'IDEA', created_date: '2026-11-05 00:00', labels: [], dependencies: [], ordinal: n,
      po: '', owner: '', coordinator: '', implementer: '', baseline: '', integration: '', environment: '', paths: [], permissions: '' };
    const sections = { description: `Do ${meta.id}.`, acceptance: [], dod: [], ...(n === 1 && { notes: '- 2026-11-04: An earlier note' }) };
    fs.writeFileSync(path.join(dir, 'tasks', taskFileName(meta.id, meta.title)), renderTask(meta, sections));
  }
  git(dir, 'init', '-q');
  git(dir, '-c', 'core.autocrlf=false', 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Forty-one tasks');
  git(dir, 'push', '-q', p.remote, 'HEAD:refs/heads/hb/backlog');
  // snapshot() re-points every clone under the root at its copied origin; this one has none and is no longer needed.
  fs.rmSync(dir, { recursive: true, force: true });
  task(p.project, ['init']);
  return p;
});

// Reads use the ledger tip the last write left; only writes fetch.
export const read = (project, args) => task(project, [...args, '--no-fetch', '--json']);
export function body(text = 'The final gate failed twice. It is filed for triage.\n\nEvidence:\n- r1 2026-11-05 checks failed') {
  const file = path.join(tmp(), 'body.md');
  fs.writeFileSync(file, text);
  return file;
}
export const answer = (decisions) => {
  const file = path.join(tmp(), 'answer.json');
  fs.writeFileSync(file, JSON.stringify({ model: 'jev-stub-1.0.0', decisions }));
  return file;
};
export const pick = (value) => ({ status: 'selected', value, probability: 0.9, margin: 0.5 });
export const jev = (mode, keep) => ({ HB_JEV_LAUNCHER: STUB, ...(mode && { HB_JEV_STUB_ANSWER: mode }), ...(keep && { HB_JEV_STUB_KEEP: keep }) });
// One improvement call. A call with noFetch reads the ledger tip the last write left and writes nothing.
export const improvement = (project, { cause = 'final-gate-failed', title = 'The final gate of a run failed', text, env, judge = true, as = AS, fail = false, noFetch = false } = {}) =>
  task(project, ['improvement', '--title', title, '--body', body(text), '--cause', cause, '--run', 'r1,r2', '--json', ...(judge ? ['--judge'] : []),
    ...(noFetch ? ['--no-fetch'] : [])], { as, env, fail });
export const taskFiles = (project) => fs.readdirSync(path.join(project, 'backlog/tasks')).length;
