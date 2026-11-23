// DH-1056: an upgrade leaves an existing project ready for its first workflow run. It records the actor's
// integration.allow entry, puts the activation commit on the project's own local bare origin, and clears a refused
// integration journal that would block the next launch; each is one line in the summary and under `readiness` in JSON.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject, printApply } from '../src/apply.mjs';
import { localRemotePath } from '../src/edit.mjs';
import { manifestName, manifestPath, statePath } from '../src/names.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { formatUpgrade, upgrade } from '../src/upgrade.mjs';

const root = path.resolve(import.meta.dirname, '..');
const HB = path.join(root, 'bin/hb.mjs');
const home = path.join(TEST_TMP, 'upgrade-readiness-home');
process.env.HB_HOME = home;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const pass = { validate: () => ({ ok: true, results: [] }) };
let n = 0;

// One committed project with a local policy component. A local origin is exactly the bare repository hb init
// --local-remote makes; `other` is any other bare, and null leaves the project without an origin.
function fixture({ origin = 'local', integration } = {}) {
  const dir = path.join(TEST_TMP, `upgrade-readiness-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  writeJson(manifestPath(dir), {
    name: 'ready', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    ...(integration && { integration }),
    components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } } },
  });
  if (origin) {
    const bare = origin === 'local' ? localRemotePath(dir) : path.join(TEST_TMP, `upgrade-readiness-origin-${n}.git`);
    fs.mkdirSync(path.dirname(bare), { recursive: true });
    git(TEST_TMP, 'init', '-q', '--bare', '-b', 'main', bare);
    git(dir, 'remote', 'add', 'origin', bare);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'fixture');
  if (origin) git(dir, 'push', '-q', '-u', 'origin', 'main');
  return dir;
}

// The person's part: the commands hb prints, then one commit.
const saveSetup = (dir, setup) => {
  for (const command of setup.commands) execFileSync('/bin/sh', ['-c', command], { cwd: dir, stdio: 'pipe', windowsHide: true });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'setup');
};

const entry = (actor) => ({ allow: [{ target: 'main', actors: [actor] }] });

// The local-origin project the tests below take through allow, push and journal repair in order.
let local;
let firstSetup;

test('AC 1: an upgrade given --as records one main entry and lists the manifest with the setup files', async () => {
  local = fixture({ origin: 'local' });
  const before = git(local, 'rev-parse', 'HEAD');
  const first = await upgrade(local, { ...pass, actor: 'claude:ready' });
  firstSetup = first.setup;
  assert.equal(first.activated, true);
  assert.deepEqual(readJson(manifestPath(local)).integration, entry('claude:ready'));
  assert.ok(first.setup.paths.includes(manifestName(local)), 'the written manifest is a path to save');
  const text = formatUpgrade(first);
  assert.match(text, /integration\.allow now names claude:ready for main; save hornbook\.json with the setup files\./);
  assert.ok(text.indexOf('Setup files to save') < text.indexOf('integration.allow now names'), 'the readiness lines follow the setup lines');
  assert.match(text, /origin push: the setup files are not committed; commit them first, then run: git push origin main/);
  assert.equal(git(localRemotePath(local), 'rev-parse', 'refs/heads/main'), before, 'nothing is pushed before the setup is committed');
  assert.deepEqual(first.readiness, ['integration.allow now names claude:ready for main; save hornbook.json with the setup files.',
    'origin push: the setup files are not committed; commit them first, then run: git push origin main']);
});

test('AC 1: an existing entry is left unchanged, and the printed setup is saved before the push', async () => {
  const existing = await upgrade(local, { ...pass, actor: 'claude:other' });
  assert.deepEqual(readJson(manifestPath(local)).integration, entry('claude:ready'));
  assert.match(formatUpgrade(existing), /integration\.allow: hornbook\.json already has an integration entry; left unchanged\./);
  saveSetup(local, firstSetup);
});

test('AC 2: the committed branch is pushed to the local bare origin and the branch and pushed head are printed', async () => {
  const pushed = await upgrade(local, pass);
  assert.equal(pushed.upToDate, true);
  const head = git(local, 'rev-parse', 'HEAD');
  assert.equal(git(localRemotePath(local), 'rev-parse', 'refs/heads/main'), head);
  assert.match(formatUpgrade(pushed), new RegExp(`origin push: pushed main to the local bare origin; origin/main is ${head}`));
  assert.ok(pushed.readiness.includes(`origin push: pushed main to the local bare origin; origin/main is ${head}`));
  const planned = await upgrade(local, { ...pass, activateNow: false, actor: 'claude:other' });
  assert.equal(planned.upToDate, true);
  assert.equal('readiness' in planned, false, '--no-activate adds no readiness lines');
});

test('AC 3: a refused journal before intent is closed and named with its code; later and unknown ones are left with their command', async () => {
  const dir = statePath(local, 'integration');
  const journal = (name, data) => writeJson(path.join(dir, name), { v: 1, integration: 'main', actor: 'claude:worker', ...data });
  journal('r1.json', { run: 'r1', phase: 'refused', refusal: { code: 'check-failed', kind: 'retry', from: 'checked', at: '2026-01-01T00:00:00.000Z' } });
  journal('r2.json', { run: 'r2', phase: 'intent' });
  journal('r3.json', { run: 'r3', phase: 'refused', refusal: { code: 'check-failed', kind: 'retry', from: 'mystery' } });
  writeFile(path.join(dir, 'bad.json'), '{not json\n');
  const swept = await upgrade(local, pass);
  const text = formatUpgrade(swept);
  assert.match(text, /integration journal r1 closed: it was refused \[check-failed\] from checked, before intent, so a new launch may start\./);
  assert.equal(readJson(path.join(dir, 'r1.json')).refusal.code, 'closed');
  assert.match(text, /integration journal r2 is at intent; left in place: finish it with hb run --check r2 --as claude:worker\./);
  assert.equal(readJson(path.join(dir, 'r2.json')).phase, 'intent');
  assert.match(text, /integration journal r3 is refused \[check-failed\] from an unknown phase; left in place: finish it with hb run --check r3 --as claude:worker\./);
  assert.match(text, /integration journal bad\.json could not be read .*; left in place\./);
  assert.ok(fs.existsSync(path.join(dir, 'bad.json')), 'an unreadable journal is never removed');
  const again = await upgrade(local, pass);
  assert.ok(!formatUpgrade(again).includes('integration journal r1'), 'a closed journal is not announced again');
});

test('AC 2: a refused push prints git\'s reason and the exact command, and does not fail the upgrade', async () => {
  const bare = localRemotePath(local);
  writeFile(path.join(bare, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n');
  fs.chmodSync(path.join(bare, 'hooks/pre-receive'), 0o755);
  writeFile(path.join(local, 'ahead.txt'), 'ahead\n');
  git(local, 'add', 'ahead.txt');
  git(local, 'commit', '-qm', 'ahead');
  const refused = await upgrade(local, pass);
  assert.equal(refused.upToDate, true);
  assert.match(formatUpgrade(refused), /origin push refused: .*pre-receive hook declined.*; run: git push origin main/);
});

test('AC 2: any other origin, a tracked upstream included, is never pushed and the line prints the push command', async () => {
  const dir = fixture({ origin: 'other', integration: entry('claude:ready') });
  const bare = git(dir, 'remote', 'get-url', 'origin');
  const first = await upgrade(dir, pass);
  saveSetup(dir, first.setup);
  git(dir, 'push', '-q', 'origin', 'main');
  const setupHead = git(dir, 'rev-parse', 'HEAD');
  writeFile(path.join(dir, 'ahead.txt'), 'ahead\n');
  git(dir, 'add', 'ahead.txt');
  git(dir, 'commit', '-qm', 'ahead');
  const result = await upgrade(dir, pass);
  assert.equal(result.upToDate, true);
  assert.equal(git(bare, 'rev-parse', 'refs/heads/main'), setupHead, 'the other origin is not pushed');
  assert.match(formatUpgrade(result), /origin push: .* is not the local bare repository hb init --local-remote makes; nothing was pushed; run: git push origin main/);
});

test('AC 2: a pushurl or a url rewrite rule never sends the commit off the local bare', async () => {
  const dir = fixture({ origin: 'local', integration: entry('claude:ready') });
  const first = await upgrade(dir, pass);
  saveSetup(dir, first.setup);
  const local = localRemotePath(dir);
  const localHead = git(local, 'rev-parse', 'refs/heads/main');
  const other = path.join(TEST_TMP, `upgrade-readiness-other-${++n}.git`);
  git(TEST_TMP, 'init', '-q', '--bare', '-b', 'main', other);
  const heads = (bare) => git(bare, 'for-each-ref', '--format=%(refname)', 'refs/heads');

  // A configured pushurl: origin's fetch URL is still the local bare, but a plain push would go to the other bare.
  git(dir, 'remote', 'set-url', '--push', 'origin', other);
  const pushed = await upgrade(dir, pass);
  assert.equal(pushed.upToDate, true);
  assert.match(formatUpgrade(pushed), /origin push: .* is not the local bare repository hb init --local-remote makes; nothing was pushed; run: git push origin main/);
  assert.equal(heads(other), '');

  // A pushInsteadOf rule: get-url --push still prints the local bare, yet git would rewrite the push.
  git(dir, 'remote', 'set-url', '--push', 'origin', local);
  git(dir, 'config', `url.${other}.pushInsteadOf`, local);
  const rewritten = await upgrade(dir, pass);
  assert.equal(rewritten.upToDate, true);
  assert.match(formatUpgrade(rewritten), /rewrites a push away from the local bare repository; nothing was pushed; run: git push origin main/);
  assert.equal(heads(other), '');

  // An insteadOf rule rewrites a push as well.
  git(dir, 'config', '--unset', `url.${other}.pushInsteadOf`);
  git(dir, 'config', `url.${other}.insteadOf`, local);
  const fetched = await upgrade(dir, pass);
  assert.equal(fetched.upToDate, true);
  assert.match(formatUpgrade(fetched), /nothing was pushed; run: git push origin main/);
  assert.equal(heads(other), '');
  assert.equal(git(local, 'rev-parse', 'refs/heads/main'), localHead);
});

test('AC 1: without an actor the manifest is unchanged and the line prints --as; hb apply records the entry after activation', async () => {
  const dir = fixture({ origin: 'other' });
  const unnamed = await upgrade(dir, pass);
  assert.equal(unnamed.activated, true);
  assert.equal(Object.hasOwn(readJson(manifestPath(dir)), 'integration'), false);
  assert.match(formatUpgrade(unnamed), /integration\.allow is missing from hornbook\.json; run hb upgrade --as <host:name> so that actor may integrate into main\./);
  const malformed = await upgrade(dir, { ...pass, actor: 'bob' });
  assert.equal(Object.hasOwn(readJson(manifestPath(dir)), 'integration'), false);
  assert.match(formatUpgrade(malformed), /integration\.allow is missing from hornbook\.json; run hb upgrade --as <host:name> so that actor may integrate into main \("bob" is not <host>:<name>, so nothing was written\)\./);

  const applied = await applyProject(dir, { actor: 'claude:apply', installTools: async () => ({}), doctor: () => ({ manual: [] }) });
  assert.deepEqual(readJson(manifestPath(dir)).integration, entry('claude:apply'));
  assert.match(applied.integrationAllow, /integration\.allow now names claude:apply for main; save hornbook\.json with the setup files\./);
  assert.ok(applied.setup.paths.includes(manifestName(dir)));
  const lines = [];
  const saved = console.log;
  console.log = (line) => lines.push(line);
  try { printApply(applied); } finally { console.log = saved; }
  assert.ok(lines.includes(applied.integrationAllow));
});

test('an upgrade of a folder that is not a Git work tree adds no readiness', async () => {
  const plain = path.join(TEST_TMP, `upgrade-readiness-plain-${++n}`);
  writeJson(path.join(plain, 'hornbook.json'), {
    name: 'plain', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } } },
  });
  const done = await upgrade(plain, { ...pass, actor: 'claude:ready' });
  assert.equal(done.activated, true);
  assert.equal('readiness' in done, false);
  assert.equal('integration' in readJson(path.join(plain, 'hornbook.json')), false);
});

test('AC 4: hb upgrade --json carries the readiness entries the summary prints', async () => {
  const dir = fixture({ origin: 'local', integration: entry('claude:ready') });
  const first = await upgrade(dir, pass);
  saveSetup(dir, first.setup);
  const run = (...args) => spawnSync(process.execPath, [HB, 'upgrade', ...args, '--no-probe', '--project', dir], { cwd: dir, encoding: 'utf8', env: { ...process.env, HB_HOME: home }, windowsHide: true });
  const json = run('--json');
  assert.equal(json.status, 0, json.stderr);
  const result = JSON.parse(json.stdout);
  assert.equal(result.upToDate, true);
  assert.ok(Array.isArray(result.readiness) && result.readiness.length, JSON.stringify(result));
  const summary = run();
  assert.equal(summary.status, 0, summary.stderr);
  for (const line of result.readiness) assert.ok(summary.stdout.includes(line), `${line}\n${summary.stdout}`);
});
