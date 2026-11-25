import { readFileSync } from 'node:fs';

const MIN_LINES = Number(process.env.READ_GUARD_MIN_LINES) || 500;
const workflow = process.env.WORKFLOW_ID !== undefined || process.env.ARCHON_NODE_EXECUTION !== undefined;
const delegation = workflow ? '' : ' For selected files, use node .claude/skills/hb-read-guard/skills/hb-delegate/delegate.mjs bulk-read --question "<question>" --file <path>.';

// Fails open: a guard error must never stop the agent from reading.
try {
  const { tool_input: input = {} } = JSON.parse(readFileSync(0, 'utf8'));
  if (input.file_path && input.offset == null && input.limit == null) {
    const lines = readFileSync(input.file_path, 'utf8').split('\n').length;
    if (lines > MIN_LINES) {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: `${input.file_path} has ${lines} lines (limit ${MIN_LINES}). Read a range with offset and limit or search with Grep.${delegation}`,
        },
      }));
    }
  }
} catch {}
