// How long a read from a remote waits while nothing comes (DH-2982). One place for every transfer hb reads with; pushes
// are left to git. Nothing is written to the person's Git settings: the limits go with the one git process, and a limit
// the person set stays.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptEnv } from './process-tree.mjs';

// For a connection that is not made: four tries of 12 s and the 7 s between them (NET_RETRY_MS) keep one command's wait
// within a minute. A server that took the request may still prepare its answer, so it gets five times that, once.
export const SILENT_SECONDS = 12;
const ANSWER_TIMES = 5;
const beside = fileURLToPath(new URL('./remote-watch.mjs', import.meta.url));
// A Bun-compiled hb has its scripts in the folder that holds the binary (src/identity.mjs).
const WATCH = fs.existsSync(beside) ? beside : path.join(path.dirname(process.execPath), 'components/backlog/lib/remote-watch.mjs');
export const isRemoteRead = (args) => ['fetch', 'ls-remote'].includes(args[0]);
const secondsIn = (env) => (Number(env.GIT_HTTP_LOW_SPEED_TIME) > 0 ? Math.ceil(Number(env.GIT_HTTP_LOW_SPEED_TIME)) : SILENT_SECONDS);

// The settings these limits depend on, for git config --get-regexp.
export const LIMIT_KEYS = 'core\\.sshcommand|ssh\\.variant|http\\.(.*\\.)?lowspeed(limit|time)|remote\\..*\\.url|url\\..*\\.insteadof';

// The person's ssh command as a shell function that adds limits for a connection that is not answered and for one that
// went dead, or undefined when it is not OpenSSH. An option on ssh's command line wins over the person's ssh
// configuration, so `ssh -G`, which prints the settings of this one connection, is asked first which of them are unset.
// With HB_NO_QUESTIONS ssh asks nothing (src/ui-fetch-child.mjs).
// shortcut: a program named by GIT_SSH alone or behind a wrapper gets no limit; add one when somebody uses that.
function sshCommand(env, setting) {
  const command = env.GIT_SSH_COMMAND || setting('core.sshcommand') || (env.GIT_SSH ? '' : 'ssh');
  const variant = env.GIT_SSH_VARIANT || setting('ssh.variant') || 'auto';
  const [, ...names] = /^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command) ?? [];
  const program = names.find(Boolean)?.split(/[\\/]/).at(-1) ?? '';
  if (!/^ssh(\.exe)?$/i.test(program) || !['auto', 'ssh'].includes(variant)) return undefined;
  const seconds = secondsIn(env);
  return `hb_ssh() { set_by_person=$(${command} -G "$@" 2>/dev/null </dev/null); `
    + `case $set_by_person in *"connecttimeout none"*) set -- -o ConnectTimeout=${seconds} "$@";; esac; `
    + `case $set_by_person in *"serveraliveinterval 0"*) set -- -o ServerAliveInterval=${Math.ceil(seconds / 3)} -o ServerAliveCountMax=3 "$@";; esac; `
    + `${command} ${env.HB_NO_QUESTIONS ? '-o BatchMode=yes ' : ''}"$@"; }; hb_ssh`;
}

// The environment of one read. `entries` are the [key, value] settings LIMIT_KEYS names.
export function limitedEnv(env, entries) {
  const ssh = sshCommand(env, (key) => entries.findLast(([name]) => name === key)?.[1]);
  // git would start ssh once more to find out which program the function is.
  return ssh ? { ...env, GIT_SSH_COMMAND: ssh, GIT_SSH_VARIANT: 'ssh' } : env;
}

// git's own low-speed limit does not see a connection that is never made, and takes the few bytes of a server that is
// still preparing its answer for silence. So a read over HTTP runs under remote-watch.mjs, and git's limit is left to the
// person: one set in the Git settings counts from the request on, in place of hb's. A person's own curl trace goes on
// without the watch.
export function watchedGit(args, env, entries) {
  const overHttp = args.some((arg) => /^https?:/i.test(arg))
    || entries.some(([key, value]) => (/^remote\..*\.url$/.test(key) && /^https?:/i.test(value ?? '')) || /^url\.https?:.*\.insteadof$/i.test(key));
  const traced = !['', '0', 'false', undefined].includes(env.GIT_TRACE_CURL?.toLowerCase()) || env.GIT_CURL_VERBOSE !== undefined;
  if (!overHttp || traced) return { command: 'git', args, env };
  const own = entries.some(([key]) => /^http\..*lowspeedtime$/.test(key)), seconds = secondsIn(env);
  return { command: process.execPath, args: [WATCH, String(seconds), String(own ? 0 : seconds * ANSWER_TIMES), ...args], env: scriptEnv(env) };
}
