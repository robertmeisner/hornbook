import { stateRel, workflowLayout } from '../src/names.mjs';
// Disposable release fixtures whose release.json facts are derived from the files the release records, as buildRelease
// writes them: rendered workflows (inside the content hash) and a pinned harness.lock.json (named by its fingerprint).
// Tests that go through the host entry point use these, so the release facts can be proven before they are used.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { checkGateRules, checkSessionRules } from '../src/build.mjs';
import { lockFingerprint } from '../src/resolve.mjs';
import { hashFile, sha256, treeHash, walk } from '../src/util.mjs';
import { standInBytes } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const LEGACY_WORKFLOW = path.join(ROOT, 'test/fixtures/legacy-review-workflow.yaml');
export const PLATFORM = `${process.platform}-${process.arch}`;

// A rendered workflow with exactly these gate nodes, as renderWorkflows writes one.
export function gateWorkflow(gates, { name = 'workflow', body = '' } = {}) {
  return `name: ${name}\nprovider: claude\nmodel: test\neffort: high\nnodes:\n${gates.map((id) => `  - id: ${id} # hb:gate\n    bash: "true"\n`).join('')}${body}`;
}

// The legacy review schema with the gates a hornbook-task release declares and the session every prompt node records now.
// reviewContract still reads the legacy schema from it.
export function legacyWorkflow(gates, name = 'hornbook-task') {
  const body = fs.readFileSync(LEGACY_WORKFLOW, 'utf8').replace(/^nodes:\n/, '').replace(/^(  - id: review-r1\n)/m, '$1    context: fresh\n');
  return gateWorkflow(gates, { name, body });
}

export function writeWorkflow(dir, name, text, layout = workflowLayout(dir)) {
  const file = path.join(dir, layout.release, name, `${name}.yaml`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

// Every workflow release.json names is a rendered workflow with exactly those gates. Returns the gate and session
// facts the builder would record for the written files, so release.json carries what its own content proves.
export function writeWorkflows(dir, gates, texts = {}, layout = workflowLayout(dir)) {
  const facts = { gates: {}, sessions: {} };
  for (const [name, ids] of Object.entries(gates)) {
    const text = texts[name] ?? gateWorkflow(ids, { name });
    writeWorkflow(dir, name, text, layout);
    facts.gates[name] = checkGateRules(name, text);
    facts.sessions[name] = checkSessionRules(name, text);
  }
  return facts;
}

// The lock pins the tool versions the release records, and its fingerprint authenticates them.
export function writeLock(dir, tools) {
  const components = Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name, { kind: 'tool', version: tool.version, commit: 'a'.repeat(40), assets: tool.assets ?? (name === 'archon' ? { [PLATFORM]: { name: path.basename(process.execPath), sha256: sha256(standInBytes()) } } : {}) }]));
  const fingerprint = lockFingerprint(components);
  fs.writeFileSync(path.join(dir, 'harness.lock.json'), JSON.stringify({ lockVersion: 1, name: 'fixture', fingerprint, components }));
  return fingerprint;
}

// The release content: every file the release record hashes, which excludes release.json and its lock.
export const releaseContent = (dir) => treeHash(dir, walk(dir).filter((f) => f !== 'release.json' && f !== 'harness.lock.json'));

// Writes `files` (text, or data kept as JSON) into release folder `dir`, then the record that makes the folder a whole release.
export function writeRelease(dir, files = {}, record = {}) {
  for (const [name, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), typeof data === 'string' ? data : JSON.stringify(data));
  }
  fs.mkdirSync(dir, { recursive: true });
  const release = { id: path.basename(dir), ...record, content: releaseContent(dir) };
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify(release));
  return release;
}

// Makes release folder `dir` whole again after a test wrote its files by hand; any other record it holds is kept.
export function sealRelease(dir) {
  const file = path.join(dir, 'release.json');
  return writeRelease(dir, {}, fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});
}

// Commits the active release of `project` and pushes it to the origin it may have: a launch asks for a saved setup.
export function saveSetup(project, to = 'HEAD') {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: project, encoding: 'utf8', windowsHide: true });
  git('add', '-f', '--', stateRel(project, 'active.json'));
  git('commit', '-q', '-m', 'Set up Hornbook', '--', stateRel(project, 'active.json'));
  if (git('remote').split('\n').includes('origin')) git('push', '-q', 'origin', to);
}

// The ledger a project activation would record for this release: the installed copies of its rendered workflows, so a
// baseline ledger and the release agree before a run starts.
export function ledgerFiles(dir) {
  const layout = workflowLayout(dir);
  return Object.fromEntries(walk(path.join(dir, layout.release)).map((f) => [`${layout.installed}/${f}`, hashFile(path.join(dir, layout.release, f))]));
}

// The installed surface those ledger entries name, as activate() installs it.
export function installWorkflows(project, dir) {
  const layout = workflowLayout(dir);
  const source = path.join(dir, layout.release);
  for (const f of walk(source)) {
    const target = path.join(project, layout.installed, f);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(source, f), target);
  }
}
