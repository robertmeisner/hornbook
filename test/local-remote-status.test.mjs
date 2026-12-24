// DH-1561: doctor says whether origin is the local bare hb init --local-remote makes for this checkout path, and a
// moved checkout's bare is re-adopted only by giving it the canonical path, the one ownership proof hb has.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { hasUnmanagedOriginPushTarget, initProject, localRemotePath } from '../src/edit.mjs';
import { localRemoteLine, localRemoteStatus } from '../src/local-remote-status.mjs';
import { readOrigin } from '../src/uninstall-all.mjs';

const HOSTED_LINE = 'origin: unmanaged: a hosted URL, not a local remote made by hb init --local-remote; hb upgrade pushes nothing to it and hb uninstall --all never deletes it';
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const savedHome = process.env.HB_HOME;
let n = 0;

before(() => { process.env.HB_HOME = path.join(TEST_TMP, 'home'); });
after(() => {
  if (savedHome === undefined) delete process.env.HB_HOME; else process.env.HB_HOME = savedHome;
});

// A checkout set up with hb init --local-remote, holding one commit published to its bare.
const managed = () => {
  const dir = path.join(TEST_TMP, `p${++n}`, 'proj');
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# project\n');
  sh(dir, 'add', '-A');
  sh(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first');
  initProject(dir, { localRemote: true, probe: () => ({}) });
  return dir;
};
// The same checkout after its folder was renamed: origin still names the bare made for the old path.
const renamed = () => {
  const dir = managed();
  const moved = `${dir}-moved`;
  fs.renameSync(dir, moved);
  return { dir: moved, old: localRemotePath(dir) };
};

test('managed and other-path: a fresh local remote is managed, and after a rename it is the bare of another path', () => {
  const dir = managed();
  assert.deepEqual(localRemoteStatus(dir), { status: 'managed', actual: localRemotePath(dir), canonical: localRemotePath(dir) });
  const moved = `${dir}-moved`;
  fs.renameSync(dir, moved);
  const r = localRemoteStatus(moved);
  assert.equal(r.status, 'other-path');
  assert.equal(r.actual, fs.realpathSync(localRemotePath(dir)));
  assert.equal(r.canonical, localRemotePath(moved));
  assert.notEqual(r.canonical, localRemotePath(dir));
});

test('unmanaged and ambiguous: a bare outside the store, a hosted URL and a second push URL; neither names re-adoption', () => {
  const dir = path.join(TEST_TMP, `p${++n}`, 'proj');
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  const outside = path.join(TEST_TMP, `p${n}`, 'elsewhere.git');
  sh(dir, 'init', '-q', '--bare', outside);
  sh(dir, 'remote', 'add', 'origin', outside);
  const unmanaged = localRemoteStatus(dir);
  assert.deepEqual(unmanaged, { status: 'unmanaged', actual: fs.realpathSync(outside), canonical: localRemotePath(dir) });

  // A hosted URL has no folder, so its credentials never reach the line.
  sh(dir, 'remote', 'set-url', 'origin', 'https://fixture-user:fixture-password@example.invalid/project.git');
  const hosted = localRemoteStatus(dir);
  assert.deepEqual(hosted, { status: 'unmanaged', actual: null, canonical: localRemotePath(dir) });
  assert.doesNotMatch(localRemoteLine(hosted), /fixture-password/);
  // DH-2249: one plain sentence that names no folder, the canonical one included.
  assert.equal(localRemoteLine(hosted), HOSTED_LINE);
  assert.ok(!localRemoteLine(hosted).includes(hosted.canonical));

  const two = managed();
  sh(two, 'remote', 'set-url', '--add', '--push', 'origin', localRemotePath(two));
  sh(two, 'remote', 'set-url', '--add', '--push', 'origin', outside);
  const ambiguous = localRemoteStatus(two);
  assert.equal(ambiguous.status, 'ambiguous');
  for (const r of [unmanaged, ambiguous]) {
    const line = localRemoteLine(r);
    assert.match(line, new RegExp(`^origin: ${r.status}: `));
    assert.ok(line.includes(r.canonical), line);
    assert.ok(!line.includes('hb guide') && !/re-adopt/.test(line), line);
  }
});

test('every status word is followed by a colon and a space', () => {
  const canonical = '/remotes/proj-1.git';
  const cases = [
    { status: 'managed', actual: canonical },
    { status: 'other-path', actual: '/remotes/old-2.git' },
    { status: 'unmanaged', actual: '/elsewhere.git' },
    { status: 'unmanaged', actual: null },
    { status: 'ambiguous', actual: '/elsewhere.git' },
    { status: 'ambiguous', actual: null },
    { status: 'none', actual: null },
  ];
  for (const c of cases) {
    const line = localRemoteLine({ ...c, canonical });
    assert.ok(line.startsWith(`origin: ${c.status}: `), line);
  }
});

test('trust unchanged: a moved bare stays untrusted until the guide re-adoption steps give it the canonical path', () => {
  const { dir, old } = renamed();
  assert.equal(hasUnmanagedOriginPushTarget(dir), true);
  assert.equal(readOrigin(dir).own, false);
  const canonical = localRemoteStatus(dir).canonical;

  // The guide's steps: no other checkout names the old folder (here none exists), move it, then point origin at it.
  assert.equal(fs.existsSync(canonical), false);
  fs.renameSync(old, canonical);
  sh(dir, 'remote', 'set-url', 'origin', canonical);

  assert.deepEqual(localRemoteStatus(dir), { status: 'managed', actual: canonical, canonical });
  assert.equal(hasUnmanagedOriginPushTarget(dir), false);
  assert.equal(readOrigin(dir).own, true);
});

test('doctor line: the report carries localRemote and the text prints one origin: other-path line naming both folders', () => {
  const { dir, old } = renamed();
  const report = doctor(dir, {
    probe: { onPath: () => true, cli: () => ({ state: 'same' }), auth: () => ({}), plugins: () => [], codexTrusted: () => true, local: () => ({ entries: [], skipped: [] }), toolInstalled: () => true },
    external: { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] },
  });
  assert.equal(report.localRemote.status, 'other-path');
  assert.equal(report.localRemote.actual, fs.realpathSync(old));
  assert.equal(report.localRemote.canonical, localRemotePath(dir));
  const out = [];
  const log = console.log;
  console.log = (...a) => out.push(a.join(' '));
  try { printDoctor(report); } finally { console.log = log; }
  const lines = out.join('\n').split('\n').filter((l) => l.startsWith('origin: '));
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.ok(lines[0].startsWith('origin: other-path: '), lines[0]);
  for (const part of [fs.realpathSync(old), localRemotePath(dir), 'to re-adopt it see hb guide local-remote#re-adopting-a-moved-local-remote']) assert.ok(lines[0].includes(part), lines[0]);
});
