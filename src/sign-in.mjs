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

// Whether the person's Codex config selects a model provider of its own, at the top or in the profile it selects.
function codexProvider(text) {
  // shortcut: reads `key = "text"` lines and no inline table, use a TOML parser if a config needs more.
  const values = {};
  let table = '', depth = 0;
  // One line per setting: comments go, a triple-quoted text becomes a plain one (none, when it has several lines), and a
  // list over several lines is joined.
  const plain = text.replace(/"""([^]*?)"""|'''([^]*?)'''|"(?:\\.|[^"\\\n])*"|'[^'\n]*'|#[^\n]*|[[\]\n]/g, (all, double, single) => {
    const long = (double ?? single)?.replace(/^\r?\n/, '');
    if (long !== undefined) return long.includes('\n') ? "''" : `'${long}'`;
    if (all[0] === '#') return '';
    depth += all === '[' ? 1 : all === ']' ? -1 : 0;
    return all === '\n' && depth > 0 ? ' ' : all;
  });
  for (const line of plain.split('\n')) {
    const head = /^\s*\[\[?(.+?)\]\]?\s*$/.exec(line), set = /^\s*([\w."'\s-]+?)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(line);
    if (head) table = `${head[1]}.`;
    else if (set) values[(table + set[1]).replace(/["'\s]/g, '')] = set[2] ?? set[3];
  }
  const provider = values[`profiles.${values.profile}.model_provider`] ?? values.model_provider;
  return !!provider && provider !== 'openai';
}

// Whether the launch is not to be asked about: the check is switched off, or the credential comes from a place the
// program's own answer does not cover and a workflow step reads (DH-3072). Those are the environment, Archon's two .env
// files, the `env` of the user's and the project's settings.json, and a model provider selected in the user's Codex
// config. A step reads neither .claude/settings.local.json nor a provider in the project's own Codex config, and Codex
// takes no key from OPENAI_API_KEY. `env` is the launch's environment.
export function signInElsewhere(provider, env, project) {
  if (env[SWITCH]?.trim().toLowerCase() === 'off') return true;
  const home = (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir();
  const sources = [env, ...[archonHome(env), path.join(project, '.archon')].map((dir) => from(path.join(dir, '.env'), parseEnv))];
  if (provider === 'claude') {
    for (const dir of [env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), path.join(project, '.claude')]) sources.push(from(path.join(dir, 'settings.json'), JSON.parse)?.env);
  } else if (from(path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'), codexProvider)) return true;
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
  const res = program && run(program, status, { allowFail: true, cwd: project, env, timeout: PROBE_TIMEOUT_MS });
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
