// The project test/deliver-stop.test.mjs starts from: DH-1 and DH-2 claimed by codex:w1, an installed test release that
// the baseline ledger names, and the Node executable linked into its HB_HOME as Archon (placed by deliverProject, not built into the snapshot). It is built once per run
// as a shared template, and each test gets its own copy (sharedSnapshot in backlog-helpers).
import fs from 'node:fs';
import path from 'node:path';
import { git, makeReady, setup, sharedSnapshot, task } from './backlog-helpers.mjs';
import { hashFile } from '../src/util.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, legacyWorkflow, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';

import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const ARCHON_REL = path.join('.dev-harness/tools/archon/test', path.basename(process.execPath));
export const GATES = ['provenance', 'verify', 'final-gate'];

// Publish the dispatched message in the inventory only when the stand-in starts the run. The detail file keeps
// each test's independent historical and provenance evidence for --check.
export function writeDeliveryArchonShim(shim, fixture, { listing, launches } = {}) {
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
    const fs = require('fs'), path = require('path'), os = require('os');
    const [, mode, workflow, ...args] = process.argv.slice(1);
    const out = (value) => fs.writeSync(1, JSON.stringify(value));
    if (path.basename(process.argv[1] ?? '') === 'project') { out({ projects: [] }); process.exit(0); }
    const fixture = ${JSON.stringify(fixture)};
    const listing = ${JSON.stringify(listing)};
    const launches = ${JSON.stringify(launches)};
    // An optional listing-all file answers the all-projects read alone, so a run can be listed outside this project's scope.
    const listed = listing && workflow === '--all' && fs.existsSync(listing + '-all') ? listing + '-all' : listing;
    if (mode === 'runs' && listed && fs.existsSync(listed)) {
      fs.writeSync(1, fs.readFileSync(listed));
      process.exit(0);
    }
    const detail = JSON.parse(fs.readFileSync(fixture, 'utf8'));
    const id = path.basename(detail.transcript_path ?? '', '.jsonl');
    const registered = fixture + '.run';
    if (mode === 'answer' && workflow === id && args[0] === '--occurrence' && args[1] === detail.metadata.wait.pauseId &&
        args[2] === '--text' && args[3].includes('Confirmed')) fs.writeFileSync(fixture, JSON.stringify({ ...detail, status: 'running' }));
    if (mode === 'run') {
      // The published row attributes the run by the checkout it started from, not by a working path: these fixtures
      // keep their run worktrees for a recheck, where a real Archon run's path would let hb retire it.
      const row = { id, workflow_name: workflow, status: detail.status, user_message: args.at(-1),
        metadata: { execution_owner: { host: os.hostname(), pid: process.pid }, workflow_source: { origin: process.cwd() } } };
      const temporary = registered + '.' + process.pid;
      fs.writeFileSync(temporary, JSON.stringify(row));
      fs.renameSync(temporary, registered);
      if (launches) fs.appendFileSync(launches, 'launch\\n');
    }
    if (mode === 'runs') {
      const row = fs.existsSync(registered) ? JSON.parse(fs.readFileSync(registered, 'utf8')) : null;
      const runs = row?.id === id ? [row] : [];
      out({ runs, total: runs.length });
    } else out(detail);
    process.exit(0);
  }`);
}

// Waits until the detached supervisor of a launch in `project` has ended: `hb run` without --wait returns while it still
// runs, and its recording runs Git in the run's worktree (DH-1888). Bounded, and a supervisor that never ends fails the
// caller. A log the launcher opened before the supervisor wrote its pid line says nothing yet.
export async function supervisorEnded(project) {
  const dir = path.join(project, '.harness');
  let live = [];
  for (let i = 0; i < 1200; i++) {
    const pids = fs.readdirSync(dir).filter((f) => /^last-run-.*\.log$/.test(f)).map((f) => {
      try { return Number(fs.readFileSync(path.join(dir, f), 'utf8').match(/supervisor-pid (\d+)/)?.[1]) || null; } catch { return null; }
    }).filter(Boolean);
    live = pids.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
    if (pids.length && !live.length) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`the launch's detached supervisor in ${project} did not end (${live.length ? `pid ${live.join(', ')} still runs` : 'no supervisor-pid line in .harness/last-run-*.log'})`);
}

function build() {
  const { project: p, root } = setup(2);
  const home = path.join(root, 'home');
  const plat = `${process.platform}-${process.arch}`;
  // The tool folder stays in the snapshot (so the store resolves to the old .dev-harness name); deliverProject() places the binary.
  fs.mkdirSync(path.dirname(path.join(home, ARCHON_REL)), { recursive: true });
  fs.mkdirSync(path.join(p, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  // The release copy holds the harness files the ledger names, as a build copies them, and its content hash is its folder's.
  // A run that names this release is checked against it and against the baseline ledger, as an installed release is.
  const relDir = path.join(p, '.harness/releases/test');
  for (const f of git(p, 'ls-files', '.harness/bin').split('\n').filter(Boolean)) {
    const dest = path.join(relDir, 'bin', f.slice('.harness/bin/'.length));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(p, f), dest);
  }
  const gates = { 'hornbook-task': GATES };
  const facts = writeWorkflows(relDir, gates, { 'hornbook-task': legacyWorkflow(GATES) });
  installWorkflows(p, relDir);
  git(p, 'add', '-f', '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml');
  const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
  const lockFingerprint = writeLock(relDir, tools);
  const content = releaseContent(relDir);
  const builder = builderIdentity();
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', skills: {}, content, lockFingerprint, gates: facts.gates, sessions: facts.sessions, tools }));
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
  importHost(ROOT, builder, { HB_HOME: home });
  // The task branches are cut from main, so main holds the active release and the run's surfaces are unchanged.
  const preexisting = Object.fromEntries(git(p, 'ls-files', '.harness/bin').split('\n').map((f) => [f, hashFile(path.join(p, f))]));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(relDir), reused: {}, preexisting }));
  git(p, 'add', '.harness/ledger.json', '.harness/active.json');
  git(p, 'commit', '-qm', 'harness test');
  git(p, 'push', '-q', 'origin', 'main');
  for (const id of ['DH-1', 'DH-2']) {
    makeReady(p, id);
    task(p, ['claim', id], { as: 'codex:w1' });
  }
  return { root, project: p, home, lockFingerprint, builder };
}

// The stand-in Archon is the Node executable, linked into each delivered copy (DH-1238). The snapshot template holds no
// copy of it: a template that does would copy 126 MB for every use, so a copy found before placement fails the use.
export function deliverProject() {
  const sources = [import.meta.filename, path.join(ROOT, 'test/release-fixture.mjs'), path.join(ROOT, 'test/fixtures/legacy-review-workflow.yaml'), { text: JSON.stringify(builderIdentity()) }];
  const copy = sharedSnapshot('deliver project', build, sources);
  const archon = path.join(copy.home, ARCHON_REL);
  if (fs.existsSync(archon)) throw new Error(`the delivery snapshot already holds the stand-in at ${archon}; build() must leave it out`);
  placeStandIn(archon);
  return copy;
}
