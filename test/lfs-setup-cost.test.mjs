// DH-1560: after checkSetup the gate records the LFS content in the worktree, and doctor shows the newest record.
// Files are marked with a .gitattributes filter=lfs rule alone: the machine's global and system git config is shut out, so
// no git-lfs filter runs and the files are stored as written.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { git } from './backlog-helpers.mjs';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { writeJson } from '../src/util.mjs';
import { sealRelease } from './release-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const root = fs.mkdtempSync(path.join(TEST_TMP, 'lfs-setup-cost-'));
process.on('exit', () => removeFolder(root));
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });

const POINTER = `version https://git-lfs.github.com/spec/v1\noid sha256:${'0'.repeat(64)}\nsize 3000\n`;
const ATTRIBUTES = '*.bin filter=lfs diff=lfs merge=lfs -text\n';
let n = 0;

describe('the gate records LFS content after checkSetup', () => {
  // A committed repository with one 3000-byte content .bin file and one pointer-text .bin file, and a release whose only
  // check passes; `setup` is the checkSetup command.
  function gateRun(setup) {
    const dir = path.join(root, `gate-${++n}`), repo = path.join(dir, 'repo'), out = path.join(dir, 'out');
    const shared = path.join(repo, '.archon/workflows/hornbook/.shared');
    fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
    git(repo, 'init', '-q');
    fs.writeFileSync(path.join(repo, '.git/info/exclude'), '.archon/\n');
    fs.writeFileSync(path.join(repo, '.gitattributes'), ATTRIBUTES);
    fs.writeFileSync(path.join(repo, 'content.bin'), 'x'.repeat(3000));
    fs.writeFileSync(path.join(repo, 'pointer.bin'), POINTER);
    git(repo, 'add', '.gitattributes', 'content.bin', 'pointer.bin');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
    writeJson(path.join(out, 'provenance.json'), { claimBaseline: git(repo, 'rev-parse', 'HEAD') });
    writeJson(path.join(shared, 'identity.json'), { release: 'r' });
    writeJson(path.join(shared, 'checks.json'), { test: `"${process.execPath}" -e ""` });
    writeJson(path.join(shared, 'check-setup.json'), setup);
    const r = spawnSync(process.execPath, [GATE, 'checks', out, 'verify'], {
      cwd: repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' },
    });
    return { r, record: JSON.parse(fs.readFileSync(path.join(out, 'check-setup.json'), 'utf8')) };
  }

  test('measured setup: only the content file counts, not the LFS store', () => {
    // The setup writes 5000 bytes into the LFS store, which the record must not count.
    const { r, record } = gateRun([process.execPath, '-e', 'const fs=require("fs");fs.mkdirSync(".git/lfs/objects/ab",{recursive:true});fs.writeFileSync(".git/lfs/objects/ab/obj","y".repeat(5000))']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(record.exitCode, 0);
    assert.deepEqual(record.lfs, { files: 1, bytes: 3000 });
  });

  test('failed setup: lfs is null', () => {
    const { r, record } = gateRun([process.execPath, '-e', 'process.exit(3)']);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(record.exitCode, 3);
    assert.ok('lfs' in record, JSON.stringify(record));
    assert.equal(record.lfs, null);
  });
});

describe('the doctor line', () => {
  const ENV = { ...process.env, HB_HOME: path.join(root, 'doctor-home'), HB_JEV_LAUNCHER: '', DEEPSEEK_API_KEY: '' };
  const EXTERNAL = { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] };
  const probe = {
    onPath: () => true, cli: () => ({ state: 'same' }), auth: () => ({ claude: true, codex: true }), plugins: () => [],
    codexTrusted: () => true, claudeHook: () => null, local: () => ({ entries: [], skipped: [] }), toolInstalled: () => true, jevLauncher: () => null,
  };
  // A git project with an active release and one filter=lfs file in its index; each entry of `runs` becomes a runs.jsonl
  // line, oldest first, whose artifacts folder holds `setup` as check-setup.json when it is given. `lfs: pointers` makes it a
  // release whose runs get stand-ins; `earlier` is a second release, of content runs, that is still there.
  function world(runs, { lfs, earlier, files = {} } = {}) {
    const dir = path.join(root, `doctor-${++n}`);
    const id = 'fixture-1.0.0';
    writeJson(path.join(dir, '.harness/active.json'), { release: id });
    writeJson(path.join(dir, `.harness/releases/${id}/release.json`), { id, components: {}, plugins: [], skills: {}, tools: {}, agents: ['claude'], archon: { provider: 'claude' } });
    writeJson(path.join(dir, `.harness/releases/${id}/archon/hornbook/.shared/checks.json`), { lint: 'x' });
    if (lfs) writeJson(path.join(dir, `.harness/releases/${id}/archon/hornbook/.shared/lfs.json`), { runs: lfs });
    sealRelease(path.join(dir, `.harness/releases/${id}`));
    if (earlier) writeJson(path.join(dir, `.harness/releases/${earlier}/release.json`), { id: earlier });
    writeJson(path.join(dir, 'harness.json'), { name: 'fixture', version: '1.0.0', archon: { provider: 'claude' }, checks: { lint: 'x' } });
    git(dir, 'init', '-q');
    fs.writeFileSync(path.join(dir, '.gitattributes'), ATTRIBUTES);
    fs.writeFileSync(path.join(dir, 'a.bin'), POINTER);
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    git(dir, 'add', '.gitattributes', 'a.bin', ...Object.keys(files));
    const lines = runs.map(({ run, setup, release }) => {
      const artifacts = path.join(dir, 'artifacts', run);
      fs.mkdirSync(artifacts, { recursive: true });
      if (setup) writeJson(path.join(artifacts, 'check-setup.json'), setup);
      return JSON.stringify({ run, workflow: 'hornbook-task', release, artifacts });
    });
    fs.writeFileSync(path.join(dir, '.harness/runs.jsonl'), lines.join('\n') + '\n');
    const out = [];
    const log = console.log;
    console.log = (...a) => out.push(a.join(' '));
    let report;
    try { report = doctor(dir, { probe, env: ENV, external: EXTERNAL }); printDoctor(report); } finally { console.log = log; }
    return { report, lines: out.filter((l) => l.startsWith('lfs check setup:')), all: out };
  }
  const base = { command: ['node', 'setup.cjs'], timedOut: false, log: 'check-setup.log' };

  test('doctor measured: the newest setup names the run, its seconds and its bytes, right after the lfs line', () => {
    const { report, lines, all } = world([
      { run: 'run-old', setup: { ...base, exitCode: 0, durationMs: 9000, lfs: { files: 2, bytes: 9 } } },
      { run: 'run-new', setup: { ...base, exitCode: 0, durationMs: 4200, lfs: { files: 1, bytes: 3000 } } },
    ]);
    assert.equal(lines.length, 1, all.join('\n'));
    assert.equal(lines[0], 'lfs check setup: run run-new (hornbook-task) took 4 s; 3000 bytes (3.0 kB) of LFS content in its worktree');
    assert.ok(all[all.indexOf(lines[0]) - 1].startsWith('lfs:'), all.join('\n'));
    assert.deepEqual(report.lfs.setup, { run: 'run-new', workflow: 'hornbook-task', durationMs: 4200, exitCode: 0, timedOut: false, lfs: { files: 1, bytes: 3000 } });
  });

  test('doctor failed and missing: a failed setup has no byte count, and no record says unknown', () => {
    const failed = world([
      { run: 'run-ok', setup: { ...base, exitCode: 0, durationMs: 4200, lfs: { files: 1, bytes: 3000 } } },
      { run: 'run-no-setup' },
      { run: 'run-failed', setup: { ...base, exitCode: 3, durationMs: 1600, lfs: null } },
    ]);
    assert.equal(failed.lines.length, 1, failed.all.join('\n'));
    assert.equal(failed.lines[0], 'lfs check setup: run run-failed (hornbook-task) failed (exit 3) after 2 s; LFS content in its worktree unknown');
    assert.doesNotMatch(failed.lines[0], /bytes/);
    const missing = world([{ run: 'run-no-setup' }]);
    assert.deepEqual(missing.lines, ['lfs check setup: unknown; no recorded run has a check setup record']);
    assert.equal(missing.report.lfs.setup, null);
  });

  test('doctor says how much every run copies, and when the setup filled every file', () => {
    const lfsLine = (w) => w.all.find((l) => l.startsWith('lfs:'));
    const setup = (bytes) => ({ ...base, exitCode: 0, durationMs: 4200, lfs: { files: 1, bytes } });
    const now = 'fixture-1.0.0', earlier = 'fixture-0.9.0', every = /that is every LFS file: name in checkSetup only those a check reads$/;
    const content = world([{ run: 'r', release: now, setup: setup(3000) }]);
    assert.match(lfsLine(content), /^lfs: 1 file tracked in Git LFS.*3\.0 kB/);
    assert.match(lfsLine(content), /each run gets a full copy/);
    assert.ok(lfsLine(content).includes('"lfs": { "runs": "pointers" }'), lfsLine(content));
    assert.equal(content.report.lfs.bytes, 3000);
    assert.doesNotMatch(content.lines[0], every, 'the runs of this project get the content');

    const all = world([{ run: 'r', release: now, setup: setup(3000) }], { lfs: 'pointers' });
    assert.match(all.lines[0], every);
    assert.match(lfsLine(all), /3\.0 kB/);
    assert.doesNotMatch(lfsLine(all), /full copy/);
    for (const [why, run, world2] of [
      ['a part of the files', { release: now, setup: setup(2000) }, {}],
      ['a run that got the content', { release: earlier, setup: setup(3000) }, { earlier }],
      ['a release that is gone', { release: earlier, setup: setup(3000) }, {}],
      ['a record without its release', { setup: setup(3000) }, {}],
    ]) assert.doesNotMatch(world([{ run: 'r', ...run }], { lfs: 'pointers', ...world2 }).lines[0], every, why);
  });

  test('a file committed without a pointer is not in the total, and does not pass for a filled one', () => {
    const files = { 'b.bin': 'x'.repeat(5000), 'c.bin': POINTER };
    const { report, lines, all } = world([{ run: 'r', release: 'fixture-1.0.0', setup: { ...base, exitCode: 0, durationMs: 1, lfs: { files: 1, bytes: 5000 } } }], { lfs: 'pointers', files });
    assert.equal(report.lfs.files, 3);
    assert.equal(report.lfs.bytes, 6000, 'two pointer files with the same content are two copies');
    assert.doesNotMatch(lines[0], /every LFS file/, all.join('\n'));
  });

  test('the other line forms: timed out, not recorded, sizes', async () => {
    const { checkSetupLine } = await import('../src/lfs-setup.mjs');
    const s = { run: 'r', workflow: 'hornbook-selftest', exitCode: 0, timedOut: false, durationMs: 499 };
    assert.equal(checkSetupLine({ ...s, exitCode: null, timedOut: true, lfs: null }), 'lfs check setup: run r (hornbook-selftest) timed out after 0 s; LFS content in its worktree unknown');
    assert.equal(checkSetupLine({ ...s, lfs: undefined }), 'lfs check setup: run r (hornbook-selftest) took 0 s; LFS content in its worktree unknown (not recorded)');
    assert.equal(checkSetupLine({ ...s, lfs: { files: 1, bytes: 999 } }), 'lfs check setup: run r (hornbook-selftest) took 0 s; 999 bytes of LFS content in its worktree');
    assert.equal(checkSetupLine({ ...s, durationMs: 360_500, lfs: { files: 9, bytes: 11_234_567_890 } }), 'lfs check setup: run r (hornbook-selftest) took 361 s; 11234567890 bytes (11.2 GB) of LFS content in its worktree');
    assert.equal(checkSetupLine({ ...s, lfs: { files: 2, bytes: 2_500_000 } }).includes('2500000 bytes (2.5 MB)'), true);
  });
});

// Windows cannot start such a stand-in from Git.
test('the shipped script gives Git LFS the files Git finds, and stops on a pattern without a file', { skip: process.platform === 'win32' }, () => {
  const dir = path.join(root, 'needs-script'), repo = path.join(dir, 'repo'), bin = path.join(dir, 'bin'), calls = path.join(dir, 'calls');
  const shared = path.join(repo, '.archon/workflows/hornbook/.shared'), script = path.join(shared, 'lfs-needs.mjs');
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${'0'.repeat(64)}\nsize 3\n`;
  const media = ['a.wav', 'audio/a.wav', 'audio/c[1].wav', 'audio/sub/b.wav'];
  fs.cpSync(path.join(ROOT, 'components/workflows/.shared'), shared, { recursive: true });
  assert.ok(fs.existsSync(script), 'the workflows ship the script');
  fs.mkdirSync(path.join(repo, 'audio/sub'), { recursive: true });
  for (const [name, text] of [...media.map((m) => [m, pointer]), ['audio/notes.txt', 'content\n'], ['.gitattributes', '*.wav filter=lfs -text\n']]) fs.writeFileSync(path.join(repo, name), text);
  git(repo, 'init', '-q');
  git(repo, 'add', '.');
  fs.mkdirSync(bin);
  // It records its arguments and fills every media file, as a store that holds them all.
  fs.writeFileSync(path.join(bin, 'git-lfs'), `#!/bin/sh\nprintf '%s\\n' "$@" >> "${calls}"\nfor f in ${media.map((m) => `'${m}'`).join(' ')}; do echo filled > "$f"; done\n`, { mode: 0o755 });
  const restore = (...needs) => {
    fs.rmSync(calls, { force: true });
    for (const name of media) fs.writeFileSync(path.join(repo, name), pointer);
    fs.writeFileSync(path.join(repo, 'hornbook.json'), JSON.stringify({ lfs: { needs } }));
    const r = spawnSync(process.execPath, [script, 'setup'], { cwd: repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } });
    return { ...r, given: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trimEnd().split('\n') : null };
  };
  const found = restore('audio/*.wav');
  // Git LFS reads [1] as a pattern for the one character 1; a ? matches the bracket itself and needs no backslash.
  assert.deepEqual(found.given, ['checkout', '--', 'audio/a.wav', 'audio/c?1?.wav', 'audio/sub/b.wav'], found.stderr);
  assert.equal(found.status, 0, found.stderr);
  // Git LFS reads a name without a folder as a pattern for every folder; the slash keeps it to the top one.
  assert.deepEqual(restore('a.wav').given, ['checkout', '--', '/a.wav']);
  const missing = restore('audio/*.wav', 'video/*.mp4');
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stderr, /video\/\*\.mp4/);
  assert.doesNotMatch(missing.stderr, /node:internal/, 'no stack trace around the message');
  assert.equal(missing.given, null);
  const empty = restore();
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.given, null);
});
