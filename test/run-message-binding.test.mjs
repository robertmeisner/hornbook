// The task, subject and target a recheck or weighing confirmation reads from Archon's recorded run message, and the
// optional provider profile line bound to the run record's admitted profile (DH-1574).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boundRunMessage } from '../src/run-message-binding.mjs';

const variant = 'a'.repeat(64);
const other = 'b'.repeat(64);
const profiled = { run: 'r1', profile: { id: 'claude-subscription', variant } };
const plain = { run: 'r1' };
const line = (id = 'claude-subscription', v = variant) => `Provider profile: ${id} ${v}`;

test('a one-line message reads as today, with or without a recorded profile', () => {
  assert.deepEqual(boundRunMessage('DH-1 task abc123\n', plain, 'recheck'), { task: 'DH-1', subject: 'task', target: 'abc123' });
  assert.deepEqual(boundRunMessage('DH-1 code abc123', profiled, 'recheck'), { task: 'DH-1', subject: 'code', target: 'abc123' });
  assert.deepEqual(boundRunMessage('DH-1 task', profiled, 'adjudicate'), { task: 'DH-1', subject: 'task' });
  assert.throws(() => boundRunMessage('DH-1 task', plain, 'recheck'), /^Error: run r1 has no "<task> <subject> <target>" message; nothing recorded$/);
  assert.throws(() => boundRunMessage('DH-1', plain, 'adjudicate'), /^Error: run r1 has no "<task> <subject>" message; nothing recorded$/);
  assert.throws(() => boundRunMessage(undefined, plain, 'adjudicate'), /has no "<task> <subject>" message; nothing recorded$/);
});

test('a profile line naming the admitted profile id and variant is accepted', () => {
  assert.deepEqual(boundRunMessage(`DH-1 task abc123\n${line()}`, profiled, 'recheck'), { task: 'DH-1', subject: 'task', target: 'abc123' });
  assert.deepEqual(boundRunMessage(`DH-1 code\r\n${line()}\n`, profiled, 'adjudicate'), { task: 'DH-1', subject: 'code' });
});

test('a profile line that does not bind to the run record is refused with nothing recorded', () => {
  const refused = (message, record, shape = 'recheck') => assert.throws(() => boundRunMessage(message, record, shape), /nothing recorded$/);
  refused(`DH-1 task abc123\n${line('codex-api')}`, profiled);
  refused(`DH-1 task abc123\n${line(undefined, other)}`, profiled);
  refused(`DH-1 task\n${line(undefined, other)}`, profiled, 'adjudicate');
  refused(`DH-1 task abc123\n${line()}`, plain);
  refused(`DH-1 task\n${line()}`, { run: 'r1', profile: { id: 'claude-subscription', workflow: 'hornbook-adjudicate' } }, 'adjudicate');
  for (const malformed of ['Provider profile: claude-subscription', `Provider profile: Claude ${variant}`, `Provider profile: claude-subscription ${variant.slice(1)}`, ` ${line()}`, 'Run input: none']) {
    refused(`DH-1 task abc123\n${malformed}`, profiled);
  }
  refused(`DH-1 task abc123\n${line()}\n${line()}`, profiled);
  refused(`DH-1 task abc123\n${line()}\nRun input: none`, profiled);
  refused(`DH-1 task\n${line()}\nextra`, profiled, 'adjudicate');
});
