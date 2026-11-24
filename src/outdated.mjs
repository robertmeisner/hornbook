// Explicit read-only update check. Git bases are loaded from their locked local snapshots.
import { loadManifest } from './manifest.mjs';
import { EXACT, compareVersions, latestStable, repoUrl } from './resolve.mjs';
import { run } from './util.mjs';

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

// The row of one component: its pin, the newest upstream value, the state and a GitHub link where one applies.
async function pinResult(id, source, lookups) {
  const { kind, pin } = pinOf(source);
  const row = (state, extra = {}) => ({ id, pin, newest: null, state, link: null, ...extra });
  const url = repoUrl(source);
  if (!githubRepo(source)) return row('unknown', { reason: 'not checked: effective URL is not an unambiguous GitHub repository' });
  try {
    // Git may rewrite the URL through its own configuration. Resolve without a network call,
    // validate that destination, then pass the original URL to avoid applying the rewrite twice.
    let effective;
    try { effective = lookups.effective ? await lookups.effective(url) : url; }
    catch { return row('unknown', { reason: 'not checked: unable to resolve Git transport URL' }); }
    const repo = githubRepo({ url: effective });
    if (!repo) return row('unknown', { reason: 'not checked: Git transport URL is not an unambiguous GitHub repository' });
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


export async function outdatedReport(project, { env = process.env, lookups = defaultLookups } = {}) {
  const manifest = loadManifest(project, { offline: true });
  const components = [];
  for (const [id, c] of Object.entries(manifest.components)) {
    if (!['git', 'github-release'].includes(c.source?.type)) continue;
    components.push(env.HB_NO_UPDATE_CHECK
      ? { id, pin: pinOf(c.source).pin, newest: null, state: 'unknown', reason: 'not checked: HB_NO_UPDATE_CHECK', link: null }
      : await pinResult(id, c.source, lookups));
  }
  return { components };
}

export function formatOutdated({ components }) {
  const table = [['component', 'pin', 'newest', 'state', 'link'],
    ...components.map((r) => [r.id, r.pin ?? '-', r.newest ?? '-', r.reason ? `${r.state} (${r.reason})` : r.state, r.link ?? 'no link'])];
  const widths = table[0].map((_, i) => Math.max(...table.map((row) => row[i].length)));
  return table.map((row) => row.map((cell, i) => i === row.length - 1 ? cell : cell.padEnd(widths[i])).join('  ')).join('\n');
}
