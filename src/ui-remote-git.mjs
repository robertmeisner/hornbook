// Direct input for the dashboard's bundled backlog reader. No checkout or configured project remote is involved.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BRANCH } from '../components/backlog/lib/ledger.mjs';
import { DETACHED, endTree } from '../components/backlog/lib/process-tree.mjs';
import { quietHostedTrace, remoteGit } from '../components/backlog/lib/remotes.mjs';
import { inherited, withLongPaths } from './git-longpaths.mjs';
import { sha256 } from './util.mjs';

const ref = `refs/heads/${BRANCH}`;
const invalid = () => new Error('Use an HTTPS, SSH or local file repository address without passwords, tokens or query parameters.');

// Check the original spelling too. URL normalisation can hide userinfo, control characters or option-like SSH hosts.
export function transport(address) {
  if (typeof address !== 'string' || address !== address.trim() || /[\x00-\x1f\x7f\\?#]/.test(address)) throw invalid();
  const url = /^(https|ssh|file):\/\/([^/]*)(\/.+)$/.exec(address);
  if (!url) {
    // SCP paths are literal. A second colon can introduce a remote helper, and a drive is not a host.
    if (/^(?:[\w.+][\w.+-]*@)?(?:[\w.][\w.-]*|\[[a-fA-F0-9:.]+\]):(?!:|\/\/)[^@]+$/.test(address)
      && !/^[a-z]:/i.test(address)) return 'ssh';
    throw invalid();
  }
  const [, protocol, authority, location] = url;
  let parsed, decoded;
  try {
    parsed = new URL(address);
    decoded = decodeURIComponent(location);
  } catch { throw invalid(); }
  if (/[\x00-\x1f\x7f]/.test(decoded)) throw invalid();
  if (protocol === 'file') {
    if (!/^(localhost)?$/i.test(authority) || /^\/[\\/]/.test(decoded)) throw invalid();
  } else {
    if (!parsed.hostname || parsed.hostname.startsWith('-') || /[%\s]/.test(authority)) throw invalid();
    if (authority.includes('@') && (protocol !== 'ssh' || !/^[\w.+][\w.+-]*@[^@]+$/.test(authority))) throw invalid();
  }
  return protocol;
}

// Only the policy query needs the caller's command settings. Neither command inherits the calling repository.
function environments(base, protocol, dir) {
  const clean = { ...base };
  for (const key of Object.keys(clean)) {
    if (/^(GIT_TRACE|GIT_REDIRECT_|GCM_TRACE)/i.test(key)
      || /^GIT_(CURL_VERBOSE|CONFIG|DIR|COMMON_DIR|WORK_TREE|IMPLICIT_WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/i.test(key)
      || /^GIT_(SHALLOW_FILE|GRAFT_FILE|NAMESPACE|REPLACE_REF_BASE|PREFIX|QUARANTINE_PATH)$/i.test(key)) delete clean[key];
  }
  const query = withLongPaths({
    ...clean, ...quietHostedTrace, GIT_DIR: dir,
    GIT_ALLOW_PROTOCOL: protocol, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never', HB_NO_QUESTIONS: '1',
  });
  const env = { ...query };
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(PARAMETERS|COUNT|(KEY|VALUE)_\d+)$/i.test(key)) delete env[key];
  }
  const settings = [
    ['core.hooksPath', path.join(dir, 'no-hooks')], ['core.logAllRefUpdates', 'false'],
    ['credential.interactive', 'false'], ['http.followRedirects', 'false'],
  ];
  const longPaths = inherited(query);
  if (longPaths !== undefined) settings.push(['core.longpaths', longPaths]);
  settings.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  env.GIT_CONFIG_COUNT = String(settings.length);
  return { query, env };
}

// GIT_ALLOW_PROTOCOL overrides Git's policy. Check it first, then restrict even rewritten URLs to one protocol.
function allowed(protocol, config, env) {
  const policies = new Map(config.split('\0').filter(Boolean).map(entry => {
    const split = entry.indexOf('\n');
    if (split < 0) throw new Error('Invalid Git policy');
    return [entry.slice(0, split), entry.slice(split + 1).toLowerCase()];
  }));
  const policy = policies.get(`protocol.${protocol}.allow`) ?? policies.get('protocol.allow')
    ?? (protocol === 'file' ? 'user' : 'always');
  return policy === 'always' || (policy === 'user' && /^(1|true|yes|on)$/i.test(env.GIT_PROTOCOL_FROM_USER ?? '1'));
}

async function git(args, { cwd, env, signal }) {
  const cmd = remoteGit(args, env, cwd);
  const output = args[0] === 'rev-parse' || args[0] === 'config' ? 'pipe' : 'ignore';
  const child = spawn(cmd.command, cmd.args, {
    cwd, env: cmd.env, detached: DETACHED, windowsHide: true, stdio: ['ignore', output, 'ignore'],
  });
  let result = '';
  child.stdout?.setEncoding('utf8').on('data', chunk => { result += chunk; });
  const stop = () => endTree(child, { graceMs: 0 });
  signal.addEventListener('abort', stop, { once: true });
  try {
    const [code] = await once(child, 'close');
    if (args[0] === 'config' && code === 1) return ''; // No matching policy.
    if (code !== 0) throw new Error('Git failed');
    return result;
  } finally { signal.removeEventListener('abort', stop); }
}

// Use dir and commit together. Each subsequent refresh() fetches into the same private store and returns
// the new pin, even after a branch rewrite. Await one read at a time and dispose() in finally. The signal
// cancels the entire lifetime of this store.
// Only source is for display or comparison. Neither failures nor source carry Git output or the supplied address.
export async function openRemoteBacklog(address, { signal, env = process.env, run = git } = {}) {
  const protocol = transport(address);
  if (env.GIT_ALLOW_PROTOCOL !== undefined && !env.GIT_ALLOW_PROTOCOL.split(':').includes(protocol)) {
    throw new Error('Git transport policy forbids this backlog fetch.');
  }
  const id = sha256(address);
  const source = { id, label: `${protocol.toUpperCase()} backlog ${id.slice(0, 10)}` };
  let dir;
  async function dispose() {
    if (!dir) return;
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
      dir = undefined;
    }
    catch { throw new Error('Could not remove the temporary backlog store.'); }
  }
  async function fetchCommit(initial) {
    // Also bound helpers that never reach the SSH/HTTP silence monitors.
    const limit = AbortSignal.timeout(120000);
    const stop = signal ? AbortSignal.any([signal, limit]) : limit;
    let failure = 'Could not prepare a temporary Git repository for the backlog.';
    try {
      stop.throwIfAborted();
      if (initial) dir = await mkdtemp(path.resolve(os.tmpdir(), 'hb-ui-backlog-'));
      if (!dir) throw new Error(failure);
      const { query, env: isolated } = environments(env, protocol, dir);
      const invoke = async (...args) => {
        stop.throwIfAborted();
        const out = await run(args, { cwd: dir, env: args[0] === 'config' ? query : isolated, signal: stop });
        stop.throwIfAborted();
        return out;
      };
      if (initial) await invoke('init', '--bare', '--quiet', '--template=');
      failure = 'Git transport policy could not authorize this backlog fetch.';
      const config = await invoke('config', '--null', '--get-regexp', `^protocol(\\.${protocol})?\\.allow$`);
      if (!allowed(protocol, config, query)) throw new Error(failure);
      failure = 'Git could not fetch the backlog. Check repository access and the hb/backlog branch.';
      await invoke('fetch', '--quiet', '--no-tags', '--no-prune-tags', '--no-recurse-submodules', '--no-auto-maintenance',
        '--no-write-fetch-head', '--refmap=', '--', address, `${initial ? '' : '+'}${ref}:${ref}`);
      failure = 'Git did not return a valid backlog commit.';
      const commit = (await invoke('rev-parse', '--verify', `${ref}^{commit}`)).trim();
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error(failure);
      return commit;
    } catch {
      if (initial) await dispose();
      if (signal?.aborted) throw new Error('Backlog read cancelled.');
      if (limit.aborted) throw new Error('Backlog read timed out.');
      throw new Error(failure);
    }
  }
  const commit = await fetchCommit(true);
  return { source, dir, commit, refresh: () => fetchCommit(false), dispose };
}
