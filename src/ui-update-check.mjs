// DH-1600: whether the hb source checkout's GitHub origin holds a newer release or newer source, for the Setup view's
// "Updates on GitHub" row. The owner's rule is "rarely and only idle": only the hb ui timer calls tick(), which looks up at
// most once a day per repository and only after every named project has shown zero runs in progress for 15 minutes. The
// lookup is one credential-free `git ls-remote` over https, bounded at 10 seconds and never retried. Its result, its
// checked-at time and a started-at stamp written before it runs are kept in one shared cache file, which every page,
// tab and other hb ui process reads instead of checking. Nothing here fetches, writes a ref, changes a pin or uploads.
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { builderRoot, compiled } from './identity.mjs';
import { githubTarget } from './outdated.mjs';
import { compareVersions, latestStable } from './resolve.mjs';
import { git, readJson, storeDir, writeJsonAtomic } from './util.mjs';

export const COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const IDLE_MS = 15 * 60 * 1000;
export const LOOKUP_MS = 10000;
export const cachePath = (env = process.env) => path.join(storeDir(env), 'ui-update-check.json');

// execFile as a promise: { stdout, stderr } on exit 0, else an error with its exit `code`, `killed` (the timeout ended it),
// stdout and stderr.
const execFileP = (file, args, options) => new Promise((resolve, reject) => {
  const child = execFile(file, args, { ...options, windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout?.on('data', (d) => { stdout += d; });
  child.stderr?.on('data', (d) => { stderr += d; });
  child.on('error', (e) => reject(Object.assign(e, { stdout, stderr })));
  child.on('close', (code, signal) => (code === 0 ? resolve({ stdout, stderr })
    : reject(Object.assign(new Error(`${file} ${args[0]} exited ${code ?? signal}`), { code, signal, killed: child.killed, stdout, stderr }))));
});
const lastLine = (text) => String(text ?? '').trim().split('\n').at(-1)?.trim() ?? '';
const time = (at) => (Number.isFinite(Date.parse(at)) ? Date.parse(at) : -Infinity);
// The local origin URL as configured, read without `remote get-url`, which would apply an insteadOf rewrite.
const readOrigin = (root) => git(root, 'config', '--get', 'remote.origin.url').stdout.trim();

// The exit of `git merge-base --is-ancestor <commit> HEAD` in the checkout: 0 held and an ancestor, 1 not an ancestor,
// 128 the commit is not held locally.
async function isAncestor(root, commit) {
  try { await execFileP('git', ['-C', root, 'merge-base', '--is-ancestor', commit, 'HEAD'], { timeout: LOOKUP_MS, windowsHide: true }); return 0; } catch (e) { return typeof e.code === 'number' ? e.code : null; }
}

// The lookup's environment: no system or global Git config (so no insteadOf rewrite or credential helper), no config
// from the environment, no repository, no prompt or askpass program, and https only.
function safeEnv(env) {
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => !/^(GIT_DIR|GIT_WORK_TREE|GIT_COMMON_DIR|GIT_INDEX_FILE|GIT_CONFIG|GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_KEY_\d+|GIT_CONFIG_VALUE_\d+|GIT_ASKPASS|SSH_ASKPASS)$/.test(k)));
  return { ...out, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https' };
}

function reasonOf(e) {
  if (e?.killed || e?.code === 'ETIMEDOUT') return `no answer within ${LOOKUP_MS / 1000} seconds`;
  const text = `${e?.stderr ?? ''}\n${e?.message ?? e}`;
  if (/terminal prompts disabled|could not read Username|Authentication failed/i.test(text)) return 'needs sign-in (a private repository or no access)';
  return lastLine(e?.stderr) || lastLine(e?.message ?? e) || 'the lookup failed';
}

// A checker over one shared cache file. `runs(project)` answers { runs } or { error }, as ownRunsReader does; `now()`
// gives milliseconds. `signal` ends a lookup still running when the page stops, and no result is then recorded.
export function updateChecker({
  env = process.env, root = compiled ? null : builderRoot, origin = readOrigin, runner = execFileP, ancestor = isAncestor,
  runs, now = () => Date.now(), cache = cachePath(env), signal,
} = {}) {
  let target = null;
  let idleSince = null;
  let busy = false;
  // { url } or { reason }; read once, since the checkout's origin does not change while the page runs.
  const resolve = async () => {
    if (target) return target;
    if (env.HB_NO_UPDATE_CHECK) return (target = { reason: 'HB_NO_UPDATE_CHECK is set' });
    if (!root) return (target = { reason: 'this hb has no source checkout' });
    let url = '';
    try { url = String(origin(root) ?? '').trim(); } catch { url = ''; }
    if (!url) return (target = { reason: 'the hb source checkout has no origin' });
    const { repo, reason } = await githubTarget(url, {});
    return (target = repo ? { url: repo } : { reason: String(reason).replace(/^not checked: /, '') });
  };
  const readCache = () => {
    try { const all = readJson(cache, {}); return all && typeof all === 'object' && !Array.isArray(all) ? all : {}; } catch { return {}; }
  };
  const record = (url, entry) => writeJsonAtomic(cache, { ...readCache(), [url]: entry });

  async function lookup(url) {
    let stdout;
    try {
      ({ stdout } = await runner('git', ['ls-remote', url, 'HEAD', 'refs/tags/*'], {
        cwd: path.parse(os.tmpdir()).root, env: safeEnv(env), timeout: LOOKUP_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true, signal,
      }));
    } catch (e) { return { reason: reasonOf(e) }; }
    const head = /^([0-9a-f]{40})\s+HEAD$/m.exec(String(stdout))?.[1];
    if (!head) return { reason: 'the answer named no default branch commit' };
    let version;
    try { version = readJson(path.join(root, 'package.json')).version; } catch { version = null; }
    const stable = latestStable(String(stdout), null);
    const release = stable && version && compareVersions(stable.version, version) > 0 ? { version: stable.version, tag: stable.tag } : null;
    const held = await ancestor(root, head);
    if (![0, 1, 128].includes(held)) return { reason: `git merge-base --is-ancestor exited ${held}` };
    return { head, release, newerSource: held !== 0 };
  }

  return {
    // The row's facts, read from the cache file on every call: { reason } when not checked, else { url, entry }.
    async status() {
      const t = await resolve();
      return t.url ? { url: t.url, entry: readCache()[t.url] ?? null } : { reason: t.reason };
    },
    // One timer tick over the named projects; it starts at most one lookup and resolves when that lookup is recorded.
    async tick(projects) {
      if (busy) return;
      busy = true;
      try {
        const { url } = await resolve();
        if (!url) return;
        const entry = readCache()[url];
        const at = now();
        if (entry && at - Math.max(time(entry.checkedAt), time(entry.startedAt)) < COOLDOWN_MS) { idleSince = null; return; }
        const lists = await Promise.all(projects.map((p) => Promise.resolve().then(() => runs(p)).catch((e) => ({ error: String(e?.message ?? e) }))));
        if (lists.some((l) => !l || l.error || !Array.isArray(l.runs) || l.runs.length)) { idleSince = null; return; }
        idleSince ??= at;
        if (at - idleSince < IDLE_MS) return;
        idleSince = null;
        const startedAt = new Date(at).toISOString();
        record(url, { ...entry, startedAt });
        const result = await lookup(url);
        if (signal?.aborted) return;
        record(url, { startedAt, checkedAt: new Date(now()).toISOString(), result });
      } finally { busy = false; }
    },
  };
}
