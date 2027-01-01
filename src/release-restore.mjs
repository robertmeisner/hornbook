// A run's release folder restored from the integration ref's history (DH-1957). Git tracks only the active release folder
// (DH-1042), so a checkout that fast-forwards to another checkout's activation loses the older folder while runs started on
// it are still recorded here. Only the integration ref is a source: a run's own commits could carry an edited payload.
// Git objects are read without the index, so a held index lock does not stop the restore, and nothing is staged.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIRS } from './names.mjs';
import { readRelease, releasePath } from './project.mjs';
import { integrationBranch } from './session.mjs';
import { runRoute } from './task-branch.mjs';
import { run } from './util.mjs';

const ID = /^[\w+-][\w.+-]*$/; // readRelease's rule: a folder directly under releases
const MODES = { 100644: 0o644, 100755: 0o755 };

const present = (file) => { try { fs.lstatSync(file); return true; } catch { return false; } };

// Writes release `id` from the newest first-parent commit of the integration ref that holds its release.json, under either
// state folder name, into `target`, by default its folder under the state folder in use now. `integrationRef()` names that ref (null when none is known).
// Returns { dir, commit } or { reason }; never throws, never replaces an existing path, and removes only its own scratch.
export function restoreRelease(project, id, integrationRef, target = null) {
  // Nothing is fetched: a partial clone would otherwise ask its remote for each file it lacks.
  const env = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' };
  const git = (cwd, ...args) => run('git', args, { cwd, env, allowFail: true });
  if (typeof id !== 'string' || !ID.test(id)) return { reason: `release ${JSON.stringify(id)} was not restored: its id is not a folder name` };
  let ref = null;
  const fail = (why) => ({ reason: `release ${id} was not restored from ${ref ?? 'the integration branch'}: ${why}` });
  try { ref = integrationRef(); } catch (e) { return fail(`the integration ref could not be resolved: ${e.message}`); }
  try {
    if (!ref) return fail('no integration branch is known in this checkout');
    target ??= releasePath(project, id);
    if (present(target)) return fail(`${path.relative(project, target)} already exists and is never replaced`);
    if (!git(project, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`).ok) return fail('that ref does not exist here (nothing is fetched)');
    // One path-limited walk: the newest commit that touched the folder holds it, or it removed it and its parent holds it.
    const folders = STATE_DIRS.map((d) => `${d}/releases/${id}`);
    const log = git(project, 'log', '-1', '--first-parent', '--format=%H', ref, '--', ...folders);
    if (!log.ok) return fail(`git log failed: ${log.stderr.trim().split('\n')[0]}`);
    const holding = (commit) => folders.find((f) => git(project, 'cat-file', '-e', `${commit}:${f}/release.json`).ok);
    let commit = log.stdout.trim();
    let folder = commit && holding(commit);
    if (commit && !folder) {
      const parent = git(project, 'rev-parse', '--verify', '--quiet', `${commit}^1`);
      commit = parent.ok ? parent.stdout.trim() : '';
      folder = commit && holding(commit);
    }
    if (!folder) return fail('no commit in its first-parent history holds that release');
    const listed = git(project, 'ls-tree', '-r', '-z', commit, '--', `${folder}/`);
    if (!listed.ok) return fail(`git ls-tree failed: ${listed.stderr.trim().split('\n')[0]}`);
    const entries = [];
    for (const line of listed.stdout.split('\0').filter(Boolean)) {
      const m = /^(\d+) (\w+) ([0-9a-f]+)\t(.+)$/s.exec(line);
      if (!m || m[2] !== 'blob' || !MODES[m[1]]) return fail(`${m?.[4] ?? line} at ${commit.slice(0, 12)} is not a plain file (mode ${m?.[1] ?? 'unknown'})`);
      const rel = m[4].slice(folder.length + 1);
      if (!m[4].startsWith(`${folder}/`) || rel.split('/').some((s) => !s || s === '.' || s === '..')) return fail(`${m[4]} is not a path inside the release folder`);
      entries.push({ mode: MODES[m[1]], sha: m[3], rel });
    }
    const batch = spawnSync('git', ['cat-file', '--batch'], { cwd: project, env, input: `${entries.map((e) => e.sha).join('\n')}\n`, maxBuffer: 1 << 30, windowsHide: true });
    if (batch.status !== 0) return fail(`git cat-file failed: ${String(batch.stderr ?? batch.error?.message ?? '').trim().split('\n')[0]}`);
    let at = 0;
    for (const e of entries) {
      const eol = batch.stdout.indexOf(10, at);
      const [sha, type, size] = batch.stdout.toString('utf8', at, eol).split(' ');
      if (eol < 0 || sha !== e.sha || type !== 'blob') return fail(`object ${e.sha} could not be read`);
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
  if (!found.missing) return found;
  const restored = restoreRelease(project, id, () => { const branch = integrationBranch(project); return branch && runRoute(project).ref(branch); });
  if (restored.dir) say?.(`hb: release ${id}, which the run started on, had no folder here; it was brought back from commit ${restored.commit.slice(0, 12)} of the integration branch`);
  // Read again whatever the outcome: a concurrent check may have restored it.
  return { ...readRelease(project, id), reason: restored.reason };
}
