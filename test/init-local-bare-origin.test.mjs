// DH-2253: hb init names an origin that is a bare repository on this machine in one neutral line instead of warning
// that origin could be public; hosted URLs, network spellings, mixed push URLs and a non-bare checkout keep the warning.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.join(import.meta.dirname, '..', 'bin/hb.mjs');
const home = path.join(TEST_TMP, 'init-local-bare-origin-home');
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
// The way out: a private remote, set up before hb apply, and the guide section that explains it (DH-2684).
const publicOrigin = /^warn: origin could be public[.].* private remote before hb apply.*hb guide getting-started#a-private-workflow-remote[.]/m;
const neutral = /^origin is a bare repository on this machine: (.*)[.] Hornbook keeps the hb\/backlog ledger and hb\/task\/\* branches there, as on any origin[.]$/m;
let n = 0;

// A fresh project with its own bare made by git init --bare, and origin's push URLs set to the given spellings.
function project(...urls) {
  const root = path.join(TEST_TMP, `case-${++n}`);
  const dir = path.join(root, 'proj');
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  const bare = path.join(root, 'origin.git');
  sh(root, 'init', '-q', '--bare', bare);
  const spelled = urls.map((u) => (typeof u === 'function' ? u(bare) : u));
  sh(dir, 'remote', 'add', 'origin', spelled[0]);
  for (const u of spelled.slice(1)) sh(dir, 'remote', 'set-url', '--add', '--push', 'origin', u);
  if (spelled.length > 1) sh(dir, 'remote', 'set-url', '--add', '--push', 'origin', spelled[0]);
  return { dir, bare };
}

function init(dir) {
  const r = spawnSync(process.execPath, [HB, 'init', '--project', dir], { encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: home } });
  assert.equal(r.status, 0, r.stderr);
  return r.stderr;
}

function assertWarns(stderr) {
  assert.match(stderr, publicOrigin);
  assert.doesNotMatch(stderr, neutral);
}

test('a local bare origin gets the neutral line', () => {
  const { dir, bare } = project((b) => b);
  const stderr = init(dir);
  assert.doesNotMatch(stderr, /could be public/);
  assert.equal(stderr.match(neutral)?.[1], fs.realpathSync.native(bare));
});

test('a hosted origin keeps the warning', () => {
  assertWarns(init(project('https://example.invalid/x.git').dir));
});

test('a network spelling of a local bare keeps the warning', () => {
  const spellings = [(b) => `file://fixture-host${pathToFileURL(b).pathname}`];
  // On Windows a leading // names a share that does not exist; elsewhere it still reaches the local folder.
  if (process.platform !== 'win32') spellings.push((b) => `/${b}`);
  for (const spelling of spellings) assertWarns(init(project(spelling).dir));
});

test('a local bare beside a hosted push URL keeps the warning', () => {
  const { dir } = project((b) => b, 'https://example.invalid/x.git');
  assert.equal(sh(dir, 'remote', 'get-url', '--push', '--all', 'origin').split('\n').length, 2);
  assertWarns(init(dir));
});

test('a non-bare local repository keeps the warning', () => {
  const other = path.join(TEST_TMP, `checkout-${++n}`);
  fs.mkdirSync(other, { recursive: true });
  sh(other, 'init', '-q', '-b', 'main');
  assertWarns(init(project(other).dir));
});
