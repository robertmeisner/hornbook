import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkSpend } from '../src/run-costs.mjs';
import { appendRunsLine, checkRun, journalLines, writeDeliveryLine } from '../src/verdict-recording.mjs';
import { readJournal } from '../src/ui-workflows.mjs';
import { DEFAULT_LIMITS } from '../src/limits.mjs';
import { statePath } from '../src/names.mjs';
import { deliverProject, writeDeliveryArchonShim } from './deliver-fixture.mjs';
import { TEST_TMP } from './temp-root.mjs';

const old = JSON.stringify({ run: 'earlier', verdict: 'passed' });
const next = { run: 'next', verdict: 'blocked', note: 'é' };
const record = JSON.stringify(next) + '\n';
function fixture(prefix) {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'journal-'));
  fs.mkdirSync(path.join(project, '.hornbook'));
  const file = statePath(project, 'runs.jsonl');
  if (prefix !== undefined) fs.writeFileSync(file, prefix);
  return { project, file };
}

for (const [label, prefix, warnings] of [
  ['complete tail', old, 0],
  ['damaged tail fragment', old + '\n{"run":', 1],
  ['damaged tail NULs', Buffer.concat([Buffer.from(old + '\n'), Buffer.alloc(466)]), 1],
]) test(label, () => {
  const { project, file } = fixture(prefix);
  appendRunsLine(project, next);
  const { verdicts, unreadable } = readJournal(project);
  assert.deepEqual([verdicts.map(v => v.run), unreadable], [['earlier', 'next'], warnings]);
  assert.deepEqual(fs.readFileSync(file), Buffer.concat([Buffer.from(prefix), Buffer.from('\n' + record)]));
});

test('both writers preserve clean boundaries and delivery syncs each append', t => {
  const sync = t.mock.method(fs, 'fsyncSync');
  for (const append of [appendRunsLine, writeDeliveryLine]) {
    for (const prefix of [undefined, '', old + '\n', old]) {
      const { project, file } = fixture(prefix);
      const writes = t.mock.method(fs, 'writeSync');
      append(project, next);
      assert.equal(writes.mock.callCount(), 1);
      writes.mock.restore();
      assert.deepEqual(fs.readFileSync(file), Buffer.from((prefix ? old + '\n' : '') + record));
    }
  }
  assert.equal(sync.mock.callCount(), 4);
});

for (const [label, method, fail, reason] of [
  ['zero-byte delivery', 'writeSync', () => 0, /0 of/],
  ['denied', 'writeSync', () => { throw new Error('EACCES'); }, /EACCES/],
  ['short read', 'readSync', () => 0, /read/],
]) test('refused append ' + label, t => {
  const { project, file } = fixture(old);
  const io = t.mock.method(fs, method, fail);
  assert.throws(() => writeDeliveryLine(project, next), error => {
    assert.ok(error.message.includes(file));
    assert.match(error.message, reason);
    assert.match(error.message, /inspect.*retry/i);
    return true;
  });
  assert.equal(io.mock.callCount(), 1);
  io.mock.restore();
  assert.equal(fs.readFileSync(file, 'utf8'), old);
});

const runId = '00000000-0000-4000-8000-000000000191';
const workflow = 'hornbook-groom';
for (const verdict of ['blocked', 'interrupted']) test('recording paths ' + verdict, async t => {
  const { root, project, home } = deliverProject();
  const shim = path.join(root, 'shim.cjs');
  const source = path.join(root, 'detail.json');
  fs.writeFileSync(source, JSON.stringify({
    id: runId, workflow_name: workflow, status: 'failed', user_message: 'DH-1',
    completed_at: '2026-11-29T10:00:00Z', transcript_path: path.join(root, 'archon/logs', runId + '.jsonl'),
    metadata: verdict === 'interrupted' ? { stop_reason: { reason: 'process_terminated', signal: 'SIGTERM' }, error: 'Process terminated (SIGTERM)' } : {},
  }));
  writeDeliveryArchonShim(shim, source);
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { ...env, HB_HOME: home, NODE_OPTIONS: '--require="' + shim.replaceAll('\\', '/') + '"' };
  delete process.env.HB_READONLY;
  fs.writeFileSync(statePath(project, 'runs.jsonl'), '{"run":');
  assert.equal((await checkRun(project, runId, 'claude:coord')).verdict, verdict);
  assert.equal(journalLines(project).find(row => row.run === runId)?.verdict, verdict);
});

test('recording paths spend stop', () => {
  const { project } = fixture('{"run":');
  const spend = { costUsd: { source: 'provider', value: 40.5 }, tokens: { source: 'provider', value: { input: 10, output: 10, cacheRead: 0, cacheWrite: 1 } } };
  const detail = { nodes: [{ nodeId: 'draft', state: 'completed', execution: { node: { id: 'draft', kind: 'agent' }, spend } }] };
  const reason = checkSpend(project, { runId, workflow, detail, limits: { ...DEFAULT_LIMITS, runUsd: 30 }, dayBefore: { usd: 0, tokens: 0 } });
  assert.match(reason, /^run limit \$40\.50 of \$30\.00 reached after step draft$/);
  assert.equal(journalLines(project).find(row => row.run === runId)?.stopped, reason);
});
