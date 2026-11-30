// DH-1223: DeepSeek steps are priced from their recorded token split and DeepSeek's published table.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { deepseekPrice, isDeepseekStep, isPeak } from '../src/deepseek.mjs';

// 1M cache-hit, 1M cache-miss and 1M output tokens: the table's three rates once each.
const SPLIT = { input: 2_000_000, cacheRead: 1_000_000, output: 1_000_000 };
const at = (day, hour, minute = 0) => new Date(Date.UTC(2026, 10, day, hour, minute)).toISOString();

describe('DeepSeek pricing', () => {
  test('a split at a peak start and at an off-peak start gives the table amounts', () => {
    assert.equal(deepseekPrice(SPLIT, at(30, 2)), 1.506);
    assert.equal(deepseekPrice(SPLIT, at(30, 12)), 0.753);
  });

  test('peak is only 01:00-04:00 and 06:00-10:00 UTC Monday-Friday', () => {
    for (const [hour, peak] of [[0, false], [1, true], [3, true], [4, false], [5, false], [6, true], [9, true], [10, false], [12, false]]) {
      assert.equal(isPeak(at(30, hour)), peak, `${hour}:00`);
    }
    assert.equal(isPeak('2026-11-30T09:59:00Z'), true);
    assert.equal(isPeak('2026-11-30T10:00:00Z'), false);
    // 2026-11-28 is a Saturday and 2026-11-29 a Sunday: every hour is off-peak.
    for (const hour of [0, 2, 7, 9]) assert.equal(isPeak(at(28, hour)), false, `Saturday ${hour}:00`);
    for (const hour of [0, 2, 7, 9]) assert.equal(isPeak(at(29, hour)), false, `Sunday ${hour}:00`);
  });

  test('a missing or unreadable start is peak, and a missing or invalid split has no price', () => {
    for (const start of [undefined, null, '', 'not a time']) {
      assert.equal(isPeak(start), true, String(start));
      assert.equal(deepseekPrice(SPLIT, start), 1.506);
    }
    for (const split of [null, {}, { input: 1.5, cacheRead: 0, output: 0 }, { input: 10, cacheRead: 11, output: 0 },
      { input: -1, cacheRead: 0, output: 0 }, { input: 10, cacheRead: 0 }, { input: '10', cacheRead: 0, output: 0 }]) {
      assert.equal(deepseekPrice(split, at(30, 2)), null, JSON.stringify(split));
    }
  });

  test('a step is on DeepSeek only when claude binds a deepseek-* requested model', () => {
    assert.equal(isDeepseekStep({ provider: 'claude', model: 'deepseek-flash' }), true);
    assert.equal(isDeepseekStep({ provider: 'claude', model: 'deepseek-chat' }), true);
    assert.equal(isDeepseekStep({ provider: 'claude', model: 'opus' }), false);
    assert.equal(isDeepseekStep({ provider: 'codex', model: 'deepseek-flash' }), false);
    assert.equal(isDeepseekStep({ provider: 'claude', model: null }), false);
    assert.equal(isDeepseekStep(null), false);
  });
});
