import fs from 'node:fs';
import path from 'node:path';
import { copyFile, storeDir, treeHash, walk } from './util.mjs';

const hostFiles = (root) => walk(root).filter((f) => /^(bin|src|components\/backlog\/lib)\/|^package\.json$/.test(f));
const required = ['bin/hb.mjs', 'src/archon.mjs', 'src/util.mjs', 'components/backlog/lib/process-tree.mjs', 'package.json'];
const recovery = 'restore the recorded host bytes locally and register them with hb host import';

export function verifyHost(root, builder) {
  if (!/^[a-f0-9]{64}$/.test(builder?.hostFingerprint ?? '')) throw new Error(`release has no complete host fingerprint; ${recovery}`);
  let files;
  try {
    files = hostFiles(root);
    if (required.some((f) => !files.includes(f)) || files.some((f) => !fs.lstatSync(path.join(root, f)).isFile())) throw new Error('missing or non-regular host file');
    if (treeHash(root, files) !== builder.hostFingerprint) throw new Error('host fingerprint differs');
  } catch (e) { throw new Error(`host ${root} is unavailable or changed (${e.message}); ${recovery}`); }
  return root;
}

export function importHost(source, builder, env = process.env) {
  verifyHost(source, builder);
  const parent = path.join(storeDir(env), 'hosts');
  const dest = path.join(parent, builder.hostFingerprint);
  fs.mkdirSync(parent, { recursive: true });
  if (fs.existsSync(dest)) return verifyHost(dest, builder);
  const temp = fs.mkdtempSync(path.join(parent, '.import-'));
  try {
    for (const file of hostFiles(source)) copyFile(path.join(source, file), path.join(temp, file));
    verifyHost(temp, builder);
    try { fs.renameSync(temp, dest); } catch (e) { if (!fs.existsSync(dest)) throw e; }
    return verifyHost(dest, builder);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}
