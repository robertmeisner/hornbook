// DH-1277: a resumed Claude step Archon reports incomplete takes its own tokens and cost from its session transcript's
// last cost-state row minus the source session's. Fixtures carry run deb9b57f's implement and fix-r1 numbers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { costStateTotals, fillResumedSteps, lastCostState, resumedStepUsage, usageDifference } from '../src/transcript-usage.mjs';

// The model usage rows of run deb9b57f: implement's session, and fix-r1's, which over implement leaves its own use.
const IMPLEMENT = { 'deepseek-flash': { inputTokens: 316053, cacheReadInputTokens: 94734464, cacheCreationInputTokens: 0, outputTokens: 217677 } };
const FIX = { 'deepseek-flash': { inputTokens: 807753, cacheReadInputTokens: 102602880, cacheCreationInputTokens: 0, outputTokens: 224755 } };
const row = (sessionId, modelUsage, totalCostUSD) => ({ type: 'cost-state', sessionId, totalCostUSD, modelUsage });
const IMPLEMENT_ROW = row('s-impl', IMPLEMENT, 54.389422);
const FIX_ROW = row('s-fix', FIX, 60.95908);

const folder = fs.mkdtempSync(path.join(TEST_TMP, 'transcripts-'));
const write = (id, lines) => fs.writeFileSync(path.join(folder, `${id}.jsonl`), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
write('s-impl', [{ type: 'user', sessionId: 's-impl', message: { content: 'SECRET implement prompt' } }, IMPLEMENT_ROW]);
// A resumed session's transcript starts with copies of its source's rows; matching by session id keeps them out.
write('s-fix', [{ type: 'user', sessionId: 's-impl', message: { content: 'SECRET copied prompt' } }, IMPLEMENT_ROW, { type: 'user', sessionId: 's-fix', message: { content: 'SECRET fix prompt' } }, FIX_ROW]);

test('the session cost state gives a step its own input, cache, output and USD over its source', () => {
  assert.deepEqual(costStateTotals(IMPLEMENT_ROW), { input: 95050517, cacheRead: 94734464, cacheWrite: 0, output: 217677, costUsd: 54.389422 });
  assert.deepEqual(usageDifference(costStateTotals(FIX_ROW), costStateTotals(IMPLEMENT_ROW)), { input: 8360116, cacheRead: 7868416, cacheWrite: 0, output: 7078, costUsd: 6.569658 });
  // Only the last row of the session counts, and a copy carrying another session's id is not the session's row.
  const rows = [row('s-fix', { m: { inputTokens: 90, cacheReadInputTokens: 0, cacheCreationInputTokens: 1, outputTokens: 9 } }, 1), IMPLEMENT_ROW, FIX_ROW];
  assert.equal(lastCostState(rows, 's-fix'), FIX_ROW);
  assert.equal(lastCostState(rows, 's-impl'), IMPLEMENT_ROW);
  assert.equal(lastCostState(rows, 'other'), null);
});

test('a resumed step is filled from its own transcript, and only a fillable node changes', () => {
  const spend = (provider = true) => (provider
    ? { tokens: { source: 'provider', value: { input: 100, cacheRead: 0, cacheWrite: 0, output: 10 } }, costUsd: { source: 'provider', value: 0.5 } }
    : { tokens: { source: 'unavailable', reason: 'incomplete' }, costUsd: { source: 'unavailable', reason: 'incomplete' } });
  const node = (id, { session, origin = 'fresh', sessions = [], provider = 'claude', kind = 'loop', state = 'completed', tokens = true } = {}) => ({
    nodeId: id, state, sessionIds: sessions.length ? sessions : [session],
    execution: { node: { id, kind }, binding: { provider, sessionOrigin: origin }, spend: spend(tokens) },
  });
  const impl = node('implement', { session: 's-impl' });
  const fix = node('fix-r1', { session: 's-fix', origin: 'resumed', tokens: false });
  const detail = { nodes: [impl, fix, node('review-r1', { session: 's-review', provider: 'codex', tokens: false })] };
  const sessions = { implement: 'fresh', 'fix-r1': { resume: 'implement' }, 'review-r1': 'fresh' };
  const filled = fillResumedSteps(detail, { folder, sessions });
  assert.equal(filled.nodes[0], impl, 'a provider-reported node is unchanged');
  assert.deepEqual(filled.nodes[1].execution.spend, {
    tokens: { source: 'transcript', value: { input: 8360116, output: 7078, cacheRead: 7868416, cacheWrite: 0 } },
    costUsd: { source: 'transcript', value: 6.569658 },
  });
  assert.equal(filled.nodes[2], detail.nodes[2], 'a non-Claude step is not filled');
  // Only the cost-state numbers leave the reader: no transcript text reaches the filled detail.
  assert.doesNotMatch(JSON.stringify(filled), /SECRET|prompt/);
  // Every condition is required: a fresh origin, one session, a same-run source named by the release's map.
  for (const [why, changed, changedSessions] of [
    ['origin fresh', node('fix-r1', { session: 's-fix', tokens: false }), sessions],
    ['two sessions', node('fix-r1', { origin: 'resumed', sessions: ['s-fix', 's-impl'], tokens: false }), sessions],
    ['source in another run', fix, { 'fix-r1': { resume: 'elsewhere' } }],
    ['no source named', fix, {}],
  ]) {
    const nodes = [impl, changed];
    const result = fillResumedSteps({ nodes }, { folder, sessions: changedSessions });
    assert.equal(result.nodes[1], changed, why);
  }
});

test('a missing row, a missing source, a skipped line or a negative difference leaves the step unknown', () => {
  write('s-empty', [{ type: 'user', sessionId: 's-empty', message: { content: 'x' } }]);
  write('s-skipped', [IMPLEMENT_ROW, '{not json']);
  write('s-cheap', [row('s-cheap', { m: { inputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, outputTokens: 1 } }, 1)]);
  assert.equal(resumedStepUsage({ folder, sessionId: 's-empty', sourceSessionId: 's-impl' }), null, 'a missing last row');
  assert.equal(resumedStepUsage({ folder, sessionId: 's-fix', sourceSessionId: 's-absent' }), null, 'a missing source');
  assert.equal(resumedStepUsage({ folder, sessionId: 's-skipped', sourceSessionId: 's-impl' }), null, 'a skipped unreadable line');
  assert.equal(resumedStepUsage({ folder, sessionId: 's-cheap', sourceSessionId: 's-impl' }), null, 'a negative difference');
  assert.equal(resumedStepUsage({ folder, sessionId: 's-fix', sourceSessionId: 's-impl' }).costUsd, 6.569658);
});

test.after(() => removeFolder(folder));
