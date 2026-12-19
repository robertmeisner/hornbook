import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deepseekRelease } from './models.mjs';
import { readJson } from './util.mjs';

// The one place that decides which Claude config folder (the whole user-level Claude configuration, not only the login)
// a hb run uses. HB_CLAUDE_CONFIG_DIR is hb's own choice; the ambient CLAUDE_CONFIG_DIR is the person's, and is never
// validated, stripped or refused.
export const HB_VAR = 'HB_CLAUDE_CONFIG_DIR';
const AMBIENT_VAR = 'CLAUDE_CONFIG_DIR';
// What a run on the chosen folder must not inherit: Anthropic routing, API credentials and the model overrides.
export const CLAUDE_STRIPPED = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'DEEPSEEK_API_KEY',
  'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL'];

const set = (v) => (typeof v === 'string' && v.trim() ? v : null);

// archon: a release's `archon` or the manifest's facts, { provider, models? }. True when the release has a Claude AI
// step: mapped steps include provider claude (a DeepSeek step runs as one), or no mapping and archon.provider is claude.
export function hasClaudeStep(archon) {
  const picks = Object.values(archon?.models ?? {}).flatMap((w) => Object.values(w));
  return picks.length ? picks.some((p) => p.provider === 'claude') : archon?.provider === 'claude';
}

// The folder in force when hb chose none: the person's ambient one, else the default. Never validated.
const inheritedFolder = (env) => {
  const ambient = set(env[AMBIENT_VAR]);
  return ambient ? { dir: ambient, source: AMBIENT_VAR } : { dir: path.join(os.homedir(), '.claude'), source: 'default' };
};

// { dir, source } from the environment alone, with no release: HB_CLAUDE_CONFIG_DIR when it is set and usable, else the
// ambient or default folder. Throws when HB_CLAUDE_CONFIG_DIR is set to something unusable.
export function folderInForce(env) {
  const own = set(env[HB_VAR]);
  if (!own) return inheritedFolder(env);
  const fix = `; set ${HB_VAR} to an existing absolute folder, or unset it to use ${AMBIENT_VAR} or the default Claude config folder`;
  if (!path.isAbsolute(own)) throw new Error(`${HB_VAR} is ${own}, which is not an absolute path${fix}`);
  let stat = null;
  try { stat = fs.statSync(own); } catch { /* reported below */ }
  if (!stat) throw new Error(`${HB_VAR} is ${own}, which does not exist${fix}`);
  if (!stat.isDirectory()) throw new Error(`${HB_VAR} is ${own}, which is not a folder${fix}`);
  return { dir: own, source: HB_VAR };
}

// { dir, source } for a release with a Claude AI step, else null. A DeepSeek release runs on the ambient or default folder,
// which hb did not choose, so HB_CLAUDE_CONFIG_DIR is not read, validated or applied for it. Throws when an applying
// release's HB_CLAUDE_CONFIG_DIR is set to something unusable.
export function claudeConfig(archon, env) {
  if (!hasClaudeStep(archon)) return null;
  if (deepseekRelease(archon?.models)) return inheritedFolder(env);
  return folderInForce(env);
}

const isDefaultFolder = (dir, home) => path.resolve(dir) === path.join(home, '.claude');
// The file Claude Code reads the account (and trust) from for folder dir under home: <home>/.claude.json for the default
// folder <home>/.claude, which a run leaves without CLAUDE_CONFIG_DIR, else <folder>/.claude.json (DH-2423).
export const claudeAccountFile = (dir, home) => path.join(isDefaultFolder(dir, home) ? home : dir, '.claude.json');

// The Archon environment for an applying release whose folder hb chose: that folder and none of CLAUDE_STRIPPED.
// Any other folder source leaves the environment as it is, the same object. hb's choice of the default folder sets no
// CLAUDE_CONFIG_DIR (an ambient one is removed too): with it set, Claude reads <folder>/.claude.json, not the
// ~/.claude.json that holds the person's trust, and loads no workflow plugin in an untrusted folder (DH-1178).
export function claudeEnv(config, env) {
  if (config?.source !== HB_VAR) return { env, removed: [] };
  const out = { ...env, CLAUDE_CONFIG_DIR: config.dir };
  if (isDefaultFolder(config.dir, os.homedir())) delete out.CLAUDE_CONFIG_DIR;
  const removed = CLAUDE_STRIPPED.filter((k) => k in out);
  for (const k of CLAUDE_STRIPPED) delete out[k];
  return { env: out, removed };
}

// Written whole and renamed over file, keeping its mode (0600 for a new one): the file holds the Claude account.
function writePrivate(file, data) {
  const mode = fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600;
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode });
  fs.chmodSync(tmp, mode); // the umask may have narrowed it
  fs.renameSync(tmp, file);
}

// Marks folder trusted in the Claude config file Claude reads under env (<CLAUDE_CONFIG_DIR>/.claude.json when the run
// environment sets the variable, else ~/.claude.json), for hb bench's own throwaway project only. Returns the restore:
// it re-reads the file and takes back only that folder's entry, so what Claude Code wrote meanwhile survives, and it
// deletes the file only when the trust created it and nothing else is left in it.
export function trustFolder(config, env, folder) {
  const dir = set(claudeEnv(config, env).env[AMBIENT_VAR]);
  const file = path.join(dir ?? os.homedir(), '.claude.json');
  const key = fs.realpathSync(folder);
  const created = !fs.existsSync(file);
  const data = readJson(file, {});
  const hadProjects = Object.hasOwn(data, 'projects');
  const had = hadProjects && Object.hasOwn(data.projects, key);
  const previous = had ? data.projects[key] : undefined;
  writePrivate(file, { ...data, projects: { ...data.projects, [key]: { ...previous, hasTrustDialogAccepted: true } } });
  return () => {
    if (!fs.existsSync(file)) return;
    const now = readJson(file);
    const projects = { ...now.projects };
    if (had) projects[key] = previous;
    else delete projects[key];
    const rest = { ...now, projects };
    if (!hadProjects && !Object.keys(projects).length) delete rest.projects;
    if (created && !Object.keys(rest).length) fs.rmSync(file);
    else writePrivate(file, rest);
  };
}

// What to add to a missing-variable message when the Claude config folder removed the variable (claudeEnv's `removed`).
export const removedNote = (name, removed) => (removed?.includes(name) ? ` (${HB_VAR} removes ${name} from the run's environment; use a variable it keeps, or unset ${HB_VAR})` : '');

// The one launch line. Names variables only, never their values.
export const claudeConfigLine = (config, removed) =>
  `hb: Claude config folder ${config.dir} (from ${config.source}); removed from the run environment: ${removed.length ? removed.join(', ') : 'nothing, none was set'}`;

// The folder a run recorded at launch replaces the answering shell's own Claude variables before runEnv judges the
// release's needs: an hb-chosen folder goes back as HB_CLAUDE_CONFIG_DIR so runEnv validates it and removes credentials,
// an ambient folder as CLAUDE_CONFIG_DIR, and the default as neither. A run that recorded none keeps the environment as
// it is.
export function recordedFolderEnv(recorded, env) {
  if (!recorded) return env;
  const out = { ...env };
  delete out[HB_VAR];
  delete out[AMBIENT_VAR];
  if (recorded.source === HB_VAR) out[HB_VAR] = recorded.dir;
  else if (recorded.source === AMBIENT_VAR) out[AMBIENT_VAR] = recorded.dir;
  return out;
}

// A resume continues under the folder the run recorded at launch. A run recorded before this change carries none.
// The fix names the variable the launch took the folder from: HB_CLAUDE_CONFIG_DIR would switch on the credential removal.
export function claudeConfigMismatch(recorded, config) {
  if (!recorded || !config || path.resolve(recorded.dir) === path.resolve(config.dir)) return null;
  const fix = recorded.source === HB_VAR ? `set ${HB_VAR} to ${recorded.dir}`
    : recorded.source === AMBIENT_VAR ? `unset ${HB_VAR} and set ${AMBIENT_VAR} to ${recorded.dir}`
      : `unset ${HB_VAR} and ${AMBIENT_VAR}`;
  return `was launched with Claude config folder ${recorded.dir} (from ${recorded.source}), but this environment resolves ${config.dir} (from ${config.source}); `
    + `${fix} (or restore the environment of the original launch) and resume again, or start a new run`;
}

// The folder a reader (doctor, preflight, evidence) looks in, or null when the person's default Claude home applies. The
// readers keep their own default path then, so they behave as before; any other folder is read instead of it.
export const namedFolder = (config) => (config && config.source !== 'default' ? config.dir : null);

// A folder as one shell word in the supported POSIX shells, including Git Bash on Windows.
export const shellFolder = (dir) => /^[\w@%+=:,./-]+$/.test(dir) ? dir : `'${dir.replaceAll("'", "'\\''")}'`;
// The sign-in command for a folder that is not the default.
export const claudeLoginCommand = (dir, platform) => `CLAUDE_CONFIG_DIR=${shellFolder(dir, platform)} claude auth login`;
