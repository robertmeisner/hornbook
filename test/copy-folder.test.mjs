import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { copyFolder } from '../src/copy-folder.mjs';

// Relative paths of every entry under dir, sorted, with forward slashes.
function entries(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    out.push(r);
    if (e.isDirectory()) out.push(...entries(dir, r));
  }
  return out.sort();
}

test('copyFolder refuses a directory link or junction and copies nothing through it', () => {
  const base = fs.mkdtempSync(path.join(TEST_TMP, 'refuse-'));
  const outside = path.join(base, 'outside');
  const from = path.join(base, 'from');
  const to = path.join(base, 'to');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside');
  fs.mkdirSync(from);
  fs.writeFileSync(path.join(from, 'a.txt'), 'a');
  const link = path.join(from, 'linked');
  fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');

  assert.throws(() => copyFolder(from, to), (err) => {
    assert.match(err.message, /symbolic link or junction/);
    assert.ok(err.message.includes(link), err.message);
    return true;
  });

  const copied = fs.existsSync(to) ? entries(to) : [];
  for (const rel of copied) assert.ok(!fs.lstatSync(path.join(to, rel)).isSymbolicLink(), `${rel} is a link`);
  assert.ok(!copied.some((rel) => path.basename(rel) === 'secret.txt'), copied.join(', '));
});

test('copyFolder refuses a top folder that is itself a link', () => {
  const base = fs.mkdtempSync(path.join(TEST_TMP, 'top-'));
  const real = path.join(base, 'real');
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, 'a.txt'), 'a');
  const link = path.join(base, 'link');
  fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => copyFolder(link, path.join(base, 'to')), /symbolic link or junction/);
  assert.ok(!fs.existsSync(path.join(base, 'to', 'a.txt')));
});

test('copyFolder copies nested directories and regular files byte for byte', () => {
  const base = fs.mkdtempSync(path.join(TEST_TMP, 'plain-'));
  const from = path.join(base, 'from');
  const to = path.join(base, 'to');
  fs.mkdirSync(path.join(from, 'x', 'y'), { recursive: true });
  fs.mkdirSync(path.join(from, 'empty'));
  fs.writeFileSync(path.join(from, 'top.txt'), 'top\n');
  fs.writeFileSync(path.join(from, 'x', 'mid.bin'), Buffer.from([0, 1, 2, 255]));
  fs.writeFileSync(path.join(from, 'x', 'y', 'deep.json'), '{"a":1}');

  copyFolder(from, to);

  assert.deepEqual(entries(to), entries(from));
  for (const rel of entries(from)) {
    if (fs.statSync(path.join(from, rel)).isFile()) assert.deepEqual(fs.readFileSync(path.join(to, rel)), fs.readFileSync(path.join(from, rel)), rel);
  }
});
