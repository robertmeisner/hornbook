import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';

const END = 'If the person asked for this exact command, they run it in their own shell.';
const REASON = {
  process: `Refused: this ends a process by name or pattern. End a process you started, by the pid you got when you started it. ${END}`,
  git: `Refused: this rewrites git state. Add and remove only your own worktree, never prune, push without force or deletion, and delete your own branch with git branch -d. ${END}`,
  delete: `Refused: this deletes recursively outside task scratch. Remove the exact files you created one at a time, or keep scratch work in a folder whose name starts with hb- under the system temporary folder and delete recursively only there. ${END}`,
};

const WIN = process.platform === 'win32';
const SEP = WIN ? '\\' : '/';
const BAD = /[;&|<>`$*?[\]]/;
const DELETE = new Set(['rm', 'ri', 'rd', 'rmdir', 'del', 'erase', 'remove-item']);
const SHORT = new Set('firRvId'); // rm's short option letters; a cluster such as -rf is -r and -f
const GIT_VALUE = /^(-[Cc]|--git-dir|--work-tree|--namespace|--exec-path|--super-prefix|--config-env|--attr-source)$/i;

const name = (t) => t.toLowerCase().replace(/\.exe$/, '');
const short = (t) => (/^-[^-]/.test(t) ? t.slice(1) : '');

// Splits into commands on &&, ||, ;, &, |, newlines, parentheses and backticks outside quotes. Quotes are removed from
// tokens, and each quoted text is parsed as commands too, so a wrapped command is seen. The whole text is searched, so a
// quoted mention of a refused name is refused as well.
function commands(text) {
  const out = [];
  const quoted = [];
  let tokens = [];
  let token = '';
  let started = false;
  const endToken = () => {
    if (started) tokens.push(token);
    token = '';
    started = false;
  };
  const endCommand = () => {
    endToken();
    if (tokens.length) out.push(tokens);
    tokens = [];
  };
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '"' || c === "'") {
      const end = text.indexOf(c, i + 1);
      const inner = text.slice(i + 1, end < 0 ? text.length : end);
      quoted.push(inner);
      token += inner;
      started = true;
      i = end < 0 ? text.length : end + 1;
    } else if (';&|()\n`'.includes(c)) {
      endCommand();
      i++;
    } else if (/\s/.test(c)) {
      endToken();
      i++;
    } else {
      token += c;
      started = true;
      i++;
    }
  }
  endCommand();
  for (const inner of quoted) out.push(...commands(inner));
  return out;
}

function endsProcess(tokens) {
  const names = tokens.map(name);
  if (names.includes('pkill') || names.includes('killall')) return true;
  if (names.includes('taskkill') && tokens.some((t) => /^[-/](im|fi)$/i.test(t))) return true;
  return names.includes('stop-process') && !tokens.some((t) => /^-id(:|=|$)/i.test(t));
}

function changesGit(tokens) {
  const at = tokens.findIndex((t) => name(t) === 'git');
  if (at < 0) return false;
  let sub = '';
  let after = tokens.length;
  for (let j = at + 1; j < tokens.length; j++) {
    const t = tokens[j];
    if (t.startsWith('-')) {
      if (GIT_VALUE.test(t)) j++; // an option value such as the dir after -C must not hide the subcommand
      continue;
    }
    sub = t.toLowerCase();
    after = j + 1;
    break;
  }
  const args = tokens.slice(after);
  if (sub === 'worktree') return args.find((t) => !t.startsWith('-'))?.toLowerCase() === 'prune';
  if (sub === 'push') {
    return args.some((t) => /^--(force|force-with-lease|force-if-includes|mirror|delete)(=|$)/.test(t)
      || /[fd]/.test(short(t))
      || (!t.startsWith('-') && /^[+:]/.test(t)));
  }
  if (sub === 'branch') {
    const deletion = args.some((t) => /^--delete(=|$)/.test(t) || short(t).includes('d'));
    const force = args.some((t) => /^--force(=|$)/.test(t) || short(t).includes('f'));
    return args.some((t) => short(t).includes('D')) || (deletion && force);
  }
  return false;
}

function recursiveOption(t) {
  const low = t.toLowerCase();
  if (low === '--recursive' || low === '/s') return true;
  if (!t.startsWith('-') || t.startsWith('--')) return false;
  const body = low.slice(1);
  if (body && 'recurse'.startsWith(body)) return true; // PowerShell -Recurse and any shorter prefix, -R included
  return /[rR]/.test(body) && [...body].every((c) => SHORT.has(c));
}

function absolute(p) {
  if (WIN) {
    if (/^[A-Za-z]:[\\/]/.test(p)) return p.replace(/\//g, '\\');
    if (/^\/[A-Za-z]\//.test(p)) return `${p[1].toUpperCase()}:${p.slice(2)}`.replace(/\//g, '\\');
    return null;
  }
  return p.startsWith('/') ? p : null;
}

const tidy = (p) => p.replace(WIN ? /[\\/]+/g : /\/+/g, SEP);

function insideScratch(operand) {
  if (BAD.test(operand)) return false;
  const abs = absolute(operand);
  if (abs == null) return false;
  const p = tidy(abs);
  if (p.split(/[\\/]+/).some((s) => s === '.' || s === '..')) return false;
  const temp = tidy(realpathSync.native(tmpdir()));
  const lower = WIN ? (s) => s.toLowerCase() : (s) => s;
  if (lower(p) === lower(temp)) return false;
  const prefix = temp.endsWith(SEP) ? temp : temp + SEP;
  if (!lower(p).startsWith(lower(prefix))) return false;
  const parts = p.slice(prefix.length).split(/[\\/]+/).filter(Boolean);
  if (!parts.length || !/^hb-/i.test(parts[0])) return false;
  // Check every existing component as written; a link or junction anywhere in the path refuses it.
  let current = prefix;
  for (let k = 0; k < parts.length; k++) {
    current += parts[k];
    let stat;
    try {
      stat = lstatSync(current);
    } catch {
      break;
    }
    if (stat.isSymbolicLink() || (k === 0 && !stat.isDirectory())) return false;
    current += SEP;
  }
  return true;
}

function deletesRecursively(tokens) {
  for (let i = 0; i < tokens.length; i++) {
    if (!DELETE.has(name(tokens[i]))) continue;
    const rest = tokens.slice(i + 1);
    if (!rest.some(recursiveOption)) continue;
    const operands = rest.filter((t) => !t.startsWith('-') && !/^\/[A-Za-z]$/.test(t));
    if (!operands.length || !operands.every(insideScratch)) return true;
  }
  return false;
}

function refused(text) {
  for (const tokens of commands(text)) {
    if (endsProcess(tokens)) return REASON.process;
    if (changesGit(tokens)) return REASON.git;
    if (deletesRecursively(tokens)) return REASON.delete;
  }
  return null;
}

// Fails open: a guard error must never stop the agent from running a command.
try {
  const { tool_input: input = {} } = JSON.parse(readFileSync(0, 'utf8'));
  const command = input?.command;
  if (typeof command === 'string') {
    const reason = refused(command);
    if (reason) {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
      }));
    }
  }
} catch {}
