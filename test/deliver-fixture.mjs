// The project test/deliver-stop.test.mjs starts from: DH-1 and DH-2 claimed by codex:w1, an installed test release that
// the baseline ledger names, and a copied node binary in its HB_HOME as Archon. It is built once per test-file process,
// and each test gets its own copy (snapshot in backlog-helpers).
import fs from 'node:fs';
import path from 'node:path';
import { git, makeReady, setup, snapshot, task } from './backlog-helpers.mjs';
import { hashFile } from '../src/util.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, legacyWorkflow, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
export const GATES = ['provenance', 'verify', 'final-gate'];

function build() {
  const { project: p, root } = setup(2);
  const home = path.join(root, 'home');
  const plat = `${process.platform}-${process.arch}`;
  const archon = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(archon), { recursive: true });
  fs.copyFileSync(process.execPath, archon);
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

export const deliverProject = () => snapshot('deliver project', build);
