// DH-2393: a Claude usage-limit report stops holding once a later normal reply comes from the same config folder, and
// each quota line says when its reading was seen. Session lines are written under the test temporary folder; no real
// Claude config folder is read.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { quotaLine, readQuota } from '../src/quota.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-11-28T12:00:00.000Z');
const RESET_SECONDS = 1796083200; // 2026-12-01T00:00:00.000Z
const report = (timestamp) => ({
  type: 'assistant', timestamp, apiError: 'usage_limit_reached', isApiErrorMessage: true, message: { model: '<synthetic>' },
  apiErrorParams: { rate_limit_info: { status: 'rejected', resetsAt: RESET_SECONDS, rateLimitType: 'seven_day' } },
});
const reply = (timestamp) => ({ type: 'assistant', timestamp, message: { model: 'claude-opus-5-5', role: 'assistant' } });

let n = 0;
const claudeRow = (lines) => {
  const dir = path.join(TEST_TMP, `claude-${++n}`);
  fs.mkdirSync(path.join(dir, 'projects', '-p'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'projects', '-p', 'session.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const env = { CODEX_HOME: path.join(TEST_TMP, `codex-${n}`), HB_CLAUDE_CONFIG_DIR: dir };
  return readQuota({ env, now: NOW }).rows.find((r) => r.account === 'claude');
};

test('later success: a normal reply newer than the limit report reads the account as unknown', () => {
  assert.deepEqual(claudeRow([report('2026-11-28T10:00:00.000Z'), reply('2026-11-28T11:00:00.000Z')]), { account: 'claude', unknown: true });
});

test('no later success: an older reply, a newer API error and a system line leave the limit in force', () => {
  const row = claudeRow([
    reply('2026-11-28T09:00:00.000Z'),
    report('2026-11-28T10:00:00.000Z'),
    { type: 'assistant', timestamp: '2026-11-28T11:00:00.000Z', apiError: 'overloaded_error', isApiErrorMessage: true, message: { model: '<synthetic>' } },
    { type: 'system', timestamp: '2026-11-28T11:30:00.000Z', content: 'note' },
  ]);
  assert.equal(row.atLimit, true);
  assert.equal(row.observedAt, '2026-11-28T10:00:00.000Z');
});

test('observed time: a row with observedAt ends with when it was seen', () => {
  const row = { account: 'claude', window: 'seven_day', reset: '2026-12-01T00:00:00.000Z', observedAt: '2026-11-28T10:00:00.000Z', atLimit: true, usedPercent: null, remainingPercent: 0 };
  assert.equal(quotaLine(row), 'claude at limit, 0% remaining, window seven_day, reset 2026-12-01T00:00:00.000Z, seen 2026-11-28T10:00:00.000Z');
  assert.equal(quotaLine({ account: 'claude', unknown: true }), 'claude unknown');
});
