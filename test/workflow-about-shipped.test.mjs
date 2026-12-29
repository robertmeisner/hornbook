// DH-1422: every shipped workflow says what it and each of its steps are for, in short texts with a lane per step.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { expandRounds } from '../src/build.mjs';
import { aboutProblems, readAbout } from '../src/workflow-about.mjs';

const root = path.join(import.meta.dirname, '../components/workflows');
const shipped = fs.readdirSync(root).filter((name) => !name.startsWith('.')).map((name) => [name, fs.readFileSync(path.join(root, name, `${name}.yaml`), 'utf8')]);

test('described', () => {
  assert.equal(shipped.length, 11, 'the eleven shipped workflows');
  for (const [name, yaml] of shipped) assert.deepEqual(aboutProblems(name, yaml), [], name);
});

test('short', () => {
  for (const [name, yaml] of shipped) {
    const { about, steps } = readAbout(yaml, name);
    assert.ok(about && about.length <= 400, `${name}: workflow text of at most 400 characters (${about?.length})`);
    for (const [id, s] of Object.entries(steps)) {
      assert.ok(s.about && s.about.length <= 200, `${name}.${id}: step text of at most 200 characters (${s.about?.length})`);
      assert.ok(s.lane, `${name}.${id}: a lane`);
    }
  }
});

// A marker at node indentation ends a node block for the build, so under a cycle's `- id:` it would hide `hb_rounds`.
test('cycles still expand', () => {
  for (const [name, yaml] of shipped) assert.doesNotMatch(expandRounds(yaml, name), /^\s+hb_rounds:/m, name);
});
