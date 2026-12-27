// Direct input for the dashboard's bundled backlog reader. No checkout or configured project remote is involved.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BRANCH } from '../components/backlog/lib/ledger.mjs';
import { DETACHED, endTree } from '../components/backlog/lib/process-tree.mjs';
import { quietHostedTrace, remoteGit } from '../components/backlog/lib/remotes.mjs';
import { sha256 } from './util.mjs';

const ref = `refs/heads/${BRANCH}`;
const invalid = () => new Error('Use an HTTPS, SSH or local file repository address without passwords, tokens or query parameters.');

// Check the original spelling too. URL normalisation can hide userinfo, control characters or option-like SSH hosts.
function transport(address) {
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

// Keep the user's credential helpers, SSH configuration and agent. Drop the calling repository and its command
// settings. Git checks GIT_ALLOW_PROTOCOL after insteadOf expansion, including for external remote helpers.
function environment(base, protocol, dir) {
  const env = { ...base };
  for (const key of Object.keys(env)) {
    if (/^(GIT_TRACE|GIT_REDIRECT_|GCM_TRACE)/i.test(key)
      || /^GIT_(CURL_VERBOSE|DIR|COMMON_DIR|WORK_TREE|IMPLICIT_WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/i.test(key)
      || /^GIT_(SHALLOW_FILE|GRAFT_FILE|NAMESPACE|REPLACE_REF_BASE|PREFIX|QUARANTINE_PATH)$/i.test(key)
      || /^GIT_CONFIG(_PARAMETERS|_COUNT|_(KEY|VALUE)_\d+)?$/i.test(key)) delete env[key];
  }
  const settings = [
    ['core.hooksPath', path.join(dir, 'no-hooks')], ['core.logAllRefUpdates', 'false'],
    ['credential.interactive', 'false'], ['http.followRedirects', 'false'],
  ];
  settings.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return {
    ...env, ...quietHostedTrace, GIT_CONFIG_COUNT: String(settings.length), GIT_DIR: dir,
    GIT_ALLOW_PROTOCOL: protocol, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never', HB_NO_QUESTIONS: '1',
  };
}

async function git(args, { cwd, env, signal }) {
  const cmd = remoteGit(args, env, cwd);
  const output = args[0] === 'rev-parse' ? 'pipe' : 'ignore';
  const child = spawn(cmd.command, cmd.args, {
    cwd, env: cmd.env, detached: DETACHED, windowsHide: true, stdio: ['ignore', output, 'ignore'],
  });
  let result = '';
  child.stdout?.setEncoding('utf8').on('data', chunk => { result += chunk; });
  const stop = () => endTree(child, { graceMs: 0 });
  signal.addEventListener('abort', stop, { once: true });
  try {
    const [code] = await once(child, 'close');
    if (code !== 0) throw new Error('Git failed');
    return result;
  } finally { signal.removeEventListener('abort', stop); }
}

// Abort an in-flight read with signal. On success use dir and commit together and await dispose() in finally.
// Only source is for display or comparison. Neither failures nor source carry Git output or the supplied address.
export async function openRemoteBacklog(address, { signal, env = process.env, run = git } = {}) {
  const protocol = transport(address);
  const id = sha256(address);
  const source = { id, label: `${protocol.toUpperCase()} backlog ${id.slice(0, 10)}` };
  // Also bound helpers that never reach the SSH/HTTP silence monitors.
  const limit = AbortSignal.timeout(120000);
  const stop = signal ? AbortSignal.any([signal, limit]) : limit;
  let dir;
  async function dispose() {
    if (!dir) return;
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
      dir = undefined;
    }
    catch { throw new Error('Could not remove the temporary backlog store.'); }
  }
  let failure = 'Could not prepare a temporary Git repository for the backlog.';
  try {
    stop.throwIfAborted();
    dir = await mkdtemp(path.resolve(os.tmpdir(), 'hb-ui-backlog-'));
    const options = { cwd: dir, env: environment(env, protocol, dir), signal: stop };
    const invoke = async (...args) => {
      stop.throwIfAborted();
      const out = await run(args, options);
      stop.throwIfAborted();
      return out;
    };
    await invoke('init', '--bare', '--quiet', '--template=');
    failure = 'Git could not fetch the backlog. Check repository access and the hb/backlog branch.';
    await invoke('fetch', '--quiet', '--no-tags', '--no-prune-tags', '--no-recurse-submodules', '--no-auto-maintenance',
      '--no-write-fetch-head', '--refmap=', '--', address, `${ref}:${ref}`);
    failure = 'Git did not return a valid backlog commit.';
    const commit = (await invoke('rev-parse', '--verify', `${ref}^{commit}`)).trim();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error(failure);
    return { source, dir, commit, dispose };
  } catch {
    await dispose();
    if (signal?.aborted) throw new Error('Backlog read cancelled.');
    if (limit.aborted) throw new Error('Backlog read timed out.');
    throw new Error(failure);
  }
}
