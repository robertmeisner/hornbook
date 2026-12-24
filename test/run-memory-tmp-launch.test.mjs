// DH-1731: `hb run hornbook-groom --task DH-1` with the stand-in Archon and a RAM root injected as a usable tmpfs
// (HB_TEST_MEMORY_TMP_ROOT, with HB_TEST_DISK_FREE_BYTES as its free space) gives the Archon process TMPDIR, TMP and TEMP
// in one private 0700 folder under <root>/hb-run-<uid>/, and the folder is gone once that process has exited.
// The fixture is the one test/disk-capacity-launch.test.mjs builds; the stand-in records its temp environment and exits.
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
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

test('a fresh launch gives Archon one private 0700 temp folder under <root>/hb-run-<uid>/ and removes it after Archon exits',
  { skip: process.platform !== 'linux' && 'Linux only: other platforms keep their temp folder', timeout: 120000 }, async () => {
    const root = fs.mkdtempSync(path.join(TEST_TMP, 'memory-launch-'));
    const home = path.join(root, 'home');
    const remote = path.join(root, 'remote.git');
    const p = path.join(root, 'project');
    git(root, 'init', '-q', '--bare', '-b', 'main', remote);
    git(root, 'clone', '-q', remote, p);
    for (const [k, v] of Object.entries({ 'user.name': 'tester', 'user.email': 'tester@example.com', 'commit.gpgsign': 'false' })) git(p, 'config', k, v);
    const relDir = path.join(p, '.harness/releases/test');
    const facts = writeWorkflows(relDir, { 'hornbook-groom': ['x'] });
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
    // The stand-in's `workflow run` writes the temp environment it got, with the folder's mode and owner record, and
    // exits without starting a run.
    const seen = path.join(root, 'archon-tmp.json');
    const shim = path.join(root, 'archon-shim.cjs');
    fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { const fs = require('fs');
  const args = process.argv.slice(2);
  if (require('path').basename(process.argv[1] ?? '') === 'project') { fs.writeSync(1, '{"projects":[]}'); process.exit(0); }
  if (require('path').basename(process.argv[1] ?? '') === 'workflow' && args[0] === 'run') {
    const { TMPDIR, TMP, TEMP } = process.env;
    let mode = null;
    try { mode = fs.statSync(TMPDIR).mode & 0o777; } catch { /* the assertions name a missing folder */ }
    fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ TMPDIR, TMP, TEMP, mode, owner: !!TMPDIR && fs.existsSync(require('path').join(TMPDIR, 'owner.json')) }));
    fs.writeSync(2, 'the stand-in starts no run\\n'); process.exit(1);
  }
  fs.writeSync(1, JSON.stringify(args[0] === 'runs' ? { runs: [], total: 0 } : { runs: [] })); process.exit(0); }`);
    const shm = path.join(root, 'shm');
    fs.mkdirSync(shm);
    const callerTmp = path.join(root, 'caller-tmp');
    fs.mkdirSync(callerTmp);
    const r = spawnSync(process.execPath, [CLI, 'run', 'hornbook-groom', '--task', 'DH-1', '--as', 'claude:tester', '--project', p], {
      cwd: TEST_TMP, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, HB_HOME: home, HB_STILL_WORKING_MS: '', TMPDIR: callerTmp, TMP: callerTmp, TEMP: callerTmp,
        HB_TEST_MEMORY_TMP_ROOT: shm, HB_TEST_DISK_FREE_BYTES: String(8e9), NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` },
    });
    assert.ok(fs.existsSync(seen), `the stand-in Archon was started: ${r.stderr}`);
    const got = JSON.parse(fs.readFileSync(seen, 'utf8'));
    const users = path.join(shm, `hb-run-${process.getuid()}`);
    assert.equal(path.dirname(got.TMPDIR), users, `TMPDIR ${got.TMPDIR} is one folder under ${users}`);
    assert.equal(got.TMP, got.TMPDIR);
    assert.equal(got.TEMP, got.TMPDIR);
    assert.equal(got.mode, 0o700, 'the run folder has mode 0700');
    assert.equal(got.owner, true, 'the folder records its owner');
    assert.equal(fs.statSync(users).mode & 0o777, 0o700, 'the per-user folder is made 0700');
    // The supervisor that waited for Archon removes the folder on its exit, which follows the stand-in's.
    await new Promise((resolve) => {
      const check = () => { if (!fs.existsSync(got.TMPDIR)) { watcher.close(); clearInterval(recheck); resolve(); } };
      const watcher = fs.watch(users, check);
      const recheck = setInterval(check, 250); // Watches can miss a change.
      check();
    });
    assert.deepEqual(fs.readdirSync(users), [], 'the launch\'s folder is gone once the Archon process has exited');
  });
