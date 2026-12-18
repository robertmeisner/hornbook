import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { replacer } from '../scripts/export-public-history.mjs';
import { TEST_TMP } from './temp-root.mjs';

const script = fileURLToPath(new URL('../scripts/export-public-history.mjs', import.meta.url));

// Private-looking values are joined at run time so this file itself scans clean.
const NAME = 'Qzj' + 'doe';
const HOST = 'Vexillo' + 'Quorn';
const BS = '\\';
const DBS = BS + BS;
const winPath = (sep, users, name) => ['C:', users, name].join(sep);
const FOLDER = winPath(BS, 'Users', NAME);
const PLACEHOLDER = winPath(BS, 'Users', 'user');
// The replacer works on latin1 strings; these texts are ASCII, so a plain string is the same.
const rewrite = (entries) => replacer(new Map(entries));

test('another letter case: a mixed-case host name is replaced in lowercase and uppercase', () => {
  const r = rewrite([[HOST, 'buildhost']]);
  assert.equal(r(`on ${HOST.toLowerCase()} and ${HOST.toUpperCase()}.`), 'on buildhost and buildhost.');
});

test('separator spellings: one map line covers the doubled-backslash and forward-slash spellings', () => {
  const r = rewrite([[FOLDER, PLACEHOLDER]]);
  assert.equal(r(`"${winPath(DBS, 'Users', NAME)}${DBS}x"`), `"${winPath(DBS, 'Users', 'user')}${DBS}x"`);
  assert.equal(r(`${winPath('/', 'users', NAME.toLowerCase())}/x`), `${winPath('/', 'Users', 'user')}/x`);
  assert.equal(r(`${FOLDER}${BS}x`), `${PLACEHOLDER}${BS}x`);

  const both = rewrite([[FOLDER, PLACEHOLDER], [winPath(DBS, 'Users', NAME), winPath(DBS, 'Users', 'user')]]);
  const out = both(`${winPath(DBS, 'Users', NAME)}${DBS}x`);
  assert.equal(out, `${winPath(DBS, 'Users', 'user')}${DBS}x`);
  assert.deepEqual(out.match(/\\+/g).map((s) => s.length), [2, 2, 2], 'exactly two backslashes per separator');
});

test('a private text without a separator keeps its replacement as given', () => {
  assert.equal(rewrite([[HOST, 'a/b']])(`x ${HOST.toLowerCase()}${DBS}y`), `x a/b${DBS}y`);
});

test('first run clean: one map line per private text gives a clean copy on the first run', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'export-spellings-'));
  const source = path.join(root, 'source');
  fs.mkdirSync(source);
  const git = (repo, ...args) => execFileSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  git(source, 'init', '-q', '-b', 'main');
  git(source, 'config', 'gc.auto', '0');
  git(source, 'config', 'maintenance.auto', 'false');
  const spellings = `${FOLDER}${BS}a\n"${winPath(DBS, 'Users', NAME)}${DBS}b"\n${winPath('/', 'users', NAME.toLowerCase())}/c\nbuilt on ${HOST.toLowerCase()}\n`;
  fs.writeFileSync(path.join(source, 'notes.md'), spellings);
  git(source, 'add', '-A');
  git(source, 'commit', '-q', '-m', `One\n\n${spellings}`);

  const map = path.join(root, 'map.tsv');
  fs.writeFileSync(map, `${FOLDER}\t${PLACEHOLDER}\n${HOST}\tbuildhost\n`);
  const dest = path.join(root, 'copy');
  const r = spawnSync(process.execPath, [script, '--map', map, source, dest], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, / 0 matches$/m);
  const everything = (git(dest, 'log', '--all', '-p', '--format=%an %ae %cn %ce%n%B', '--', '.')).toLowerCase();
  for (const s of [NAME, HOST]) assert.ok(!everything.includes(s.toLowerCase()), 'no private text in any letter case');
  assert.ok(everything.includes('buildhost') && everything.includes(winPath(DBS, 'users', 'user').toLowerCase()), 'the replacements are in the copy');
});
