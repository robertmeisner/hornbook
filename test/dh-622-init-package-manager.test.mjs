import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { initProject } from '../src/edit.mjs';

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
  for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
  return dir;
}
const manifestText = (dir) => fs.readFileSync(path.join(dir, 'hornbook.json'), 'utf8');

// Every lockfile hb knows, in the order in which one decides over the others.
const LOCKFILES = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm']];
const js = (manager, lockfiles = [], packageManager) => [
  { 'package.json': { ...(packageManager && { packageManager }), scripts: SCRIPTS }, ...Object.fromEntries(lockfiles.map((f) => [f, ''])) },
  allChecks(manager), note(manager)];

// [what the project has, [its files, the checks hb init derives, the note]]
const ROWS = [
  ...LOCKFILES.map(([file, manager]) => [`only ${file}`, js(manager, [file])]),
  ...LOCKFILES.slice(0, -1).map(([file, manager], i) => [`${file} and every lockfile after it`, js(manager, LOCKFILES.slice(i).map(([f]) => f))]),
  ['no lockfile', js('npm')],
  ['packageManager npm without a lockfile', js('npm', [], 'npm@10.9.0')],
  ['packageManager without a version', js('pnpm', [], 'pnpm')],
  ['packageManager with its own lockfile', js('pnpm', ['pnpm-lock.yaml'], 'pnpm@10.33.0')],
  ['packageManager yarn against a pnpm lockfile', js('yarn', ['pnpm-lock.yaml'], 'yarn@1.22.22')],
  ['packageManager bun against an npm lockfile', js('bun', ['package-lock.json'], 'bun@1.2.0')],
  ['an unknown packageManager with a lockfile', js('yarn', ['yarn.lock'], 'deno@2.0.0')],
  ['an unknown packageManager without a lockfile', js('npm', [], 'unknown@1.0.0')],
  ['a package.json without the three scripts beside a pyproject.toml', [{ 'package.json': { scripts: { build: 'tsc' } }, 'pyproject.toml': '[project]\nname = "x"\n' }, { test: 'python -m pytest -q' }, GENERIC]],
  ['only a Cargo.toml', [{ 'Cargo.toml': '[package]\nname = "x"\n' }, { test: 'cargo test --quiet' }, GENERIC]],
  ['only a go.mod', [{ 'go.mod': 'module x\n' }, { test: 'go test ./...' }, GENERIC]],
  ['nothing to derive from', [{ 'README.md': '# empty project\n' }, {}, null]],
];

test('hb init derives the checks from packageManager, the lockfiles or the language, and says so in one note', () => {
  for (const [what, [files, checks, expectedNote]] of ROWS) {
    const dir = project(files);
    const result = initProject(dir, { probe: () => ({}) });
    assert.deepEqual(result.checks, checks, what);
    assert.equal(result.checksNote, expectedNote, what);
    assert.equal(result.manifest, 'created', what);
    assert.deepEqual(JSON.parse(manifestText(dir)).checks, checks, what);
  }
});

test('hb init prints the note once, before the next steps; a second run keeps the manifest and prints no note', () => {
  const dir = project({ 'package.json': { scripts: SCRIPTS }, 'pnpm-lock.yaml': '' });
  const init = () => {
    const r = spawnSync(process.execPath, [CLI, 'init', '--json', '--project', dir], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.error, undefined);
    assert.equal(r.status, 0, r.stderr);
    return { json: JSON.parse(r.stdout), stderr: r.stderr, notes: r.stderr.split('\n').filter((line) => line.startsWith('checks were derived')) };
  };
  const first = init();
  assert.deepEqual(first.json.checks, allChecks('pnpm'));
  assert.equal(first.json.checksNote, note('pnpm'));
  assert.deepEqual(Object.keys(first.json).sort(), CREATED_KEYS);
  assert.equal(first.json.manifest, 'created');
  assert.equal(first.json.remote, null);
  assert.ok(Array.isArray(first.json.nextSteps));
  assert.ok(first.json.nextStepsNote === null || typeof first.json.nextStepsNote === 'string');
  assert.deepEqual(first.notes, [note('pnpm')]);
  const next = first.stderr.search(/^(Next steps \(|next: )/m);
  assert.ok(next >= 0 && first.stderr.indexOf(note('pnpm')) < next, 'the checks note is printed before the next-steps output');
  const before = manifestText(dir);
  assert.deepEqual(JSON.parse(before).checks, allChecks('pnpm'));

  const second = init();
  assert.equal(second.json.manifest, 'exists');
  assert.equal(second.json.checksNote, null);
  assert.deepEqual(Object.keys(second.json).sort(), ['checksNote', 'manifest', 'nextSteps', 'nextStepsNote', 'platforms', 'remote']);
  assert.equal(second.json.remote, null);
  assert.ok(Array.isArray(second.json.nextSteps));
  assert.deepEqual(second.notes, []);
  assert.equal(manifestText(dir), before);
});
