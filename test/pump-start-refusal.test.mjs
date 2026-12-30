// DH-2431: a fresh launch hb refused before any run started prints `not started: <code>` after its `hb: ` line, and the
// pump's start result carries it as `notStarted` (docs/guide/pump-start-result.md). Pure functions, no process or Archon.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as archon from '../src/task-branch.mjs';
import { pumpStartResult } from '../src/pump.mjs';

const MESSAGE = "DH-9's latest run (run-1) stopped on a coordinator item: decide. Nothing has answered it since; nothing launched.";
const fail = (stderr, status = 1) => pumpStartResult({ ok: false, status, stdout: '', stderr });

test('a refusal made before any run started reads as notStarted beside the error', () => {
  const read = fail(`hb: ${MESSAGE}\nnot started: stop-unanswered\n`);
  assert.deepEqual(read, { error: MESSAGE, claimChanged: false, notStarted: 'stop-unanswered' });
});

test('hb prints the line only for an error carrying a refusal code', () => {
  const refused = Object.assign(new Error(MESSAGE), { refusal: 'stop-unanswered' });
  assert.equal(archon.notStartedLine?.(refused), 'not started: stop-unanswered');
  assert.equal(archon.notStartedLine?.(new Error('plain')), undefined);
  assert.equal(archon.notStartedLine?.(Object.assign(new Error('empty'), { refusal: '' })), undefined);
  assert.equal(archon.notStartedLine?.(undefined), undefined);
});

test('deferred, unreadable and plain failures carry no notStarted', () => {
  assert.equal('notStarted' in fail('hb: launch deferred: waiting for a slot\n'), false);
  assert.equal('notStarted' in pumpStartResult({ ok: true, status: 0, stderr: '', stdout: 'not json' }), false);
  assert.deepEqual(fail('hb: boom\n'), { error: 'boom', claimChanged: false });
});
