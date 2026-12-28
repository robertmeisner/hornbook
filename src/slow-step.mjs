import { oneLine } from '../components/backlog/lib/jev.mjs';

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PI_MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:[/:][A-Za-z0-9][A-Za-z0-9._-]*)*$/;

// Reject the whole value if it would need scrubbing or shortening. A prefix could name another model or run.
function identifier(value, pattern = ID) {
  return typeof value === 'string' && value.length <= 128 && pattern.test(value) && oneLine(value) === value ? value : null;
}

function cacheReads(nodes, node, input) {
  if (!Array.isArray(nodes) || !Number.isSafeInteger(input) || input < 0) return null;
  const matches = nodes.filter((n) => n?.node === node && n.state === 'completed' && n.input === input);
  if (matches.length !== 1 || matches[0].use !== 'reported') return null;
  const { cacheRead, nonCached } = matches[0];
  if (!Number.isSafeInteger(cacheRead) || cacheRead < 0 || cacheRead > input) return null;
  return nonCached == null || nonCached === input - cacheRead ? cacheRead : null;
}

// Match the writer's attempt identity, including failed attempts retained from earlier snapshots.
function recordedAttempts(timings, node) {
  const seen = new Set();
  for (const t of Array.isArray(timings) ? timings : []) {
    if (t?.node !== node || !Number.isFinite(t.durationMs) || t.durationMs < 0) continue;
    if (typeof t.attempt === 'string' && t.attempt.trim()) seen.add(t.attempt);
    else if (typeof t.startedAt === 'string' && Number.isFinite(Date.parse(t.startedAt))) seen.add(t.startedAt);
  }
  return seen.size || 'unknown';
}

export function slowStepDetail(record, node, comparison) {
  const input = record.stepUsage?.[node]?.inputTokens;
  const cached = cacheReads(record.tokens?.nodes, node, input);
  const attempts = recordedAttempts(record.stepTimings, node);
  const binding = record.bindings?.[node];
  const model = binding?.provider === 'pi' ? PI_MODEL : ID;
  const requested = identifier(binding?.requestedModel, model) ?? 'unknown';
  const resolved = identifier(binding?.resolvedModel, model) ?? 'unknown';
  const effort = identifier(binding?.effort) ?? 'unknown';
  const run = identifier(record.run);
  return `Step ${oneLine(node) || 'unknown'} — ${comparison}. Cached ${cached ?? 'unknown'}, uncached ${cached === null ? 'unknown' : input - cached}. `
    + `Recorded attempts ${attempts}. Requested ${requested}, resolved ${resolved}, effort ${effort}. `
    + (run ? `Inspect with \`archon workflow get ${run} --verbose --json\`` : 'Inspection command unknown.');
}
