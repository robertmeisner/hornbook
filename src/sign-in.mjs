// The stop before a launch whose AI program says it is signed out (DH-3065). Only that program's own answer stops: a key,
// a missing program, a timeout or an answer nobody can read lets the launch go on, and it then speaks for itself.
import { claudeLoginCommand } from './claude-config.mjs';
import { onDeepseek } from './models.mjs';
import { codexSignedIn, PROBE_TIMEOUT_MS } from './profile-status.mjs';
import { run as runCommand } from './util.mjs';

export const SIGN_IN_FIRST = 'Sign in first:';

const PROGRAMS = {
  claude: { name: 'Claude Code', status: ['auth', 'status'], keys: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'],
    login: (folder) => (folder ? claudeLoginCommand(folder) : 'claude auth login'),
    read: (res) => { try { return JSON.parse(res.stdout)?.loggedIn ?? null; } catch { return null; } } },
  codex: { name: 'Codex', status: ['login', 'status'], keys: ['CODEX_API_KEY', 'OPENAI_API_KEY'], login: () => 'codex login', read: codexSignedIn },
};

// What the program says of its own sign-in: true, false, or null when it gave no readable answer.
export function signedIn(provider, env, run = runCommand) {
  const { status, read } = PROGRAMS[provider];
  const res = run(provider, status, { allowFail: true, env, timeout: PROBE_TIMEOUT_MS });
  return res.status === null || res.status === undefined || res.error ? null : read(res);
}

// null, or { message, command } naming the sign-in of every program these steps use that says it is signed out. `folder`
// is the Claude config folder when it is not the default one; `profile` is a provider profile, whose accounts are checked
// where it is chosen; `signedOut` are answers already read. HB_TEST_SIGN_IN keeps the launch tests, which run in an empty
// home, from asking the machine's own programs; a test of this stop clears it.
export function signInStop(steps, { env = process.env, run, profile = false, folder = null, signedOut } = {}) {
  if (profile || env.HB_TEST_SIGN_IN) return null;
  const out = Object.keys(PROGRAMS).filter((provider) => steps.some((s) => s.provider === provider && !s.key && !onDeepseek(s))
    && !PROGRAMS[provider].keys.some((key) => env[key]?.trim())
    && (signedOut ? signedOut.includes(provider) : signedIn(provider, env, run) === false));
  if (!out.length) return null;
  const command = out.map((p) => PROGRAMS[p].login(folder)).join(', then ');
  return { command, message: `${SIGN_IN_FIRST} ${out.map((p) => PROGRAMS[p].name).join(' and ')} ${out.length > 1 ? 'are' : 'is'} signed out; run ${command}, then run this again. Nothing launched.` };
}

// The sign-in command a stop's message names, for the screens that repeat it.
export const signInCommand = (text) => /; run (.+?), then run this again/.exec(String(text))?.[1] ?? 'hb doctor --all';
