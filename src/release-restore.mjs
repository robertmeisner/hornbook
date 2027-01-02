// A run's release folder restored from the integration ref's history (DH-1957). Git tracks only the active release folder
// (DH-1042), so a checkout that fast-forwards to another checkout's activation loses the older folder while runs started on
// it are still recorded here. Only the integration ref is a source: a run's own commits could carry an edited payload.
// Git objects are read without the index, so a held index lock does not stop the restore, and nothing is staged.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { committedState } from './committed-state.mjs';
import { STATE_DIRS } from './names.mjs';
import { proveRelease, readRelease, releasePath } from './project.mjs';
import { integrationBranch } from './session.mjs';
import { ledgerBranch, localGit, runRoute } from './release-target.mjs';
import { run } from './util.mjs';

const ID = /^[\w+-][\w.+-]*$/; // readRelease's rule: a folder directly under releases
const MODES = { 100644: 0o644, 100755: 0o755 };

const present = (file) => { try { fs.lstatSync(file); return true; } catch { return false; } };

// The baseline records themselves can be promised blobs. Use the same memo as
// other readers without asking the remote to complete a partial checkout.
export function runBaselineState(project, ref, file) {
  const git = localGit(project);
  const state = committedState(project, ref, file, git);
  if (state.ok || !git('cat-file', '-e', `${ref}^{commit}`).ok) return state;
  const tree = git('ls-tree', '-z', ref, '--', ...STATE_DIRS.map((dir) => `${dir}/${file}`));
  if (tree.ok && !tree.stdout) return state; // Never recorded, rather than a missing file.
  let alias;
  try { alias = runRoute(project).alias; }
  catch (e) { return { ...state, unavailable: `the project's workflow remote could not be read: ${e.message}` }; }
  return { ...state, unavailable: `files of the run baseline (${file}) are not here; run git fetch --refetch --no-filter ${alias}` };
}

// A private workflow remote can have both hb's own ref and Git's ordinary tracking ref.
// The checked-out branch is a fallback only for an unconfigured project or for a copy
// checked against active.json. A run must never take its payload from a task branch.
export function releaseRefs(project, { active = false } = {}) {
  const route = runRoute(project);
  const git = localGit(project);
  const refs = (branch) => [...new Set([route.ref(branch), `refs/remotes/${route.alias}/${branch}`])];
  const unreadable = (error, missingFiles = false) => {
    const fallback = active && integrationBranch(project);
    return { alias: route.alias, error, missingFiles, refs: fallback ? refs(fallback) : [] };
  };
  let branch = null;
  for (const ref of refs('hb/backlog')) {
    if (!git('rev-parse', '--verify', '--quiet', ref).ok) continue;
    const tree = git('ls-tree', ref, '--', 'hb.json');
    if (tree.ok && !tree.stdout) break;
    const data = tree.ok && git('cat-file', 'blob', `${ref}:hb.json`);
    if (!data.ok) return unreadable(`the ledger settings at ${ref} are not here`, true);
    let settings;
    try { settings = JSON.parse(data.stdout); } catch { /* unreadable settings cannot authorize a different branch */ }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return unreadable(`unreadable ledger settings at ${ref}`);
    branch = ledgerBranch(project, route, null, settings);
    if (!branch && settings.integration != null) return unreadable(`unreadable integration branch at ${ref}`);
    break;
  }
  const branches = [branch, (active || !branch) && integrationBranch(project)].filter(Boolean);
  return { alias: route.alias, refs: [...new Set(branches.flatMap(refs))] };
}

// Another branch in a shallow repository may still have its whole history.
function cutOff(project, ref, git) {
  if (git(project, 'rev-parse', '--is-shallow-repository').stdout.trim() !== 'true') return false;
  const roots = git(project, 'rev-list', '--first-parent', '--max-parents=0', ref);
  const file = git(project, 'rev-parse', '--git-path', 'shallow');
  return roots.ok && file.ok && fs.readFileSync(path.resolve(project, file.stdout.trim()), 'utf8').split(/\s+/).includes(roots.stdout.trim());
}

// Writes release `id` from the newest first-parent commit of the integration ref that holds its release.json, under either
// state folder name, into `target`, by default its folder under the state folder in use now. `integrationRef()` names that ref (null when none is known).
// Returns { dir, commit } or { reason }; never throws, never replaces an existing path, and removes only its own scratch.
export function restoreRelease(project, id, integrationRef, target = null, verify = false) {
  // Nothing is fetched: a partial clone would otherwise ask its remote for each file it lacks.
  const env = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' };
  const git = (cwd, ...args) => run('git', args, { cwd, env, allowFail: true });
  if (typeof id !== 'string' || !ID.test(id)) return { kind: 'other', reason: `release ${JSON.stringify(id)} was not restored: its id is not a folder name` };
  let ref = null;
  const fail = (why, kind = 'other') => ({ kind, reason: `release ${id} was not restored from ${ref ?? 'the integration branch'}: ${why}` });
  const unavailable = () => fail('files of the history are not here', 'files');
  try { ref = integrationRef(); } catch (e) { return fail(`the integration ref could not be resolved: ${e.message}`); }
  try {
    if (!ref) return fail('no integration branch is known in this checkout', 'absent');
    target ??= releasePath(project, id);
    if (present(target)) return fail(`${path.relative(project, target)} already exists and is never replaced`);
    if (!git(project, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`).ok) return fail('that branch is not here (nothing is fetched)', 'absent');
    // One path-limited walk: the newest commit that touched the folder holds it, or it removed it and its parent holds it.
    const folders = STATE_DIRS.map((d) => `${d}/releases/${id}`);
    const log = git(project, 'log', '-1', '--first-parent', '--format=%H', ref, '--', ...folders);
    if (!log.ok) return unavailable();
    // A name in a tree does not require the blob. In a partial clone the blob may
    // be absent even though the release is present in the integration history.
    let commit = log.stdout.trim(), folder;
    for (let i = 0; commit && i < 2; i++) {
      const tree = git(project, 'ls-tree', '-z', commit, '--', ...folders.map((f) => `${f}/release.json`));
      if (!tree.ok) return unavailable();
      const names = tree.stdout.split('\0').map((line) => line.split('\t')[1]);
      folder = folders.find((f) => names.includes(`${f}/release.json`));
      if (folder) break;
      if (!i) commit = git(project, 'rev-parse', '--verify', '--quiet', `${commit}^1`).stdout.trim();
    }
    if (!folder) return cutOff(project, ref, git) ? fail('the history is cut off', 'shallow')
      : fail('no commit in its first-parent history holds that release', 'empty');
    const listed = git(project, 'ls-tree', '-r', '-z', commit, '--', `${folder}/`);
    if (!listed.ok) return unavailable();
    const entries = [];
    for (const line of listed.stdout.split('\0').filter(Boolean)) {
      const m = /^(\d+) (\w+) ([0-9a-f]+)\t(.+)$/s.exec(line);
      if (!m || m[2] !== 'blob' || !MODES[m[1]]) return fail(`${m?.[4] ?? line} at ${commit.slice(0, 12)} is not a plain file (mode ${m?.[1] ?? 'unknown'})`);
      const rel = m[4].slice(folder.length + 1);
      if (!m[4].startsWith(`${folder}/`) || rel.split('/').some((s) => !s || s === '.' || s === '..')) return fail(`${m[4]} is not a path inside the release folder`);
      entries.push({ mode: MODES[m[1]], sha: m[3], rel });
    }
    const batch = spawnSync('git', ['cat-file', '--batch'], { cwd: project, env, input: `${entries.map((e) => e.sha).join('\n')}\n`, maxBuffer: 1 << 30, windowsHide: true });
    if (batch.status !== 0) return unavailable();
    let at = 0;
    for (const e of entries) {
      const eol = batch.stdout.indexOf(10, at);
      const [sha, type, size] = batch.stdout.toString('utf8', at, eol).split(' ');
      if (eol < 0 || sha !== e.sha || type !== 'blob') return unavailable();
      e.bytes = batch.stdout.subarray(eol + 1, eol + 1 + Number(size));
      at = eol + 1 + Number(size) + 1;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // A dot name fails readRelease's id rule, so a scratch folder left by a kill never reads as a release.
    const scratch = fs.mkdtempSync(path.join(path.dirname(target), '.restore-'));
    try {
      for (const e of entries) {
        const file = path.join(scratch, e.rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, e.bytes, { flag: 'wx' });
        fs.chmodSync(file, e.mode);
      }
      // Verify in our own scratch folder. An invalid copy never becomes visible
      // and the cleanup cannot remove a concurrent command's good copy.
      if (verify) {
        let copy;
        try { copy = proveRelease(scratch); } catch { /* malformed release.json */ }
        if (copy?.release?.id !== id) return fail(`the copy at commit ${commit.slice(0, 12)} is not the release as built; restore it by hand from another commit`);
      }
      // A concurrent check may have restored it meanwhile; its copy is read and checked, never replaced.
      if (present(target)) return fail(`${path.relative(project, target)} already exists and is never replaced`);
      fs.renameSync(scratch, target);
      return { dir: target, commit };
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  } catch (e) {
    return fail(`writing failed: ${e.message}`);
  }
}

// The release a run started on, as readRelease gives it. A missing folder is first brought back from the integration branch
// as last fetched on the workflow route; `say` then gets one line, and `reason` tells why a restore failed. The caller
// checks the copy as any other.
export function runReleaseCopy(project, id, say) {
  const found = readRelease(project, id);
  if (!found.missing || typeof id !== 'string' || !ID.test(id)) return found;
  let route;
  try { route = releaseRefs(project); }
  catch (e) { return { ...found, reason: `the project's workflow remote could not be read: ${e.message}`, incomplete: true }; }
  const fetchFiles = `run git fetch --refetch --no-filter ${route.alias}`;
  if (route.error) return { ...found, reason: route.error + (route.missingFiles ? `; ${fetchFiles}` : ''), incomplete: true };
  const failed = [];
  for (const ref of route.refs.length ? route.refs : [null]) {
    const result = restoreRelease(project, id, () => ref, null, true);
    // Read again whatever the outcome: a concurrent check may have restored it.
    const copy = readRelease(project, id);
    if (!copy.missing) {
      if (result.dir && !copy.mismatch) say?.(`hb: release ${id}, which the run started on, had no folder here; it was brought back from commit ${result.commit.slice(0, 12)} of the integration branch`);
      return copy;
    }
    if (!['files', 'empty', 'shallow', 'absent'].includes(result.kind)) return { ...copy, reason: result.reason };
    failed.push(result);
  }
  // A complete history settles absence. Otherwise prefer the incomplete history
  // over a ref that was never fetched, and do not retire a run on missing blobs.
  const byKind = (kind) => failed.find((r) => r.kind === kind);
  const failure = byKind('empty') ?? byKind('files') ?? byKind('shallow') ?? byKind('absent');
  const help = { files: fetchFiles, shallow: `run git fetch --unshallow ${route.alias}`, absent: `check the remote and run git fetch ${route.alias}` };
  const { kind, reason } = failure;
  return { ...found, reason: help[kind] ? `${reason}; ${help[kind]}` : reason, completeHistory: kind === 'empty', incomplete: kind === 'files' };
}

// A complete history without the release keeps the familiar missing-release message.
export const restoreDetail = (found) => found.reason && !found.completeHistory ? `; ${found.reason}` : '';
