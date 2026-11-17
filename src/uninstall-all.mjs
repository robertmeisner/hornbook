// hb uninstall --all (DH-886): what hb keeps outside the project folder, listed first by plan() and removed by apply()
// only on --yes. Origin is deleted from only when it is exactly the folder hb init --local-remote derives for this project.
import fs from 'node:fs';
import path from 'node:path';
import { localRemotePath } from './edit.mjs';
import { shellArg, uninstall, uninstallCounts } from './project.mjs';
import { exists, git, walk } from './util.mjs';

const key = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const tail = (r) => (r.stderr || r.stdout).trim().split('\n').pop() || `exited ${r.status}`;
const holds = (project, sha) => git(project, 'cat-file', '-e', `${sha}^{commit}`).ok;
const sizeOf = (dir) => {
  const bytes = walk(dir, new Set()).reduce((n, f) => n + fs.lstatSync(path.join(dir, f)).size, 0);
  return bytes < 2 ** 20 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 2 ** 20).toFixed(1)} MB`;
};

// Reads origin with git ls-remote and the project's own repository; changes nothing.
export function plan(project) {
  // git push origin --delete reaches every push target of origin, so every fetch URL and push URL must be the one folder.
  const urls = (...flags) => { const r = git(project, 'remote', 'get-url', ...flags, 'origin'); return r.ok ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : []; };
  const fetchUrls = urls('--all');
  const all = [...new Set([...fetchUrls, ...urls('--push', '--all')])];
  const url = fetchUrls[0] ?? null;
  // A URL (scheme:// or scp-like host:path) is never a folder; a path, a relative one too, is read against the project.
  const isPath = (u) => !/^[a-z][a-z0-9+.-]*:\/\//i.test(u) && !/^[^/\\]{2,}:/.test(u);
  const derived = localRemotePath(project);
  const mine = (u) => isPath(u) && key(path.resolve(project, u)) === key(derived);
  const folder = url !== null && isPath(url) ? path.resolve(project, url) : null;
  const own = url !== null && all.every(mine);
  const present = own && exists(folder);
  let heads = [];
  // An own remote whose folder is gone (an earlier run stopped after deleting it) has nothing to read.
  if (url !== null && (!own || present)) {
    const r = git(project, 'ls-remote', '--heads', 'origin', ...(own ? [] : ['refs/heads/hb/*']));
    if (!r.ok) throw new Error(`cannot read origin ${url}: ${tail(r)}; nothing was changed (hb uninstall --remove-records removes the project's files without reading origin)`);
    heads = r.stdout.split('\n').filter(Boolean).map((l) => { const [sha, ref] = l.split('\t'); return { sha, name: ref.replace(/^refs\/heads\//, '') }; });
  }
  const branches = heads.filter((h) => h.name.startsWith('hb/')).map((h) => ({ ...h, held: holds(project, h.sha) }));
  // The only content deleting the remote's folder could lose: a branch of the person's own that this repository lacks.
  const lacking = own ? heads.filter((h) => !h.name.startsWith('hb/') && !holds(project, h.sha)).map((h) => h.name) : [];
  return {
    counts: uninstallCounts(project),
    url, own, branches,
    reason: url === null ? 'the project has no origin remote'
      : own ? null
        : mine(url) ? `origin also has ${all.filter((u) => !mine(u)).join(', ')}, not only ${derived}, the folder hb init --local-remote makes for this project`
          : !isPath(url) ? `origin ${url} is a URL, not a folder`
            : `origin ${folder} is not ${derived}, the folder hb init --local-remote makes for this project`,
    folder: present ? folder : null,
    size: present ? sizeOf(folder) : null,
    stay: lacking.length ? `the remote holds ${lacking.join(', ')} outside hb/, and this project's repository lacks that commit` : null,
  };
}

export function format(p) {
  const lines = ['hb uninstall --all lists what it would remove; nothing is removed without --yes',
    `project: ${p.counts.files} files and ${p.counts.records} records (what hb uninstall --remove-records removes)`];
  if (p.url === null) lines.push(`origin: ${p.reason}`);
  else {
    lines.push(`origin: ${p.url}${p.own ? ', the local remote hb init --local-remote made for this project' : ''}`,
      ...(p.branches.length ? p.branches.map((b) => `  ${b.name} ${b.sha.slice(0, 8)} ${b.held ? 'this project holds the commit' : 'this project lacks the commit'}`) : ['  no hb/ branch']));
    if (!p.own) {
      lines.push(`${p.reason}; hb deletes nothing there${p.branches.length ? ', and these commands delete its hb/ branches:' : ''}`,
        ...p.branches.map((b) => `  git push origin --delete ${shellArg(b.name)}`));
    } else if (p.stay) lines.push(`${p.branches.length ? '--yes deletes these branches, but ' : ''}the local remote's folder and the project's origin setting stay: ${p.stay}`);
    else lines.push(`--yes deletes ${p.branches.length ? 'these branches, then ' : ''}${p.folder ? `the local remote's folder ${p.folder} (${p.size}), then ` : ''}the project's origin setting`);
  }
  lines.push('stays: the backlog/ worktree and its local hb/backlog branch');
  return lines.join('\n');
}

// Runs the steps in order; one that fails stops the run and names itself, and the later ones are left undone. A step whose
// work is already done has a skip reason and is not run.
export function apply(project, p, { print = () => {} } = {}) {
  if (process.env.HB_READONLY) throw new Error('hb uninstall --all --yes cannot run inside a workflow run (HB_READONLY is set)');
  const origin = p.url === null ? 'the project has no origin remote' : p.own ? null : "origin is not this project's local remote";
  // DH-887 puts its own checks and steps ahead of the first.
  const steps = [
    { name: 'delete the hb/ branches on origin', skip: origin ?? (p.branches.length ? null : 'no hb/ branch is left on origin'),
      run() {
        const r = git(project, 'push', 'origin', '--delete', ...p.branches.map((b) => b.name));
        if (!r.ok) throw new Error(tail(r));
        return p.branches.map((b) => `deleted origin branch ${b.name}`);
      } },
    { name: "delete the local remote's folder", skip: origin ?? p.stay ?? (p.folder ? null : 'its folder is already gone'),
      run() {
        fs.rmSync(p.folder, { recursive: true, force: true });
        if (exists(p.folder)) throw new Error('still present after removal');
        return [`deleted ${p.folder}`];
      } },
    { name: "remove the project's origin setting", skip: origin ?? p.stay,
      run() {
        const r = git(project, 'remote', 'remove', 'origin');
        if (!r.ok) throw new Error(tail(r));
        return ["removed the project's origin remote"];
      } },
    { name: 'remove the project files and records', skip: null,
      run() {
        const res = uninstall(project, { removeRecords: true });
        return [`removed ${res.removed} files and the records ${res.records.removed.join(', ') || 'none'}${res.kept.length ? `; kept the edited ${res.kept.join(', ')}` : ''}`];
      } },
  ];
  const result = { done: [], skipped: [], failed: null, undone: [] };
  for (const [i, step] of steps.entries()) {
    if (step.skip) { result.skipped.push(step.name); print(`skipped ${step.name}: ${step.skip}`); continue; }
    try {
      for (const line of step.run()) print(line);
      result.done.push(step.name);
    } catch (e) {
      result.failed = { name: step.name, reason: e.message };
      result.undone = steps.slice(i + 1).map((s) => s.name);
      print(`failed ${step.name}: ${e.message}`);
      print(`not run: ${result.undone.join('; ')}`);
      break;
    }
  }
  return result;
}
