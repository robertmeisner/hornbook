import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isId } from '../components/backlog/lib/cache.mjs';
import { checkLockedComponents } from './build.mjs';
import { hostRelease } from './host.mjs';
import { builderRoot } from './identity.mjs';
import { loadManifest } from './manifest.mjs';
import { lockPath, RELEASE_LOCK, STATE_DIRS, statePath } from './names.mjs';
import { ledgerProblems, readLedger, releasePath } from './project.mjs';
import { checkSourceUrl, componentContent, lockFingerprint, selectFiles } from './resolve.mjs';
import { copyTree, git, hashFile, readJson, treeHash } from './util.mjs';

const releaseId = id => typeof id === 'string' && /^[\w+-][\w.+-]*$/.test(id);

function identity(id, builder, hash, commit, source = null) {
  return { kind: id ? 'installed' : 'prospective', id, revision: isId(builder.revision) ? builder.revision : null,
    sourceRevision: source, builderHash: typeof builder.hostFingerprint === 'string' && /^[a-f0-9]{64}$/.test(builder.hostFingerprint) ? builder.hostFingerprint : null,
    readerHash: hash, activation: commit };
}

function record(project, commit, file) {
  const blob = git(project, 'cat-file', 'blob', commit + ':' + file);
  return blob.ok ? JSON.parse(blob.stdout) : null;
}

// A checkout can be on a task branch. Its records must match HEAD as well as the independently trusted release.
function checkCheckout(project, current, release, dir) {
  const head = git(project, 'rev-parse', '--verify', 'HEAD').stdout.trim();
  if (!isId(head)) throw new Error();
  const state = path.basename(statePath(project));
  const ledger = readLedger(project);
  if (!isDeepStrictEqual(current, record(project, head, state + '/active.json')) ||
      !isDeepStrictEqual(ledger, record(project, head, state + '/ledger.json')) ||
      ledger.release !== release.id || ledgerProblems(release, dir, ledger, project).length ||
      current.content !== release.content || current.lockFingerprint !== release.lockFingerprint ||
      !isDeepStrictEqual(current.builder, release.builder)) throw new Error();
}

// The commit an installed release took its backlog reader from, when its own lock pins one from Git. The recorded
// fingerprint proves the lock. It is information only, so a lock that is missing or damaged leaves the source unknown.
function installedSource(dir, release) {
  try {
    const lock = readJson(path.join(dir, RELEASE_LOCK));
    if (lockFingerprint(lock.components ?? {}, lock.bases ?? {}) !== release.lockFingerprint) return null;
    const readers = Object.entries(lock.components ?? {}).filter(([id, c]) => c.kind === 'backlog' && release.components?.[id]?.enabled !== false).map(([, c]) => c);
    return readers.length === 1 && readers[0].source?.type === 'git' && isId(readers[0].commit) ? readers[0].commit : null;
  } catch { return null; }
}

export function installedReader(project, id, integration, dest, current) {
  if (!releaseId(id) || !isId(integration)) throw new Error();
  const dir = releasePath(project, id);
  for (const file of [statePath(project), path.dirname(dir), dir, path.join(dir, 'bin')]) {
    if (!fs.lstatSync(file).isDirectory()) throw new Error();
  }
  // An installed folder proves no authority on its own. Only an activation on the integration line does.
  const paths = STATE_DIRS.flatMap(d => [d + '/active.json', d + '/ledger.json']);
  function* history() {
    yield integration;
    const log = git(project, 'rev-list', '--first-parent', integration, '--', ...paths);
    if (!log.ok) throw new Error();
    for (const sha of log.stdout.split('\n')) if (sha && sha !== integration) yield sha;
  }
  for (const commit of history()) {
    const state = STATE_DIRS.find(d => record(project, commit, d + '/active.json')?.release === id);
    if (!state) continue;
    const { release, builder } = hostRelease(project, { baseline: commit, query: true });
    if (release.id !== id || !isDeepStrictEqual(builder, release.builder)) throw new Error();
    if (current) checkCheckout(project, current, release, dir);
    // Verify the exact private copy against the committed file list, including every dependency.
    const ledger = record(project, commit, state + '/ledger.json');
    if (ledger?.release !== id) throw new Error();
    const prefix = state + '/bin/';
    const hashes = { ...ledger.files, ...ledger.preexisting };
    const files = selectFiles(path.join(dir, 'bin'));
    const bin = path.join(dest, 'bin');
    copyTree(path.join(dir, 'bin'), bin, files);
    if (files.length !== Object.keys(hashes).filter(f => f.startsWith(prefix)).length ||
        files.some(f => hashFile(path.join(bin, f)) !== hashes[prefix + f])) throw new Error();
    return identity(id, builder, treeHash(bin), commit, installedSource(dir, release));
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
