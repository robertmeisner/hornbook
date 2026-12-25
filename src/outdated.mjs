// Explicit read-only update check. Git bases are loaded from their locked local snapshots.
import path from 'node:path';
import { builderRoot } from './identity.mjs';
import { loadManifest, parseGitRef } from './manifest.mjs';
import { EXACT, compareVersions, latestStable, repoUrl } from './resolve.mjs';
import { readJson, run } from './util.mjs';

function pinOf(source) {
  if (source.commit !== undefined) return { kind: 'commit', pin: source.commit.slice(0, 12) };
  if (source.constraint === undefined || source.constraint === null || source.constraint === '') return { kind: 'unpinned', pin: 'unpinned' };
  return { kind: EXACT.test(source.constraint) ? 'version' : 'range', pin: source.constraint };
}

// The canonical github.com repository of a source, or null when the source lives anywhere else (including a local path).
function githubRepo(source) {
  const url = repoUrl(source);
  const m = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(url)
    ?? /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(url);
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

const reasonOf = (e) => String(e?.message ?? e).split('\n')[0].trim();

// Each external lookup is bounded; no host-tool or background requests are made.
export const defaultLookups = {
  effective: (url) => run('git', ['ls-remote', '--get-url', url], { timeout: 10000 }).stdout.trim(),
  refs: (url) => run('git', ['ls-remote', '--tags', url], { timeout: 10000 }).stdout,
  head: (url) => run('git', ['ls-remote', url, 'HEAD'], { timeout: 10000 }).stdout.split(/\s+/)[0],
};

// The GitHub repository a lookup of url reaches, or the reason it is not checked.
// Git may rewrite the URL through its own configuration. Resolve without a network call,
// validate that destination, then pass the original URL to avoid applying the rewrite twice.
export async function githubTarget(url, lookups) {
  if (!githubRepo({ url })) return { reason: 'not checked: effective URL is not an unambiguous GitHub repository' };
  let effective;
  try { effective = lookups.effective ? await lookups.effective(url) : url; }
  catch { return { reason: 'not checked: unable to resolve Git transport URL' }; }
  const repo = githubRepo({ url: effective });
  return repo ? { repo } : { reason: 'not checked: Git transport URL is not an unambiguous GitHub repository' };
}

// The row of one component: its pin, the newest upstream value, the state and a GitHub link where one applies.
async function pinResult(id, source, lookups) {
  const { kind, pin } = pinOf(source);
  const row = (state, extra = {}) => ({ id, pin, newest: null, state, link: null, ...extra });
  const url = repoUrl(source);
  try {
    const { repo, reason } = await githubTarget(url, lookups);
    if (!repo) return row('unknown', { reason });
    if (kind === 'commit') {
      const head = String((await lookups.head(url)) ?? '').trim();
      if (!/^[0-9a-f]{40}$/.test(head)) return row('unknown', { reason: 'no default branch commit' });
      const newest = head.slice(0, 12);
      return head === source.commit
        ? row('current', { newest, link: `${repo}/commit/${head}` })
        : row('newer', { newest, link: `${repo}/compare/${source.commit}...${head}` });
    }
    const refs = await lookups.refs(url);
    if (kind === 'version') {
      const stable = latestStable(refs, null);
      if (!stable) return row('unknown', { reason: 'no stable tag' });
      return row(compareVersions(stable.version, pin) > 0 ? 'newer' : 'current', { newest: stable.version, link: `${repo}/releases/tag/${stable.tag}` });
    }
    const stable = latestStable(refs, kind === 'range' ? source.constraint : null);
    if (stable) return row(kind, { newest: stable.version, link: `${repo}/releases/tag/${stable.tag}` });
    if (kind === 'range') return row('unknown', { reason: `no stable release matches ${source.constraint}` });
    // An unpinned source without a stable tag resolves to HEAD, as hb update would pin it.
    const head = String((await lookups.head(url)) ?? '').trim();
    return /^[0-9a-f]{40}$/.test(head)
      ? row('unpinned', { newest: head.slice(0, 12), link: `${repo}/commit/${head}` })
      : row('unknown', { reason: 'no stable tag' });
  } catch (e) {
    return row('unknown', { reason: reasonOf(e) });
  }
}


// The row of one pinned git base: its locked version, the newest stable tag inside its version prefix (what hb update
// takes) and, as outside, a higher stable tag beyond that prefix that only an edit of extends takes.
async function baseResult(ref, base, lookups) {
  const pin = base.tag ? base.version : base.commit.slice(0, 12);
  const row = (state, extra = {}) => ({ id: ref, pin, newest: null, state, link: null, ...extra });
  if (!base.tag) return row('unknown', { reason: 'pinned to a commit' });
  const { url, constraint } = parseGitRef(ref.slice('git:'.length));
  try {
    const { repo, reason } = await githubTarget(url, lookups);
    if (!repo) return row('unknown', { reason });
    const refs = await lookups.refs(url);
    const stable = latestStable(refs, constraint);
    if (!stable) return row('unknown', { reason: constraint ? `no stable release matches ${constraint}` : 'no stable tag' });
    const above = latestStable(refs, null);
    return row(compareVersions(stable.version, base.version) > 0 ? 'newer' : 'current', {
      newest: stable.version, link: `${repo}/releases/tag/${stable.tag}`,
      ...(compareVersions(above.version, stable.version) > 0 ? { outside: above.version } : {}),
    });
  } catch (e) {
    return row('unknown', { reason: reasonOf(e) });
  }
}

// This hb's version and the repository its own package.json names. That file comes with every kind of install, so the answer
// depends neither on the project nor on the checkout's origin.
export function hornbookSource(root = builderRoot) {
  const { version, repository } = readJson(path.join(root, 'package.json'));
  return { version, url: (repository?.url ?? repository)?.replace(/^git\+/, '') };
}

// The row of hb itself. Only v<x.y.z> tags are published versions; the plain x.y.z tags mark every release.
const hornbookResult = ({ version, url }, lookups) => pinResult('hornbook', { url: url ?? '', constraint: version }, {
  ...lookups,
  refs: async (from) => {
    const published = (await lookups.refs(from)).split('\n').filter((line) => line.includes('refs/tags/v')).join('\n');
    if (!latestStable(published, null)) throw new Error('no published version');
    return published;
  },
});

// hornbook (hornbookSource): adds the row of hb itself.
export async function outdatedReport(project, { env = process.env, lookups = defaultLookups, hornbook = null } = {}) {
  const manifest = loadManifest(project, { offline: true });
  const notChecked = (id, pin) => ({ id, pin, newest: null, state: 'unknown', reason: 'not checked: HB_NO_UPDATE_CHECK', link: null });
  const components = [];
  for (const [id, c] of Object.entries(manifest.components)) {
    if (!['git', 'github-release'].includes(c.source?.type)) continue;
    components.push(env.HB_NO_UPDATE_CHECK ? notChecked(id, pinOf(c.source).pin) : await pinResult(id, c.source, lookups));
  }
  const bases = [];
  for (const [ref, base] of Object.entries(manifest.bases ?? {})) {
    bases.push(env.HB_NO_UPDATE_CHECK ? notChecked(ref, base.tag ? base.version : base.commit.slice(0, 12)) : await baseResult(ref, base, lookups));
  }
  if (!hornbook) return { components, bases };
  return { components, bases, hornbook: env.HB_NO_UPDATE_CHECK ? notChecked('hornbook', hornbook.version) : await hornbookResult(hornbook, lookups) };
}

function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
  return rows.map((row) => row.map((cell, i) => i === row.length - 1 ? cell : cell.padEnd(widths[i])).join('  ')).join('\n');
}

const stateOf = (r) => r.reason ? `${r.state} (${r.reason})` : r.state;

export function formatOutdated({ components, bases = [], hornbook }) {
  const row = (r) => [r.id, r.pin ?? '-', r.newest ?? '-', stateOf(r), r.link ?? 'no link'];
  const tables = [table([['component', 'pin', 'newest', 'state', 'link'], ...components.map(row)])];
  if (bases.length) {
    tables.push(table([['base', 'pin', 'newest', 'state', 'outside', 'link'],
      ...bases.map((r) => [r.id, r.pin ?? '-', r.newest ?? '-', stateOf(r), r.outside ?? '-', r.link ?? 'no link'])]));
  }
  if (hornbook) tables.push(table([['hb', 'version', 'newest', 'state', 'link'], row(hornbook)]));
  return tables.join('\n\n');
}
