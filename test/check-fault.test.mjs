// DH-2875: the line a failed check is quoted with, and the steps after a landing a check refused. Both are text for people.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildCheckSays, checkSays, faultLine, landingSteps } from '../src/check-fault.mjs';
import { removeFolder } from './remove-folder.mjs';

test('the line that names the error is quoted, not the last one', () => {
  const missing = ['node:internal/modules/cjs/loader:1228', '  throw err;', '  ^', '', "Error: Cannot find module '/app/check.mjs'", '    at node:internal/main:1:2', '  code: \'MODULE_NOT_FOUND\'', '}', '', 'Node.js v22.0.0', ''];
  for (const end of ['\n', '\r\n']) assert.equal(faultLine(missing.join(end)), "Error: Cannot find module '/app/check.mjs'");
  assert.equal(faultLine('building\n\u001b[31mfatal: bad object\u001b[39m\ndone\n'), 'fatal: bad object');
  // A passing test may name an error in its title, and a runner echoes its command.
  assert.equal(faultLine('> app@1.0.0 test\n✔ throws TypeError on no input (2ms)\nok 1 - reads an error\nℹ fail 1\n✖ failing tests:\n\n✖ adds two numbers (1ms)\n'), '✖ adds two numbers (1ms)');
});

test('output that names no error shows its last lines, and a long line is cut', () => {
  assert.equal(faultLine('one\ntwo\n\nthree\r\nfour\n'), 'two / three / four');
  const cut = faultLine(`Error: ${'x'.repeat(5000)}`);
  assert.deepEqual([cut.length, cut.at(-1)], [300, '…']);
  assert.equal(faultLine(' \n'), null);
});

test('a log that is gone or empty never hides the refusal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-check-fault-'));
  try {
    fs.writeFileSync(path.join(dir, 'empty.log'), '');
    fs.writeFileSync(path.join(dir, 'red.log'), 'Error: no\n');
    assert.equal(checkSays([{ name: 'test', log: 'gone.log' }], dir), '');
    assert.equal(checkSays([{ name: 'test', log: 'empty.log' }], dir), '; full output: empty.log');
    assert.equal(checkSays([{ name: 'lint', log: 'gone.log' }, { name: 'test', log: 'red.log' }], dir), '; test says: Error: no; full output: red.log');
    assert.deepEqual([buildCheckSays(undefined), buildCheckSays(dir)], ['', '']);
  } finally { removeFolder(dir); }
});

test('the steps name hb deliver to the claimant and the commands by hand to everybody else', () => {
  const landing = { task: 'DH-1', run: 'run-1', actor: 'claude:coord', integration: 'develop' };
  const own = landingSteps({ ...landing, claimant: 'claude:coord' });
  assert.match(own, /fix that and run hb deliver DH-1 --as claude:coord, which runs the checks again; when develop had the fault .* once that has landed, run hb deliver DH-1 --as claude:coord, which starts a fresh landing/);
  const other = landingSteps({ ...landing, claimant: 'codex:w1' });
  assert.doesNotMatch(other, /hb deliver/);
  assert.match(other, /fix that and run hb run --check run-1 --as claude:coord, .* run hb run --check run-1 --close --as claude:coord and then hb run hornbook-integrate --task DH-1 --as claude:coord, which/);
  for (const text of [own, other]) assert.match(text, /hb run --check run-1 --close --as claude:coord and then hb run hornbook-conflict --task DH-1 --as (claude:coord|codex:w1)$/);
  // A fault the branch is known to have leaves one step.
  assert.equal(landingSteps({ ...landing, claimant: null, onTarget: true }), 'repair develop in a task of its own; once that has landed, run hb run --check run-1 --close --as claude:coord and then hb run hornbook-integrate --task DH-1 --as claude:coord, which starts a fresh landing');
});
