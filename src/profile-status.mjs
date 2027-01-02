// Which approved provider profiles are ready to use, and when a route that hit its limit is expected back (DH-1174), for
// `hb brief` and `hb doctor`. Read-only and local: the active release and its DH-1169 roster are verified first, and a
// release that fails verification gets an unavailable status and no probe. A probe is one bounded local diagnostic
// (`claude auth status`, `codex login status`, `pi --version`); nothing here signs in, starts an AI run or asks a vendor
// for a quota. Each route is ready, unavailable (confirmed) or unknown (timeout, missing or failed binary, unreadable
// output). A key variable that is set only shows configuration. No credential value is read into the result.
import fs from 'node:fs';
import path from 'node:path';
import { profileFolder, resolveAccounts } from './provider-profiles.mjs';
import { CLAUDE_STRIPPED } from './claude-config.mjs';
import { PROFILES_FILE, deepseekRelease, parseNodes, providerProfileFacts, DEEPSEEK } from './models.mjs';
import { readActive, readRelease, releasePath } from './project.mjs';
import { readRunJournal, runJournalRows } from './runs.mjs';
import { exists, readJson, run } from './util.mjs';

export const PROBE_TIMEOUT_MS = 5000;
const READY = 'ready';
const UNAVAILABLE = 'unavailable';
const UNKNOWN = 'unknown';

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const set = (env, name) => typeof env[name] === 'string' && env[name].trim() !== '';

// Every verified quota occurrence the journal holds, by the route it names, newest observation winning: a map from
// `provider|mode|reference` to the latest valid reset. Journal rows are read as they are, without the verdict lines, so a
// run that is still paused shows at once. An entry that is incomplete or unverified (DH-1172) is not used.
function quotaResets(project) {
  const found = new Map();
  let rows;
  try { rows = [...runJournalRows(readRunJournal(project))]; } catch { return found; }
  for (const { row } of rows) {
    const entry = row?.quotaStop;
    if (!entry || entry.schema !== 1 || entry.complete !== true || entry.run !== row.run || !Array.isArray(entry.steps)) continue;
    const at = Date.parse(entry.observedAt);
    if (!Number.isFinite(at)) continue;
    for (const step of entry.steps) {
      const reset = typeof step?.reset === 'string' && Number.isFinite(Date.parse(step.reset)) ? new Date(Date.parse(step.reset)).toISOString() : null;
      if (!reset || !step.provider || !step.route) continue;
      const key = [step.provider, step.route.mode, step.route.reference].join('|');
      const current = found.get(key);
      if (!current || at > current.at || (at === current.at && reset > current.reset)) found.set(key, { at, reset });
    }
  }
  return found;
}

// The routes one profile's recorded accounts name, with the provider a quota stop would record for each.
function routesOf(profile, env) {
  const accounts = profile.accounts ?? {};
  const routes = [];
  const claude = accounts.claude;
  if (claude?.claudeConfigDir) routes.push({ provider: 'claude', mode: 'config-dir', reference: profileFolder(claude.claudeConfigDir, env) });
  if (claude?.apiKeyEnv?.anthropic?.source) routes.push({ provider: 'claude', mode: 'api-key', reference: claude.apiKeyEnv.anthropic.source });
  if (accounts.codex?.codexHome) routes.push({ provider: 'codex', mode: 'config-dir', reference: profileFolder(accounts.codex.codexHome, env) });
  const vendors = Object.entries(accounts.pi?.apiKeyEnv ?? {});
  // A quota stop records one Pi account whose reference joins every keyed vendor's variable.
  const joined = vendors.map(([, v]) => v.source).join(', ');
  for (const [vendor, { source }] of vendors) routes.push({ provider: 'pi', mode: 'api-key', reference: source, vendor, quotaReference: joined });
  const keyless = new Set(Object.values(profile.models ?? {}).flatMap((nodes) => Object.values(nodes))
    .filter((pick) => pick?.provider === 'pi' && !pick.key).map((pick) => String(pick.model).split('/')[0]));
  for (const vendor of keyless) routes.push({ provider: 'pi', mode: 'keyless', reference: vendor });
  if (deepseekRelease(profile.models)) routes.push({ provider: 'deepseek', mode: 'api-key', reference: DEEPSEEK.key });
  return routes;
}

const timedOut = (res) => res.status === null || res.status === undefined || res.error;

const UNCONFIRMED = 'signed in, but hb cannot confirm the account';
const MISSING = 'the account folder is missing or not a folder';
export function accountProblem(route) {
  if (route.mode !== 'config-dir' || route.state !== UNAVAILABLE) return null;
  return route.detail === UNCONFIRMED ? 'unconfirmed' : route.detail === MISSING ? 'missing' : null;
}

// A CLI can be signed in without exposing the stable identity that a profiled launch needs.
// Resolve just this route. Never return the account, its digest or a provider error to the caller.
function identified({ provider, reference }, env) {
  const account = provider === 'claude' ? { claudeConfigDir: reference } : { codexHome: reference };
  try { resolveAccounts(provider, { accounts: { [provider]: account } }, env); }
  catch { return { state: UNAVAILABLE, detail: UNCONFIRMED }; }
  return { state: READY, detail: 'signed in' };
}

// One bounded local diagnostic for a route, or a verdict reached without one. `probe` runs a command with the timeout.
function check(route, env, probe) {
  const { provider, mode, reference } = route;
  if (mode === 'api-key' || provider === 'deepseek') {
    return set(env, reference) ? { state: READY, detail: `${reference} is set; configuration only` } : { state: UNAVAILABLE, detail: `${reference} is not set` };
  }
  if (mode === 'keyless') {
    const res = probe('pi', ['--version'], { env });
    return timedOut(res) || !res.ok ? { state: UNKNOWN, detail: 'the pi probe did not answer' } : { state: READY, detail: 'keyless vendor; the pi command answers' };
  }
  if (!isDir(reference)) return { state: UNAVAILABLE, detail: MISSING };
  if (provider === 'claude') {
    const child = { ...env, CLAUDE_CONFIG_DIR: reference };
    for (const name of CLAUDE_STRIPPED) delete child[name];
    const res = probe('claude', ['auth', 'status'], { env: child });
    if (timedOut(res)) return { state: UNKNOWN, detail: 'the claude probe did not answer' };
    let loggedIn;
    try { loggedIn = JSON.parse(res.stdout)?.loggedIn; } catch { /* unreadable below */ }
    if (loggedIn === true) return identified(route, env);
    if (loggedIn === false) return { state: UNAVAILABLE, detail: 'signed out' };
    return { state: UNKNOWN, detail: 'the claude probe printed no readable status' };
  }
  const res = probe('codex', ['login', 'status'], { env: { ...env, CODEX_HOME: reference } });
  if (timedOut(res)) return { state: UNKNOWN, detail: 'the codex probe did not answer' };
  const signedIn = codexSignedIn(res);
  if (signedIn === false) return { state: UNAVAILABLE, detail: 'signed out' };
  if (signedIn) return identified(route, env);
  return { state: UNKNOWN, detail: 'the codex probe printed no readable status' };
}

// The sign-in `codex login status` reports, from its result ({ ok, stdout, stderr }): false when signed out, true on a
// ChatGPT sign-in ("Logged in") or an API-key login ("API key configured"), null when its text cannot be read.
export function codexSignedIn(res) {
  const said = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  if (/not logged in|logged out/i.test(said)) return false;
  return res.ok && /logged in|api key configured/i.test(said) ? true : null;
}

// Only a simple top-level setting is conclusive. Never mistake a comment, another
// profile's setting or the contents of a multiline string for this run's path.
// undefined means absent, null means we cannot establish the setting.
function sqliteHome(folder) {
  if (fs.lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
  const file = path.join(folder, 'config.toml');
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return undefined;
  if (!info.isFile() || info.nlink > 1 || info.size > 1024 * 1024) return null;
  const config = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
  let value, table = false;
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (/"""|'''|^"[^"]*\\/.test(line)) return null;
    if (line.startsWith('[')) table = true;
    if (!line.includes('sqlite_home')) continue;
    const match = /^(?:sqlite_home|"sqlite_home"|'sqlite_home')\s*=\s*('[^']*'|"(?:[^"\\]|\\.)*")\s*(?:#.*)?$/.exec(line);
    if (!match || table || value !== undefined) return null;
    value = match[1].startsWith("'") ? match[1].slice(1, -1) : JSON.parse(match[1]);
  }
  return value;
}

// A relative path can resolve differently inside a worktree. Do not follow a
// network share or resolve '..' across a symlink on behalf of the worker.
function local(dir) {
  return dir && path.isAbsolute(dir) && !/^[\\/]{2}|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(dir)
    && (process.platform !== 'win32' || /^[a-z]:/i.test(dir));
}

// Only run preflight checks storage. The roster checks in brief and doctor skip it.
export function codexState(project, env) {
  let dir;
  try {
    const user = process.platform === 'win32' ? env.USERPROFILE : env.HOME;
    const home = env.CODEX_HOME || (user && path.join(user, '.codex'));
    if (!local(home)) return 'unknown';
    const configured = sqliteHome(home);
    // Whether Codex will trust a project override in the run's checkout is unknown here.
    if (configured === null || sqliteHome(path.join(project, '.codex')) !== undefined) return 'unknown';
    dir = configured ?? env.CODEX_SQLITE_HOME ?? home;
  } catch { return 'unknown'; }

  try {
    if (!local(dir) || !fs.statSync(dir).isDirectory()) return 'unknown';
    fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK);
    // Windows access() ignores ACLs, and permission to create does not guarantee cleanup.
    return process.platform === 'win32' ? 'unknown' : 'writable';
  } catch (error) {
    return ['EROFS', 'EACCES', 'EPERM'].includes(error.code) ? 'unwritable' : 'unknown';
  }
}

const unavailableStatus = (release, reason) => ({ status: 'unavailable', release, reason });

// The profile status of the project's active release, or null when there is nothing to show: no active release, or a
// release without provider profiles (legacy output stays as it was). A profiled release that cannot be verified gives an
// unavailable status, and no probe ran.
export function profileStatus(project, { env = process.env, timeoutMs = PROBE_TIMEOUT_MS, run: runIt = run } = {}) {
  let id;
  try { id = readActive(project).release; } catch { return null; }
  if (!id) return null;
  const dir = releasePath(project, id);
  const raw = readJson(path.join(dir, 'release.json'), null);
  if (!raw?.providerProfiles && !exists(path.join(dir, PROFILES_FILE))) return null;
  let roster;
  try {
    const found = readRelease(project, id);
    if (!found.release) return unavailableStatus(id, found.mismatch ? `release ${id} does not match its content hash` : `release ${id} is not installed`);
    roster = providerProfileFacts(found.release, dir, { parseNodes });
  } catch (e) { return unavailableStatus(id, e.message.split('\n')[0]); }
  if (!roster) return unavailableStatus(id, `release ${id} records no provider profile roster`);
  const resets = quotaResets(project);
  const probe = (cmd, args, opts) => runIt(cmd, args, { ...opts, allowFail: true, timeout: timeoutMs });
  const cache = new Map();
  const profiles = (roster.profiles ?? []).map((profile, i) => ({
    id: profile.id,
    default: i === 0,
    routes: routesOf(profile, env).map(({ vendor, quotaReference, ...route }) => {
      const key = `${route.provider}|${route.mode}|${route.reference}`;
      if (!cache.has(key)) cache.set(key, check(route, env, probe));
      const reset = [key, `${route.provider}|${route.mode}|${quotaReference}`].map((k) => resets.get(k)?.reset).filter(Boolean).sort().at(-1) ?? null;
      return { ...route, ...(vendor && { vendor }), ...cache.get(key), reset };
    }),
  }));
  return { status: 'ok', release: id, selectable: roster.runtime === 'profile-selection', default: profiles[0]?.id ?? null, allowed: profiles.map((p) => p.id), profiles };
}

// What hb doctor adds beside a route whose plugin list it read (DH-2652); hb brief reads none, so its routes carry no trust.
const TRUST_TEXT = { open: '; project not trusted here', unknown: '; project trust unknown' };

// The plain lines for the status, or [] for none. Names variables and folders, never a value.
export function profileLines(status) {
  if (!status) return [];
  if (status.status !== 'ok') return [`Provider profiles: unavailable (${status.reason})`];
  const lines = [`Provider profiles (release ${status.release}): ${status.allowed.map((id, i) => (i === 0 ? `${id} (default)` : id)).join(', ') || 'none'}`];
  for (const profile of status.profiles) {
    for (const r of profile.routes) {
      lines.push(`  ${profile.id}: ${r.provider} ${r.mode} ${r.reference}${r.vendor ? ` (${r.vendor})` : ''}: ${r.state} (${r.detail}); reset ${r.reset ?? 'unknown'}${TRUST_TEXT[r.trust] ?? ''}`);
    }
    if (!profile.routes.length) lines.push(`  ${profile.id}: no account route`);
  }
  return lines;
}
