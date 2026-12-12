// DH-1349: warns a Claude session that starts the whole test suite by hand. Lane checks run as hb subprocesses, never through a
// Bash tool call, so a whole-suite Bash call is outside a lane. The warning only informs: it prints PreToolUse additionalContext.
// DH-1987: the one refusal is a find from the root folder without -xdev or -mount, which crosses into mounted drives (/mnt/c
// under WSL) and can hold a step open long after its answer. The hook exits 0 on every path; malformed input never blocks.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// The built-in whole-suite forms: the base command with nothing after it but options (no file argument).
const BUILT_IN = /^(npm (run )?test|pnpm test|yarn test|npx (jest|vitest))( -\S*)*$/;

// The words of each simple command, splitting on unquoted ; & | ( ) and newlines; quoted text stays inside one word.
// shortcut: no $(...), backtick or here-document parsing; a find inside those runs as before.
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

// The nearest hornbook.json from the call's folder upward, or null.
function manifest(dir) {
  for (let at = resolve(dir), up; ; at = up) {
    try { return JSON.parse(readFileSync(join(at, 'hornbook.json'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') return null; }
    if ((up = dirname(at)) === at) return null;
  }
}

try {
  const call = JSON.parse(readFileSync(0, 'utf8'));
  const command = call?.tool_input?.command;
  if (typeof command === 'string' && commands(command).some(rootFind)) {
    const permissionDecisionReason = 'hb: refused, because `find /` searches every mounted drive (under WSL the whole Windows disk at /mnt/c) and can hold this step open long after your answer. Name the folder you mean, for example `find . -name x` or `find /usr -name x`, or stay on this disk with `find / -xdev -name x`.';
    process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason } })}\n`);
  } else if (typeof command === 'string') {
    const text = command.trim();
    const m = manifest(typeof call.cwd === 'string' ? call.cwd : process.cwd());
    const configured = [m?.checkTiers?.full, m?.checks].flatMap((c) => (c && typeof c === 'object' ? Object.values(c) : []));
    if (BUILT_IN.test(text.replace(/\s+/g, ' ')) || configured.some((c) => typeof c === 'string' && c.trim() === text)) {
      const single = Array.isArray(m?.checkTiers?.singleTest) ? m.checkTiers.singleTest.join(' ').replace('{test}', '<file>') : 'npm test -- <file>';
      const additionalContext = `hb: this starts the whole test suite. Only the landing lane runs the whole suite; a task's named test files are enough. Run them with the project's singleTest form (checkTiers.singleTest in hornbook.json): \`${single}\`. This is a warning only; the command runs.`;
      process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext } })}\n`);
    }
  }
} catch { /* empty or malformed input: a hook never blocks a command */ }
