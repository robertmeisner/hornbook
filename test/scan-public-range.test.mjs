// scripts/scan-public-range.mjs looks through every commit after the published one and names places, never the text (DH-2919).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const script = fileURLToPath(new URL('../scripts/scan-public-range.mjs', import.meta.url));
const root = fs.mkdtempSync(path.join(TEST_TMP, 'scan-range-'));
test.after(() => removeFolder(root));

// Private-looking values are joined at run time so this file itself scans clean.
const NAME = 'qzjdoe';
const ADDRESS = NAME + '@' + 'mailbox-private' + '.org';
const PROJECT = 'vexillo' + 'quorn';
const COMPUTER = os.hostname().split('.')[0];
const PUBLIC = { name: 'Owner', address: '1234+owner@users.noreply.github.com' };

const git = (repo, ...args) => execFileSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
const copy = path.join(root, 'copy');
fs.mkdirSync(copy);
git(copy, 'init', '-q', '-b', 'main');
const commit = (message, files, { who = PUBLIC, how = ['commit', '-q', '--allow-empty', '-m', message] } = {}) => {
  for (const [name, body] of Object.entries(files)) {
    if (body === null) fs.rmSync(path.join(copy, name));
    else fs.writeFileSync(path.join(copy, name), body);
  }
  git(copy, 'add', '-A');
  execFileSync('git', how, { cwd: copy, windowsHide: true, env: { ...process.env, GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.address, GIT_COMMITTER_NAME: PUBLIC.name, GIT_COMMITTER_EMAIL: PUBLIC.address } });
  return git(copy, 'rev-parse', 'HEAD').trim();
};
// A picture as far as the scan can tell: bytes with a NUL. The word is followed by a byte that is a letter, as a checksum can be.
const picture = (word = '') => Buffer.concat([Buffer.from([0x89, 0x50, 0, 1]), Buffer.from(`Author\0${word}x`), Buffer.from([0, 255, 254])]);

const published = commit('Published', { 'old.md': `made by ${NAME}\nplain\n`, 'moved.md': `long enough to be found again\nby ${NAME}\nand one more line\n`, 'logo.png': picture() });
const clean = commit('Clean', { 'old.md': `made by ${NAME}\nplain\nand more\n`, 'logo.png': Buffer.concat([picture(), Buffer.from('new')]), 'moved.md': null,
  'new-place.md': `long enough to be found again\nby ${NAME}\nand one more line\n` });
git(copy, 'branch', 'clean');
const came = commit('A file comes', { 'passing.md': `one\nseen by ${NAME}\n` });
commit('and goes', { 'passing.md': null });
const message = commit(`Subject\n\nAsk ${ADDRESS}.`, {});
const author = commit('Another author', {}, { who: { name: 'Q', address: ADDRESS } });
const named = commit('A file name', { [`about-${NAME}.md`]: `fine\n${PROJECT}\n` });
const drawn = commit('A picture', { 'photo.png': picture(NAME), 'wide.txt': Buffer.from(`by ${NAME}`, 'utf16le') });
const second = commit('A word of the second list', { 'project.md': `for ${PROJECT}\n` });
const computer = commit('The computer', { 'log.md': `built on ${COMPUTER}\n` });
git(copy, 'checkout', '-q', '-b', 'side');
const side = commit('Side', { 'side.md': `${PROJECT} on the side\n` });
git(copy, 'checkout', '-q', 'main');
commit('Main goes on', { 'main.md': 'main\n' });
git(copy, 'merge', '-q', '--no-ff', '--no-commit', 'side');
const merge = commit('', { 'side.md': `${PROJECT} on the side\nadded by ${NAME} in the merge\n` }, { how: ['commit', '-q', '-m', 'Merge'] });

const cleanCopy = path.join(root, 'clean.git');
git(root, 'clone', '-q', '--bare', '--single-branch', '--branch', 'clean', copy, cleanCopy);
git(cleanCopy, 'branch', '-m', 'clean', 'main');

const list = (name, ...rows) => { const file = path.join(root, name); fs.writeFileSync(file, rows.join('\n') + '\n'); return file; };
const map = list('map.tsv', `${NAME}\towner`, `kit\tkit-public`);
const words = list('words.txt', 'unrelated phrase');
const projects = list('projects.txt', PROJECT);
const LISTS = ['--map', map, '--list', words, '--list', projects];
const run = (...args) => {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true });
  for (const word of [NAME, PROJECT, ADDRESS]) assert.ok(!(r.stdout + r.stderr).includes(word), 'no private text in the output');
  return { ...r, lines: r.stdout.trim().split('\n') };
};

test('a clean range exits 0, lists the changed picture for a look and leaves out what was published before', () => {
  const r = run(...LISTS, cleanCopy, published);
  assert.deepEqual(r.lines, [`${clean} logo.png: binary file, look at it`, 'range scan: 1 commits, 1 file names, 3 file versions, 1 binary files to look at, 0 matches'], r.stderr);
  assert.equal(r.status, 0);
});

test('each planted text is reported by commit, place and category, also in a file that came and went', () => {
  const r = run(...LISTS, copy, published);
  assert.equal(r.status, 1, r.stderr);
  const expected = [
    `${came} passing.md:2: term`,
    `${message} message:3: email`, `${message} message:3: term`,
    `${author} author: email`, `${author} author: term`,
    `${named} file name: term`, `${named} (file with a private name):2: term`,
    `${drawn} photo.png: term`, `${drawn} photo.png: binary file, look at it`,
    `${drawn} wide.txt: term`, `${drawn} wide.txt: binary file, look at it`,
    `${second} project.md:1: term`,
    ...(COMPUTER && COMPUTER !== 'localhost' ? [`${computer} log.md:1: host-name`] : []),
    `${side} side.md:1: term`,
    `${merge} side.md:2: term`,
  ];
  assert.deepEqual(r.lines.filter((l) => !l.startsWith('range scan:') && !l.startsWith(clean)).sort(), expected.sort());
});

test('a text reviewed as not private is skipped', () => {
  const kit = path.join(root, 'kit');
  git(root, 'clone', '-q', cleanCopy, kit);
  fs.writeFileSync(path.join(kit, 'guide.md'), 'see kit-public\n');
  git(kit, 'add', '-A');
  git(kit, 'commit', '-q', '--author', `${PUBLIC.name} <${PUBLIC.address}>`, '-m', 'A guide');
  assert.equal(run(...LISTS, '--public', 'kit-public', kit, clean).status, 0);
  assert.equal(run(...LISTS, kit, clean).status, 1);
});

test('it exits 2 for a list it cannot read and for a published commit that is no ancestor', () => {
  const refused = (reason, ...args) => {
    const r = run(...args);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, reason);
    assert.equal(r.stdout, '');
  };
  refused(/cannot read the --list file number 2/, '--map', map, '--list', words, '--list', path.join(root, `missing-${NAME}.txt`), copy, published);
  refused(/cannot read the map file/, '--map', path.join(root, 'missing.tsv'), copy, published);
  refused(/not an ancestor/, ...LISTS, cleanCopy, git(cleanCopy, 'commit-tree', '-m', 'Elsewhere', `${published}^{tree}`).trim());
  refused(/no such commit/, ...LISTS, copy, '0'.repeat(40));
});
