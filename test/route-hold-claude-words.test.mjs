// DH-2930: the words Claude Code prints for a reached plan limit hold its route until the time they name, read from the
// moment the step failed. The texts are the installed Claude Code's own; the weekly one is a failure this project recorded.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { HOLD_MS, classifyFailure, holdLine, holdRefusal, holdsForWorkflow, recordHolds } from '../src/route-hold.mjs';

const MINUTE = 60_000;
const ROUTE = 'claude/claude-sonnet-5-5';
const steps = [{ provider: 'claude', model: 'claude-sonnet-5-5' }];
const binding = { provider: 'claude', requestedModel: 'claude-sonnet-5-5' };
const iso = (ms) => new Date(ms).toISOString();
const AT = Date.parse('2026-12-25T12:00:00Z');
const resetOf = (text, at) => classifyFailure(text, typeof at === 'string' ? Date.parse(at) : at)?.reset ?? null;

function stateProject() {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'words-'));
  fs.mkdirSync(statePath(project), { recursive: true });
  return project;
}
const failed = (error, more) => ({ nodeId: 'implement', state: 'failed', error, execution: { binding: { provider: 'claude', model: { requested: 'claude-sonnet-5-5' } } }, ...more });
const held = (project, now) => holdsForWorkflow(project, 'demo', { now, steps, domain: 'subscription' });

for (const words of ["You've hit your session limit", 'You’ve hit your session limit', "You've hit your weekly limit", "You've hit your limit",
  "You've hit your usage limit", "You've hit your Opus limit", "You've hit your Sonnet limit", "You've reached your Fable limit", 'Claude usage limit reached']) {
  test(`${words}: nothing starts until the named time, and starts go on after it`, () => {
    const project = stateProject();
    const error = `Loop 'implement' iteration 1 failed: ${words} · resets 3pm (UTC)`;
    recordHolds(project, { run: 'run-1', at: iso(AT), nodes: [failed(error)], quotaDomain: 'subscription' });
    const reset = Date.parse('2026-12-25T15:00:00Z');
    assert.equal(held(project, AT + HOLD_MS + MINUTE)[0]?.until, iso(reset));
    assert.equal(held(project, reset - MINUTE)[0]?.route, ROUTE);
    assert.deepEqual(held(project, reset + MINUTE), []);
  });
}

test('a time is the next such moment after the failure', () => {
  const said = (when) => `You've hit your session limit · resets ${when}`;
  for (const [at, when, reset] of [
    ['2026-12-25T23:50:00Z', '1am (UTC)', '2026-12-26T01:00:00.000Z'],
    ['2026-12-31T23:50:00Z', '1am (UTC)', '2027-01-01T01:00:00.000Z'],
    ['2026-12-31T12:00:00Z', 'Jan 3 at 9pm (UTC)', '2027-01-03T21:00:00.000Z'],
    ['2026-12-31T12:00:00Z', 'Jan 3, 2027, 9:30am (UTC)', '2027-01-03T09:30:00.000Z'],
    // The recorded form. 23:30 UTC is already the next day in Warsaw.
    ['2026-12-23T14:52:07Z', 'Dec 28, 10pm (Europe/Warsaw)', '2026-12-28T21:00:00.000Z'],
    ['2026-12-25T23:30:00Z', '1am (Europe/Warsaw)', '2026-12-26T00:00:00.000Z'],
    ['2026-12-25T23:30:00Z', '3:15pm (America/New_York)', '2026-12-26T20:15:00.000Z'],
    ['2026-12-25T10:00:00Z', '12am (UTC)', '2026-12-26T00:00:00.000Z'],
    ['2026-12-25T10:00:00Z', '12pm (UTC)', '2026-12-25T12:00:00.000Z'],
    // The clock goes back an hour in Warsaw between the failure and the renewal.
    ['2026-10-24T20:00:00Z', '4am (Europe/Warsaw)', '2026-10-25T03:00:00.000Z'],
  ]) assert.equal(resetOf(said(when), at), reset, `${when} after ${at}`);
  // Without a zone the time is the machine's own.
  assert.equal(resetOf(said('1am'), new Date(2026, 11, 25, 23, 50).getTime()), iso(new Date(2026, 11, 26, 1).getTime()));
  assert.equal(resetOf(said('Jan 2, 9am'), new Date(2026, 11, 31, 12).getTime()), iso(new Date(2027, 0, 2, 9).getTime()));
});

test('a time that cannot be read, or lies more than eight days ahead, keeps the five minutes', () => {
  for (const when of ['Jan 20, 9am (UTC)', 'Dec 24, 9am (UTC)', '3pm (Nowhere/Atall)', 'Dec 28, 10pm (Eur', '13pm (UTC)', 'Dec 32, 9am (UTC)', 'soon']) {
    const text = `You've hit your session limit · resets ${when}`;
    assert.deepEqual(classifyFailure(text, AT), { kind: 'limited', reset: null }, when);
    const project = stateProject();
    recordHolds(project, { run: 'run-1', at: iso(AT), nodes: [failed(text)] });
    assert.equal(fs.existsSync(statePath(project, 'route-holds.json')), false, when);
  }
});

test('a step that failed before the renewal, in a run that ended after it, does not wait a day longer', () => {
  const project = stateProject();
  const error = "You've hit your session limit · resets 3pm (UTC)";
  const startedAt = '2026-12-25T14:50:00.000Z', durationMs = 5 * MINUTE;
  const at = '2026-12-25T15:20:00.000Z';
  recordHolds(project, { run: 'run-1', at, nodes: [failed(error, { startedAt, durationMs })] });
  const artifacts = path.join(project, 'artifacts');
  fs.mkdirSync(artifacts);
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: 'run-1', verdict: 'blocked', completedAt: at,
    nodeErrors: { implement: error }, bindings: { implement: binding }, stepTimings: [{ node: 'implement', state: 'failed', durationMs, startedAt }] }));
  fs.appendFileSync(statePath(project, 'runs.jsonl'), `${JSON.stringify({ run: 'run-1', workflow: 'demo', verdict: 'blocked', at, artifacts })}\n`);
  assert.equal(held(project, Date.parse(at) + MINUTE)[0]?.until, iso(Date.parse(at) + HOLD_MS));
  assert.deepEqual(held(project, Date.parse(at) + HOLD_MS + MINUTE), []);
});

test('the line and the refusal name the time in the reader\'s own time', () => {
  const until = new Date(2026, 11, 28, 22, 5);
  const hold = { route: ROUTE, credits: false, until: until.toISOString(), error: '', run: 'run-1', source: 'journal' };
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  for (const text of [holdLine(hold), holdRefusal(hold)]) assert.ok(text.includes(`that is 28 Dec 2026, 22:05 in ${timeZone}`), text);
});

test('a reached spend limit names no time to wait for and says what a person can do', () => {
  for (const words of ["You've hit your monthly spend limit · /usage-credits to raise it", "You've hit your org's monthly spend limit · resets 3pm (UTC)", "You've hit your channel's monthly spend limit."]) {
    const project = stateProject();
    recordHolds(project, { run: 'run-1', at: iso(AT), nodes: [failed(`the provider's usage or credit limit is used up: ${words}`)] });
    const [hold] = held(project, AT + 24 * 60 * MINUTE);
    assert.equal(hold?.route, ROUTE, words);
    assert.equal(hold.until, null);
    for (const text of [holdLine(hold, 'claude:c'), holdRefusal(hold, 'claude:c')]) {
      assert.match(text, /spend limit/);
      assert.match(text, /waiting does not lift.*raise it under Usage in the Claude settings, then clear it with hb run --clear-route-hold claude\/claude-sonnet-5-5 --as claude:c/);
      assert.doesNotMatch(text, /until|credits are exhausted/);
    }
  }
});

test('an ordinary failure that speaks of a limit holds nothing', () => {
  for (const text of [
    "AssertionError: expected 'You've hit your session limit · resets 3pm' to be null",
    'test/words.test.mjs failed: "You\'ve hit your monthly spend limit" was not shown',
    "not ok 3 - You've hit your session limit holds the route until 3pm",
    'src/upload.mjs: the session limit of 20 files is reached; it resets 3pm',
    "You've hit your limit of 3 open files",
    "You've hit your fast limit · resets in 12m",
    'the file is over its limit of 1500 lines',
  ]) assert.equal(classifyFailure(text, AT), null, text);
});
