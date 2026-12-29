import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isId } from '../components/backlog/lib/cache.mjs';
import { checkLockedComponents } from './build.mjs';
import { hostRelease } from './host.mjs';
import { builderRoot } from './identity.mjs';
import { loadManifest } from './manifest.mjs';
import { lockPath, RELEASE_LOCK, STATE_DIRS, stateRel, statePath } from './names.mjs';
import { ledgerProblems, readLedger, releasePath } from './project.mjs';
import { releaseTarget, routeOf } from './release-target.mjs';
import { checkSourceUrl, componentContent, lockFingerprint, selectFiles, storedSnapshot } from './resolve.mjs';
import { activationStep, setupStep } from './setup-saved.mjs';
import { copyTree, exists, git, hashFile, readJson, treeHash } from './util.mjs';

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

// Why the active release cannot be trusted: the file, what is wrong with it and the step. undefined where no single file or
// state explains it. Like every refusal here it never holds the message of a caught error.
function activeProblem(project, id, integration) {
  const folder = stateRel(project, `releases/${id}`), state = path.dirname(path.dirname(folder));
  if (!exists(releasePath(project, id))) return `the folder of the active release is missing: ${folder}; run hb doctor, which builds it again`;
  // hb upgrade and hb apply stage a new release before it is committed: a file HEAD never had is not a changed one.
  const differs = (...paths) => git(project, 'diff', '--name-only', '--relative', '-z', '--no-ext-diff', '--no-textconv', '--diff-filter=a', 'HEAD', '--', ...paths).stdout.split('\0')[0];
  let changed = differs(folder);
  if (!changed) {
    // HEAD may not hold the folder. The record of what the release installed then tells which of its copies changed.
    const dir = releasePath(project, id), ledger = readLedger(project);
    const [copy] = ledger.release === id ? ledgerProblems(readJson(path.join(dir, 'release.json')), dir, ledger, project) : [];
    if (copy) changed = `${folder}, its copy of ${copy}`;
  }
  if (changed) return `a file of the active release was changed: ${changed}; run hb doctor, which names the step that puts it back`;
  const { route } = routeOf(project), target = releaseTarget(project, route);
  const { step = 'run hb doctor, which says what to do next' } = setupStep(project, route) ?? activationStep(project, target, route) ?? {};
  const files = ['active.json', 'ledger.json'].map((file) => `${state}/${file}`);
  const unsaved = files.find((file) => !record(project, 'HEAD', file)) ?? differs(...files);
  if (unsaved) return `the activation of the active release is not committed: ${unsaved}; ${step}`;
  const commits = git(project, 'rev-list', '--first-parent', integration, '--', files[0]).stdout.split('\n').filter(Boolean);
  if (commits.some((commit) => record(project, commit, files[0])?.release === id)) return undefined;
  return `the activation of the active release is not pushed to ${target.name ?? 'the integration branch'}: ${files[0]}; ${step}`;
}

// git diff refreshes the index file whatever GIT_OPTIONAL_LOCKS says, and a preview writes nothing in the project, so it gets a copy.
function onIndexCopy(project, dest, read) {
  const index = `${dest}.index`;
  fs.copyFileSync(path.resolve(project, git(project, 'rev-parse', '--git-path', 'index').stdout.trim()), index);
  process.env.GIT_INDEX_FILE = index;
  try { return read(); } finally { delete process.env.GIT_INDEX_FILE; }
}

// The reader of an installed release. A refusal of the active one (`current` is its record) carries `problem`, as below.
export function installedReader(project, id, integration, dest, current) {
  try { return readInstalled(project, id, integration, dest, current); }
  catch {
    let problem;
    if (current) try { problem = onIndexCopy(project, dest, () => activeProblem(project, id, integration)); } catch { /* the general reason stays */ }
    throw Object.assign(new Error(), { problem });
  }
}

function readInstalled(project, id, integration, dest, current) {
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

const READER = 'components/backlog';

// The first file in which this hb's reader differs from the pinned one, or null. Git can leave Windows line endings in a
// checkout it calls clean. With `endings` those alone are no difference, unless the pinned file has a carriage return itself.
function firstDifference(root, files, own, shipped, endings) {
  const single = [...files.filter(f => !shipped.includes(f)), ...shipped.filter(f => !files.includes(f))].sort()[0];
  if (single) return { file: `${READER}/${single}`, list: files.includes(single) ? 'is missing from this hb' : 'is only in this hb' };
  const changed = files.find(f => {
    const [pinned, running] = [root, own].map(dir => fs.readFileSync(path.join(dir, f), 'latin1'));
    return running !== pinned && !(endings && !pinned.includes('\r') && running.replaceAll('\r\n', '\n') === pinned);
  });
  return changed ? { file: `${READER}/${changed}` } : null;
}

// Every refusal carries `problem`: what is wrong, the first file by its path inside hb and one repair. It never holds the
// message of a caught error, which can name a folder of this computer.
export function prospectiveReader(project, builder, dest) {
  let problem = "the project settings or a shared base they extend cannot be read from hb's cache; run hb build --dry-run, which downloads what is missing or names the mistake";
  try {
    const manifest = loadManifest(project, { locked: true, offline: true });
    problem = 'the project settings do not enable exactly one backlog component; enable only the one to preview';
    const entries = Object.entries(manifest.components).filter(([, c]) => c.kind === 'backlog' && c.enabled !== false);
    if (entries.length !== 1) throw new Error();
    const [[id, component]] = entries;
    const lockFile = lockPath(project), lockName = path.basename(lockFile);
    problem = `${lockName} does not pin the backlog component as the project settings name it; run hb update`;
    const lock = readJson(lockFile);
    checkLockedComponents(manifest, lock.components);
    checkSourceUrl(id, component.source);
    const pin = lock.components[id];
    const local = component.source.type === 'local', base = manifest.bases[manifest.componentBases[id]]?.commit ?? null;
    // The lock file pins no commit for a folder the project itself names. It does for a local source inside a base from Git,
    // which checkLockedComponents passes over.
    const folder = local && !base;
    if (local && base && pin?.source?.path !== component.source.path) throw new Error();
    if (!local && (component.source.type !== 'git' || (component.source.commit && component.source.commit !== pin.commit))) throw new Error();
    problem = `the pinned source is not in hb's cache: ${READER}; run hb build --dry-run, which downloads it`;
    if (!local && !storedSnapshot(pin.commit)) throw new Error();
    const unpinned = file => `the pinned source in hb's cache does not match its pin: ${file}; delete every folder under cache/git in hb's store whose name starts with the pinned commit, then run hb build --dry-run, which downloads it again`;
    problem = folder ? "the backlog component's folder cannot be read; correct its source.path in the project settings" : unpinned(READER);
    const { root, files } = componentContent(id, component, pin, { offline: true });
    if (folder && !files.length) throw new Error();
    const step = folder ? "take hb and the component's folder from the same commit" : `run the preview from a fresh checkout of hb at the commit that ${lockName} pins`;
    problem = `the files of this hb cannot be read: ${READER}; ${step}`;
    const own = path.join(builderRoot, READER);
    const shipped = selectFiles(own);
    // A base can also name this hb's own folder, which is no copy in the cache.
    const pinned = !folder && root !== fs.realpathSync(own);
    const difference = firstDifference(root, files, own, shipped, pinned);
    if (pinned && treeHash(root, files) !== pin.treeSha256) {
      problem = unpinned(difference?.file ?? READER);
      throw new Error();
    }
    if (difference) {
      const { file, list } = difference;
      problem = `${list ? `the lists of files differ: ${file} ${list}` : `the content of a file differs: ${file}`}; ${step}`;
      throw new Error();
    }
    problem = 'the reader could not be copied to the temporary folder; free some space there';
    // The pinned bytes run. The tree hash reads both line endings as one, so it is the same for this hb's files.
    copyTree(root, path.join(dest, 'bin'), files);
    const hash = treeHash(own, shipped);
    if (treeHash(path.join(dest, 'bin')) !== hash) throw new Error();
    return identity(null, builder, hash, null, local ? base : pin.commit);
  } catch { throw Object.assign(new Error(), { problem }); }
}
