// DH-1349: warns a Claude session that starts the whole test suite by hand. Lane checks run as hb subprocesses, never through a
// Bash tool call, so a whole-suite Bash call is outside a lane. The hook only informs: it prints PreToolUse additionalContext
// and exits 0 on every path, so it never blocks or delays a command.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// The built-in whole-suite forms: the base command with nothing after it but options (no file argument).
const BUILT_IN = /^(npm (run )?test|pnpm test|yarn test|npx (jest|vitest))( -\S*)*$/;

// `hb slot` in front of a command (DH-2867) starts the same command.
const SLOT = /^(node )?(\S*[\\/])?hb(\.mjs)?\s+slot(\s+--short)?(\s+--)?\s+/;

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
  if (typeof command === 'string') {
    const text = command.trim().replace(SLOT, '');
    const m = manifest(typeof call.cwd === 'string' ? call.cwd : process.cwd());
    const configured = [m?.checkTiers?.full, m?.checks].flatMap((c) => (c && typeof c === 'object' ? Object.values(c) : []));
    if (BUILT_IN.test(text.replace(/\s+/g, ' ')) || configured.some((c) => typeof c === 'string' && c.trim() === text)) {
      const single = Array.isArray(m?.checkTiers?.singleTest) ? m.checkTiers.singleTest.join(' ').replace('{test}', '<file>') : 'npm test -- <file>';
      const additionalContext = `hb: this starts the whole test suite. Only the landing lane runs the whole suite; a task's named test files are enough. Run them with the project's singleTest form (checkTiers.singleTest in hornbook.json): \`${single}\`, with \`hb slot --short --\` in front so that the run waits for a free place, unless the test command waits by itself. This is a warning only; the command runs.`;
      process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext } })}\n`);
    }
  }
} catch { /* empty or malformed input: a hook never blocks a command */ }
