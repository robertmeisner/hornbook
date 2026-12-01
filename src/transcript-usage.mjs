// Usage of a resumed Claude step, read from its own session transcript's cost state: its last cost-state row minus the
// last row of the session it continued. Only the cost-state numbers leave this module; no prompt or message text is read.
import os from 'node:os';
import path from 'node:path';
import { readTranscript, transcriptFolder } from './evidence.mjs';

const FINISHED = new Set(['completed', 'failed']);
const AI = new Set(['agent', 'loop']);
const num = (x) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null);
const round6 = (x) => Number(x.toFixed(6));

// The usage one cost-state row reports: its modelUsage summed, input including both cache fields, and its total cost.
export function costStateTotals(row) {
  if (!row || row.type !== 'cost-state' || !row.modelUsage || typeof row.modelUsage !== 'object') return null;
  let [input, cacheRead, cacheWrite, output] = [0, 0, 0, 0];
  for (const usage of Object.values(row.modelUsage)) {
    const [i, r, w, o] = [num(usage?.inputTokens), num(usage?.cacheReadInputTokens), num(usage?.cacheCreationInputTokens), num(usage?.outputTokens)];
    if (i === null || r === null || w === null || o === null) return null;
    input += i + r + w; cacheRead += r; cacheWrite += w; output += o;
  }
  const costUsd = num(row.totalCostUSD);
  return costUsd === null ? null : { input, cacheRead, cacheWrite, output, costUsd };
}

// The last cost-state row of one session, matched by its id so a resumed transcript's copies of its source are skipped.
export function lastCostState(rows, sessionId) {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i]?.type === 'cost-state' && rows[i].sessionId === sessionId) return rows[i];
  }
  return null;
}

// The step's own use: its total minus the source's. Every difference, cost included, must be finite and not negative.
export function usageDifference(own, source) {
  if (!own || !source) return null;
  const diff = {
    input: own.input - source.input, cacheRead: own.cacheRead - source.cacheRead, cacheWrite: own.cacheWrite - source.cacheWrite,
    output: own.output - source.output, costUsd: round6(own.costUsd - source.costUsd),
  };
  return Object.values(diff).every((v) => Number.isFinite(v) && v >= 0) ? diff : null;
}

function sessionTotals(folder, sessionId) {
  const read = readTranscript(folder, sessionId);
  // A skipped line may hold the session's last row, so it makes the usage unknown too.
  if (read.problem || read.skipped) return null;
  const row = lastCostState(read.rows, sessionId);
  return row ? costStateTotals(row) : null;
}

// The usage of a resumed session over the session it continued, or null when either cannot be read.
export function resumedStepUsage({ folder, sessionId, sourceSessionId }) {
  if (!folder || !sessionId || !sourceSessionId) return null;
  return usageDifference(sessionTotals(folder, sessionId), sessionTotals(folder, sourceSessionId));
}

// The run's transcript folder: its recorded Claude config folder, else the default under the user's home.
export const transcriptFolderOf = (workingPath, claudeConfig) => (typeof workingPath === 'string' && workingPath
  ? transcriptFolder(workingPath, typeof claudeConfig?.dir === 'string' ? claudeConfig.dir : path.join(os.homedir(), '.claude'))
  : null);

// The fill for one node: a finished Claude AI step whose Archon usage is incomplete, with one session continued from a
// same-run source node the release's session map names. Null when the node may not be filled or the usage is unknown.
function fillOf(node, nodes, sessions, folder) {
  const binding = node?.execution?.binding;
  if (!AI.has(node?.execution?.node?.kind) || binding?.provider !== 'claude' || binding.sessionOrigin !== 'resumed') return null;
  if (!FINISHED.has(node.state)) return null;
  const tokens = node.execution.spend?.tokens;
  if (!(tokens?.source === 'unavailable' && tokens.reason === 'incomplete')) return null;
  const ids = Array.isArray(node.sessionIds) ? node.sessionIds : [];
  if (ids.length !== 1) return null;
  const sourceNode = typeof sessions?.[node.nodeId]?.resume === 'string' ? nodes.find((n) => n?.nodeId === sessions[node.nodeId].resume) : null;
  const sourceIds = Array.isArray(sourceNode?.sessionIds) ? sourceNode.sessionIds : [];
  return resumedStepUsage({ folder, sessionId: ids[0], sourceSessionId: sourceIds.at(-1) });
}

// A copy of the run detail with every fillable step's tokens and cost recorded with source `transcript`. The input detail
// is untouched, and it is returned as it is when nothing can be filled.
export function fillResumedSteps(detail, { folder, sessions } = {}) {
  const nodes = Array.isArray(detail?.nodes) ? detail.nodes : null;
  if (!nodes || !folder) return detail;
  let changed = false;
  const filled = nodes.map((node) => {
    const fill = fillOf(node, nodes, sessions, folder);
    if (!fill) return node;
    changed = true;
    return {
      ...node,
      execution: {
        ...node.execution,
        spend: {
          ...node.execution.spend,
          tokens: { source: 'transcript', value: { input: fill.input, output: fill.output, cacheRead: fill.cacheRead, cacheWrite: fill.cacheWrite } },
          costUsd: { source: 'transcript', value: fill.costUsd },
        },
      },
    };
  });
  return changed ? { ...detail, nodes: filled } : detail;
}
