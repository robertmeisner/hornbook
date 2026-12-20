import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import '../src/ui.mjs';
import { detailFixture, ID } from './ui-run-detail-helpers.mjs';
import { kept, png, wav } from './ui-media-helpers.mjs';

test('only journal-bound preserved media serves verified bytes, including seeks', async t => {
  const f = await detailFixture();
  t.after(f.close);
  const files = { 'take #1 & 50%.png': png, 'still.jpeg': Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex'),
    'clip.wav': wav, 'mix.mp3': Buffer.from('fffb906400000000', 'hex'), 'film.mp4': Buffer.from('000000146674797069736f6d000000006d703432', 'hex') };
  const { items, manifest, save, url } = kept(f, 2, files);
  fs.renameSync(path.join(f.ws, 'artifacts/runs', ID(2)), path.join(f.root, 'cleaned'));
  for (const [i, mime] of ['image/png', 'image/jpeg', 'audio/wav', 'audio/mpeg', 'video/mp4'].entries()) {
    const target = url(items[i]), bytes = files[items[i].path];
    for (const method of ['GET', 'HEAD']) {
      const r = await fetch(target, { method });
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('content-type'), mime);
      assert.equal(r.headers.get('content-length'), String(bytes.length));
      assert.equal(r.headers.get('cross-origin-resource-policy'), 'same-origin');
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.match(r.headers.get('content-security-policy'), /sandbox/);
      assert.match(r.headers.get('cache-control'), /private, no-store/);
      assert.deepEqual(Buffer.from(await r.arrayBuffer()), method === 'HEAD' ? Buffer.alloc(0) : bytes);
    }
    for (const [range, start, end] of [['1-4', 1, 5], ['3-', 3, bytes.length], ['-2', bytes.length - 2, bytes.length], ['0-999999', 0, bytes.length]]) {
      const r = await fetch(target, { headers: { range: 'bytes=' + range } });
      assert.equal(r.status, 206);
      assert.equal(r.headers.get('content-range'), `bytes ${start}-${end - 1}/${bytes.length}`);
      assert.deepEqual(Buffer.from(await r.arrayBuffer()), bytes.subarray(start, end));
    }
    for (const range of ['-0', '2-1', '0-1,4-5', '999999-', '1e2-', '9007199254740993-']) {
      const r = await fetch(target, { headers: { range: 'bytes=' + range } });
      assert.equal(r.status, 416);
      assert.equal(r.headers.get('content-range'), 'bytes */' + bytes.length);
    }
  }
  const first = items[0], file = path.join(f.dir, first.location);
  async function refused(target = url(first)) {
    const r = await fetch(target, { headers: { range: 'bytes=0-1' } });
    assert.equal(r.status, 404);
    assert.ok(!(await r.text()).includes(f.dir));
  }
  for (const change of [{ run: ID(1) }, { task: 'DH-2' }, { items: [] }, { items: Array(129).fill(first) }]) {
    save(change);
    await refused();
  }
  for (const change of [{ source: 'project' }, { status: 'failed' }, { preview: 1 }, { location: first.location + '.' }, { sha256: '0'.repeat(64) }]) {
    const bad = { ...first, ...change };
    save({ items: [bad] });
    await refused(url(bad));
  }
  for (const name of ['references/a.png', 'ReFeReNcEs/a.png', 'REFERENCES\\a.png', 'references./a.png', 'x/../a.png', 'x.svg', 'x.mp4', 'CON.png']) {
    const bad = { ...first, path: name, location: first.location.replace(first.path, name) };
    if (process.platform !== 'win32' || !/CON|references\./.test(name)) {
      fs.mkdirSync(path.join(path.dirname(file), path.dirname(name)), { recursive: true });
      fs.writeFileSync(path.join(path.dirname(file), name), png);
    }
    save({ items: [bad] });
    await refused(url(bad));
  }
  const renamed = kept(f, 3, { 'fake.png': Buffer.from('<html>active</html>'), 'fake.mp3': Buffer.from('ID3<script>') });
  for (const bad of renamed.items) await refused(renamed.url(bad));
  await refused(new URL('/p/shop/media/' + ID(2) + '/still.png', f.url));
  await refused(new URL(url(first).href.replace('/shop/', '/elsewhere/')));
  fs.writeFileSync(manifest, ' '.repeat(131073));
  await refused();
  save();
  fs.writeFileSync(file, Buffer.concat([png, png]));
  await refused();
  fs.truncateSync(file, 32 * 1024 * 1024 + 1);
  const open = t.mock.method(fs.promises, 'open');
  await refused();
  assert.equal(open.mock.callCount(), 0, 'size checked before opening media');
  open.mock.restore();
  fs.writeFileSync(file, png);
  const copy = file + '.copy';
  fs.linkSync(file, copy);
  await refused();
  fs.unlinkSync(copy);
  for (const target of [file, manifest, path.dirname(file), path.dirname(manifest)]) {
    const moved = target + '.moved';
    fs.renameSync(target, moved);
    fs.symlinkSync(moved, target, fs.statSync(moved).isDirectory() ? 'junction' : 'file');
    await refused();
    fs.unlinkSync(target);
    fs.renameSync(moved, target);
  }
  const unrecorded = kept(f, 99, { [first.path]: png });
  await refused(unrecorded.url(unrecorded.items[0]));
  assert.equal((await fetch(url(first))).status, 200);
});
