import { hash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ID } from './ui-run-detail-helpers.mjs';

export const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
export const wav = Buffer.concat([Buffer.from('524946462471020057415645666d74201000000001000100401f0000401f0000010008006461746100710200', 'hex'), Buffer.alloc(160000, 128)]);

export function kept(f, n, files) {
  const run = ID(n), task = 'DH-1';
  const base = `hb-deliverables/${task}/${run}`;
  const manifest = path.join(f.dir, base, 'manifest.json');
  const items = Object.entries(files).map(([name, bytes]) => {
    const location = base + '/files/' + name;
    const file = path.join(f.dir, location);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    return { path: name, location, preview: true, source: 'artifact', status: 'preserved', sha256: hash('sha256', bytes) };
  });
  const save = (changes = {}) => fs.writeFileSync(manifest, JSON.stringify({ task, run, status: 'complete', items, ...changes }));
  save();
  const url = item => new URL(`/p/shop/media/${run}/${hash('sha256', item.path + '\0' + item.sha256)}`, f.url);
  return { items, manifest, save, url };
}
