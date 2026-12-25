// How long a read from a remote waits while nothing comes (DH-2982). One place for every transfer hb reads with; pushes
// are left to git. Nothing is written to the person's Git settings: the limits go with the one git process, and a limit
// the person set stays.
import { fileURLToPath } from 'node:url';
import { scriptEnv } from './process-tree.mjs';

// Four tries of 12 s and the 7 s between them (NET_RETRY_MS) keep one command's wait within a minute.
export const SILENT_SECONDS = 12;
const WATCH = fileURLToPath(new URL('./remote-watch.mjs', import.meta.url));
export const isRemoteRead = (args) => ['fetch', 'ls-remote'].includes(args[0]);
const secondsIn = (env) => (Number(env.GIT_HTTP_LOW_SPEED_TIME) > 0 ? Number(env.GIT_HTTP_LOW_SPEED_TIME) : SILENT_SECONDS);

// The settings these limits depend on, for git config --get-regexp.
export const LIMIT_KEYS = 'core\\.sshcommand|ssh\\.variant|http\\.(.*\\.)?lowspeed(limit|time)|remote\\..*\\.url|url\\..*\\.insteadof';

// The person's ssh command with limits for a connection that is not answered and for one that went dead, or undefined
// when it is not OpenSSH. The first value of an option counts for ssh, so options already in the command win.
// shortcut: a program named by GIT_SSH alone or behind a wrapper gets no limit; add one when somebody uses that.
function sshCommand(env, setting) {
  const command = env.GIT_SSH_COMMAND || setting('core.sshcommand') || (env.GIT_SSH ? '' : 'ssh');
  const variant = env.GIT_SSH_VARIANT || setting('ssh.variant') || 'auto';
  const [, ...names] = /^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command) ?? [];
  const program = names.find(Boolean)?.split(/[\\/]/).at(-1) ?? '';
  if (!/^ssh(\.exe)?$/i.test(program) || !['auto', 'ssh'].includes(variant)) return undefined;
  const seconds = secondsIn(env);
  return `${command} -o ConnectTimeout=${seconds} -o ServerAliveInterval=${Math.ceil(seconds / 3)} -o ServerAliveCountMax=3`;
}

// The environment of one read. `entries` are the [key, value] settings LIMIT_KEYS names. git ends an HTTP answer that
// sends less than 1 byte a second for the whole time, so a slow transfer that moves is never ended.
export function limitedEnv(env, entries) {
  const setting = (key) => entries.findLast(([name]) => name === key)?.[1];
  const own = entries.some(([key]) => /^http\..*lowspeed(limit|time)$/.test(key));
  const ssh = sshCommand(env, setting);
  return {
    ...env,
    ...(!own && { GIT_HTTP_LOW_SPEED_LIMIT: env.GIT_HTTP_LOW_SPEED_LIMIT ?? '1', GIT_HTTP_LOW_SPEED_TIME: env.GIT_HTTP_LOW_SPEED_TIME ?? String(SILENT_SECONDS) }),
    ...(ssh && { GIT_SSH_COMMAND: ssh }),
  };
}

// git's own limit starts with the first request: a connection over HTTP that is never made, or whose encryption never
// starts, holds git for minutes. Such a read runs under remote-watch.mjs. A person's own curl trace goes on without it.
export function watchedGit(args, env, entries) {
  const overHttp = args.some((arg) => /^https?:/i.test(arg))
    || entries.some(([key, value]) => (/^remote\..*\.url$/.test(key) && /^https?:/i.test(value ?? '')) || /^url\.https?:.*\.insteadof$/i.test(key));
  const traced = !['', '0', 'false', undefined].includes(env.GIT_TRACE_CURL?.toLowerCase()) || env.GIT_CURL_VERBOSE !== undefined;
  return overHttp && !traced ? { command: process.execPath, args: [WATCH, String(secondsIn(env)), ...args], env: scriptEnv(env) } : { command: 'git', args, env };
}
