// DH-1179: the subscription quota the providers write locally, the account routing, the brief and doctor rows and
// warnings, and the atomic record the pump leaves. Everything is fixture data under the test temporary folder: no
// provider is called, and no message or credential value is read.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { brief, briefText } from '../src/brief.mjs';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { statePath } from '../src/names.mjs';
import {
  pacingOf, quotaLine, quotaWarnings, readQuota, workflowAccounts, writeQuota,
  QUOTA_CLAUDE_MAX_FILES, QUOTA_CLAUDE_TAIL_BYTES, QUOTA_MAX_AGE_MS, QUOTA_MAX_FILES, QUOTA_TAIL_BYTES,
} from '../src/quota.mjs';
import { HARNESS_GITIGNORE } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-11-28T12:00:00.000Z');
const RESET = '2026-12-01T00:00:00.000Z';
const FIXTURES = path.join(import.meta.dirname, 'fixtures/quota');

let n = 0;
const fresh = (name) => {
  const dir = path.join(TEST_TMP, `${name}-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
// A fixture tree copied under the test root, so no test changes the checked-in fixture or its times.
const copy = (name) => {
  const dir = path.join(TEST_TMP, `${name}-${process.pid}-${++n}`);
  fs.cpSync(path.join(FIXTURES, name), dir, { recursive: true });
  return dir;
};
const emptyEnv = () => ({ CODEX_HOME: fresh('quota-empty-codex'), HB_CLAUDE_CONFIG_DIR: fresh('quota-empty-claude') });
const codexEnv = () => ({ ...emptyEnv(), CODEX_HOME: copy('codex-home') });
const claudeEnv = () => ({ ...emptyEnv(), HB_CLAUDE_CONFIG_DIR: copy('claude-home') });
const fullEnv = () => ({ CODEX_HOME: copy('codex-home'), HB_CLAUDE_CONFIG_DIR: copy('claude-home') });
const row = (fields) => ({ account: 'codex', usedPercent: 85, remainingPercent: 15, window: '10080m', reset: RESET, observedAt: '2026-11-28T09:02:00.000Z', ...fields });

const profiles = { status: 'ok', default: 'usual', allowed: ['usual', 'alternate-plan'], profiles: [] };
function checkRecovery(text) {
  const advice = text.split('\n').filter((line) => line.includes('docs/guide/models.md#subscription-reset'));
  assert.equal(advice.length, 1, 'only the stop gets advice');
  assert.ok(advice[0].includes(`wait until ${RESET}`));
  assert.match(advice[0], /alternate-plan/);
  assert.doesNotMatch(advice[0], /usual/);
}

// --- reading ---

test('a Codex session reads its last token-count event: used, remaining, window and reset; Claude has no record', () => {
  assert.deepEqual([QUOTA_MAX_FILES, QUOTA_TAIL_BYTES, QUOTA_CLAUDE_MAX_FILES, QUOTA_CLAUDE_TAIL_BYTES, QUOTA_MAX_AGE_MS],
    [20, 256 * 1024, 200, 16 * 1024, 7 * 24 * 60 * 60 * 1000]);
  const { rows } = readQuota({ env: codexEnv(), now: NOW });
  assert.deepEqual(rows.find((r) => r.account === 'codex'), {
    account: 'codex', window: '10080m', reset: RESET, observedAt: '2026-11-28T09:02:00.000Z', usedPercent: 85, remainingPercent: 15,
  });
  assert.deepEqual(rows.find((r) => r.account === 'claude'), { account: 'claude', unknown: true });
});

test('a Claude Code usage-limit report reads as at its limit with that reset, and Codex is unknown', () => {
  const { rows } = readQuota({ env: claudeEnv(), now: NOW });
  assert.deepEqual(rows.find((r) => r.account === 'claude'), {
    account: 'claude', window: 'seven_day', reset: RESET, observedAt: '2026-11-28T10:00:00.000Z', atLimit: true, usedPercent: null, remainingPercent: 0,
  });
  assert.deepEqual(rows.find((r) => r.account === 'codex'), { account: 'codex', unknown: true });
});

test('no record, a truncated file and an unreadable folder are unknown without an error', () => {
  assert.deepEqual(readQuota({ env: emptyEnv(), now: NOW }).rows, [{ account: 'codex', unknown: true }, { account: 'claude', unknown: true }]);
  const truncated = { ...emptyEnv(), CODEX_HOME: copy('truncated-home') };
  assert.deepEqual(readQuota({ env: truncated, now: NOW }).rows.find((r) => r.account === 'codex'), { account: 'codex', unknown: true });
  const unreadable = { CODEX_HOME: path.join(fresh('quota-missing'), 'absent'), HB_CLAUDE_CONFIG_DIR: fresh('quota-absent-claude') };
  assert.deepEqual(readQuota({ env: unreadable, now: NOW }).rows.find((r) => r.account === 'codex'), { account: 'codex', unknown: true });
});

test('a Claude usage-limit report older than the newest 20 session files is still read', () => {
  const dir = fresh('quota-busy-claude');
  const projects = path.join(dir, 'projects', '-busy');
  fs.mkdirSync(projects, { recursive: true });
  const report = path.join(projects, 'session-report.jsonl');
  fs.copyFileSync(path.join(FIXTURES, 'claude-home/projects/-synthetic-project/session-synthetic.jsonl'), report);
  fs.utimesSync(report, new Date(NOW - 3600000), new Date(NOW - 3600000));
  for (let i = 0; i < 25; i++) {
    const file = path.join(projects, `session-new-${i}.jsonl`);
    fs.writeFileSync(file, '{"type":"system","timestamp":"2026-11-28T11:00:00.000Z"}\n');
    fs.utimesSync(file, new Date(NOW), new Date(NOW));
  }
  const { rows } = readQuota({ env: { CODEX_HOME: fresh('quota-busy-codex'), HB_CLAUDE_CONFIG_DIR: dir }, now: NOW });
  assert.deepEqual(rows.find((r) => r.account === 'claude'), {
    account: 'claude', window: 'seven_day', reset: RESET, observedAt: '2026-11-28T10:00:00.000Z', atLimit: true, usedPercent: null, remainingPercent: 0,
  });
});

test('the pump record is hidden by the state folder gitignore, like the other pump files', () => {
  assert.match(HARNESS_GITIGNORE, /^quota\.json$/m, 'a project state folder ignores the quota record the pump writes');
});

test('a reading older than seven days and a reading whose reset has passed are unknown', () => {
  const old = copy('codex-home');
  const file = path.join(old, 'sessions/2026/11/28/rollout-synthetic.jsonl');
  fs.utimesSync(file, new Date(NOW - QUOTA_MAX_AGE_MS - 60000), new Date(NOW - QUOTA_MAX_AGE_MS - 60000));
  assert.deepEqual(readQuota({ env: { ...emptyEnv(), CODEX_HOME: old }, now: NOW }).rows.find((r) => r.account === 'codex'), { account: 'codex', unknown: true });
  const afterReset = readQuota({ env: codexEnv(), now: Date.parse(RESET) + 1000 });
  assert.deepEqual(afterReset.rows.find((r) => r.account === 'codex'), { account: 'codex', unknown: true });
});

test('DH-1199: a Codex used_percent that is not a number reads as unknown, not 0% used; numbers and numeric strings read', () => {
  const codexWith = (usedPercent) => {
    const home = fresh('quota-codex-value');
    const file = path.join(home, 'sessions/2026/11/28/rollout-value.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const primary = { used_percent: usedPercent, window_minutes: 10080, resets_at: 1796083200 };
    fs.writeFileSync(file, `${JSON.stringify({ timestamp: '2026-11-28T09:02:00.000Z', type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary } } })}\n`);
    fs.utimesSync(file, new Date(NOW), new Date(NOW));
    return readQuota({ env: { ...emptyEnv(), CODEX_HOME: home }, now: NOW }).rows.find((r) => r.account === 'codex');
  };
  for (const value of [null, '', '  ', false]) {
    assert.deepEqual(codexWith(value), { account: 'codex', unknown: true }, `used_percent ${JSON.stringify(value)}`);
  }
  for (const value of [85, '85']) assert.deepEqual(codexWith(value), row({}), `used_percent ${JSON.stringify(value)}`);
});

// --- routing ---

test('a workflow is paced only by the subscription accounts its own mapped steps use', () => {
  const deepseek = { models: { 'hornbook-task': { implement: { provider: 'claude', model: 'deepseek-flash' } } } };
  assert.deepEqual(workflowAccounts(deepseek, ['hornbook-task']), { 'hornbook-task': [] });
  const ambient = { modelSource: 'set:work-claude', models: { 'hornbook-task': { implement: { provider: 'claude', model: 'claude-sonnet-5-5' } } } };
  assert.deepEqual(workflowAccounts(ambient, ['hornbook-task']), { 'hornbook-task': [] });
  const claude = { models: { 'hornbook-task': { implement: { provider: 'claude', model: 'claude-opus-5-5' } } } };
  assert.deepEqual(workflowAccounts(claude, ['hornbook-task']), { 'hornbook-task': ['claude'] });
  const codex = { models: { 'hornbook-task': { implement: { provider: 'codex', model: 'gpt-6.2-sol' } } } };
  assert.deepEqual(workflowAccounts(codex, ['hornbook-task']), { 'hornbook-task': ['codex'] });
  // A release without a mapping falls back to its provider/model; Pi exposes no reading.
  assert.deepEqual(workflowAccounts({ provider: 'claude' }, ['a']), { a: ['claude'] });
  assert.deepEqual(workflowAccounts({ provider: 'codex' }, ['a']), { a: ['codex'] });
  assert.deepEqual(workflowAccounts({ provider: 'pi', model: 'openai/gpt-5' }, ['a']), { a: [] });
  // Two workflows on different accounts: a Claude reading paces the Claude one only.
  const split = workflowAccounts({ models: {
    'hornbook-task': { implement: { provider: 'codex', model: 'gpt-6.2-sol' } },
    'hornbook-groom': { draft: { provider: 'claude', model: 'claude-sonnet-5-5' } },
  } }, ['hornbook-task', 'hornbook-groom']);
  assert.deepEqual(split, { 'hornbook-task': ['codex'], 'hornbook-groom': ['claude'] });
  const rows = [row({ account: 'claude', remainingPercent: 15, window: 'seven_day' })];
  assert.equal(pacingOf(rows, split['hornbook-task'], NOW), null);
  const paced = pacingOf(rows, split['hornbook-groom'], NOW);
  assert.equal(paced.level, 'warn');
  assert.equal(paced.account, 'claude');
  // The DeepSeek and ambient-key routes are never paced by a Claude subscription reading.
  assert.equal(pacingOf(rows, workflowAccounts(deepseek, ['hornbook-task'])['hornbook-task'], NOW), null);
  assert.equal(pacingOf(rows, workflowAccounts(ambient, ['hornbook-task'])['hornbook-task'], NOW), null);
});

test('the warn and stop thresholds, and an expired reading lifting the pacing', () => {
  assert.equal(pacingOf([row({ usedPercent: 75, remainingPercent: 25 })], ['codex'], NOW), null);
  assert.equal(pacingOf([row()], ['codex'], NOW).level, 'warn');
  assert.equal(pacingOf([row({ usedPercent: 95, remainingPercent: 5 })], ['codex'], NOW).level, 'stop');
  assert.equal(pacingOf([row({ account: 'claude', atLimit: true, usedPercent: null, remainingPercent: 0, window: 'seven_day' })], ['claude'], NOW).level, 'stop');
  assert.equal(pacingOf([row()], ['claude'], NOW), null, 'a reading only paces the account it is for');
  assert.equal(pacingOf([row()], ['codex'], Date.parse(RESET) + 1), null, 'the reset lifts the pacing');
});

test('warnings start at 80% used, are stronger at 95% or at a limit, and are absent below 80%', () => {
  assert.deepEqual(quotaWarnings([row({ usedPercent: 75, remainingPercent: 25 })]), []);
  assert.deepEqual(quotaWarnings([{ account: 'codex', unknown: true }]), []);
  const warn = quotaWarnings([row()]);
  assert.equal(warn.length, 1);
  assert.match(warn[0], /codex 85% used/);
  assert.ok(warn[0].includes(RESET));
  assert.match(warn[0], /at most one new run/);
  const stop = quotaWarnings([row({ usedPercent: 96, remainingPercent: 4 })]);
  assert.match(stop[0], /codex 96% used/);
  assert.match(stop[0], /starts no new run/);
  const limit = quotaWarnings([row({ account: 'claude', atLimit: true, usedPercent: null, remainingPercent: 0, window: 'seven_day' })]);
  assert.match(limit[0], /claude reached its limit/);
  assert.match(limit[0], /starts no new run/);
});

// --- brief ---

test('hb brief carries the readings under quota and prints the section after spend', () => {
  const project = fresh('quota-brief-project');
  fs.mkdirSync(statePath(project), { recursive: true });
  fs.writeFileSync(statePath(project, 'active.json'), '{}\n');
  const env = fullEnv();
  const result = brief(project, { fetch: false, now: new Date(NOW).toISOString(), archon: { runs: () => ({ runs: [] }), get: () => ({}) }, env });
  assert.deepEqual(result.quota.rows, [
    { account: 'codex', window: '10080m', reset: RESET, observedAt: '2026-11-28T09:02:00.000Z', usedPercent: 85, remainingPercent: 15 },
    { account: 'claude', window: 'seven_day', reset: RESET, observedAt: '2026-11-28T10:00:00.000Z', atLimit: true, usedPercent: null, remainingPercent: 0 },
  ]);
  // The same rows survive the JSON the CLI prints.
  assert.deepEqual(JSON.parse(JSON.stringify(result)).quota.rows, result.quota.rows);
  result.profiles = profiles;
  const text = briefText(result);
  checkRecovery(text);
  const lines = text.split('\n');
  const at = (title) => lines.indexOf(title);
  assert.ok(at('spend') >= 0 && at('quota') > at('spend') && at('rules') > at('quota'), 'quota comes after spend and before rules');
  assert.ok(lines.includes('  codex 85% used, 15% remaining, window 10080m, reset 2026-12-01T00:00:00.000Z, seen 2026-11-28T09:02:00.000Z'), text);
  assert.ok(lines.includes('  claude at limit, 0% remaining, window seven_day, reset 2026-12-01T00:00:00.000Z, seen 2026-11-28T10:00:00.000Z'), text);
  assert.ok(lines.some((l) => l.startsWith('  warn quota codex') && l.includes(RESET)), text);
  assert.ok(lines.some((l) => l.startsWith('  warn quota claude') && l.includes('starts no new run')), text);
  // An account with no reading is shown as unknown.
  const unknown = { ...result, quota: { rows: [{ account: 'codex', unknown: true }, { account: 'claude', unknown: true }], warnings: [] } };
  assert.match(briefText(unknown), /quota\n {2}codex unknown\n {2}claude unknown/);
});

// --- doctor ---

test('hb doctor prints the same rows after spend and its warnings, and the JSON report carries both', () => {
  const project = fresh('quota-doctor-project');
  fs.mkdirSync(statePath(project), { recursive: true });
  fs.writeFileSync(statePath(project, 'active.json'), '{}\n');
  const env = { ...process.env, HOME: TEST_TMP, ...fullEnv() };
  const probe = {
    platform: 'linux-x64',
    onPath: () => false,
    auth: () => ({ claude: false, codex: false }),
    plugins: () => [],
    codexTrusted: () => false,
    claudeHook: () => null,
    local: () => ({ entries: [] }),
    toolInstalled: () => false,
    jevLauncher: () => null,
    cli: () => ({ state: 'absent' }),
    claude: () => ({ error: 'not read by this test', named: null, env, removed: [] }),
  };
  const external = { spend: () => ({ usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 }), projects: () => [] };
  const report = doctor(project, { env, home: TEST_TMP, probe, external, now: () => new Date(NOW) });
  assert.equal(report.quota.rows.length, 2);
  assert.deepEqual(report.quota.warnings, quotaWarnings(report.quota.rows));
  assert.ok(report.quota.warnings.every((w) => report.warnings.includes(w)));
  const lines = [];
  const say = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  report.profiles = profiles;
  try { printDoctor(report); } finally { console.log = say; }
  checkRecovery(lines.join('\n'));
  const spendAt = lines.findIndex((l) => l.startsWith('spend today '));
  assert.ok(spendAt >= 0, lines.join('\n'));
  assert.ok(lines[spendAt + 1].startsWith('quota codex 85% used, 15% remaining, window 10080m, reset 2026-12-01T00:00:00.000Z'), lines.join('\n'));
  assert.ok(lines[spendAt + 2].startsWith('quota claude at limit, 0% remaining, window seven_day, reset 2026-12-01T00:00:00.000Z'), lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith('warn  quota codex 85% used') && l.includes(RESET)), lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith('warn  quota claude reached its limit') && l.includes('starts no new run')), lines.join('\n'));
  assert.equal(quotaLine({ account: 'codex', unknown: true }), 'codex unknown');
});

// --- the pump's record ---

test('the readings are written atomically to quota.json in the project state folder', () => {
  const project = fresh('quota-write-project');
  fs.mkdirSync(statePath(project), { recursive: true });
  const rows = readQuota({ env: codexEnv(), now: NOW }).rows;
  writeQuota(project, rows, NOW);
  const file = statePath(project, 'quota.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { at: new Date(NOW).toISOString(), rows });
  assert.deepEqual(fs.readdirSync(statePath(project)).sort(), ['quota.json'], 'the temporary file is renamed, so none is left');
});
