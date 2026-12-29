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
  codex: { name: 'Codex', status: ['login', 'status'], keys: ['CODEX_API_KEY', 'OPENAI_API_KEY'], login: () => 'codex login', read: codexSignedIn },
};

const archonHome = (env) => env.ARCHON_HOME || archonBase(env);
// What `parse` makes of a file, or null for one that is absent or cannot be read.
const from = (file, parse) => { try { return parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

// Whether the launch is not to be asked about: the check is switched off, or the credential comes from a place the
// program's own answer does not cover. Those are the environment, Archon's two .env files, the `env` of the settings
// Claude Code reads, and a model provider of the person's own in Codex's config. `env` is the launch's environment.
export function signInElsewhere(provider, env, project) {
  if (env[SWITCH]?.trim().toLowerCase() === 'off') return true;
  const home = (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir();
  const sources = [env, ...[archonHome(env), path.join(project, '.archon')].map((dir) => from(path.join(dir, '.env'), parseEnv))];
  if (provider === 'claude') {
    const local = path.join(project, '.claude');
    for (const file of [path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json'), path.join(local, 'settings.json'), path.join(local, 'settings.local.json')]) {
      sources.push(from(file, JSON.parse)?.env);
    }
  } else if ([env.CODEX_HOME || path.join(home, '.codex'), path.join(project, '.codex')]
    // shortcut: any profile's provider counts, whichever profile the run takes, use a TOML parser if that lets too much pass.
    .some((dir) => from(path.join(dir, 'config.toml'), (text) => /^\s*(?:[\w."'-]+\.)?["']?model_provider["']?\s*=\s*["'](?!openai["'])/m.test(text)))) return true;
  const has = (name) => sources.some((source) => String(source?.[name] ?? '').trim());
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
