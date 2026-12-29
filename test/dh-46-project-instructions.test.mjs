import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { POINTER_LINES } from '../src/brief.mjs';
import { doctor, instructionWarnings } from '../src/doctor.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { git } from './backlog-helpers.mjs';

// A project without its own instruction files is valid (DH-2270): no warning names them, and none tells anyone to add one.
const NO_FILE = /no project instruction file|AGENTS\.md|CLAUDE\.md/;
const fileWarnings = (warnings) => warnings.filter((w) => NO_FILE.test(w));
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

test('a tracked file deleted from the checkout counts as absent, so it is not named as not committed', () => {
  const project = gitDir();
  writeAndCommit(project, 'AGENTS.md');
  fs.rmSync(path.join(project, 'AGENTS.md'));
  assert.deepEqual(instructionWarnings(project), []);
});

test('a folder outside git gets no instruction warning, with or without an instruction file', () => {
  const dir = nonGitDir();
  assert.deepEqual(instructionWarnings(dir), []);
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'rules\n');
  assert.deepEqual(instructionWarnings(dir), []);
});

test('doctor gives no instruction warning without an active release', () => {
  const project = gitDir();
  assert.deepEqual(fileWarnings(doctor(project).warnings), []);
});

test('doctor gives no instruction warning with an active release', () => {
  const dir = nonGitDir();
  fs.mkdirSync(path.join(dir, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(dir, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', components: {}, plugins: [], skills: {}, tools: {} }));
  assert.deepEqual(fileWarnings(doctor(dir).warnings), []);
});

test('doctor CLI exits 0 and prints the missing hb lines as one optional info line, without a warn or next line', () => {
  const dir = gitDir();
  const cli = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
  const json = spawnSync(process.execPath, [cli, 'doctor', '--project', dir, '--json'], { encoding: 'utf8', windowsHide: true });
  assert.equal(json.status, 0, json.stderr);
  const report = JSON.parse(json.stdout);
  assert.deepEqual(fileWarnings(report.warnings), []);
  assert.deepEqual(report.pointerMissing, [{ file: 'AGENTS.md', committed: false }]);
  const text = spawnSync(process.execPath, [cli, 'doctor', '--all', '--project', dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^info {2}optional: .*hb doctor --pointer/m);
  assert.doesNotMatch(text.stdout, /^(warn|next:) .*(no project instruction file|AGENTS\.md|CLAUDE\.md)/m);
  for (const line of POINTER_LINES) assert.ok(!text.stdout.includes(line), line);
});

test('this repository carries committed instruction files', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  assert.deepEqual(instructionWarnings(root), []);
});
