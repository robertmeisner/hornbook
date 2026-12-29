// DH-2225 (issue 258): hb stages the setup files with Git directly, never through a shell, and prints the staging
// commands in double quotes on Windows. The Windows form is built here by passing the platform in.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applySetup, stageSetup } from '../src/apply.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
// A space in the folder name makes the pathspec file's path one that needs quoting.
const dir = path.join(TEST_TMP, 'setup argv');
const release = '.hornbook/releases/r1';

// An activated project by hand: an owned file with a space, an owned file the project ignores, a changed manifest,
// and the active release payload the state folder ignores.
fs.mkdirSync(dir);
git(dir, 'init', '-q', '-b', 'main');
git(dir, 'config', 'user.name', 'Test');
git(dir, 'config', 'user.email', 'test@example.com');
writeFile(path.join(dir, '.gitignore'), 'hidden/\n');
git(dir, 'add', '.gitignore');
git(dir, 'commit', '-qm', 'start');
writeJson(path.join(dir, 'hornbook.json'), { version: '1.0.0' });
writeFile(path.join(dir, '.hornbook/.gitignore'), 'releases/\n');
writeJson(path.join(dir, '.hornbook/active.json'), { release: 'r1', history: [] });
writeJson(path.join(dir, '.hornbook/ledger.json'), { files: { 'skills/spa ce/SKILL.md': 'x', 'hidden/SKILL.md': 'y' } });
writeFile(path.join(dir, 'skills/spa ce/SKILL.md'), 'skill\n');
writeFile(path.join(dir, 'hidden/SKILL.md'), 'hidden skill\n');
writeFile(path.join(dir, `${release}/release.json`), '{}\n');
writeFile(path.join(dir, 'notes.txt'), 'not setup\n');

const gitDir = git(dir, 'rev-parse', '--absolute-git-dir').trim();
// Each case starts from an empty index: a staged ignored file is no longer ignored.
const unstaged = (options) => { git(dir, 'reset', '-q'); return applySetup(dir, options); };
const staged = () => git(dir, 'diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean);

for (const version of ['2.26.0', '2.25.0']) {
  test(`hb stages every setup path with Git ${version} even when the printed commands could not run in a shell`, () => {
    const setup = unstaged({ version });
    assert.ok(setup.commands.length > 0);
    const unrunnable = setup.commands.map((_, i) => `no-such-program-dh2225 ${i} "unterminated '`);
    const result = stageSetup(dir, { ...setup, commands: unrunnable });
    assert.deepEqual(result, { ok: true, commands: unrunnable });
    const list = staged();
    for (const rel of setup.paths) assert.ok(list.includes(rel), rel);
    assert.ok(list.includes('hidden/SKILL.md') && list.includes('skills/spa ce/SKILL.md') && list.includes(`${release}/release.json`), list.join('\n'));
    assert.ok(!list.includes('notes.txt'));
  });
}

test('on Windows the printed staging commands use double quotes for Git 2.26 or newer', () => {
  const { commands } = unstaged({ platform: 'win32', version: '2.26.0' });
  assert.deepEqual(commands, [
    `git add -A --pathspec-from-file="${path.join(gitDir, 'hb-setup-paths')}" --pathspec-file-nul`,
    `git add -f --pathspec-from-file="${path.join(gitDir, 'hb-setup-paths-forced')}" --pathspec-file-nul`,
  ]);
  assert.ok(commands.every((command) => !command.includes("'")), commands.join('\n'));
});

test('on Windows the printed staging commands use double quotes for Git older than 2.26', () => {
  const { commands, paths } = unstaged({ platform: 'win32', version: '2.25.0' });
  const plain = paths.filter((rel) => rel !== 'hidden/SKILL.md').map((rel) => `":(literal)${rel}"`).join(' ');
  assert.deepEqual(commands, [
    `git add -A -- ${plain}`,
    `git add -f -- ":(literal)hidden/SKILL.md" ":(literal)${release}"`,
  ]);
  assert.ok(commands.every((command) => !command.includes("'")), commands.join('\n'));
});

test('DH-3065: a project whose own .gitignore hides the whole state folder still gets the state files staged', () => {
  const rules = path.join(dir, '.gitignore');
  fs.appendFileSync(rules, '.hornbook/\n');
  assert.deepEqual(stageSetup(dir, unstaged()).ok, true);
  const list = staged();
  for (const rel of ['.hornbook/.gitignore', '.hornbook/active.json', '.hornbook/ledger.json', `${release}/release.json`]) assert.ok(list.includes(rel), `${rel} is missing from ${list.join(', ')}`);
  // Once they are in Git nothing is left to stage.
  git(dir, 'commit', '-qm', 'setup');
  assert.deepEqual(applySetup(dir).commands, []);
});
