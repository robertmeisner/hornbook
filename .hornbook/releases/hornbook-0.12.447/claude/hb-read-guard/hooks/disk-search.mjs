// DH-1987: refuses a Bash find from the root folder without -xdev or -mount, which crosses into mounted drives (/mnt/c under
// WSL) and can hold a workflow step open long after its answer. hooks.json runs it only for commands holding `find `. It exits 0
// on every path and prints nothing for any other command, so malformed input never blocks.
import { readFileSync } from 'node:fs';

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

// True when one simple command is a find that starts at / without -xdev or -mount.
function rootFind(words) {
  let i = 0;
  while (/^\w+=/.test(words[i] ?? '')) i++;
  if (/^(hb-)?rtk$/.test(words[i] ?? '')) i += words[i + 1] === 'proxy' ? 2 : 1;
  if (!/(^|\/)find$/.test(words[i] ?? '')) return false;
  const args = words.slice(i + 1);
  if (args.includes('-xdev') || args.includes('-mount')) return false;
  let j = 0;
  while (/^-([HLP]|O\d|D)$/.test(args[j] ?? '')) j += args[j] === '-D' ? 2 : 1;
  for (; j < args.length && !/^[-(!]/.test(args[j]); j++) if (/^\/+$/.test(args[j])) return true;
  return false;
}

try {
  const command = JSON.parse(readFileSync(0, 'utf8'))?.tool_input?.command;
  if (typeof command === 'string' && commands(command).some(rootFind)) {
    const permissionDecisionReason = 'hb: refused, because `find /` searches every mounted drive (under WSL the whole Windows disk at /mnt/c) and can hold this step open long after your answer. Name the folder you mean, for example `find . -name x` or `find /usr -name x`, or stay on this disk with `find / -xdev -name x`.';
    process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason } })}\n`);
  }
} catch {
  // Malformed input never blocks a command.
}
