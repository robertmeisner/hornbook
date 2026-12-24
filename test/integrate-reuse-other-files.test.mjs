// DH-2737: a landing whose files differ from the reviewed ones runs the host checks and says so. It has a file of its own
// so that integrate-ordinary-reuse.test.mjs stays near the time budget of one file.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { otherClone } from './integrate-helpers.mjs';
import { ordinaryReuse } from './integrate-tier-reuse-helper.mjs';

test('a landing on a branch that gained other files runs the host checks and names that reason', () => {
  const { archon, before, result, stderr } = ordinaryReuse(({ p }) => {
    const clone = otherClone(p);
    fs.writeFileSync(path.join(clone, 'other.txt'), 'other work\n');
    git(clone, 'add', 'other.txt');
    git(clone, 'commit', '-qm', 'other work');
    git(clone, 'push', '-q', 'origin', 'HEAD:main');
  });
  assert.equal(result.outcome, 'acceptance-required', JSON.stringify(result));
  assert.equal(archon.checksRun(), before + 1, 'the host check did not run');
  assert.deepEqual(stderr.split(/\r?\n/).filter((line) => line.includes('checks run again')), ["hb: the reviewed build's checks run again: the files differ from the reviewed ones"]);
});
