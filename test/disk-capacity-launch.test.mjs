// DH-1552: with disk.runGB 15 in the active release, `hb run hornbook-groom --task DH-1` refuses at 10 GB free before
// Archon starts the run and writes nothing, and `--preflight` prints the `disk:` line, as an `unmet:` line when short.
// The free space is the synthetic HB_TEST_DISK_FREE_BYTES reading; no real disk is filled.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { builderIdentity } from '../src/build.mjs';
import { storePath } from '../src/names.mjs';
import { importHost } from '../src/host.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'bin/hb.mjs');
const GB = 1e9;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

// A project with a local bare origin, an installed release with hornbook-groom and disk.runGB 15, a stub task script
// that shows DH-1 with a PO and no claim, and the stand-in Archon, which records every call and refuses to start a run.
const root = fs.mkdtempSync(path.join(TEST_TMP, 'disk-launch-'));
const home = path.join(root, 'home');
const remote = path.join(root, 'remote.git');
const p = path.join(root, 'project');
git(root, 'init', '-q', '--bare', '-b', 'main', remote);
git(root, 'clone', '-q', remote, p);
for (const [k, v] of Object.entries({ 'user.name': 'tester', 'user.email': 'tester@example.com', 'commit.gpgsign': 'false' })) git(p, 'config', k, v);
const relDir = path.join(p, '.harness/releases/test');
const facts = writeWorkflows(relDir, { 'hornbook-groom': ['x'] });
writeJson(path.join(relDir, 'archon/hornbook/.shared/disk.json'), { runGB: 15 });
installWorkflows(p, relDir);
const tools = { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(relDir, tools);
const content = releaseContent(relDir);
const builder = builderIdentity();
writeJson(path.join(relDir, 'release.json'), { id: 'test', content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, tools });
writeJson(path.join(p, '.harness/active.json'), { release: 'test', content, lockFingerprint, builder });
writeJson(path.join(p, '.harness/ledger.json'), { release: 'test', files: ledgerFiles(relDir), preexisting: {}, reused: {} });
writeFile(path.join(p, '.harness/bin/task.mjs'), "console.log(JSON.stringify({ id: 'DH-1', derived: { stage: 'IDEA' }, meta: { po: 'human:po', integration: 'main' }, size: { class: 'S' } }));\n");
fs.writeFileSync(path.join(p, '.git/info/exclude'), '.harness/releases/\n.harness/bin/\n');
git(p, 'add', '-A');
git(p, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.archon');
git(p, 'commit', '-qm', 'release');
git(p, 'push', '-q', 'origin', 'main');
importHost(ROOT, builder, { HB_HOME: home });
placeStandIn(path.join(storePath(home), 'tools/archon/test', path.basename(process.execPath)));
const calls = path.join(root, 'archon-calls.jsonl');
const shim = path.join(root, 'archon-shim.cjs');
fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { const fs = require('fs');
  const args = process.argv.slice(2);
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify([require('path').basename(process.argv[1] ?? ''), ...args]) + '\\n');
  if (require('path').basename(process.argv[1] ?? '') === 'project') { fs.writeSync(1, '{"projects":[]}'); process.exit(0); }
  if (args[0] === 'run') { fs.writeSync(2, 'the stand-in starts no run\\n'); process.exit(1); }
  fs.writeSync(1, JSON.stringify(args[0] === 'runs' ? { runs: [], total: 0 } : { runs: [] })); process.exit(0); }`);

const hb = (free, ...args) => spawnSync(process.execPath, [CLI, 'run', 'hornbook-groom', '--task', 'DH-1', '--as', 'claude:tester', ...args, '--project', p], {
  cwd: TEST_TMP, encoding: 'utf8', windowsHide: true,
  env: { ...process.env, HB_HOME: home, HB_STILL_WORKING_MS: '', HB_TEST_DISK_FREE_BYTES: String(free), NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` },
});
const journal = path.join(p, '.harness/runs.jsonl');
const state = () => ({
  journal: fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8') : null,
  branches: git(p, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/hb', 'refs/remotes/origin/hb'),
  remote: git(remote, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/hb'),
  worktrees: git(p, 'worktree', 'list', '--porcelain'),
});
const workflowRuns = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  .filter(([cmd, sub]) => cmd === 'workflow' && sub === 'run');

test('at 10 GB free a groom launch refuses with nothing launched, starts no workflow run and writes nothing', () => {
  const before = state();
  const r = hb(10 * GB);
  assert.notEqual(r.status, 0, r.stderr);
  assert.match(r.stderr, /disk: 10\.0 GB free under .*workspaces, below the 15\.0 GB one run needs \(disk\.runGB 15\).*; nothing launched/);
  assert.deepEqual(workflowRuns(), [], 'the stand-in records no workflow run call');
  assert.deepEqual(state(), before, 'runs.jsonl, the hb/ branches and the worktree list are unchanged');
  // The same launch at 40 GB free prints the disk line and reaches Archon's workflow run, which the stand-in refuses.
  const fits = hb(40 * GB);
  assert.match(fits.stderr, /^disk: 40\.0 GB free under .*workspaces, 15\.0 GB needed \(disk\.runGB\), 25\.0 GB left after the run$/m);
  assert.equal(workflowRuns().length, 1, fits.stderr);
});

test('--preflight prints the disk line and exits 0 at 40 GB free, and an unmet line with exit 1 at 10 GB', () => {
  const fits = hb(40 * GB, '--preflight');
  assert.equal(fits.status, 0, fits.stdout + fits.stderr);
  assert.match(fits.stdout, /^disk: 40\.0 GB free under .*workspaces, 15\.0 GB needed \(disk\.runGB\), 25\.0 GB left after the run$/m);
  const short = hb(10 * GB, '--preflight');
  assert.equal(short.status, 1, short.stdout + short.stderr);
  assert.match(short.stdout, /^unmet: disk: 10\.0 GB free under .*workspaces, below the 15\.0 GB one run needs \(disk\.runGB 15\)/m);
});
