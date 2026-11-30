// DH-655: the token limit of one run counts a cache read at a tenth, so a run that re-reads its context from the cache
// is bounded by what it uses, not stopped for its raw token count. The day's token limit, the money limits and the
// recorded `tokens` figures keep their meaning: raw tokens.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CACHE_READ_WEIGHT, DEFAULT_LIMITS, daySpend, overLimit, runSpend, weighedRunTokens, weighedTokens } from '../src/limits.mjs';

const step = (nodeId, input, cacheRead, output, usd, kind = 'agent') => ({
  nodeId, state: 'completed', startedAt: '2026-11-11T10:00:00.000Z', durationMs: 1000,
  execution: { node: { id: nodeId, kind }, spend: { tokens: { source: 'provider', value: { input, output, cacheRead, cacheWrite: 0 } }, costUsd: { source: 'provider', value: usd } } },
});

test('a cache read counts a tenth; an absent or impossible cache count leaves the whole input counted', () => {
  assert.equal(CACHE_READ_WEIGHT, 0.1);
  assert.equal(weighedTokens(1000, 900, 50), 100 + 90 + 50);
  assert.equal(weighedTokens(1000, 0, 50), 1050);
  for (const bad of [undefined, null, -1, 1001, NaN, '900']) assert.equal(weighedTokens(1000, bad, 50), 1050, String(bad));
});

test('the run limit counts the weighed figure, and the recorded spend keeps the raw one', () => {
  // The run that was stopped at 137M tokens, 99.6% of them cache reads.
  const detail = { nodes: [step('implement', 136970453, 136416128, 400000, 12.5), step('gate', 5, 5, 5, 0, 'exec')] };
  const run = runSpend(detail);
  assert.equal(run.tokens, 136970453 + 400000, 'spend.tokens is input plus output, as before');
  const weighed = weighedRunTokens(detail);
  assert.equal(weighed, 136970453 - 136416128 + 13641613 + 400000);
  const limits = { ...DEFAULT_LIMITS, runTokens: 60000000 };
  assert.equal(overLimit({ run, weighed }, limits), null);
  // A caller that gives no weighed figure gets the raw rule, with the message it always had.
  assert.equal(overLimit({ run }, limits), 'run limit 137370453 of 60000000 tokens reached after step implement');
  // Over the limit on the weighed figure: the reason says how it was counted.
  assert.equal(overLimit({ run, weighed }, { ...DEFAULT_LIMITS, runTokens: 14000000 }),
    'run limit 14595938 of 14000000 tokens reached after step implement (cache reads count 0.1; 137370453 tokens in all)');
  // Fresh input is bounded as before, and reads the same with and without the weighed figure.
  const fresh = { nodes: [step('implement', 136970453, 0, 400000, 12.5)] };
  assert.equal(overLimit({ run: runSpend(fresh), weighed: weighedRunTokens(fresh) }, limits), 'run limit 137370453 of 60000000 tokens reached after step implement');
});

test('the day counts raw tokens, for recorded totals and for runs summed from their steps, and its limit ignores the weighed figure', () => {
  const now = new Date(2026, 10, 11, 15, 0);
  const at = new Date(2026, 10, 11, 9, 0).toISOString();
  const listing = { runs: [
    { id: 'recorded', started_at: at, metadata: { total_tokens_in: 1000, total_cache_read_tokens: 800, total_tokens_out: 100, total_cost_usd: 2 } },
    { id: 'running', started_at: at, metadata: {} },
  ] };
  const day = daySpend(listing, (id) => { assert.equal(id, 'running'); return { nodes: [step('plan', 500, 400, 20, 0.5)] }; }, now);
  assert.deepEqual(day, { usd: 2.5, chargedUsd: 2.5, estimateUsd: 0, tokens: 1100 + 520, runs: 2 });
  const run = runSpend({ nodes: [step('plan', 500, 400, 20, 0.5)] });
  assert.equal(overLimit({ run, dayBefore: { usd: 0, tokens: 1000 }, weighed: 160 }, { ...DEFAULT_LIMITS, dayTokens: 1500 }), 'daily limit 1520 of 1500 tokens reached after step plan');
});
