import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isId } from '../components/backlog/lib/cache.mjs';
import { checkLockedComponents } from './build.mjs';
import { hostRelease } from './host.mjs';
import { builderRoot } from './identity.mjs';
import { loadManifest } from './manifest.mjs';
import { lockPath, STATE_DIRS, statePath } from './names.mjs';
import { readLedger, releasePath } from './project.mjs';
import { checkSourceUrl, componentContent, selectFiles } from './resolve.mjs';
import { copyTree, git, readJson, treeHash } from './util.mjs';

export const releaseId = id => typeof id === 'string' && /^[\w+-][\w.+-]*$/.test(id);

function identity(id, builder, hash, commit, source = null) {
  return { kind: id ? 'installed' : 'prospective', id, revision: isId(builder.revision) ? builder.revision : null,
    sourceRevision: source, builderHash: /^[a-f0-9]{64}$/.test(builder.hostFingerprint) ? builder.hostFingerprint : null,
    readerHash: hash, activation: commit };
}

// The committed setup ledger covers every reader file. Check the private copy again before importing it.
function installedAt(project, id, commit, dest, current) {
  const { dir, release, builder } = hostRelease(project, { baseline: commit, query: true });
  if (release.id !== id || !isDeepStrictEqual(builder, release.builder)) throw new Error();
  const read = file => {
    const blob = git(project, 'cat-file', 'blob', commit + ':' + file);
    if (!blob.ok) throw new Error();
    return JSON.parse(blob.stdout);
  };
  const folder = STATE_DIRS.find(name => git(project, 'cat-file', '-e', commit + ':' + name + '/active.json').ok);
  const ledger = read(folder + '/ledger.json');
  if (current && (!isDeepStrictEqual(current, read(folder + '/active.json')) || !isDeepStrictEqual(readLedger(project), ledger))) throw new Error();
  const files = selectFiles(path.join(dir, 'bin'));
  const hash = treeHash(path.join(dir, 'bin'), files);
  if (hash !== release.backlog?.scriptHash) throw new Error();
  copyTree(path.join(dir, 'bin'), path.join(dest, 'bin'), files);
  if (treeHash(path.join(dest, 'bin')) !== hash) throw new Error();
  return identity(id, builder, hash, commit);
}

export function installedReader(project, id, integration, dest, current) {
  if (!releaseId(id) || !isId(integration)) throw new Error();
  const dir = releasePath(project, id);
  for (const file of [statePath(project), path.dirname(dir), dir, path.join(dir, 'bin')]) {
    if (!fs.lstatSync(file).isDirectory()) throw new Error();
  }
  // An installed folder proves no authority on its own. Only an activation on the integration line does.
  const paths = STATE_DIRS.flatMap(d => [d + '/active.json', d + '/ledger.json']);
  const log = git(project, 'rev-list', '--first-parent', integration, '--', ...paths);
  if (!log.ok) throw new Error();
  for (const commit of new Set([integration, ...log.stdout.trim().split('\n').filter(Boolean)])) {
    const active = STATE_DIRS.map(d => git(project, 'cat-file', 'blob', commit + ':' + d + '/active.json')).find(r => r.ok);
    if (!active || JSON.parse(active.stdout).release !== id) continue;
    const verified = installedAt(project, id, commit, dest);
    if (current) {
      const head = git(project, 'rev-parse', '--verify', 'HEAD').stdout.trim();
      if (!isId(head)) throw new Error();
      const checked = installedAt(project, id, head, dest, current);
      if (checked.readerHash !== verified.readerHash) throw new Error();
    }
    return verified;
  }
  throw new Error();
}

export function prospectiveReader(project, builder, dest) {
  const manifest = loadManifest(project, { locked: true, offline: true });
  const entries = Object.entries(manifest.components).filter(([, c]) => c.kind === 'backlog' && c.enabled !== false);
  if (entries.length !== 1) throw new Error();
  const [[id, component]] = entries;
  const lock = readJson(lockPath(project));
  checkLockedComponents(manifest, lock.components);
  checkSourceUrl(id, component.source);
  const pin = lock.components[id];
  const { root, files } = componentContent(id, component, pin, { offline: true });
  const local = component.source.type === 'local';
  if (!local && (component.source.type !== 'git' || treeHash(root, files) !== pin.treeSha256 ||
      (component.source.commit && component.source.commit !== pin.commit))) throw new Error();
  const trusted = path.join(builderRoot, 'components/backlog');
  const shipped = selectFiles(trusted);
  if (!isDeepStrictEqual(files, shipped) || files.some(f => !fs.readFileSync(path.join(root, f)).equals(fs.readFileSync(path.join(trusted, f))))) throw new Error();
  copyTree(trusted, path.join(dest, 'bin'), shipped);
  const hash = treeHash(trusted, shipped);
  if (treeHash(path.join(dest, 'bin')) !== hash) throw new Error();
  return identity(null, builder, hash, null, local ? manifest.bases[manifest.componentBases[id]]?.commit ?? null : pin.commit);
}
