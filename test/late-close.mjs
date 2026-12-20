import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { runAsync } from '../src/util.mjs';

export function lateClose(t) {
  let child;
  t.mock.method(ChildProcess.prototype, 'spawn', function (options) {
    assert.equal(options.file, 'late-command');
    child = this; // No PID, so cleanup cannot target a real process.
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    return 0;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const result = runAsync('late-command', [], { timeout: 600000 });
  child.emit('exit', 0);
  t.mock.timers.tick(600000);
  child.stdout.end('{"run":"run-1"}\n');
  child.stderr.end('late diagnostic\n');
  child.emit('close', 0);
  return result;
}
