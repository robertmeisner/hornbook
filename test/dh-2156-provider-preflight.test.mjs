// DH-2156 (issue #232): with ARCHON_HOME set to a home whose 0.19.0 engine folder holds no provider receipts, the run
// preflight fails with one `unmet:` line naming that engine home, each provider the release binds and `hb tools`; a real
// launch refuses with the same message before Archon starts and writes no launch line; doctor lists the same fix. A home
// holding a v0.19.0 receipt for every bound provider is not flagged. The engine is a stand-in Archon pinned at 0.19.0
// that records every call and refuses to start a run; the receipts are stand-ins with the fields hb reads.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { builderIdentity } from '../src/build.mjs';
import { doctorProbe, nextSteps } from '../src/doctor.mjs';
import { storePath } from '../src/names.mjs';
import { importHost } from '../src/host.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { writeProviderReceipt } from './archon-fixtures.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'bin/hb.mjs');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

// A project with a local bare origin, an installed release with hornbook-groom that pins Archon 0.19.0 and binds claude,
// a stub task script that shows DH-1 with a PO and no claim, and the stand-in Archon.
const root = fs.mkdtempSync(path.join(TEST_TMP, 'provider-gap-'));
const home = path.join(root, 'home');
const archonHome = path.join(root, 'archon');
const engineHome = path.join(archonHome, 'hornbook-engines', '0.19.0');
const remote = path.join(root, 'remote.git');
const p = path.join(root, 'project');
git(root, 'init', '-q', '--bare', '-b', 'main', remote);
git(root, 'clone', '-q', remote, p);
for (const [k, v] of Object.entries({ 'user.name': 'tester', 'user.email': 'tester@example.com', 'commit.gpgsign': 'false' })) git(p, 'config', k, v);
const relDir = path.join(p, '.harness/releases/test');
const facts = writeWorkflows(relDir, { 'hornbook-groom': ['x'] });
installWorkflows(p, relDir);
const tools = { archon: { version: '0.19.0', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(relDir, tools);
const content = releaseContent(relDir);
const builder = builderIdentity();
writeJson(path.join(relDir, 'release.json'), { id: 'test', content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, tools, archon: { provider: 'claude' } });
writeJson(path.join(p, '.harness/active.json'), { release: 'test', content, lockFingerprint, builder });
writeJson(path.join(p, '.harness/ledger.json'), { release: 'test', files: ledgerFiles(relDir), preexisting: {}, reused: {} });
writeFile(path.join(p, '.harness/bin/task.mjs'), "console.log(JSON.stringify({ id: 'DH-1', derived: { stage: 'IDEA' }, meta: { po: 'human:po', integration: 'main' }, size: { class: 'S' } }));\n");
fs.writeFileSync(path.join(p, '.git/info/exclude'), '.harness/releases/\n.harness/bin/\n');
git(p, 'add', '-A');
git(p, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.archon');
git(p, 'commit', '-qm', 'release');
git(p, 'push', '-q', 'origin', 'main');
importHost(ROOT, builder, { HB_HOME: home });
placeStandIn(path.join(storePath(home), 'tools/archon/0.19.0', path.basename(process.execPath)));
const calls = path.join(root, 'archon-calls.jsonl');
const shim = path.join(root, 'archon-shim.cjs');
fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { const fs = require('fs');
  const args = process.argv.slice(2);
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify([require('path').basename(process.argv[1] ?? ''), ...args]) + '\\n');
  if (require('path').basename(process.argv[1] ?? '') === 'project') { fs.writeSync(1, '{"projects":[]}'); process.exit(0); }
  if (args[0] === 'run') { fs.writeSync(2, 'the stand-in starts no run\\n'); process.exit(1); }
  fs.writeSync(1, JSON.stringify(args[0] === 'runs' ? { runs: [], total: 0 } : { runs: [] })); process.exit(0); }`);

const env = { ...process.env, HB_HOME: home, ARCHON_HOME: archonHome, HB_STILL_WORKING_MS: '', HB_TEST_DISK_FREE_BYTES: String(1e12) };
const hb = (...args) => spawnSync(process.execPath, [CLI, 'run', 'hornbook-groom', '--task', 'DH-1', '--as', 'claude:tester', ...args, '--project', p], {
  cwd: TEST_TMP, encoding: 'utf8', windowsHide: true, env: { ...env, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` },
});
const journal = path.join(p, '.harness/runs.jsonl');
const launchRecord = () => (fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8') : null);
const workflowRuns = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  .filter(([cmd, sub]) => cmd === 'workflow' && sub === 'run');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const GAP = new RegExp(`providers: the Archon home ${escape(engineHome)} holds no v0\\.19\\.0 provider for claude, which this release runs on; register them with: hb tools`);
const providerUnmet = (stdout) => stdout.split('\n').filter((l) => l.startsWith('unmet: providers:'));
const receipts = (present) => {
  fs.rmSync(path.join(engineHome, 'plugins'), { recursive: true, force: true });
  if (present) writeProviderReceipt(engineHome, 'claude', 'v0.19.0');
};
// Doctor's own probe on this project, with no CLI on PATH, so no program is started for the Claude, Codex or hb rows.
const doctorEnv = { ...env, CLAUDE_BIN_PATH: path.join(root, 'no-claude') };
const providerItems = () => nextSteps(p, { probe: { ...doctorProbe(p, doctorEnv), onPath: () => false, cli: () => null, origin: () => ({ kind: 'path' }) }, env: doctorEnv })
  .items.filter((i) => i.id === 'archon-providers');

test('preflight names hb tools for a home with no providers', () => {
  receipts(false);
  const r = hb('--preflight');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const lines = providerUnmet(r.stdout);
  assert.equal(lines.length, 1, r.stdout);
  assert.match(lines[0], GAP);
  assert.deepEqual(workflowRuns(), []);
});

test('a launch refuses before Archon starts', () => {
  receipts(false);
  const before = launchRecord();
  const r = hb();
  assert.notEqual(r.status, 0, r.stderr);
  assert.match(r.stderr, GAP);
  assert.deepEqual(workflowRuns(), [], 'the stand-in records no workflow run call');
  assert.equal(launchRecord(), before, 'the launch record is unchanged');
});

test('a home holding every provider passes', () => {
  receipts(true);
  const pre = hb('--preflight');
  assert.deepEqual(providerUnmet(pre.stdout), [], pre.stdout);
  assert.doesNotMatch(pre.stdout + pre.stderr, /register them with: hb tools/);
  const before = workflowRuns().length;
  const r = hb();
  assert.doesNotMatch(r.stderr, /register them with: hb tools/);
  assert.equal(workflowRuns().length, before + 1, r.stderr);
});

test('doctor lists hb tools for the gap', () => {
  receipts(false);
  const [item, ...rest] = providerItems();
  assert.deepEqual(rest, []);
  assert.equal(item.actor, 'agent');
  assert.equal(item.step, 'hb tools');
  assert.match(item.what, new RegExp(`${escape(engineHome)}.*claude`));
  receipts(true);
  assert.deepEqual(providerItems(), []);
});
