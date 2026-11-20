import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';

const CLI = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
const SCRIPTS = { lint: 'eslint .', typecheck: 'tsc --noEmit', test: 'node --test' };
const COMMANDS = { npm: 'npm run', pnpm: 'pnpm', yarn: 'yarn', bun: 'bun run' };
const allChecks = (manager) => Object.fromEntries(Object.keys(SCRIPTS).map((s) => [s, `${COMMANDS[manager]} ${s}`]));
const note = (manager) => `checks were derived with ${manager}; review them in hornbook.json before hb apply`;
const GENERIC = 'checks were derived; review them in hornbook.json before hb apply';
const CREATED_KEYS = ['checks', 'checksNote', 'manifest', 'models', 'nextSteps', 'nextStepsNote', 'platforms', 'remote'];

let n = 0;
function project(files) {
  const dir = path.join(TEST_TMP, `dh622-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, value] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
  }
  return dir;
}

function init(dir) {
  const r = spawnSync(process.execPath, [CLI, 'init', '--project', dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.error, undefined);
  assert.equal(r.status, 0, r.stderr);
  return { json: JSON.parse(r.stdout), stderr: r.stderr };
}

const noteLines = (stderr) => stderr.split('\n').filter((line) => line.startsWith('checks were derived'));

// The JSON fields, the one stderr line, its place before the next-steps output, and the manifest on disk.
function assertDerived(dir, { json, stderr }, checks, expectedNote) {
  assert.deepEqual(json.checks, checks);
  assert.equal(json.checksNote, expectedNote);
  assert.deepEqual(Object.keys(json).sort(), CREATED_KEYS);
  assert.equal(json.manifest, 'created');
  assert.equal(json.remote, null);
  assert.ok(Array.isArray(json.nextSteps));
  assert.ok(json.nextStepsNote === null || typeof json.nextStepsNote === 'string');
  if (expectedNote === null) assert.deepEqual(noteLines(stderr), []);
  else {
    assert.deepEqual(noteLines(stderr), [expectedNote]);
    const next = stderr.indexOf('Next steps (');
    if (next >= 0) assert.ok(stderr.indexOf(expectedNote) < next, 'the checks note is printed before the next-steps output');
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'hornbook.json'), 'utf8')).checks, checks);
}

test('AC 1: packageManager pnpm writes pnpm commands', () => {
  const dir = project({ 'package.json': { packageManager: 'pnpm@10.33.0', scripts: SCRIPTS }, 'pnpm-lock.yaml': '' });
  assertDerived(dir, init(dir), { lint: 'pnpm lint', typecheck: 'pnpm typecheck', test: 'pnpm test' }, note('pnpm'));
});

test('AC 2: the lockfile selects the manager', () => {
  const cases = [
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
    ['bun.lock', 'bun'],
    ['bun.lockb', 'bun'],
    ['package-lock.json', 'npm'],
    ['npm-shrinkwrap.json', 'npm'],
  ];
  for (const [lockfile, manager] of cases) {
    const dir = project({ 'package.json': { scripts: SCRIPTS }, [lockfile]: '' });
    assertDerived(dir, init(dir), allChecks(manager), note(manager));
  }
  const bare = project({ 'package.json': { scripts: SCRIPTS } });
  assertDerived(bare, init(bare), allChecks('npm'), note('npm'));
});

test('AC 2: two competing lockfiles use the first in order', () => {
  const cases = [
    [{ 'pnpm-lock.yaml': '', 'yarn.lock': '', 'package-lock.json': '' }, 'pnpm'],
    [{ 'yarn.lock': '', 'package-lock.json': '' }, 'yarn'],
    [{ 'bun.lockb': '', 'package-lock.json': '' }, 'bun'],
  ];
  for (const [files, manager] of cases) {
    const dir = project({ 'package.json': { scripts: SCRIPTS }, ...files });
    assertDerived(dir, init(dir), allChecks(manager), note(manager));
  }
});

test('AC 3: packageManager decides with or without a lockfile, even against one', () => {
  const cases = [
    [{ packageManager: 'npm@10.9.0' }, 'npm'],
    [{ packageManager: 'pnpm' }, 'pnpm'],
    [{ packageManager: 'yarn@1.22.22', 'pnpm-lock.yaml': '' }, 'yarn'],
    [{ packageManager: 'bun@1.2.0', 'package-lock.json': '' }, 'bun'],
  ];
  for (const [pkg, manager] of cases) {
    const dir = project({ 'package.json': { ...pkg, scripts: SCRIPTS } });
    assertDerived(dir, init(dir), allChecks(manager), note(manager));
  }
});

test('AC 3: an unknown packageManager falls back to the lockfile, then npm, and writes no command for it', () => {
  const locked = project({ 'package.json': { packageManager: 'deno@2.0.0', scripts: SCRIPTS }, 'yarn.lock': '' });
  const withLocks = init(locked);
  assertDerived(locked, withLocks, allChecks('yarn'), note('yarn'));
  assert.equal(JSON.stringify(withLocks.json.checks).includes('deno'), false);

  const bare = project({ 'package.json': { packageManager: 'unknown@1.0.0', scripts: SCRIPTS } });
  const withoutLocks = init(bare);
  assertDerived(bare, withoutLocks, allChecks('npm'), note('npm'));
  assert.equal(JSON.stringify(withoutLocks.json.checks).includes('unknown'), false);
});

test('AC 4: a package.json without the three scripts beside a pyproject.toml gets the generic note', () => {
  const dir = project({ 'package.json': { scripts: { build: 'tsc' } }, 'pyproject.toml': '[project]\nname = "x"\n' });
  assertDerived(dir, init(dir), { test: 'python -m pytest -q' }, GENERIC);
});

test('AC 4: a Cargo-only project gets the generic note', () => {
  const dir = project({ 'Cargo.toml': '[package]\nname = "x"\n' });
  assertDerived(dir, init(dir), { test: 'cargo test --quiet' }, GENERIC);
});

test('AC 5: nothing to derive leaves checksNote null and prints no note', () => {
  const dir = project({ 'README.md': '# empty project\n' });
  assertDerived(dir, init(dir), {}, null);
});

test('AC 5: a second run keeps the manifest and prints no note', () => {
  const dir = project({ 'package.json': { scripts: SCRIPTS }, 'pnpm-lock.yaml': '' });
  assertDerived(dir, init(dir), allChecks('pnpm'), note('pnpm'));
  const before = fs.readFileSync(path.join(dir, 'hornbook.json'), 'utf8');
  const second = init(dir);
  assert.equal(second.json.manifest, 'exists');
  assert.equal(second.json.checksNote, null);
  assert.deepEqual(Object.keys(second.json).sort(), ['checksNote', 'manifest', 'nextSteps', 'nextStepsNote', 'platforms', 'remote']);
  assert.equal(second.json.remote, null);
  assert.ok(Array.isArray(second.json.nextSteps));
  assert.deepEqual(noteLines(second.stderr), []);
  assert.equal(fs.readFileSync(path.join(dir, 'hornbook.json'), 'utf8'), before);
});
