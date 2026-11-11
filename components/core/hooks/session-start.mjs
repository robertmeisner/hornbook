import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
let additionalContext = '';
try { additionalContext = readFileSync(join(root, 'policy.md'), 'utf8'); } catch { /* a hook never blocks a session */ }

// The compact backlog summary: one line per part, offline and time-bounded. A workflow node skips it, as the policy says.
function summary() {
  const project = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const script = join(project, '.harness/bin/task.mjs');
  if (process.env.HB_READONLY !== undefined || !existsSync(script)) return null;
  const res = spawnSync(process.execPath, [script, 'brief', '--no-fetch', '--short'], { cwd: project, encoding: 'utf8', timeout: 8000, windowsHide: true });
  if (res.status === 0) {
    const lines = String(res.stdout ?? '').replace(/\r?\n$/, '').split('\n').slice(0, 25);
    return [...lines, 'Backlog summary only; run hb brief for runs, releases and changes, and hb start --as <host>:<name> for your role and your next command.'].join('\n');
  }
  const reason = String(res.stderr ?? '').split('\n').find((line) => line.trim())?.trim() ?? res.error?.message ?? 'the script failed';
  return `hb brief: summary unavailable (${reason}); run hb brief`;
}

try {
  const text = summary();
  if (text) additionalContext = `${additionalContext}${additionalContext && !additionalContext.endsWith('\n') ? '\n' : ''}${text}`;
} catch (e) {
  const line = `hb brief: summary unavailable (${e.message}); run hb brief`;
  additionalContext = `${additionalContext}${additionalContext && !additionalContext.endsWith('\n') ? '\n' : ''}${line}`;
}
process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }));
