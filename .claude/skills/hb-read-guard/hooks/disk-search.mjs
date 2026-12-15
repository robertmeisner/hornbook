// DH-1987: refuses a Bash find from the root folder, which crosses into mounted drives (/mnt/c under WSL) and can hold a workflow
// step open long after its answer. DH-2207: also refuses one from the home folder or a folder above it, -xdev or not, which reads
// every project and run record on the machine. DH-2211: a find from / reads the home folder too, so -xdev or -mount no longer lets
// it through. hooks.json runs it only for commands holding `find `. It exits 0 on every path and prints nothing for any other
// command, so malformed input never blocks.
import { readFileSync } from 'node:fs';
import path from 'node:path';

// The words of each simple command, splitting on unquoted ; & | ( ) and newlines; quoted text stays inside one word.
// shortcut: so a find inside $(...) or on its own line of a here-document is refused too; one inside backticks or after a
// shell word such as do, then or timeout runs. Parse more of the shell only if such a search shows up in run logs.
function commands(text) {
  const out = [[]];
  let word = null;
  let quote = '';
  const end = () => { if (word !== null) out.at(-1).push(word); word = null; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) { if (ch === quote) quote = ''; else word += ch; }
    else if (ch === "'" || ch === '"') { quote = ch; word ??= ''; }
    else if (ch === '\\') { word = (word ?? '') + (text[++i] ?? ''); }
    else if (/\s/.test(ch) && ch !== '\n') end();
    else if (/[;&|()\n]/.test(ch)) { end(); out.push([]); }
    else word = (word ?? '') + ch;
  }
  end();
  return out;
}

const root = (project) => `hb: refused, because a find from the top of the disk reads your whole home folder, every project and run record on this machine, -xdev or not, and without it every mounted drive too (under WSL the whole Windows disk at /mnt/c), so it can hold this step open long after your answer. Name the folder you mean, for example \`find ${project} -name x\`, a system folder such as \`find /usr -name x\`, or a folder below your home folder.`;
const clean = (p) => path.posix.normalize(p).replace(/(.)\/+$/, '$1');
const HOME = clean(process.env.HOME || '/');

// True when a find start folder, with ~, $HOME or ${HOME} expanded, is the home folder or a folder above it other than /.
// shortcut: a relative start such as `..` is not resolved; resolve it against cwd if such a search shows up in run logs.
function aboveHome(start) {
  const p = clean(start.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, HOME));
  return HOME !== '/' && p.startsWith('/') && p !== '/' && (p === HOME || HOME.startsWith(`${p}/`));
}

// The refusal for one simple command when it is a find from /, or from the home folder or above it, -xdev or not.
function refusal(words, project) {
  let i = 0;
  while (/^\w+=/.test(words[i] ?? '')) i++;
  if (/^(hb-)?rtk$/.test(words[i] ?? '')) i += words[i + 1] === 'proxy' ? 2 : 1;
  if (!/(^|\/)find$/.test(words[i] ?? '')) return '';
  const args = words.slice(i + 1);
  let j = 0;
  while (/^-([HLP]|O\d|D)$/.test(args[j] ?? '')) j += args[j] === '-D' ? 2 : 1;
  for (; j < args.length && !/^[-(!]/.test(args[j]); j++) {
    if (clean(args[j]) === '/') return root(project);
    if (aboveHome(args[j])) return `hb: refused, because \`find ${args[j]}\` reads your whole home folder, every project, build folder and run record on this machine, and keeps the disk busy for minutes, -xdev or not. Search inside the project instead, for example \`find ${project} -name x\`, or name a folder below your home folder.`;
  }
  return '';
}

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const command = input?.tool_input?.command;
  const project = typeof input.cwd === 'string' ? input.cwd : process.cwd();
  const permissionDecisionReason = typeof command === 'string' && commands(command).map((w) => refusal(w, project)).find(Boolean);
  if (permissionDecisionReason) {
    process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason } })}\n`);
  }
} catch {
  // Malformed input never blocks a command.
}
