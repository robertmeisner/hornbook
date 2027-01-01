// DH-1056: an upgrade leaves an existing project ready for its first workflow run. It records the actor's
// integration.allow entry, puts the activation commit on the project's own local bare origin, and clears a refused
// integration journal that would block the next launch; each is one line in the summary and under `readiness` in JSON.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { importCommits, task } from './backlog-helpers.mjs';
import { runSetupCommands } from './setup-shell.mjs';
import { applyProject, printApply } from '../src/apply.mjs';
import { localRemotePath } from '../src/edit.mjs';
import { manifestName, manifestPath, statePath } from '../src/names.mjs';
import { readJson, storeDir, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { nodeProgram } from './runtime-fakes.cjs';
import { formatUpgrade, upgrade } from '../src/upgrade.mjs';
import { buildRelease } from '../src/build.mjs';

const root = path.resolve(import.meta.dirname, '..');
const HB = path.join(root, 'bin/hb.mjs');
const home = path.join(TEST_TMP, 'upgrade-readiness-home');
process.env.HB_HOME = home;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const pass = { validate: () => ({ ok: true, results: [] }) };
let n = 0;

// One committed project with a local policy component. A local origin is exactly the bare repository hb init
// --local-remote makes; `other` is any other bare, and null leaves the project without an origin.
function fixture({ origin = 'local', integration, branch = 'main', backlog = false } = {}) {
  const dir = path.join(TEST_TMP, `upgrade-readiness-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', branch);
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  writeJson(manifestPath(dir), {
    name: 'ready', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    ...(integration && { integration }),
    components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
      ...(backlog && { backlog: { kind: 'backlog', source: { type: 'local', path: path.join(root, 'components/backlog') } } }) },
  });
  if (origin) {
    const bare = origin === 'local' ? localRemotePath(dir) : path.join(TEST_TMP, `upgrade-readiness-origin-${n}.git`);
    fs.mkdirSync(path.dirname(bare), { recursive: true });
    git(TEST_TMP, 'init', '-q', '--bare', '-b', 'main', bare);
    git(dir, 'remote', 'add', 'origin', bare);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'fixture');
  if (origin) git(dir, 'push', '-q', '-u', 'origin', branch);
  return dir;
}

// The person's part: the commands hb prints, then one commit.
const saveSetup = (dir, setup) => {
  runSetupCommands(dir, setup.commands);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'setup');
};

const entry = (actor, target = 'main') => ({ allow: [{ target, actors: [actor] }] });
const nextVersion = (dir) => writeJson(manifestPath(dir), { ...readJson(manifestPath(dir)), version: '1.0.1' });

// The local-origin project the tests below take through allow, push and journal repair in order.
let local;
let firstSetup;

test('AC 1: an upgrade given --as records one main entry and lists the manifest with the setup files', async () => {
  local = fixture({ origin: 'local', backlog: true });
  await applyTrunk(local);
  setIntegration(local, undefined);
  nextVersion(local);
  const before = git(local, 'rev-parse', 'HEAD');
  const first = await upgrade(local, { ...pass, actor: 'claude:ready', bump: 'patch' });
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
  git(local, 'checkout', '-qb', 'work');
  git(local, 'commit', '--allow-empty', '-qm', 'independent work');
  const saved = await upgrade(local, pass);
  git(local, 'checkout', '-q', 'main');
  assert.equal(git(localRemotePath(local), 'rev-parse', 'refs/heads/main'), head);
  assert.match(formatUpgrade(saved), /pushed work to the local bare origin.*origin\/work is [a-f0-9]+.*origin\/main.*hb doctor/s);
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

test('AC 2: any other origin, a tracked upstream included, is never pushed and the line names the integration step', async () => {
  const dir = fixture({ origin: 'other', integration: entry('claude:ready'), backlog: true });
  const bare = git(dir, 'remote', 'get-url', 'origin');
  const first = await applyTrunk(dir);
  saveSetup(dir, first.setup);
  git(dir, 'push', '-q', 'origin', 'main', 'main:hb/integration', 'main:work');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  task(dir, ['set', 'integration', 'hb/integration'], { as: 'human:test' });
  git(dir, 'checkout', '-q', 'work');
  const setupHead = git(dir, 'rev-parse', 'HEAD');
  writeFile(path.join(dir, 'ahead.txt'), 'ahead\n');
  git(dir, 'add', 'ahead.txt');
  git(dir, 'commit', '-qm', 'ahead');
  const result = await upgrade(dir, pass);
  assert.equal(result.upToDate, true);
  assert.equal(git(bare, 'rev-parse', 'refs/heads/main'), setupHead, 'the other origin is not pushed');
  assert.equal(git(bare, 'rev-parse', 'refs/heads/work'), setupHead);
  nextVersion(dir);
  const activated = await upgrade(dir, { ...pass, bump: 'patch' });
  assert.equal(activated.activated, true);
  assert.match(formatUpgrade(activated), /commit only the reviewed setup on work/);
  for (const row of [result, activated]) {
    const text = formatUpgrade(row);
    assert.match(text, /origin push: .* is not the local bare repository hb init --local-remote makes; nothing was pushed/);
    assert.match(row.readiness.join('\n'), /work.*only .*setup.*origin\/hb\/integration.*hb doctor/s);
    assert.doesNotMatch(text, /git push |commit and push them/);
  }
  git(dir, 'checkout', '-q', '--detach');
  const detached = await upgrade(dir, pass);
  git(dir, 'checkout', '-q', 'work');
  importCommits(dir, 'refs/remotes/origin/hb/backlog', [{ files: { 'hb.json': '{' } }]);
  const unreadable = await upgrade(dir, pass);
  for (const row of [detached, unreadable]) {
    assert.match(formatUpgrade(row), /setup.*verify the integration branch.*before pushing/s);
    assert.doesNotMatch(formatUpgrade(row), /git push /);
  }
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
  assert.match(formatUpgrade(pushed), /origin push: .* is not the local bare repository hb init --local-remote makes; nothing was pushed/);
  assert.equal(heads(other), '');

  // A pushInsteadOf rule: get-url --push still prints the local bare, yet git would rewrite the push.
  git(dir, 'remote', 'set-url', '--push', 'origin', local);
  git(dir, 'config', `url.${other}.pushInsteadOf`, local);
  const rewritten = await upgrade(dir, pass);
  assert.equal(rewritten.upToDate, true);
  assert.match(formatUpgrade(rewritten), /rewrites a push away from the local bare repository; nothing was pushed/);
  assert.equal(heads(other), '');

  // An insteadOf rule rewrites a push as well.
  git(dir, 'config', '--unset', `url.${other}.pushInsteadOf`);
  git(dir, 'config', `url.${other}.insteadOf`, local);
  const fetched = await upgrade(dir, pass);
  assert.equal(fetched.upToDate, true);

  // An address that is not UTF-8: in a UTF-8 locale a pattern over the whole name skips that rule, which Git still follows.
  git(dir, 'config', '--unset', `url.${other}.insteadOf`);
  const config = path.join(dir, '.git/config');
  const plain = fs.readFileSync(config);
  fs.appendFileSync(config, Buffer.from(`[url "/caf\xe9/other.git"]\n\tpushInsteadOf = ${JSON.stringify(local)}\n`, 'latin1'));
  const locale = process.env.LC_ALL;
  process.env.LC_ALL = 'C.UTF-8';
  let foreign;
  try { foreign = await upgrade(dir, pass); } finally { if (locale === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = locale; }
  assert.match(formatUpgrade(foreign), /rewrites a push away from the local bare repository; nothing was pushed/);
  const rows = [pushed, rewritten, fetched, foreign];

  if (process.platform !== 'win32') {
    const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8', windowsHide: true }).trim();
    const upgradeWith = async (name, script) => {
      const bin = path.join(TEST_TMP, `git-${name}`);
      writeFile(path.join(bin, 'git'), `#!/bin/sh\n${script}\nexec '${real}' "$@"\n`);
      fs.chmodSync(path.join(bin, 'git'), 0o755);
      const PATH = process.env.PATH;
      process.env.PATH = bin + path.delimiter + PATH;
      try { return await upgrade(dir, pass); } finally { process.env.PATH = PATH; }
    };
    // DH-3180: Git on macOS finds nothing for any pattern while the settings hold a name that is not UTF-8.
    const silent = await upgradeWith('silent', `case " $* " in *" --get-regexp "*) '${real}' config --list | iconv -f UTF-8 -t UTF-8 >/dev/null 2>&1 || exit 1;; esac`);
    assert.match(formatUpgrade(silent), /rewrites a push away from the local bare repository; nothing was pushed/);
    // With no rule left only the failed listing can hold the push back.
    fs.writeFileSync(config, plain);
    const unlisted = await upgradeWith('unlisted', 'case " $* " in *" --list "*) exit 128;; esac');
    assert.match(formatUpgrade(unlisted), /origin push: git cannot list its settings.*; nothing was pushed/);
    rows.push(silent, unlisted);

    // DH-3183: a remote helper takes a push wherever it likes; this one hands it to the other bare.
    writeFile(path.join(TEST_TMP, 'git-helper/git-remote-forward'), `#!/bin/sh
while read -r command; do case "$command" in
  capabilities) printf 'connect\\n\\n';;
  connect*) echo; exec '${real}' receive-pack '${other}';;
esac; done
`);
    fs.chmodSync(path.join(TEST_TMP, 'git-helper/git-remote-forward'), 0o755);
    git(dir, 'config', 'remote.origin.vcs', 'forward');
    const helped = await upgradeWith('helper', '');
    assert.equal(heads(other), '', 'the remote helper got the branch');
    assert.match(formatUpgrade(helped), /origin push: remote\.origin\.vcs .*; nothing was pushed/);
    // An address that differs from the local bare only by the space at its end names another folder.
    fs.writeFileSync(config, plain);
    const spaced = `${local} `;
    git(TEST_TMP, 'init', '-q', '--bare', '-b', 'main', spaced);
    git(dir, 'remote', 'set-url', '--push', 'origin', spaced);
    const beside = await upgrade(dir, pass);
    assert.equal(heads(spaced), '', 'the repository beside the local one got the branch');
    assert.match(formatUpgrade(beside), /origin push: .* is not the local bare repository hb init --local-remote makes; nothing was pushed/);
    rows.push(helped, beside);
  }
  for (const row of rows) {
    assert.match(formatUpgrade(row), /nothing was pushed.*verify the integration branch.*before pushing/s);
    assert.doesNotMatch(formatUpgrade(row), /git push /);
  }
  assert.equal(heads(other), '');
  assert.equal(git(local, 'rev-parse', 'refs/heads/main'), localHead);
});

test('AC 1: without an actor the manifest is unchanged and the line prints --as; hb apply records the entry after activation', async () => {
  const dir = fixture({ origin: 'other' });
  const unnamed = await upgrade(dir, pass);
  assert.equal(unnamed.activated, true);
  assert.match(formatUpgrade(unnamed), /commit only the reviewed setup on main.*verify the integration branch/s);
  assert.doesNotMatch(formatUpgrade(unnamed), /git push /);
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

// DH-2723: the entry and the line follow the branch the backlog records, here trunk.
const applyTrunk = (dir) => applyProject(dir, { actor: 'claude:apply', installTools: async () => ({}), doctor: () => ({ manual: [] }) });
const setIntegration = (dir, integration) => writeJson(manifestPath(dir), { ...readJson(manifestPath(dir)), integration });

test('trunk: hb apply and hb upgrade add the entry for the branch the backlog names', async () => {
  const dir = fixture({ origin: 'other', branch: 'trunk', backlog: true });
  const applied = await applyTrunk(dir);
  assert.equal(applied.integration, 'trunk');
  assert.deepEqual(readJson(manifestPath(dir)).integration, entry('claude:apply', 'trunk'));
  assert.equal(applied.integrationAllow, 'integration.allow now names claude:apply for trunk; save hornbook.json with the setup files.');
  setIntegration(dir, undefined);
  const unnamed = await upgrade(dir, pass);
  assert.equal(unnamed.readiness[0], 'integration.allow is missing from hornbook.json; run hb upgrade --as <host:name> so that actor may integrate into trunk.');
  await upgrade(dir, { ...pass, actor: 'claude:ready' });
  assert.deepEqual(readJson(manifestPath(dir)).integration, entry('claude:ready', 'trunk'));
});

test('trunk: hb apply and hb upgrade warn when the entry names another branch', async () => {
  const dir = fixture({ origin: 'other', branch: 'trunk', backlog: true, integration: entry('claude:ready') });
  const before = fs.readFileSync(manifestPath(dir), 'utf8');
  const applied = await applyTrunk(dir);
  const upgraded = await upgrade(dir, { ...pass, actor: 'claude:ready' });
  for (const line of [applied.integrationAllow, upgraded.readiness[0]]) {
    for (const part of ['warn: ', 'nobody land on trunk', 'hornbook.json', '{ "target": "trunk", "actors": ["<host>:<name>"] }', 'hb task set integration <branch>']) assert.ok(line.includes(part), `${part} missing from: ${line}`);
    assert.doesNotMatch(line, /left unchanged/);
  }
  assert.equal(formatUpgrade(upgraded).split('\n').filter((line) => line.includes('nobody land on')).length, 1);
  assert.equal(fs.readFileSync(manifestPath(dir), 'utf8'), before, 'an entry that exists is the person\'s to change');
  setIntegration(dir, entry('claude:ready', 'trunk'));
  const right = await upgrade(dir, { ...pass, actor: 'claude:ready' });
  assert.equal(right.readiness[0], 'integration.allow: hornbook.json already has an integration entry; left unchanged.');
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

// DH-1344 (GitHub issue #108): a journal an older release left before its intent, for a task the ledger shows DONE and a
// run that has ended in the Archon home that owns it, is settled by the upgrade. Every other journal is left as it is.
// The ledger is a stub task script in the project; each Archon home answers `workflow get` from its own runs.json
// through a stand-in binary, and a second engine home holds the runs, so only an owning-home read finds them.
const roles = { coordinator: { holder: 'claude:coord', actors: ['claude:coord'] }, po: { holder: 'claude:po', actors: ['claude:po'] } };
const LEDGER = { 'DH-1': { id: 'DH-1', derived: { stage: 'DONE' }, roles }, 'DH-2': { id: 'DH-2', derived: { stage: 'IMPLEMENTING' }, roles } };
const STAND_IN = `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('node:fs');
  const path = require('node:path');
  let runs = {};
  try { runs = JSON.parse(fs.readFileSync(path.join(process.env.ARCHON_HOME, 'runs.json'), 'utf8')); } catch {}
  // node takes "workflow" as its script, so argv[1] is that path and argv[2] the subcommand.
  const id = process.argv[3];
  if (id === 'a1' && runs[id]) fs.writeFileSync(path.join(process.env.ARCHON_HOME, 'a1-engine'), path.basename(process.execPath));
  if (path.basename(process.argv[1] ?? '') === 'workflow' && process.argv[2] === 'get' && runs[id]) { fs.writeSync(1, JSON.stringify(runs[id])); process.exit(0); }
  process.exit(1);
}
`;
let swept;
async function sweepOnce() {
  const dir = fixture({ origin: 'local', integration: entry('claude:ready') });
  saveSetup(dir, (await upgrade(dir, pass)).setup);
  const base = process.env.ARCHON_HOME;
  const other = path.join(base, 'hornbook-engines', '0.17.2');
  for (const version of ['0.14.0', '0.17.2']) placeStandIn(path.join(storeDir(), 'tools/archon', version, 'archon-stand-in.exe'), { source: nodeProgram() });
  writeJson(path.join(base, 'runs.json'), {});
  const run = (id, status) => ({ id, status, workflow_name: 'hornbook-integrate' });
  writeJson(path.join(other, 'runs.json'), { a1: run('a1', 'completed'), l1: run('l1', 'completed'), l2: run('l2', 'running'), l4: run('l4', 'completed'), l5: run('l5', 'completed'), c1: run('c1', 'completed') });
  writeJson(statePath(dir, 'bin/tasks.json'), LEDGER);
  writeFile(statePath(dir, 'bin/task.mjs'), `import fs from 'node:fs';
const [command, id] = process.argv.slice(2);
const tasks = JSON.parse(fs.readFileSync(new URL('./tasks.json', import.meta.url), 'utf8'));
if (command !== 'show' || !tasks[id]) { console.error('the ledger cannot be read'); process.exit(1); }
process.stdout.write(JSON.stringify(tasks[id]));
`);
  const jdir = statePath(dir, 'integration');
  const journal = (name, data) => writeJson(path.join(jdir, `${name}.json`), { v: 1, integration: 'main', actor: 'claude:old-coord', task: 'DH-1', phase: 'running', ...data });
  // DH-3159: a closed landing leaves no base branch; one whose run goes on keeps it.
  for (const id of ['a1', 'l2']) git(dir, 'branch', `hb/integrate-base/${id}`);
  journal('a1', { run: 'a1', base: 'hb/integrate-base/a1' });
  journal('l1', { run: 'l1', task: 'DH-2' });
  journal('l2', { run: 'l2', base: 'hb/integrate-base/l2' });
  journal('l3', { run: 'l3' });
  journal('l4', { run: 'l4', task: 'DH-3' });
  journal('l5', { run: 'l5', phase: 'intent' });
  journal('l6', { launch: 'l6', phase: 'launching' });
  // The other home holds a copy of this run; the home it started in gives no answer (DH-3170). Asked before l3, after which
  // the sweep asks neither home again.
  journal('c1', { run: 'c1' });
  fs.appendFileSync(statePath(dir, 'runs.jsonl'), `${JSON.stringify({ run: 'c1', workflow: 'hornbook-integrate', archonHome: base })}\n`);
  const before = Object.fromEntries(fs.readdirSync(jdir).filter((f) => f.endsWith('.json')).map((f) => [f, fs.readFileSync(path.join(jdir, f), 'utf8')]));
  const shim = path.join(TEST_TMP, 'upgrade-readiness-archon.cjs');
  writeFile(shim, STAND_IN);
  const saved = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  try {
    const result = await upgrade(dir, pass);
    return { dir, jdir, before, other, text: formatUpgrade(result) };
  } finally {
    if (saved === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = saved;
  }
}

test('DH-1344 AC 1: an upgrade closes a pre-intent journal of a DONE task whose run has ended in its owning home', async () => {
  swept ??= await sweepOnce();
  const { jdir, text } = swept;
  assert.match(fs.readFileSync(path.join(swept.other, 'a1-engine'), 'utf8'), /\.exe$/i);
  const j = readJson(path.join(jdir, 'a1.json'));
  assert.deepEqual([j.phase, j.refusal?.code, j.refusal?.from], ['refused', 'closed', 'running'], text);
  assert.equal(j.refusal.message, 'abandoned by hb upgrade: task DH-1 is DONE and run a1 is completed');
  assert.match(text, /integration journal a1 closed: abandoned by hb upgrade: task DH-1 is DONE and run a1 is completed;/);
  assert.equal(git(swept.dir, 'branch', '--list', 'hb/integrate-base/*', '--format=%(refname:short)'), 'hb/integrate-base/l2');
});

test('DH-1344 AC 2: a task not DONE, a live run in another home, a run no home holds, an unreadable ledger, intent and a launch journal stay open', async () => {
  swept ??= await sweepOnce();
  const { jdir, before, text } = swept;
  for (const name of ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'c1']) assert.equal(fs.readFileSync(path.join(jdir, `${name}.json`), 'utf8'), before[`${name}.json`], `${name} is unchanged`);
  // With the task read from the ledger, a run journal before intent also names the coordinator's --close command.
  for (const id of ['l1', 'l2', 'l3', 'c1']) assert.match(text, new RegExp(`integration journal ${id} is at running; left in place: finish it with hb run --check ${id} --as claude:old-coord\\. Once its run has ended, the task's coordinator or PO can close it: hb run --check ${id} --close --as claude:coord\\.$`, 'm'));
  assert.match(text, /integration journal l4 is at running; left in place: finish it with hb run --check l4 --as claude:old-coord\.$/m);
  assert.match(text, /integration journal l5 is at intent; left in place: finish it with hb run --check l5 --as claude:old-coord\.$/m);
  assert.match(text, /integration journal l6 is at launching; left in place: finish it with hb run --recover-launch l6 --as claude:old-coord\.$/m);
});

test('DH-1344 AC 4: the line for a run journal left before intent names the ledger coordinator\'s --close command', async () => {
  swept ??= await sweepOnce();
  assert.match(swept.text, /integration journal l1 is at running; left in place: finish it with hb run --check l1 --as claude:old-coord\. .*hb run --check l1 --close --as claude:coord\./);
});

test('DH-1383 AC 3: an activating upgrade holds the mark with its pid while it builds and removes it however it ends', async () => {
  const seen = [];
  const build = (dir, opts) => { seen.push(readJson(statePath(dir, 'upgrade-building.json'), null)); return buildRelease(dir, opts); };
  const done = fixture({ origin: null });
  assert.equal((await upgrade(done, { ...pass, build })).activated, true);
  assert.deepEqual(seen, [{ pid: process.pid }]);
  assert.equal(fs.existsSync(statePath(done, 'upgrade-building.json')), false);
  const failed = fixture({ origin: null });
  await assert.rejects(upgrade(failed, { ...pass, build: (dir) => { seen.push(readJson(statePath(dir, 'upgrade-building.json'), null)); throw new Error('build broke'); } }), /build broke/);
  assert.deepEqual(seen, [{ pid: process.pid }, { pid: process.pid }]);
  assert.equal(fs.existsSync(statePath(failed, 'upgrade-building.json')), false);
});
