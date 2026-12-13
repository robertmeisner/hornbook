import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { deflateSync, gzipSync } from 'node:zlib';
import { BRAND_MARK } from '../src/ui-brand-mark.mjs';
import { resolveProjects } from '../src/ui-project.mjs';
import { shell } from '../src/ui-shell.mjs';
import { writeJson } from '../src/util.mjs';
import { setup } from './backlog-helpers.mjs';
import { boxFor, install, optionsFor, output, readyUrl, startUi } from './ui-page-helpers.mjs';

function chunk(type, data) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  data.copy(bytes, 8);
  // The gzip trailer contains the same CRC-32 in little-endian order.
  const gzip = gzipSync(bytes.subarray(4, -4));
  bytes.writeUInt32BE(gzip.readUInt32LE(gzip.length - 8), bytes.length - 4);
  return bytes;
}

function png(width, height, pixels = deflateSync(Buffer.alloc((width + 1) * height))) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))]);
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const builtin = digest(Buffer.from(BRAND_MARK.split(',')[1], 'base64'));
function sidebar(html) {
  assert.ok(html.includes('rel="icon" type="image/png" href="' + BRAND_MARK + '"'));
  const match = /<span class="brand"><img class="brand-mark" src="data:image\/png;base64,([^"]+)"[^>]*>(.*?)<\/span>/.exec(html);
  assert.ok(match);
  return [match[2], digest(Buffer.from(match[1], 'base64'))];
}

test('switching projects changes only the selected sidebar brand', async t => {
  const shop = png(3, 2), lab = png(2, 3);
  function project(name, bytes) {
    const dir = install(setup(1), { name: name.toLowerCase(), ui: { brand: { name, logo: 'logo.png' } } });
    fs.renameSync(path.join(dir, 'harness.json'), path.join(dir, 'hornbook.json'));
    fs.writeFileSync(path.join(dir, 'logo.png'), bytes);
    return dir;
  }
  const out = output();
  startUi(t, [project('Shop', shop), project('Lab', lab)], optionsFor(boxFor('brand'), out, { signals: new EventEmitter() }));
  const base = await readyUrl(out);
  const responses = [];
  for (const route of ['/p/shop/tasks', '/p/lab/help', '/overview']) {
    const res = await fetch(new URL(route, base), { redirect: 'error' });
    responses.push([route, res.status, ...sidebar(await res.text())]);
  }
  t.diagnostic(JSON.stringify(responses));
  assert.deepEqual(responses, [
    ['/p/shop/tasks', 200, 'Shop', digest(shop)],
    ['/p/lab/help', 200, 'Lab', digest(lab)],
    ['/overview', 200, 'Hornbook', builtin],
  ]);
});

function render(dir, brand) {
  writeJson(path.join(dir, 'hornbook.json'), { name: 'store', ui: { brand } });
  writeJson(path.join(dir, '.hornbook/active.json'), { release: 'rel-1' });
  const [project] = resolveProjects([dir], dir);
  assert.equal(project.name, 'store');
  return sidebar(shell([project], project, 'tasks', '', { views: [], running: 0 }));
}

test('independent settings default separately and names are plain text', () => {
  const { root } = boxFor('settings');
  const bytes = png(512, 1);
  fs.writeFileSync(path.join(root, 'logo.png'), bytes);
  for (const value of [undefined, null, [], 'bad', { name: 7 }, { name: '  ', logo: false }]) {
    assert.deepEqual(render(root, value), ['Hornbook', builtin]);
  }
  assert.deepEqual(render(root, { name: ' R&D <b>Team</b> ' }), ['R&amp;D &lt;b&gt;Team&lt;/b&gt;', builtin]);
  assert.deepEqual(render(root, { logo: 'logo.png' }), ['Hornbook', digest(bytes)]);
});

test('refused logos keep the name and never open outside files', t => {
  const { root } = boxFor('refused');
  const dir = path.join(root, 'store');
  fs.mkdirSync(dir);
  const outside = path.join(root, 'outside.png');
  fs.writeFileSync(outside, png(2, 2));
  fs.symlinkSync(outside, path.join(dir, 'link.png'));
  fs.symlinkSync(root, path.join(dir, 'escape'), 'dir');
  const corrupt = png(1, 1);
  corrupt[42] ^= 1;
  const files = {
    'large.png': Buffer.alloc(65537), 'wide.png': png(513, 1), 'tall.png': png(1, 513),
    'broken.png': corrupt, 'bad.png': png(1, 1, Buffer.from('bad')), 'other.png': '<svg/>',
    'cut.png': png(1, 1).subarray(0, -12),
  };
  for (const [file, bytes] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), bytes);
  const opened = [];
  for (const method of ['openSync', 'readFileSync']) {
    const original = fs[method];
    t.mock.method(fs, method, (file, ...args) => {
      if (typeof file === 'string' && fs.existsSync(file) && fs.realpathSync(file) === outside) opened.push(file);
      return original(file, ...args);
    });
  }
  for (const logo of [outside, '../outside.png', 'link.png', 'escape/outside.png', 'https://example.invalid/logo.png',
    'missing.png', '.', 1, ...Object.keys(files)]) {
    assert.deepEqual(render(dir, { name: 'Shop', logo }), ['Shop', builtin], String(logo));
  }
  assert.deepEqual(opened, []);
});
