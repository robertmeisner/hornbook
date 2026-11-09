// hb outdated: the newest upstream value of every pinned outside component, compared with its pin. Results are cached
// per source under the store's cache/outdated, so the daily background refresh and the doctor line never wait on a remote.
// Only GitHub is read: the permissions name github.com, nodejs.org and registry.npmjs.org, and nothing here fetches a
// git base (the manifest is loaded offline).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { loadManifest } from './manifest.mjs';
import { EXACT, compareVersions, latestStable, repoUrl, sourceKey } from './resolve.mjs';
import { run, sha256, storeDir, writeJsonAtomic } from './util.mjs';

const HOUR_MS = 60 * 60 * 1000;
export const FRESH_MS = 24 * HOUR_MS;
const LOCK_STALE_MS = 10 * 60 * 1000;
const LOOKUP_MS = 10000;
const HOSTS = ['node', 'git', 'claude', 'codex'];

const cacheDir = (env) => path.join(storeDir(env), 'cache', 'outdated');
const sourceFile = (env, source) => path.join(cacheDir(env), `${sha256(JSON.stringify(sourceKey(source)))}.json`);
const hostFile = (env, name) => path.join(cacheDir(env), `${name}.json`);

// A remote component has an outside value to compare; local content is not a release.
const remoteComponents = (manifest) => Object.entries(manifest.components)
  .filter(([, c]) => c.source?.type === 'github-release' || c.source?.type === 'git');

// A commit is shown by its first 12 characters, as the lock records it; a missing pin means hb update would pin HEAD now.
function pinOf(source) {
  if (source.commit !== undefined) return { kind: 'commit', pin: source.commit.slice(0, 12) };
  if (source.constraint === undefined || source.constraint === null || source.constraint === '') return { kind: 'unpinned', pin: 'unpinned' };
  return { kind: EXACT.test(source.constraint) ? 'version' : 'range', pin: source.constraint };
}

// The canonical github.com repository of a source, or null when the source lives anywhere else (including a local path).
function githubRepo(source) {
  const url = source.repo ? `https://github.com/${source.repo}` : source.url ?? '';
  const m = /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url)
    ?? /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url);
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

function hostOf(source) {
  if (source.repo) return 'github.com';
  const url = source.url ?? '';
  const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/:?#]+)/.exec(url) ?? /^[^@/:]+@([^/:]+):/.exec(url);
  return m ? m[1].toLowerCase() : 'local path';
}

const versionIn = (text) => String(text ?? '').match(/\d+\.\d+\.\d+/)?.[0] ?? null;

function commandVersion(cmd, args, env) {
  const res = run(cmd, args, { allowFail: true, timeout: LOOKUP_MS, env });
  return res.ok ? versionIn(res.stdout) : null;
}

async function fetchText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(LOOKUP_MS) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

// The upstream and host-tool reads, injectable so tests stay local. Each gives up after LOOKUP_MS.
export const defaultLookups = {
  refs: (url) => run('git', ['ls-remote', '--tags', url], { timeout: LOOKUP_MS }).stdout,
  head: (url) => run('git', ['ls-remote', url, 'HEAD'], { timeout: LOOKUP_MS }).stdout.split(/\s+/)[0],
  async host(name, env = process.env) {
    const installed = name === 'node' ? process.version.slice(1) : commandVersion(name, ['--version'], env);
    let newest = null;
    try {
      if (name === 'node') {
        const index = JSON.parse(await fetchText('https://nodejs.org/dist/index.json'));
        newest = index.find((entry) => /^v\d+\.\d+\.\d+$/.test(entry.version))?.version.slice(1) ?? null;
      } else if (name === 'git') {
        newest = latestStable(run('git', ['ls-remote', '--tags', 'https://github.com/git/git'], { timeout: LOOKUP_MS }).stdout, null)?.version ?? null;
      } else {
        const pkg = name === 'claude' ? '@anthropic-ai/claude-code' : '@openai/codex';
        newest = JSON.parse(await fetchText(`https://registry.npmjs.org/${pkg}/latest`)).version ?? null;
      }
    } catch { /* a missing newest value is reported as unknown, not as a failure */ }
    return { installed, newest };
  },
};

// The row of one component: its pin, the newest upstream value, the state and a GitHub link where one applies.
async function pinResult(id, source, lookups) {
  const { kind, pin } = pinOf(source);
  const row = (state, extra = {}) => ({ id, pin, newest: null, state, link: null, ...extra });
  const repo = githubRepo(source);
  if (!repo) return row('unknown', { reason: `not checked: ${hostOf(source)} is not GitHub` });
  const url = repoUrl(source);
  try {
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
    // An unpinned git source without a stable tag resolves to HEAD, as hb update would pin it.
    const head = source.type === 'git' ? String((await lookups.head(url)) ?? '').trim() : '';
    return /^[0-9a-f]{40}$/.test(head)
      ? row('unpinned', { newest: head.slice(0, 12), link: `${repo}/commit/${head}` })
      : row('unknown', { reason: 'no stable tag' });
  } catch (e) {
    return row('unknown', { reason: e.message.split('\n')[0].trim() });
  }
}

function readEntry(file, now) {
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    return { state: e.code === 'ENOENT' ? 'missing' : 'bad', error: e };
  }
  if (!data || typeof data !== 'object' || data.result === undefined || typeof data.checkedAt !== 'string' || Number.isNaN(Date.parse(data.checkedAt))) {
    return { state: 'bad', error: new Error('invalid cache entry') };
  }
  return { state: 'ok', result: data.result, fresh: now - Date.parse(data.checkedAt) < FRESH_MS };
}

// A failed write never fails the command; a directory left at the name is removed first so the rename can land (DH-177).
function saveEntry(file, result, now) {
  try {
    try { if (fs.lstatSync(file).isDirectory()) fs.rmSync(file, { recursive: true, force: true }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    writeJsonAtomic(file, { checkedAt: new Date(now).toISOString(), result });
  } catch { /* the next refresh retries it */ }
}

function notChecked(id, source) {
  return { id, pin: pinOf(source).pin, newest: null, state: 'unknown', reason: 'not checked', link: null };
}

// The rows of hb outdated. Entries that are missing, stale or unreadable are looked up and rewritten; with
// HB_NO_UPDATE_CHECK the cache alone is read and nothing is written.
export async function outdatedReport(project, { env = process.env, lookups = defaultLookups, now = Date.now(), cacheOnly = (env.HB_NO_UPDATE_CHECK ?? '') !== '' } = {}) {
  const manifest = loadManifest(project, { offline: true });
  const components = [];
  for (const [id, c] of remoteComponents(manifest)) {
    const file = sourceFile(env, c.source);
    const entry = readEntry(file, now);
    if (cacheOnly) { components.push(entry.state === 'ok' ? entry.result : notChecked(id, c.source)); continue; }
    if (entry.state === 'ok' && entry.fresh) { components.push(entry.result); continue; }
    const result = await pinResult(id, c.source, lookups);
    saveEntry(file, result, now);
    components.push(result);
  }
  const hostTools = [];
  for (const name of HOSTS) {
    const file = hostFile(env, name);
    const entry = readEntry(file, now);
    if (cacheOnly) { hostTools.push(entry.state === 'ok' ? entry.result : { name, installed: null, newest: null, reason: 'not checked' }); continue; }
    if (entry.state === 'ok' && entry.fresh) { hostTools.push(entry.result); continue; }
    let result;
    try { result = { name, ...(await lookups.host(name, env)) }; } catch (e) { result = { name, installed: null, newest: null, reason: e.message.split('\n')[0].trim() }; }
    saveEntry(file, result, now);
    hostTools.push(result);
  }
  return { components, hostTools };
}

// `hb outdated --refresh`: the pins alone, only the entries missing or older than a day, prints nothing. The automatic
// refresh runs this, under one lock file so two commands never look up the same pins at once.
function takeLock(dir) {
  const file = path.join(dir, 'refresh.lock');
  const hold = () => { try { fs.rmSync(file, { force: true }); } catch {} };
  const create = () => { try { fs.writeFileSync(file, '', { flag: 'wx' }); return hold; } catch { return null; } };
  try { fs.mkdirSync(dir, { recursive: true }); } catch { return null; }
  const held = create();
  if (held) return held;
  if (!fs.existsSync(file)) return null;
  // A lock left by a killed refresh stops blocking after ten minutes.
  let age;
  try { age = Date.now() - fs.statSync(file).mtimeMs; } catch { return create(); }
  if (age < LOCK_STALE_MS) return null;
  try { fs.rmSync(file, { force: true }); } catch { return null; }
  return create();
}

export async function refresh(project, { env = process.env, lookups = defaultLookups, now = Date.now() } = {}) {
  const manifest = loadManifest(project, { offline: true });
  const release = takeLock(cacheDir(env));
  if (!release) return { locked: true };
  try {
    for (const [id, c] of remoteComponents(manifest)) {
      const file = sourceFile(env, c.source);
      const entry = readEntry(file, now);
      if (entry.state === 'ok' && entry.fresh) continue;
      saveEntry(file, await pinResult(id, c.source, lookups), now);
    }
  } finally { release(); }
  return { locked: false };
}

// The trigger hb run and hb doctor share: no wait, no output, and only when some pin has no fresh cached result.
// The entry point is made absolute first: the child's cwd is the project, so a relative `hb` path would not be found.
function spawnRefresh(args, options) {
  return spawn(process.execPath, [path.resolve(process.argv[1]), ...args], options);
}

export function maybeRefresh(project, { env = process.env, now = Date.now(), spawner = spawnRefresh } = {}) {
  try {
    if ((env.HB_NO_UPDATE_CHECK ?? '') !== '') return null;
    let manifest;
    try { manifest = loadManifest(project, { offline: true }); } catch { return null; }
    const stale = remoteComponents(manifest).some(([, c]) => {
      const entry = readEntry(sourceFile(env, c.source), now);
      return entry.state !== 'ok' || !entry.fresh;
    });
    if (!stale) return null;
    try { if (Date.now() - fs.statSync(path.join(cacheDir(env), 'refresh.lock')).mtimeMs < LOCK_STALE_MS) return null; } catch {}
    const child = spawner(['outdated', '--refresh', '--project', project], { cwd: project, env, detached: true, stdio: 'ignore', windowsHide: true });
    child?.unref?.();
    return child;
  } catch { return null; }
}

export function outdatedLine(rows) {
  const newer = rows.filter((r) => r.state === 'newer');
  const unknown = rows.filter((r) => r.state === 'unknown');
  const checked = rows.length - unknown.length;
  const head = newer.length
    ? `${newer.length} newer release${newer.length === 1 ? '' : 's'}: ${newer.map((r) => `${r.id} ${r.newest}`).join(', ')}`
    : checked === 0 && rows.length ? 'no pinned component could be checked' : 'no pinned component has a newer release';
  const parts = [head];
  if (unknown.length) parts.push(`not checked: ${unknown.map((r) => `${r.id} (${r.reason})`).join(', ')}`);
  if (newer.length || unknown.length) parts.push('run hb outdated');
  return `outdated: ${parts.join('; ')}`;
}

// The doctor line, read from the cache alone: it never looks anything up and never fails the rest of the report.
export function doctorOutdated(project, { env = process.env, now = Date.now() } = {}) {
  try {
    const manifest = loadManifest(project, { offline: true });
    const rows = [];
    for (const [id, c] of remoteComponents(manifest)) {
      const entry = readEntry(sourceFile(env, c.source), now);
      if (entry.state === 'bad') return { line: `outdated: unavailable: ${id}: ${entry.error.message.split('\n')[0].trim()}` };
      rows.push(entry.state === 'ok' ? entry.result : notChecked(id, c.source));
    }
    return { line: outdatedLine(rows), components: rows };
  } catch (e) {
    return { line: `outdated: unavailable: ${e.message.split('\n')[0].trim()}` };
  }
}

export function formatOutdated({ components, hostTools }) {
  const lines = [];
  if (components.length) {
    const table = [
      ['component', 'pin', 'newest', 'state', 'link'],
      ...components.map((r) => [r.id, r.pin ?? '-', r.newest ?? '-', r.state === 'unknown' && r.reason ? `unknown (${r.reason})` : r.state, r.link ?? 'no link']),
    ];
    const widths = table[0].map((_, i) => Math.max(...table.map((row) => row[i].length)));
    for (const row of table) lines.push(row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]))).join('  '));
  }
  if (hostTools.length) {
    lines.push('', 'Host tools (information only, never compared):');
    for (const t of hostTools) {
      const installed = t.installed ? `installed ${t.installed}` : t.reason ? 'not checked' : 'not installed';
      const newest = t.newest ? `newest ${t.newest}` : t.reason ? 'newest not checked' : 'newest unknown';
      lines.push(`${t.name.padEnd(8)} ${installed.padEnd(24)} ${newest}`);
    }
  }
  return lines.join('\n');
}
