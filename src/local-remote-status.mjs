// DH-1561: whether a project's origin is the bare repository hb init --local-remote makes for this checkout path, for
// doctor's origin: line. Read only and never throws; the trust rules themselves stay in edit.mjs and uninstall-all.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { hasUnmanagedOriginPushTarget, localPushRepository, localRemotePath } from './edit.mjs';
import { git, storeDir } from './util.mjs';

export const READOPT_SECTION = 'docs/guide/local-remote.md#re-adopting-a-moved-local-remote';

// Every value of a config key; [] when unset, null when Git cannot read the config.
const values = (dir, key) => {
  const r = git(dir, 'config', '--null', '--get-all', key);
  return r.ok ? r.stdout.split('\0').slice(0, -1) : r.status === 1 ? [] : null;
};
const urls = (dir, ...flags) => {
  const r = git(dir, 'remote', 'get-url', ...flags, 'origin');
  return r.ok ? r.stdout.replace(/\n$/, '').split('\n') : null;
};
// A URL (scheme:// or scp-like host:path) is never a folder, as readOrigin and hb clean read it.
const isPath = (u) => !/^[a-z][a-z0-9+.-]*:\/\//i.test(u) && !/^[^/\\]{2,}:/.test(u);
const realpath = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };
const inside = (root, p) => { const rel = path.relative(root, p); return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel); };

// { status, actual, canonical }: status is managed, other-path, unmanaged, ambiguous or none; actual is origin's folder,
// null for a hosted URL (so no credential in a URL is ever printed); canonical is the folder hb init --local-remote makes.
export function localRemoteStatus(project) {
  const canonical = localRemotePath(project);
  const actualOf = (u) => (u === undefined ? null : localPushRepository(project, u) ?? (isPath(u) ? path.resolve(project, u) : null));
  try {
    const remotes = git(project, 'remote');
    if (!remotes.ok) return { status: git(project, 'rev-parse', '--git-dir').ok ? 'ambiguous' : 'none', actual: null, canonical };
    if (!remotes.stdout.split(/\r?\n/).includes('origin')) return { status: 'none', actual: null, canonical };
    const fetch = urls(project, '--all');
    const push = urls(project, '--push', '--all');
    const set = values(project, 'remote.origin.url');
    const pushSet = values(project, 'remote.origin.pushurl');
    const vcs = values(project, 'remote.origin.vcs');
    const url = fetch?.[0];
    // get-url applies insteadOf and pushInsteadOf, so a URL unlike the configured one means a rule matched; a value
    // holding a newline shows as an extra line.
    const single = fetch && push && set && pushSet && vcs && !vcs.length && set.length === 1 && fetch.length === 1
      && fetch[0] === set[0] && push.length === 1 && push[0] === url && pushSet.every((p) => p === url);
    if (!single) return { status: 'ambiguous', actual: actualOf(url), canonical };
    if (!hasUnmanagedOriginPushTarget(project)) return { status: 'managed', actual: canonical, canonical };
    const folder = localPushRepository(project, url);
    const store = realpath(path.join(storeDir(), 'remotes'));
    const bare = folder && store && inside(store, folder) && git(project, `--git-dir=${folder}`, 'rev-parse', '--is-bare-repository').stdout.trim() === 'true';
    return { status: bare ? 'other-path' : 'unmanaged', actual: actualOf(url), canonical };
  } catch {
    return { status: 'ambiguous', actual: null, canonical };
  }
}

// Doctor's one origin: line; only other-path names the re-adoption section, and a hosted URL names no folder.
export function localRemoteLine({ status, actual, canonical }) {
  const mine = `${canonical}, the folder hb init --local-remote makes for this checkout`;
  const tail = 'hb upgrade pushes nothing to it and hb uninstall --all never deletes it';
  return {
    managed: `origin: managed: ${actual}, the folder hb init --local-remote makes for this checkout`,
    'other-path': `origin: other-path: ${actual} is a local remote hb made for another checkout path, not ${mine}; hb upgrade pushes nothing to it; to re-adopt it see ${READOPT_SECTION}`,
    unmanaged: actual === null
      ? `origin: unmanaged: a hosted URL, not a local remote made by hb init --local-remote; ${tail}`
      : `origin: unmanaged: ${actual} is not ${mine}; ${tail}`,
    ambiguous: `origin: ambiguous: ${actual === null ? '' : `${actual}; `}origin has several URLs, a different push URL, a URL rewrite rule or a remote helper, or cannot be read; it is not taken as ${mine}`,
    none: `origin: none: hb init --local-remote would make ${canonical}`,
  }[status];
}
