// Runtime selection of one of a release's compiled provider profiles (DH-1170). DH-1169 compiles the roster and its
// rendered variants into the release; this module chooses a profile for a fresh run, resolves only its non-secret account
// references, and builds the environment that makes the run authenticate as the selected account. Credential values are
// read from the environment in memory and never recorded: the selection and its evidence hold references and a digest.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLAUDE_STRIPPED, HB_VAR, claudeAccountFile, claudeEnv } from './claude-config.mjs';
import { DEEPSEEK, PROVIDER_SELECTION, deepseekRelease, parseNodes, providerProfileFacts } from './models.mjs';
import { exists, sha256, writeFile } from './util.mjs';
import { workflowLayout } from './names.mjs';

export { PROVIDER_SELECTION };

const profileHome = (env) => env.HOME || os.homedir();
export function profileFolder(value, env) {
  if (!value.startsWith('~/')) return value;
  const home = profileHome(env);
  if (!path.isAbsolute(home)) throw new Error('Cannot resolve provider profile folder without an absolute home directory');
  return path.join(home, value.slice(2));
}

const claudeFolder = accounts => accounts.find(a => a.provider === 'claude' && a.mode === 'config-dir')?.reference ?? null;

export const supportsSelection = (roster) => roster?.runtime === PROVIDER_SELECTION;
// The prefix of the temporary workflow source a profiled launch is cut from; Archon records it as the run's source
// origin, so a profiled launch is recognised from Archon's own evidence, not from the profile fields under test.
export const PROFILE_SOURCE_PREFIX = 'hb-profile-source-';
export const isProfileSource = (origin) => typeof origin === 'string' && path.basename(origin).startsWith(PROFILE_SOURCE_PREFIX);

// The stable account identifier a trusted resolver reads from a login folder. Whole files are never hashed: Claude Code
// rewrites .claude.json at every start and both CLIs rewrite their token files on refresh, so only the account's own
// identifier (Claude's oauthAccount.accountUuid; Codex's account id, or the id token's account claim) can be compared.
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const readJsonFile = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const jwtClaims = (jwt) => { try { return JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString('utf8')); } catch { return null; } };
const IDENTITY = {
  claude: (file) => readJsonFile(file)?.oauthAccount?.accountUuid,
  codex: (dir) => {
    const t = readJsonFile(path.join(dir, 'auth.json'))?.tokens;
    const claims = jwtClaims(t?.id_token);
    return t?.account_id ?? claims?.['https://api.openai.com/auth']?.chatgpt_account_id ?? claims?.sub;
  },
};
const IDENTITY_SOURCE = { claude: '.claude.json (oauthAccount.accountUuid)', codex: 'auth.json (tokens.account_id, or OPENAI_API_KEY for an API-key login)' };
const folderAccountId = (provider, from) => {
  const identity = IDENTITY[provider](from);
  return typeof identity === 'string' && identity ? sha256(`${provider}-account\0${identity}`) : null;
};
// A Codex home logged in with `codex login --with-api-key` holds the key and no tokens: it is named by a digest of the
// key, never the key, and only when no sign-in identity exists, so a sign-in that also stores a key keeps its name.
const codexKeyAccountId = (dir) => {
  const key = readJsonFile(path.join(dir, 'auth.json'))?.OPENAI_API_KEY;
  return typeof key === 'string' && key ? sha256(`codex-api-key\0${key}`) : null;
};
export const codexApiLogin = (dir) => !folderAccountId('codex', dir) && Boolean(codexKeyAccountId(dir));

// The roster-only diagnostic both CLI forms share: a release carries a verified roster, but its launch host cannot use it.
export const rosterOnly = (releaseId, id) => `release ${releaseId ?? '(unknown)'} carries a provider profile roster but its launch host cannot select a profile at runtime (roster-only), so --profile ${JSON.stringify(id)} is refused. Activate a release whose host supports runtime selection, or run without --profile`;
export const noRoster = (releaseId, id) => `release ${releaseId ?? '(unknown)'} has no provider profile roster, so --profile ${JSON.stringify(id)} cannot be selected; run without --profile`;
const unavailable = (id, why) => new Error(`provider profile ${JSON.stringify(id)} is unavailable: ${why}. Nothing was started`);
export const PROTECTED_PROFILE_REFUSAL = 'a protected recheck uses its own dedicated account and takes no --profile; run it without the option';

// Every account reference of one profile, resolved against the environment, as non-secret evidence: provider, route,
// the reference (a folder path or a variable name) and an id that changes when the same reference resolves to a
// different account. Throws, naming the reference but never a value, when a reference cannot be resolved.
export function resolveAccounts(id, profile, env = process.env) {
  const accounts = [];
  const claude = profile.accounts?.claude;
  if (claude?.claudeConfigDir) {
    const dir = profileFolder(claude.claudeConfigDir, env);
    if (!isDir(dir)) throw unavailable(id, `its Claude account folder ${dir} does not exist`);
    // The file Claude Code reads for the run; the default folder falls back to the file inside it, which older sign-ins wrote.
    const file = claudeAccountFile(dir, profileHome(env));
    const inner = path.join(dir, '.claude.json');
    const accountId = folderAccountId('claude', file) ?? (file === inner ? null : folderAccountId('claude', inner));
    const source = file === inner ? IDENTITY_SOURCE.claude : `${file} or ${inner} (oauthAccount.accountUuid)`;
    if (!accountId) throw unavailable(id, `its Claude account folder ${dir} names no account in ${source}, so the account behind the folder cannot be established`);
    accounts.push({ provider: 'claude', mode: 'config-dir', reference: dir, accountId });
  }
  if (claude?.apiKeyEnv?.anthropic) {
    const { source } = claude.apiKeyEnv.anthropic;
    const value = env[source];
    if (!value?.trim()) throw unavailable(id, `the variable ${source} it reads for ANTHROPIC_API_KEY is not set`);
    accounts.push({ provider: 'claude', mode: 'api-key', reference: source, accountId: sha256(`claude-api-key\0${value}`) });
  }
  if (profile.accounts?.codex?.codexHome) {
    const home = profileFolder(profile.accounts.codex.codexHome, env);
    if (!isDir(home)) throw unavailable(id, `its Codex home ${home} does not exist`);
    const accountId = folderAccountId('codex', home);
    const keyId = accountId ? null : codexKeyAccountId(home);
    if (!accountId && !keyId) throw unavailable(id, `its Codex home ${home} names no account in ${IDENTITY_SOURCE.codex}, so the account behind it cannot be established`);
    accounts.push(accountId ? { provider: 'codex', mode: 'config-dir', reference: home, accountId }
      : { provider: 'codex', mode: 'config-dir', reference: home, accountId: keyId, login: 'api-key' });
  }
  const vendors = Object.entries(profile.accounts?.pi?.apiKeyEnv ?? {});
  if (vendors.length) {
    const parts = [];
    for (const [vendor, { source }] of vendors) {
      const value = env[source];
      if (!value?.trim()) throw unavailable(id, `the variable ${source} it reads for the Pi vendor ${vendor} is not set`);
      parts.push(`${vendor}\0${sha256(value)}`);
    }
    accounts.push({ provider: 'pi', mode: 'api-key', reference: vendors.map(([, r]) => r.source).join(', '), accountId: sha256(parts.sort().join('\n')) });
  }
  return accounts;
}

// The selection a fresh run uses, from the release's verified roster. `requested` is --profile; undefined takes the
// first allowed profile. Returns null when the release is legacy or roster-only and no profile was requested, so the
// existing launch behaviour stands. `steps` is the workflow's AI steps: a model-free workflow takes no explicit profile.
export function resolveRunProfile(release, releaseDir, { workflow, requested, steps, env = process.env, protectedForm = false } = {}) {
  const wanted = requested === undefined || requested === null ? null : String(requested);
  if (protectedForm && wanted) throw new Error(PROTECTED_PROFILE_REFUSAL);
  const roster = release?.providerProfiles ? providerProfileFacts(release, releaseDir, { parseNodes }) : null;
  if (!roster) {
    if (wanted) throw new Error(noRoster(release?.id, wanted));
    return null;
  }
  if (!supportsSelection(roster)) {
    if (wanted) throw new Error(rosterOnly(release.id, wanted));
    return null;
  }
  const modelFree = !Array.isArray(steps) || steps.length === 0;
  if (modelFree) {
    if (wanted) throw new Error(`workflow ${workflow} has no AI step, so it takes no --profile`);
    return null;
  }
  const allowed = (roster.profiles ?? []).map((p) => p.id);
  const id = wanted ?? allowed[0];
  const profile = (roster.profiles ?? []).find((p) => p.id === id);
  if (!profile) throw new Error(`provider profile ${JSON.stringify(id)} is not allowed by release ${release.id}; allowed profiles: ${allowed.join(', ')}`);
  const variant = profile.variants?.[workflow];
  if (typeof variant !== 'string') throw unavailable(id, `release ${release.id} rendered no ${workflow} variant for it`);
  const accounts = resolveAccounts(id, profile, env);
  const configDir = claudeFolder(accounts);
  return { id, workflow, profile, accounts, variant, configDir, models: profile.models?.[workflow] ?? {}, deepseek: deepseekRelease(profile.models) };
}

// Each Pi vendor's child variable of the selected profile, read from the source variable the profile names, never from
// an ambient child. The launch applies it before the run's key check and profileEnv in the run environment (DH-1573).
export const piChildVars = (selection, env) => Object.fromEntries(
  Object.values(selection.profile.accounts?.pi?.apiKeyEnv ?? {}).map(({ child, source }) => [child, env[source]]));

// The environment a profiled run gets: the selected account's route and no ambient credential the route did not choose.
// A config folder goes in as HB_CLAUDE_CONFIG_DIR so runEnv validates and strips it exactly as an operator's folder; an
// API-key route reads its value in memory and sets ANTHROPIC_API_KEY; a Pi vendor key is set to its child variable.
// The returned object is spawned, never serialised. `removed` lists the variables the route cleared.
export function profileEnv(selection, env) {
  let out = { ...env };
  const removed = new Set();
  const claude = selection.accounts.find((a) => a.provider === 'claude');
  if (claude?.mode === 'config-dir') {
    out = claudeEnv({ dir: claude.reference, source: HB_VAR }, out).env;
    delete out[HB_VAR];
  } else if (claude?.mode === 'api-key') {
    const source = selection.profile.accounts.claude.apiKeyEnv.anthropic.source;
    for (const k of CLAUDE_STRIPPED) if (k in out) { delete out[k]; removed.add(k); }
    out.ANTHROPIC_API_KEY = out[source] ?? env[source];
  }
  const codex = selection.accounts.find((a) => a.provider === 'codex');
  if (codex) out.CODEX_HOME = codex.reference;
  Object.assign(out, piChildVars(selection, env));
  if (selection.deepseek) {
    const token = (out[DEEPSEEK.key] ?? '').trim();
    if (!token) throw new Error(`${DEEPSEEK.key} is not set; provider profile ${selection.id} runs every AI step on DeepSeek. Set it in your environment, not in a file`);
    out = { ...out, ANTHROPIC_BASE_URL: DEEPSEEK.url, ANTHROPIC_AUTH_TOKEN: token };
    for (const k of ['ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL']) out[k] = DEEPSEEK.background;
    for (const k of ['ANTHROPIC_API_KEY', 'CLAUDE_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) delete out[k];
  }
  return { env: out, removed: [...removed] };
}

// The non-secret record of a selection: the profile id, the workflow, the recorded variant digest, the digest of the
// source actually launched, and each account's reference and opaque account id. `source` is filled by the launcher.
export function profileRecord(selection, source = null) {
  return {
    id: selection.id, workflow: selection.workflow, variant: selection.variant, ...(source && { source }),
    accounts: selection.accounts.map(({ provider, mode, reference, accountId }) => ({ provider, mode, reference, accountId })),
  };
}

// The one line a profiled launch prints: the profile, its recorded variant and the account references it resolved.
export const profileLine = (record) => `profile: ${record.id} (variant ${String(record.variant).slice(0, 12)}; accounts ${record.accounts.map((a) => `${a.provider} ${a.reference}`).join(', ') || 'none'})`;

// The variant source a profiled run reads, before a task effort override; the caller composes and digests it.
export const variantFile = (releaseDir, id, workflow) => path.join(releaseDir, 'provider-profiles', id, `${workflow}.yaml`);
export function variantText(releaseDir, id, workflow) {
  const file = variantFile(releaseDir, id, workflow);
  if (!exists(file)) throw new Error(`release variant ${id}/${workflow}.yaml is missing from ${releaseDir}; activate the release again`);
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

// A continuation of an admitted profiled run: the recorded account must resolve again to the same stable account id
// before any authentication, and the continuation gets the selected account's environment. A changed or unestablishable
// account is a recoverable hold: the run is left untouched and the message names what to restore.
export function continuationProfile(release, releaseDir, recorded, env = process.env) {
  if (!recorded || typeof recorded.id !== 'string') return null;
  const roster = providerProfileFacts(release, releaseDir, { parseNodes });
  if (!roster || !supportsSelection(roster)) throw new Error(`run was launched with provider profile ${recorded.id}, but release ${release?.id ?? '(unknown)'} no longer supports runtime profile selection; restore a release and host that do, or start a fresh run`);
  const profile = (roster.profiles ?? []).find((p) => p.id === recorded.id);
  if (!profile) throw new Error(`run was launched with provider profile ${recorded.id}, which release ${release.id} does not list; restore that profile in the release, or start a fresh run`);
  let accounts;
  try { accounts = resolveAccounts(recorded.id, profile, env); }
  catch (e) { throw new Error(`run is held: ${e.message.replace(/\. Nothing was started$/, '')}. Restore the account reference it was launched with, then continue, or start a fresh run`); }
  for (const was of recorded.accounts ?? []) {
    const now = accounts.find((a) => a.provider === was.provider && a.mode === was.mode);
    if (!now) throw new Error(`run is held: provider profile ${recorded.id} no longer resolves its ${was.provider} ${was.mode} account ${was.reference}; restore that account reference, then continue, or start a fresh run`);
    if (was.mode === 'config-dir' && now.reference !== was.reference) throw new Error(`run is held: the ${was.provider} profile resolves to a different folder. Restore ${was.reference} before continuing, or start a fresh run`);
    if (now.accountId !== was.accountId) throw new Error(`run is held: the ${was.provider} reference ${was.reference} now resolves to a different account (${now.accountId.slice(0, 12)}) than the one the run was admitted on (${was.accountId.slice(0, 12)}); restore the original account behind that reference, then continue, or start a fresh run`);
  }
  const selection = { id: recorded.id, workflow: recorded.workflow, profile, accounts, configDir: claudeFolder(accounts), models: profile.models?.[recorded.workflow] ?? {}, deepseek: deepseekRelease(profile.models) };
  return { selection, ...profileEnv(selection, env) };
}

// A profiled workflow source in Archon's installed layout, the same one --workflow-source reads: one file, so the run
// starts from the selected variant (with a task effort override composed into it, not written over the release).
export function writeProfileWorkflowSource(releaseDir, workflow, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), PROFILE_SOURCE_PREFIX));
  const target = path.join(dir, workflowLayout(releaseDir).installed, workflow, `${workflow}.yaml`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  writeFile(target, text);
  return dir;
}
