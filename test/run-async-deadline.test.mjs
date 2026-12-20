import assert from 'node:assert/strict';
import test from 'node:test';
import { lateClose } from './late-close.mjs';

test('a deadline before close wins even after exit zero and drains both pipes', async (t) => {
  assert.deepEqual(await lateClose(t), {
    timedOut: true, ok: false, status: null, error: null, stdout: '{"run":"run-1"}\n', stderr: 'late diagnostic\n',
  });
});
