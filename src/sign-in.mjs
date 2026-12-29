// The stop before a launch whose AI program says it is signed out (DH-3065). Only that program's own answer stops: a
// sign-in from elsewhere, a missing program, a timeout or an answer nobody can read lets the launch go on, and it then
// speaks for itself.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { archonBase } from './archon-home.mjs';
import { claudeLoginCommand } from './claude-config.mjs';
import { onDeepseek } from './models.mjs';
import { claudeConfigFiles, claudeProgram } from './node-env.mjs';
import { codexSignedIn, PROBE_TIMEOUT_MS } from './profile-status.mjs';
import { run as runCommand } from './util.mjs';

export const SIGN_IN_FIRST = 'Sign in first:';
// The documented way past the check, for a sign-in hb does not know of (docs/guide/short-answers.md).
const SWITCH = 'HB_SIGN_IN_CHECK';

const PROGRAMS = {
  claude: { name: 'Claude Code', status: ['auth', 'status'],
    keys: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'],
    login: (folder) => (folder ? claudeLoginCommand(folder) : 'claude auth login'),
    read: (res) => { try { return JSON.parse(res.stdout)?.loggedIn ?? null; } catch { return null; } } },
  codex: { name: 'Codex', status: ['login', 'status'], keys: ['CODEX_API_KEY'], login: () => 'codex login', read: codexSignedIn },
};

const archonHome = (env) => env.ARCHON_HOME || archonBase(env);
// What `parse` makes of a file, or null for one that is absent or cannot be read.
const from = (file, parse) => { try { return parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

// One line of a Codex config: a table's name, a setting whose value ends on the line, a comment or nothing.
const KEY = String.raw`(?:[\w-]+|"(?:\\.|[^"\\])*"|'[^']*')`;
const NAME = String.raw`${KEY}(?:\s*\.\s*${KEY})*`;
const LINE = new RegExp(String.raw`^\s*(?:\[{1,2}\s*(${NAME})\s*\]{1,2}|(${NAME})\s*=\s*(?:("(?:\\.|[^"\\])*"|'[^']*')|[\w.:+-]+|[[{](?:(?!model_provider)[^#\\])*[\]}]))?\s*(?:#.*)?$`);
const plain = (text) => (text[0] === '"' ? JSON.parse(text) : text[0] === "'" ? text.slice(1, -1) : text);

// Whether a Codex config may select a model provider of its own, at the top or in the profile it selects. hb has no TOML
// reader, so a config that names a provider and holds one line of any other form answers true: that launch is not stopped.
function codexProvider(text) {
  if (!/model_provider|\\[ux][0-9a-f]{2}/i.test(text)) return false;
  const values = {}, id = (...names) => JSON.stringify(names);
  let table = [];
  for (const line of text.split(/\r?\n/)) {
    const found = LINE.exec(line);
    if (!found) return true;
    const [, head, key, value] = found, names = (head ?? key)?.match(new RegExp(KEY, 'g')).map(plain);
    if (head) table = names;
    else if (value) values[id(...table, ...names)] = plain(value);
  }
  const provider = values[id('profiles', values[id('profile')], 'model_provider')] ?? values[id('model_provider')];
  return !!provider && provider !== 'openai';
}
// A config that is there but cannot be read, or holds a text hb cannot decode, may select one too.
function codexElsewhere(file) {
  try { return codexProvider(fs.readFileSync(file, 'utf8')); } catch (e) { return e.code !== 'ENOENT'; }
}

// The environment a step's program gets. The pinned Archon removes CLAUDE_CODE_USE_FOUNDRY from its own environment, and
// Claude Code asked with that switch would say it is signed in (DH-3086).
export const askedEnv = (env) => ({ ...env, CLAUDE_CODE_USE_FOUNDRY: undefined });

// Whether the launch is not to be asked about: the check is switched off, or the credential comes from a place the
// program's own answer does not cover and a workflow step reads (DH-3072). Those are the environment, Archon's two .env
// files, the `env` of the user's and the project's settings.json, and a model provider the user's Codex config may
// select. A step reads neither .claude/settings.local.json nor a provider in the project's own Codex config, and Codex
// takes no key from OPENAI_API_KEY. `env` is the launch's environment.
export function signInElsewhere(provider, env, project) {
  if (env[SWITCH]?.trim().toLowerCase() === 'off') return true;
  const home = (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir();
  const sources = [askedEnv(env), ...[archonHome(env), path.join(project, '.archon')].map((dir) => from(path.join(dir, '.env'), parseEnv))];
  if (provider === 'claude') {
    for (const dir of [env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), path.join(project, '.claude')]) sources.push(from(path.join(dir, 'settings.json'), JSON.parse)?.env);
  } else if (codexElsewhere(path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'))) return true;
  // The last source that sets a name wins, also when it empties it: Archon lays its .env files over the environment, and
  // Claude Code the user's settings over that and the project's over both. A switch such as CLAUDE_CODE_USE_BEDROCK set
  // to one of these words is off there.
  const has = (name) => !/^(?:0|false|no|off)?$/i.test(String(sources.findLast((source) => source?.[name] !== undefined)?.[name] ?? '').trim());
  return PROGRAMS[provider].keys.some(has) || (provider === 'claude' && has('ANTHROPIC_BASE_URL') && has('ANTHROPIC_CUSTOM_HEADERS'));
}

// The program a launch starts for this provider, or null when hb cannot tell which.
export const askedBy = (provider, env, project) => (provider === 'claude' ? claudeProgram(env, claudeConfigFiles(project, archonHome(env))) : provider);

// What the program says of its own sign-in: true, false, or null when it gave no readable answer.
export function signedIn(provider, env, project, run = runCommand) {
  const { status, read } = PROGRAMS[provider];
  const program = askedBy(provider, env, project);
  const res = program && run(program, status, { allowFail: true, cwd: project, env: askedEnv(env), timeout: PROBE_TIMEOUT_MS });
  return !res || res.status === null || res.status === undefined || res.error ? null : read(res);
}

// null, or { message, command } naming the sign-in of every program these steps use that says it is signed out. `folder`
// is the Claude config folder when it is not the default one; `profile` is a provider profile, whose accounts are checked
// where it is chosen; `signedOut` are answers already read.
export function signInStop(steps, { project, env = process.env, run, profile = false, folder = null, signedOut } = {}) {
  if (profile) return null;
  const out = Object.keys(PROGRAMS).filter((provider) => steps.some((s) => s.provider === provider && !s.key && !onDeepseek(s))
    && !signInElsewhere(provider, env, project)
    && (signedOut ? signedOut.includes(provider) : signedIn(provider, env, project, run) === false));
  if (!out.length) return null;
  const command = out.map((p) => PROGRAMS[p].login(folder)).join(', then ');
  return { command, message: `${SIGN_IN_FIRST} ${out.map((p) => PROGRAMS[p].name).join(' and ')} ${out.length > 1 ? 'are' : 'is'} signed out; run ${command}, then run this again. Nothing launched. If it signs in another way, set ${SWITCH}=off.` };
}

// The sign-in command a stop's message names, for the screens that repeat it.
export const signInCommand = (text) => /; run (.+?), then run this again/.exec(String(text))?.[1] ?? 'hb doctor --all';
