import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOptions, reconcileStream, redactEvidence } from '../src/trial.mjs';

const data = { scenarios: [{ id: 'refine' }, { id: 'deliver' }] };
const args = ['--candidate', 'release', '--source', 'source', '--scenarios', 'all', '--arms', 'claude,codex', '--output', 'out', '--max-usd', '1', '--max-turns', '2'];
test('validates trial selections and caps at the boundary', () => {
  assert.deepEqual(parseOptions(args, data).scenarios, ['refine', 'deliver']);
  for (const invalid of [args.slice(0, -2), [...args.slice(0, -1), '0'], [...args.slice(0, 5), 'unknown', ...args.slice(6)]]) {
    assert.throws(() => parseOptions(invalid, data));
  }
});


test('provider accounting rejects malformed and duplicate terminal events', () => {
  const result = { type: 'result', session_id: 's', usage: { input_tokens: 4, output_tokens: 2 }, total_cost_usd: 0.1 };
  const assistant = { type: 'assistant', session_id: 's' };
  const stream = [assistant, result].map(JSON.stringify).join('\n');
  assert.deepEqual(reconcileStream('claude', stream, 'l', 'stream.jsonl').usage, { launch_id: 'l', provider: 'claude', session_id: 's', turns: 1, input_tokens: 4, output_tokens: 2, usd: 0.1, sources: ['stream.jsonl'] });
  assert.ok(reconcileStream('claude', `${stream}\n${JSON.stringify(result)}\n{`, 'l', 'stream').reasons.length);
  const codex = [{ type: 'thread.started', thread_id: 't' }, { type: 'turn.completed', usage: { input_tokens: 3, output_tokens: 1 } }].map(JSON.stringify).join('\n');
  assert.equal(reconcileStream('codex', codex, 'l', 'stream').usage.usd, null);
  assert.equal(reconcileStream('codex', codex, 'l', 'stream', 0.2).usage.usd, 0.2);
});


test('redacts credential fields and supplied multiline secrets', () => {
  const value = redactEvidence({ authorization: 'Bearer abc', text: 'before first\nsecond after', nested: { API_KEY: 'private' } }, ['first\nsecond'], {});
  assert.equal(value.text, 'before [REDACTED]\n after');
  assert.equal(value.authorization, '[REDACTED]');
  assert.equal(value.nested.API_KEY, '[REDACTED]');
});
