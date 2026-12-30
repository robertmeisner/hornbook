// Starts the one agent of a first look: the program, model and account of the run's review step, at low effort, without tools,
// in an empty folder, with an environment that names neither the project nor the run. Its whole assignment is one message.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WINDOWS = process.platform === 'win32';
const PROGRAMS = { claude: { variable: 'CLAUDE_BIN_PATH', called: 'Claude Code' }, codex: { variable: 'CODEX_BIN_PATH', called: 'Codex' } };

// The variables an agent gets: what any program needs on this machine, and the account variables of its own provider.
const MACHINE = /^(?:PATH|PATHEXT|HOME|USER|LOGNAME|USERNAME|USERDOMAIN|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|SHELL|LANG|LANGUAGE|TZ|LC_\w+|NODE_EXTRA_CA_CERTS|SSL_CERT_(?:FILE|DIR)|(?:HTTPS?|ALL|NO)_PROXY|XDG_\w+|DBUS_SESSION_BUS_ADDRESS|__CF_USER_TEXT_ENCODING)$/i;
const ACCOUNT = {
  claude: /^(?:CLAUDE_CONFIG_DIR|ANTHROPIC_\w+|CLAUDE_API_KEY|CLAUDE_CODE_(?:OAUTH_TOKEN|USE_\w+|SKIP_\w+_AUTH|GIT_BASH_PATH))$/i,
  codex: /^(?:CODEX_HOME|CODEX_API_KEY|CODEX_CA_CERTIFICATE|OPENAI_\w+)$/i,
};
// A cloud's own settings are the account only where the review is switched to that cloud. Elsewhere they belong to other work
// on this machine and stay out.
// shortcut: a cloud switched on only in Claude Code's own settings file is not seen; read that file when one is met.
const CLOUDS = [[/^AWS_\w+$/i, /^CLAUDE_CODE_USE_\w*(?:BEDROCK|AWS|MANTLE)/i], [/^(?:GOOGLE_\w+|GCLOUD_\w+|CLOUD_ML_REGION|VERTEX_\w+)$/i, /^CLAUDE_CODE_USE_\w*VERTEX/i]];
const accountOf = (provider, env) => {
  const on = Object.entries(env).filter(([, value]) => value && !/^(?:0|false|no|off)$/i.test(value)).map(([name]) => name);
  const clouds = provider === 'claude' ? CLOUDS.filter(([, uses]) => on.some((name) => uses.test(name))).map(([settings]) => settings) : [];
  return (name) => [ACCOUNT[provider], ...clouds].some((settings) => settings.test(name));
};
// hb's agent pool reads these before it starts the program, and hands none of them on. The pool's folder lies inside the
// project's git folder, so they go only to the pool's own launcher (src/node-env.mjs names it), never to the program itself.
const POOL = /^HB_AGENT_POOL(?:_DIR|_WORKFLOW|_FAST_LANE|_ECONOMY|_FIRST_OUTPUT_MS)?$/;
const POOL_LAUNCHER = /^hb-agent-(?:claude|codex)-/;
// What hb or the person switched off for the agent's program: updating itself, sending reports and answering with another model.
const SWITCHED_OFF = /^(?:DISABLE_(?:AUTOUPDATER|TELEMETRY|ERROR_REPORTING|BUG_COMMAND|FEEDBACK_COMMAND)|DO_NOT_TRACK|CLAUDE_CODE_DISABLE_(?:NONESSENTIAL_TRAFFIC|REFUSAL_FALLBACK))$/i;

const inside = (folder, file) => { const to = path.relative(folder, file); return !to || (!to.startsWith('..') && !path.isAbsolute(to)); };

// A pattern for `folder` in each way a program may print it: with either slash, and with its characters percent-encoded, as a
// file address has them.
const spellings = (folder) => [...folder].map((c) => {
  if (/[\\/]/.test(c)) return '(?:\\\\{1,2}|/|%2F|%5C)';
  if (/[a-z0-9]/i.test(c)) return c;
  return `(?:${c.codePointAt(0) < 128 ? `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}` : c}|${[...Buffer.from(c)].map((b) => `%${b.toString(16).padStart(2, '0')}`).join('')})`;
}).join('');

// `text` without the names of the folders, the longest first. Only a whole path counts: /app is neither in src/app nor in
// /apple, and a web address is left as it is. A letter before the path belongs to it, except in -I/app and in a written \n.
export function withoutFolders(text, folders) {
  const paths = [...folders].sort((a, b) => b.length - a.length).map(spellings).join('|');
  if (!paths) return text;
  const whole = `(?:(?<![\\p{L}\\p{N}_.~+%@})\\]*$-][\\\\/]*)|(?<=(?:^|\\s)-\\w|\\\\[nrt]))(?:${paths})(?!\\.*(?:[\\p{L}\\p{N}_~+@-]|%(?!2F|5C)[0-9a-f]{2}))`;
  return text.replace(new RegExp(`(?:https?|wss?)://[^\\s"'<>]+|${whole}`, 'giu'), (found) => (/^(?:https?|wss?):\/\//i.test(found) ? found : '…'));
}

// Whether a setting names one of the folders or something inside it. A path that is there counts by its place.
const names = (value, folders) => (path.isAbsolute(value) && fs.existsSync(value) ? folders.some((folder) => inside(folder, value)) : withoutFolders(value, folders) !== value);

// `env` for the agent's program `file`. `hidden` are the folders no value may name, `tmp` its own temporary folder. Returns
// { env }, or { reason } when the account of the review can only be reached through such a folder: without that setting the
// program would quietly take another account. A log is no account.
function agentEnv(provider, file, env, hidden, tmp) {
  const pooled = POOL_LAUNCHER.test(path.basename(file));
  const ofAccount = accountOf(provider, env), out = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const account = /^(?:HOME|USERPROFILE)$/i.test(name) || (ofAccount(name) && !/_LOG$/i.test(name));
    if (/^PATH$/i.test(name)) out[name] = value.split(path.delimiter).filter((dir) => dir && !hidden.some((folder) => inside(folder, dir))).join(path.delimiter);
    else if (pooled && POOL.test(name)) out[name] = value;
    else if (/^(?:CLAUDE_CONFIG_DIR|CODEX_HOME)$/.test(name) && account && value && !path.isAbsolute(value)) return { reason: `${name} names the review's account by a path that only leads there from the project` };
    else if (!(account || MACHINE.test(name) || ofAccount(name) || SWITCHED_OFF.test(name))) continue;
    else if (!names(value, hidden)) out[name] = value;
    else if (account) return { reason: `${name} names a folder of the project or the run for the review's account, and a first look may know neither` };
  }
  return { env: { ...out, TMPDIR: tmp, TMP: tmp, TEMP: tmp } };
}

// The program the review runs: the one the run names, for Claude Code the one its installer puts into the person's home, else
// the one on PATH.
function programOf(provider, env) {
  const { variable } = PROGRAMS[provider];
  const isFile = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile();
  if (env[variable]) return isFile(env[variable]) ? env[variable] : null;
  const own = path.join((WINDOWS ? env.USERPROFILE : env.HOME) || os.homedir(), '.local', 'bin', `claude${WINDOWS ? '.exe' : ''}`);
  if (provider === 'claude' && isFile(own)) return own;
  const dirs = Object.entries(env).find(([name]) => /^PATH$/i.test(name))?.[1].split(path.delimiter) ?? [];
  return dirs.filter(Boolean).map((dir) => path.join(dir, provider + (WINDOWS ? '.exe' : ''))).find(isFile) ?? null;
}

const SYSTEM = 'You see one finished result for the first time and say in plain words how you understand it. You have no tools and need none: everything there is to see is in the message.';

// Codex has no switch for all of its tools, so each feature that brings one is named, as far as the installed version knows it.
const CODEX_TOOLS = new Set(['shell_tool', 'unified_exec', 'view_image', 'multi_agent', 'multi_agent_v2', 'apps', 'plugins', 'remote_plugin', 'hooks', 'image_generation', 'browser_use',
  'browser_use_external', 'browser_use_full_cdp_access', 'computer_use', 'in_app_browser', 'in_app_local_automation', 'code_mode_host', 'goals', 'tool_suggest', 'sleep_tool',
  'skill_mcp_dependency_install', 'shell_snapshot', 'model_catalog_lookup', 'model_catalog_in_context', 'workspace_dependencies', 'memories']);

const claude = {
  args: (model) => ['-p', '--safe-mode', '--model', model, '--effort', 'low', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
    '--system-prompt', SYSTEM, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
  input: (text, pictures) => `${JSON.stringify({ type: 'user', message: { role: 'user', content: [
    ...pictures.map(({ file, type }) => ({ type: 'image', source: { type: 'base64', media_type: type, data: fs.readFileSync(file).toString('base64') } })),
    { type: 'text', text },
  ] } })}\n`,
  read(events) {
    const result = events.findLast((e) => e.type === 'result');
    const usage = result?.usage;
    return {
      answer: result && !result.is_error ? result.result : null,
      problem: events.some((e) => e.type === 'system' && e.subtype === 'model_fallback') ? 'the program changed to another model than the review uses'
        : result?.is_error ? result.result || result.errors?.join('; ') || result.subtype : null,
      tokens: usage && { in: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0), out: usage.output_tokens ?? 0 },
      price: result?.total_cost_usd,
    };
  },
};

const codex = {
  args: (model, pictures, off) => ['exec', ...pictures.map(({ file }) => `--image=${file}`), '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
    '--sandbox', 'read-only', '-c', 'approval_policy="never"', '--model', model, '-c', 'model_reasoning_effort="low"', '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0', '-c', 'agents.enabled=false',
    // The person's own settings are not read, and with them a switch against reports to the maker would be lost.
    '-c', 'skills.include_instructions=false', '-c', 'analytics.enabled=false', ...off.flatMap((name) => ['--disable', name]), '-'],
  input: (text) => `${SYSTEM}\n\n${text}`,
  read(events) {
    const usage = events.findLast((e) => e.type === 'turn.completed')?.usage;
    const failed = events.findLast((e) => e.type === 'turn.failed' || e.type === 'error');
    return {
      answer: usage ? events.findLast((e) => e.type === 'item.completed' && e.item?.type === 'agent_message')?.item.text : null,
      problem: usage ? null : failed?.error?.message ?? failed?.message,
      tokens: usage && { in: usage.input_tokens ?? 0, out: usage.output_tokens ?? 0 },
    };
  },
};

const lastLine = (text) => text.trim().split('\n').at(-1).trim();

// Asks the agent and returns { answer, tokens, price }, or { reason } when it gave none. `start` is the look's program starter
// (first-look-processes.mjs), `folder` the empty folder it works in, `onWaiting` hears that it waits for a place in the pool,
// `onBegun` that the program itself has begun.
export async function askAgent({ provider, model, text, pictures, start, env, hidden, folder, tmp, onWaiting = () => {}, onBegun = () => {} }) {
  const kind = { claude, codex }[provider];
  if (!kind) return { reason: `the review runs through ${provider}, which has no program of its own that hb could start for a first look` };
  const { called, variable } = PROGRAMS[provider];
  const file = programOf(provider, env);
  if (!file) return { reason: `${called} could not be started: no program found through ${variable}${provider === 'claude' ? ', in .local/bin of the home folder' : ''} or on PATH` };
  // A script is started with node, as hb's agent pool and the agent kits do.
  const [cmd, before] = /\.[cm]?js$/.test(file) ? [process.execPath, [file]] : [file, []];
  const given = agentEnv(provider, file, env, hidden, tmp);
  if (given.reason) return given;
  const options = { cwd: folder, env: given.env };
  let off = [];
  if (provider === 'codex') {
    const { code, stdout } = await start(cmd, [...before, 'features', 'list'], options);
    off = stdout.split('\n').map((line) => line.trim().split(/\s{2,}/)).filter(([name, stage, on]) => CODEX_TOOLS.has(name) && stage !== 'removed' && on === 'true').map(([name]) => name);
    if (code !== 0 || !off.length) return { reason: `${called} did not list its features, so its tools could not be switched off` };
  }
  let said = '';
  const { code, signal, error, stdout, stderr } = await start(cmd, [...before, ...kind.args(model, pictures, off)], {
    ...options, input: kind.input(text, pictures),
    onOutput: onBegun,
    onError: (d) => { said = (said + d).slice(-4000); if (said.includes('hb agent pool: waiting for')) onWaiting(); },
  });
  if (error) return { reason: `${called} could not be started: ${error.code ?? error.message}` };
  const events = stdout.split('\n').flatMap((line) => { try { const e = JSON.parse(line); return e && typeof e === 'object' ? [e] : []; } catch { return []; } });
  const { answer, problem, ...cost } = kind.read(events);
  if (problem || code !== 0) return { reason: `${called} failed: ${String(problem || lastLine(stderr) || (signal ? `ended by ${signal}` : `exit ${code}`)).slice(0, 300)}` };
  if (typeof answer !== 'string' || !answer.trim()) return { reason: `${called} gave no answer` };
  return { answer: answer.trim(), ...cost };
}
