// Read committed Git objects only; the candidate is a new directory with its manifest beside tree/.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROTECTED = 'docs/costs.md';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = (value) => JSON.stringify(value, null, 2) + '\n';
function git(repo, args, input) {
  const result = spawnSync('git', ['--no-replace-objects', ...args], {
    cwd: repo, input, windowsHide: true, maxBuffer: 1024 ** 3, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
  });
  if (result.error || result.status !== 0) throw new Error('cannot read the explicitly named source commit');
  return result.stdout;
}
function utf8(bytes) {
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) throw new Error('unsupported non-UTF-8 committed entry');
  return text;
}
function safePath(name) {
  if (!name || name.includes('\\') || name.includes(':') || name.includes('\0') ||
      name.split('/').some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
    throw new Error('unsafe committed entry path');
  }
}
function parents(entries) {
  const directories = new Set();
  for (const entry of entries) {
    let dir = path.posix.dirname(entry.path);
    while (dir !== '.') { directories.add(dir); dir = path.posix.dirname(dir); }
  }
  return directories;
}
function linkTarget(bytes) {
  const target = utf8(bytes);
  if (!target || target.includes('\0') || target.includes('\\') || target.includes(':') || target.startsWith('/')) {
    throw new Error('unsafe committed symbolic link');
  }
  return target;
}
function resolvedLink(entry, byPath, directories) {
  let pending = [...entry.path.split('/').slice(0, -1), ...entry.target.split('/')];
  let resolved = [];
  let followed = 0;
  while (pending.length) {
    const part = pending.shift();
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!resolved.length) throw new Error('unsafe symbolic link escapes the candidate');
      resolved.pop();
      continue;
    }
    resolved.push(part);
    const current = byPath.get(resolved.join('/'));
    if (current?.mode === '120000') {
      if (++followed > 40) throw new Error('unsafe symbolic link cycle or excessive chain');
      pending = [...resolved.slice(0, -1), ...current.target.split('/'), ...pending];
      resolved = [];
    } else if (pending.length && (current || !directories.has(resolved.join('/')))) {
      throw new Error('unsafe symbolic link traverses a file or missing directory');
    }
  }
  const target = resolved.join('/');
  if (!byPath.has(target) && !directories.has(target) && target !== '') throw new Error('unsafe symbolic link has no exported target');
  return directories.has(target) || target === '' ? 'dir' : 'file';
}
function sourceEntries(repo, sourceCommit) {
  const raw = git(repo, ['ls-tree', '-r', '-t', '-z', '--full-tree', sourceCommit]);
  const entries = utf8(raw).split('\0').filter(Boolean).map((line) => {
    const match = /^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]+)$/.exec(line);
    if (!match) throw new Error('unsupported committed tree entry');
    const [, mode, type, oid, name] = match;
    safePath(name);
    return { path: name, mode, type, oid };
  });
  const directoriesWithChildren = parents(entries);
  if (entries.some((entry) => entry.type === 'tree' && (entry.mode !== '040000' || !directoriesWithChildren.has(entry.path)))) {
    throw new Error('unsupported empty or invalid committed subtree');
  }
  const present = entries.some((entry) => entry.path === PROTECTED);
  const included = entries.filter((entry) => entry.type !== 'tree' && entry.path !== PROTECTED).sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  if (included.some((entry) => entry.type !== 'blob' || !['100644', '100755', '120000'].includes(entry.mode))) {
    throw new Error('unsupported committed tree entry mode');
  }
  const oids = [...new Set(included.map((entry) => entry.oid))];
  const bytes = oids.length ? git(repo, ['cat-file', '--batch'], oids.join('\n') + '\n') : Buffer.alloc(0);
  const blobs = new Map();
  let offset = 0;
  for (const oid of oids) {
    const newline = bytes.indexOf(10, offset);
    const header = bytes.subarray(offset, newline).toString('ascii').split(' ');
    const size = Number(header[2]);
    if (newline < 0 || header[0] !== oid || header[1] !== 'blob' || !Number.isSafeInteger(size) || size < 0 ||
        newline + 1 + size >= bytes.length || bytes[newline + 1 + size] !== 10) {
      throw new Error('cannot read committed blob bytes');
    }
    offset = newline + 1;
    blobs.set(oid, bytes.subarray(offset, offset + size));
    offset += size + 1;
  }
  if (offset !== bytes.length) throw new Error('unexpected committed blob data');
  for (const entry of included) {
    entry.bytes = blobs.get(entry.oid);
    if (entry.mode === '120000') entry.target = linkTarget(entry.bytes);
  }
  const directories = parents(included);
  const byPath = new Map(included.map((entry) => [entry.path, entry]));
  if (byPath.size !== included.length || [...directories].some((dir) => byPath.has(dir))) {
    throw new Error('unsupported conflicting committed tree entries');
  }
  for (const entry of included) if (entry.mode === '120000') entry.linkType = resolvedLink(entry, byPath, directories);
  return { included, present };
}

export function exportCandidate(repo, commit, destination) {
  if (!commit || !destination) throw new Error('an explicit source commit and new candidate directory are required');
  const sourceCommit = git(repo, ['rev-parse', '--verify', '--end-of-options', commit + '^{commit}']).toString('ascii').trim();
  const { included, present } = sourceEntries(repo, sourceCommit);
  const manifest = {
    version: 1,
    sourceCommit,
    exclusions: [{ path: PROTECTED, reason: 'protected development cost report', present }],
    entries: included.map((entry) => ({ path: entry.path, mode: entry.mode, sha256: sha256(entry.bytes) })),
  };
  // mkdir without recursive/exist-ok owns this root or fails; existing candidates are never replaced.
  fs.mkdirSync(destination);
  const tree = path.join(destination, 'tree');
  fs.mkdirSync(tree);
  for (const entry of included) fs.mkdirSync(path.dirname(path.join(tree, entry.path)), { recursive: true });
  for (const entry of included.filter((entry) => entry.mode !== '120000')) {
    const file = path.join(tree, entry.path);
    fs.writeFileSync(file, entry.bytes, { flag: 'wx', mode: entry.mode === '100755' ? 0o755 : 0o644 });
    fs.chmodSync(file, entry.mode === '100755' ? 0o755 : 0o644);
  }
  // Links are last, so no parent directory can be followed while writing source files.
  for (const entry of included.filter((entry) => entry.mode === '120000')) {
    fs.symlinkSync(entry.target, path.join(tree, entry.path), entry.linkType);
  }
  const bytes = Buffer.from(json(manifest));
  fs.writeFileSync(path.join(destination, 'manifest.json'), bytes, { flag: 'wx' });
  return { sourceCommit, manifestSha256: sha256(bytes), entries: included.length, exclusions: manifest.exclusions };
}

export function verifyCandidate(candidate, expectedManifestSha256) {
  if (!/^[0-9a-f]{64}$/.test(expectedManifestSha256 ?? '')) throw new Error('the original manifest digest is required');
  if (!fs.lstatSync(candidate).isDirectory()) throw new Error('candidate must be a directory');
  const manifestFile = path.join(candidate, 'manifest.json');
  if (!fs.lstatSync(manifestFile).isFile()) throw new Error('manifest must be a regular file');
  const bytes = fs.readFileSync(manifestFile);
  if (sha256(bytes) !== expectedManifestSha256) throw new Error('manifest changed');
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (manifest.version !== 1 || !Array.isArray(manifest.entries)) throw new Error('unsupported candidate manifest');
  const expected = new Map();
  for (const entry of manifest.entries) {
    safePath(entry.path);
    if (!['100644', '100755', '120000'].includes(entry.mode) || !/^[0-9a-f]{64}$/.test(entry.sha256) || expected.has(entry.path)) {
      throw new Error('unsupported candidate manifest entry');
    }
    expected.set(entry.path, entry);
  }
  const tree = path.join(candidate, 'tree');
  if (!fs.lstatSync(tree).isDirectory()) throw new Error('candidate tree changed');
  const expectedDirectories = parents(manifest.entries);
  const seen = new Set();
  function inspect(dir, prefix = '') {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + item.name;
      const file = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (!expectedDirectories.delete(name)) throw new Error('candidate directory inventory changed');
        inspect(file, name + '/');
        continue;
      }
      const entry = expected.get(name);
      const stat = fs.lstatSync(file);
      if (!entry || seen.has(name) || (entry.mode === '120000' ? !stat.isSymbolicLink() : !stat.isFile())) {
        throw new Error('candidate entry inventory or type changed');
      }
      const content = entry.mode === '120000' ? fs.readlinkSync(file, { encoding: 'buffer' }) : fs.readFileSync(file);
      if (sha256(content) !== entry.sha256 || (entry.mode !== '120000' && (stat.mode & 0o111 ? '100755' : '100644') !== entry.mode)) {
        throw new Error('candidate entry content or mode changed');
      }
      seen.add(name);
    }
  }
  inspect(tree);
  if (seen.size !== expected.size || expectedDirectories.size) throw new Error('candidate entry inventory changed');
  const outer = fs.readdirSync(candidate).sort();
  if (json(outer) !== json(['manifest.json', 'tree'])) throw new Error('candidate wrapper inventory changed');
  return { sourceCommit: manifest.sourceCommit, manifestSha256: expectedManifestSha256, entries: seen.size, verified: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, first, second, ...rest] = process.argv.slice(2);
    if (!first || !second || rest.length || !['export', 'verify'].includes(command)) {
      throw new Error('usage: node scripts/export-public-candidate.mjs export <commit> <new-directory> | verify <directory> <manifest-sha256>');
    }
    const result = command === 'export' ? exportCandidate(process.cwd(), first, second) : verifyCandidate(first, second);
    console.log(json(result).trimEnd());
  } catch (error) {
    console.error('export-public-candidate: ' + error.message);
    process.exitCode = 1;
  }
}