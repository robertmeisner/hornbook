import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { doctor, instructionWarnings } from '../src/doctor.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { git } from './backlog-helpers.mjs';

const NO_FILE = 'no project instruction file: commit an AGENTS.md (and a CLAUDE.md that imports it) so every agent, machine and workflow worktree sees the project\'s rules';
const NOT_COMMITTED = (names) => `project instruction file not committed: ${names} exist only in this checkout; workflow worktrees and other machines do not see them`;

function gitDir() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-46-git-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'tester');
  git(dir, 'config', 'user.email', 'tester@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
}

function writeAndCommit(project, name, text = `rules of ${name}\n`) {
  fs.writeFileSync(path.join(project, name), text);
  git(project, 'add', name);
  git(project, 'commit', '-qm', `add ${name}`);
}

function nonGitDir() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-46-'));
  const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.notEqual(inside.status, 0, `fixture ${dir} is inside a git work tree; point HB_TEST_TMP outside one`);
  return dir;
}

test('a committed project instruction file needs no warning', () => {
  const project = gitDir();
  writeAndCommit(project, 'AGENTS.md');
  writeAndCommit(project, 'CLAUDE.md');
  assert.deepEqual(instructionWarnings(project), []);
});

test('one committed instruction file is enough', () => {
  const project = gitDir();
  writeAndCommit(project, 'CLAUDE.md');
  assert.deepEqual(instructionWarnings(project), []);
});

test('uncommitted instruction files warn with both names in order', () => {
  const project = gitDir();
  fs.writeFileSync(path.join(project, 'AGENTS.md'), 'rules\n');
  fs.writeFileSync(path.join(project, 'CLAUDE.md'), '@AGENTS.md\n');
  assert.deepEqual(instructionWarnings(project), [NOT_COMMITTED('AGENTS.md, CLAUDE.md')]);
});

test('an uncommitted CLAUDE.md alone is named in the warning', () => {
  const project = gitDir();
  fs.writeFileSync(path.join(project, 'CLAUDE.md'), '@AGENTS.md\n');
  assert.deepEqual(instructionWarnings(project), [NOT_COMMITTED('CLAUDE.md')]);
});

test('a tracked file deleted from the checkout counts as absent', () => {
  const project = gitDir();
  writeAndCommit(project, 'AGENTS.md');
  fs.rmSync(path.join(project, 'AGENTS.md'));
  assert.deepEqual(instructionWarnings(project), [NO_FILE]);
});

test('a folder outside git only warns when no instruction file exists', () => {
  const dir = nonGitDir();
  assert.deepEqual(instructionWarnings(dir), [NO_FILE]);
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'rules\n');
  assert.deepEqual(instructionWarnings(dir), []);
});

test('doctor includes the instruction warning without an active release', () => {
  const project = gitDir();
  assert.ok(doctor(project).warnings.includes(NO_FILE));
});

test('doctor includes the instruction warning with an active release', () => {
  const dir = nonGitDir();
  fs.mkdirSync(path.join(dir, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(dir, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', components: {}, plugins: [], skills: {}, tools: {} }));
  assert.ok(doctor(dir).warnings.includes(NO_FILE));
});

test('doctor CLI exits 0 and prints the instruction warning as a warn line', () => {
  const dir = gitDir();
  const cli = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
  const json = spawnSync(process.execPath, [cli, 'doctor', '--project', dir, '--json'], { encoding: 'utf8', windowsHide: true });
  assert.equal(json.status, 0, json.stderr);
  assert.ok(JSON.parse(json.stdout).warnings.includes(NO_FILE));
  const text = spawnSync(process.execPath, [cli, 'doctor', '--project', dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^warn  no project instruction file/m);
});

test('this repository carries committed instruction files', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  assert.deepEqual(instructionWarnings(root), []);
});
