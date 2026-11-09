// Disposable release fixtures whose release.json facts are derived from the files the release records, as buildRelease
// writes them: rendered workflows (inside the content hash) and a pinned harness.lock.json (named by its fingerprint).
// Tests that go through the host entry point use these, so the release facts can be proven before they are used.
import fs from 'node:fs';
import path from 'node:path';
import { lockFingerprint } from '../src/resolve.mjs';
import { treeHash, walk } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const LEGACY_WORKFLOW = path.join(ROOT, 'test/fixtures/legacy-review-workflow.yaml');
export const PLATFORM = `${process.platform}-${process.arch}`;

// A rendered workflow with exactly these gate nodes, as renderWorkflows writes one.
export function gateWorkflow(gates, { name = 'workflow', body = '' } = {}) {
  return `name: ${name}\nprovider: claude\nmodel: test\neffort: high\nnodes:\n${gates.map((id) => `  - id: ${id} # hb:gate\n    bash: "true"\n`).join('')}${body}`;
}

// The legacy review schema with the gates a harness-task release declares and the session every prompt node records now.
// reviewContract still reads the legacy schema from it.
export function legacyWorkflow(gates, name = 'harness-task') {
  const body = fs.readFileSync(LEGACY_WORKFLOW, 'utf8').replace(/^nodes:\n/, '').replace(/^(  - id: review-r1\n)/m, '$1    context: fresh\n');
  return gateWorkflow(gates, { name, body });
}

export function writeWorkflow(dir, name, text) {
  const file = path.join(dir, 'archon/harness', name, `${name}.yaml`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

// Every workflow release.json names is a rendered workflow with exactly those gates.
export function writeWorkflows(dir, gates, texts = {}) {
  for (const [name, ids] of Object.entries(gates)) writeWorkflow(dir, name, texts[name] ?? gateWorkflow(ids, { name }));
}

// The lock pins the tool versions the release records, and its fingerprint authenticates them.
export function writeLock(dir, tools) {
  const components = Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name, { kind: 'tool', version: tool.version, commit: 'a'.repeat(40), assets: tool.assets ?? {} }]));
  const fingerprint = lockFingerprint(components);
  fs.writeFileSync(path.join(dir, 'harness.lock.json'), JSON.stringify({ lockVersion: 1, name: 'fixture', fingerprint, components }));
  return fingerprint;
}

// The release content: every file the release record hashes, which excludes release.json and its lock.
export const releaseContent = (dir) => treeHash(dir, walk(dir).filter((f) => f !== 'release.json' && f !== 'harness.lock.json'));
