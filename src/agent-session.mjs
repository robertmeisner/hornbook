import fs from 'node:fs';
import path from 'node:path';
import tty from 'node:tty';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { git, sha256 } from './util.mjs';

// HB_PROC_ROOT and HB_PROC_START point the process walk at a fake tree; they count only under the test runner.
export const testRun = (env) => !!env.NODE_TEST_CONTEXT;

// The value a workflow run gives HB_READONLY: the project's origin URL, or 1 without one, or on a private workflow route
// `hb-workflow:<route key>` (src/archon.mjs, readOnlyValue).
// Only that value exempts a command: anything else would skip the gates while the task script still writes.
export function workflowStep(project, env = process.env) {
  if (!env.HB_READONLY) return false;
  // A private route's run names the route by its opaque identity; only the route this project resolves exempts.
  if (env.HB_READONLY.startsWith('hb-workflow:')) {
    try { return env.HB_READONLY === `hb-workflow:${resolveWorkflowRoute(project, workflowConfig(project, routeGit), routeGit).key}`; } catch { return false; }
  }
  const origin = git(project, 'remote', 'get-url', 'origin');
  const url = origin.ok ? origin.stdout.trim() : '';
  return url ? env.HB_READONLY === url || path.resolve(project, env.HB_READONLY) === path.resolve(project, url) : env.HB_READONLY === '1';
}

// A person's name on a command is the proof that a person decided, so a command from an agent session under a
// Resolve task options as the pinned task parser does, including values that look like flags.
export function personNameRefusal({ actor, command, name, session, project, env = process.env }) {
  const task = name === 'task' ? command.indexOf('task') : -1;
  let selected;
  const args = task >= 0 ? command.slice(task + 1).filter((_, i, all) => all[i - 1] !== '--project' && all[i] !== '--project') : command;
  if (task >= 0) {
    const boolean = new Set(['json', 'no-fetch', 'adopt', 'regrill', 'decline', 'dry-run', 'judge', 'short', 'help', 'full', 'no-push', 'clear', 'closed', 'all', 'drift']);
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (!a.startsWith('--') || boolean.has(a.slice(2))) continue;
      const value = args[++i];
      if (a === '--as') selected = value;
      // The public CLI accepts this spelling even though the pinned task parser does not.
      if (a.startsWith('--as=') && selected === undefined && !actor) selected = a.slice(5);
    }
  } else {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--as') selected = args[++i];
      else if (args[i].startsWith('--as=')) selected = args[i].slice(5);
    }
  }
  const effective = selected || actor;
  const viaEnv = !selected && /^human:/.test(actor ?? '');
  if (!/^human:/.test(effective ?? '') || !(session?.pid || session?.pseudo) || workflowStep(project, env)) return null;
  const arg = (a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`);
  const line = ['hb', ...command, ...(viaEnv ? ['--as', actor] : [])].map(arg).join(' ');
  return `hb: an agent session cannot act under a person's name; show the person this line to type: ${line}`;
}

// Programs between the agent and hb that do not end the walk: shells and wrappers an agent runs commands through.
const PASS = /^(?:bash|sh|dash|zsh|fish|env|timeout|rtk|sudo|nohup|xargs|script|pwsh|powershell)(?:\.exe)?$/;
const NPM = /^(?:npx|npm|npm-cli\.js|npx-cli\.js)$/;
const base = (p) => String(p ?? '').split(/[\\/]/).pop();
// The program a process runs: argv[0], or the script node runs. Only that is matched, never the rest of the command
// line, so a word such as claude or codex in an argument, a folder name or a quoted message is not an agent.
const programOf = (argv) => (/^node(?:\.exe)?$/.test(base(argv[0])) ? argv[1] ?? argv[0] : argv[0]) ?? '';
// The Claude Code desktop app runs Claude Code as a file named by its version in a remote/ccd-cli folder.
// The same rule is copied in components/core/hooks/session-start.mjs (forgetOrientation), which cannot import this file.
const isAgent = (program) => /^(?:claude|codex)(?:\.exe)?$/.test(base(program)) || /[\\/]@anthropic-ai[\\/]claude-code[\\/]|[\\/]@openai[\\/]codex[\\/]|(?:^|[\\/])remote[\\/]ccd-cli[\\/][^\\/]+$/.test(program);
// A relay that carries a command from a program elsewhere, positively identified: WSL's relay for a `wsl ... bash` that
// a Windows program started (its name Relay(<pid>), its parent's SessionLeader), or an ssh server's process for a
// session without a terminal (sshd: <user>@notty). Matched by process name, never by a command's words.
const isRelay = (p, parentName) => (/^Relay\(\d+\)$/.test(p.name) && parentName() === 'SessionLeader') || /^sshd(?:-session)?: \S+@notty\b/.test(p.argv[0] ?? '');

// A computer without a process table: the chat is known only by the id its agent program gives its commands, as a hash,
// so the id is never stored or printed. A Codex child agent shares CODEX_SESSION_ID; CODEX_THREAD_ID is its own, so it
// counts only alone. Ids of both programs count together: an agent started from the other program's chat is its own.
function unreadable({ CLAUDE_CODE_SESSION_ID: claude, CODEX_SESSION_ID: codex, CODEX_THREAD_ID: thread }) {
  const ids = claude || codex ? { claude, codex } : thread ? { thread } : null;
  return { unknown: true, ...(ids && { chat: sha256(JSON.stringify(ids)) }) };
}

// The agent session a command was called from:
// - { pid, start }: the first ancestor past shells and wrappers runs Claude Code (the terminal one or the desktop app's) or Codex;
// - { pseudo: true }: the walk passes only shells and ends at a relay, and neither stdin nor stdout is a terminal: an
//   agent elsewhere, kept per project (a lost context is not seen on this route); a command an agent started in the
//   background under the WSL relay is adopted by that relay and gets the same one;
// - null: no session found, and gate 2 does not ask: a script or test runner (its walk stops at node), a person at a
//   terminal, and a walk that reaches the top of the tree (pid 1, or 0 under docker exec) or any other program. A
//   background command whose shell has exited (nohup hb ... &) is adopted at the top, and so are system services;
// - { unknown: true }: the process tree cannot be read here. Without a process table at all (no /proc) `chat` may hold the
//   hash of the chat's id: it only carries the hb start mark, and every rule that needs a recognised process passes it by.
export function agentSession({ env = process.env, start, isTty = () => tty.isatty(0) || tty.isatty(1) } = {}) {
  const proc = (testRun(env) && env.HB_PROC_ROOT) || '/proc';
  let pid = start ?? ((testRun(env) && Number(env.HB_PROC_START)) || process.ppid);
  if (!fs.existsSync(proc === '/proc' ? '/proc/self' : proc)) return unreadable(env);
  const read = (at) => {
    const stat = fs.readFileSync(path.join(proc, String(at), 'stat'), 'utf8');
    return {
      argv: fs.readFileSync(path.join(proc, String(at), 'cmdline'), 'utf8').split('\0').filter(Boolean),
      name: stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')),
      fields: stat.slice(stat.lastIndexOf(') ') + 2).split(' '),
    };
  };
  for (let i = 0; i < 32 && pid > 1; i++) {
    let p;
    try { p = read(pid); } catch { return { unknown: true }; }
    const program = programOf(p.argv);
    // The pass list first: a shell whose command text names an agent is still only a shell.
    if (PASS.test(base(p.argv[0])) || NPM.test(base(program))) { pid = Number(p.fields[1]); continue; }
    if (isAgent(program)) return { pid, start: p.fields[19] ?? '0' };
    if (isRelay(p, () => { try { return read(p.fields[1]).name; } catch { return null; } })) return isTty() ? null : { pseudo: true };
    return null;
  }
  return null;
}
