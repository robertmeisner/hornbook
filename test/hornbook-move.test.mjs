// DH-806: rename an installed Git project without losing ownership or its pre-move layout.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { install, readActive, readLedger, readRelease, releasePath, verify } from '../src/project.mjs';
import { formatUpgrade, upgrade } from '../src/upgrade.mjs';
import { hashFile, readJson, writeJson } from '../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..');
const HB = path.join(root, 'bin/hb.mjs');
const { HB_OLD_NAMES_NOTICED: _mark, HB_ACTOR: _actor, ...env } = process.env;
process.env.HB_HOME = env.HB_HOME = path.join(TEST_TMP, 'home');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const hb = (cwd, ...args) => spawnSync(process.execPath, [HB, ...args], { cwd, encoding: 'utf8', env, windowsHide: true });
const records = ['active.json', 'ledger.json', 'pending.json'];
const snapshot = (dir, paths) => paths.map((rel) => {
  const file = path.join(dir, rel);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
});
const from = '.harness', to = '.hornbook';
const preexisting = 'bin/lib/names.mjs', managed = 'bin/task.mjs';
const moves = [['harness.json', 'hornbook.json'], [from, to]];
const upgradeArgs = ['upgrade', '--locked', '--bump', 'patch', '--no-probe'];

async function template() {
  const dir = path.join(TEST_TMP, 'template');
  fs.mkdirSync(path.join(dir, from), { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  fs.cpSync(path.join(root, 'components/policy'), path.join(dir, 'policy'), { recursive: true });
  const local = (kind) => ({ kind, source: { type: 'local', path: path.join(root, 'components', kind) } });
  writeJson(path.join(dir, 'harness.json'), {
    name: 'move-fixture', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    components: { policy: { kind: 'policy', source: { type: 'local', path: 'policy' } }, backlog: local('backlog') },
  });
  const built = await buildRelease(dir);
  // This fixture already uses the new lock name. Only this attempt's two moves should be reversed.
  fs.renameSync(path.join(dir, 'harness.lock.json'), path.join(dir, 'hornbook.lock.json'));
  fs.mkdirSync(path.dirname(path.join(dir, from, preexisting)), { recursive: true });
  fs.copyFileSync(path.join(built.dir, preexisting), path.join(dir, from, preexisting));
  install(dir, built.dir);
  fs.writeFileSync(path.join(dir, from, 'runs.jsonl'), '{"run":"historical"}\n');
  git(dir, 'add', '-A');
  git(dir, 'add', '-f', '--', `${from}/releases/${built.id}`);
  git(dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'mixed layout');
  return dir;
}

let original;
async function fixture(name) {
  const dir = path.join(TEST_TMP, name);
  fs.cpSync(await (original ??= template()), dir, { recursive: true });
  return dir;
}

function move(dir, source, dest) {
  assert.ok(git(dir, 'ls-files', '--', source), source);
  git(dir, 'mv', '--', source, dest);
}

function forward(dir) {
  for (const [source, dest] of moves) move(dir, source, dest);
}

function reverse(dir) {
  for (const [source, dest] of moves.toReversed()) move(dir, dest, source);
}

function seedPending(dir) {
  const file = path.join(dir, from, managed);
  fs.writeFileSync(file, 'partly activated\n');
  const pendingHash = hashFile(file);
  const ledger = readLedger(dir);
  assert.notEqual(ledger.files[`${from}/${managed}`], pendingHash);
  writeJson(path.join(dir, from, 'pending.json'), { target: 'interrupted', files: { [`${from}/${managed}`]: [pendingHash] } });
  return ledger;
}

test('AC1: a JSON preview supplies only the remaining moves and preserves state records', async () => {
  const dir = await fixture('preview');
  seedPending(dir);
  move(dir, from, to);
  const paths = records.map((file) => `${to}/${file}`);
  for (const pending of [true, false]) {
    if (!pending) fs.unlinkSync(path.join(dir, to, 'pending.json'));
    const before = snapshot(dir, paths);
    const result = hb(dir, 'upgrade', '--locked', '--no-activate', '--no-probe', '--json');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).upToDate, true);
    assert.deepEqual(snapshot(dir, paths), before);
    assert.match(result.stderr, /git mv -- harness\.json hornbook\.json/);
    assert.doesNotMatch(result.stderr, /git mv -- \.harness|git mv -- harness\.lock\.json/);
  }
});

test('AC3: matching-content upgrade reactivates the same release and translates ownership and pending hashes', async () => {
  const dir = await fixture('forward');
  const id = readActive(dir).release;
  const oldLedger = seedPending(dir);
  const notice = hb(dir, 'version');
  assert.equal(notice.status, 0, notice.stderr);
  forward(dir);
  const result = hb(dir, ...upgradeArgs, '--json');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.setup.staged.ok, true);
  assert.match(formatUpgrade(report), /Setup files to save/);
  // The reconciled upgrade staged its moved activation files itself.
  const staged = git(dir, 'diff', '--cached', '--name-only').split('\n').filter(Boolean);
  assert.ok(staged.includes(`${to}/active.json`), staged.join('\n'));
  assert.ok(staged.some((file) => file.startsWith(`${to}/releases/`)), staged.join('\n'));
  assert.equal(readActive(dir).release, id);
  const ledger = readLedger(dir);
  assert.equal(ledger.preexisting[`${to}/${preexisting}`], oldLedger.preexisting[`${from}/${preexisting}`]);
  assert.ok(!Object.hasOwn(ledger.files, `${to}/${preexisting}`));
  assert.equal(hashFile(path.join(dir, to, managed)), oldLedger.files[`${from}/${managed}`]);
  assert.deepEqual(ledger.files, movedPaths(oldLedger.files));
  assert.deepEqual(ledger.preexisting, movedPaths(oldLedger.preexisting));
  assert.equal(fs.existsSync(path.join(dir, to, 'pending.json')), false);
  assert.equal(fs.readFileSync(path.join(dir, to, 'runs.jsonl'), 'utf8'), '{"run":"historical"}\n');
  assert.deepEqual(verify(dir), []);
  for (const [source, dest] of moves) assert.ok(notice.stderr.includes(`git mv -- ${source} ${dest}`), notice.stderr);
});

const movedPaths = (map) => Object.fromEntries(Object.entries(map).map(([rel, hash]) =>
  [rel.startsWith(`${from}/`) ? `${to}${rel.slice(from.length)}` : rel, hash]));

test('same-ID reconciliation refuses a valid retained payload with a different digest', async () => {
  const dir = await fixture('mismatched');
  const { release: id, content } = readActive(dir);
  const other = await fixture('other-payload');
  fs.appendFileSync(path.join(other, 'policy/policy.md'), '\nA different policy for the same release ID.\n');
  const built = await buildRelease(other, { outDir: path.join(TEST_TMP, 'other-build'), recovery: true });
  assert.equal(built.id, id);
  fs.cpSync(built.dir, releasePath(dir, id), { recursive: true });
  const retained = readRelease(dir, id).release;
  assert.ok(retained);
  assert.notEqual(retained.content, content);
  seedPending(dir);
  forward(dir);
  const paths = [...records, managed].map((file) => `${to}/${file}`);
  const before = snapshot(dir, paths);
  const result = hb(dir, ...upgradeArgs);
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, /retained payload.*active content digest/);
  assert.deepEqual(snapshot(dir, paths), before);
});

for (const [field, problem] of [['id', /release ID/], ['lockFingerprint', /lock fingerprint/]]) {
  test(`same-ID reconciliation refuses a retained payload with a different ${field} even when its digest matches`, async () => {
    const dir = await fixture(`mismatched-${field}`);
    const { release: id, content } = readActive(dir);
    const file = path.join(releasePath(dir, id), 'release.json');
    const value = field === 'id' ? 'different-1.0.0' : 'd'.repeat(64);
    const original = readJson(file);
    assert.notEqual(value, original[field]);
    writeJson(file, { ...original, [field]: value });
    assert.equal(readRelease(dir, id).release.content, content);
    seedPending(dir);
    forward(dir);
    const paths = ['hornbook.json', 'hornbook.lock.json', ...[...records, managed].map((name) => `${to}/${name}`)];
    const before = snapshot(dir, paths);
    const result = hb(dir, ...upgradeArgs, '--json');
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, problem);
    assert.deepEqual(snapshot(dir, paths), before);
  });
}

test('AC4: after reversing only this attempt’s moves, rollback restores ownership under the mixed starting layout', async () => {
  const dir = await fixture('reverse');
  const oldLedger = readLedger(dir);
  const id = readActive(dir).release;
  forward(dir);
  // Start from the records a successful activation in the moved layout would have produced.
  writeJson(path.join(dir, to, 'ledger.json'), { ...oldLedger, files: movedPaths(oldLedger.files), preexisting: movedPaths(oldLedger.preexisting) });
  reverse(dir);
  const result = hb(dir, 'rollback', '--to', id);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(readActive(dir).release, id);
  assert.deepEqual(readLedger(dir), oldLedger);
  assert.deepEqual(verify(dir), []);
  assert.ok(fs.existsSync(path.join(dir, 'hornbook.lock.json')));
  assert.equal(git(dir, 'diff', '--cached', '--name-only'), '');
});

test('activation refuses an ambiguous translated key or a live launch without writing state records', async () => {
  const dir = await fixture('refusal');
  const id = readActive(dir).release;
  const ledger = seedPending(dir);
  forward(dir);
  const paths = records.map((file) => `${to}/${file}`);
  const log = path.join(dir, to, `last-run-${process.pid}.log`);
  fs.writeFileSync(log, 'launch not yet named\n');
  const before = snapshot(dir, paths);
  const held = hb(dir, ...upgradeArgs);
  assert.notEqual(held.status, 0, held.stdout);
  assert.match(held.stderr, /a run is being launched/);
  assert.deepEqual(snapshot(dir, paths), before);
  fs.unlinkSync(log);
  ledger.files[`${to}/${managed}`] = ledger.files[`${from}/${managed}`];
  writeJson(path.join(dir, to, 'ledger.json'), ledger);
  const ambiguous = snapshot(dir, paths);
  const refused = hb(dir, 'rollback', '--to', id);
  assert.notEqual(refused.status, 0, refused.stdout);
  assert.match(refused.stderr, /ledger\.json files contains both/);
  assert.deepEqual(snapshot(dir, paths), ambiguous);
});

test('AC5: validation failure retains the candidate and reversing the moves restores settings bytes and staging', async () => {
  const dir = await fixture('failed');
  const id = readActive(dir).release;
  const settings = ['harness.json', 'hornbook.lock.json'];
  const manifest = path.join(dir, settings[0]);
  writeJson(manifest, { ...readJson(manifest), checks: { test: 'node --version' } });
  git(dir, 'add', '--', settings[0]);
  fs.appendFileSync(manifest, '\n');
  fs.appendFileSync(path.join(dir, 'policy/policy.md'), '\nRetain the validation candidate.\n');
  const before = snapshot(dir, settings);
  const status = git(dir, 'status', '--porcelain=v1');
  const staged = git(dir, 'diff', '--cached', '--binary');
  forward(dir);
  const result = await upgrade(dir, {
    locked: true, bump: 'patch',
    validate: () => ({ ok: false, results: [{ name: 'fixture validation', ok: false, detail: 'intentional failure' }] }),
  });
  assert.equal(result.activated, false);
  assert.notEqual(result.release, id);
  assert.equal(readActive(dir).release, id);
  reverse(dir);
  assert.deepEqual(snapshot(dir, settings), before);
  assert.equal(git(dir, 'status', '--porcelain=v1'), status);
  assert.equal(git(dir, 'diff', '--cached', '--binary'), staged);
  assert.ok(fs.existsSync(path.join(dir, from, 'build', result.release, 'release.json')));
  assert.deepEqual(verify(dir), []);
});
