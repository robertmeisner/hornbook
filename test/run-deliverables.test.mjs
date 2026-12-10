// DH-1635: hb run --check of a final run reports its declared deliverables and prints each one it could not keep, with
// the same verdict and exit code as a run that declares none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { RUN, checkRun, stage } from './run-retrospective-helpers.mjs';

const QUIET = { retrospective: 'off', file_to: 'project' };
const summaryOf = (res) => JSON.parse(res.stdout.split('\n').filter((l) => !l.startsWith('suggestions: ')).join('\n'));

test('a final run with an incomplete declaration reports it without changing the verdict or exit code', () => {
  const plain = stage({ workflow: 'harness-check', improvement: QUIET, seed: false });
  const declared = stage({ workflow: 'harness-check', improvement: QUIET, seed: false });
  fs.writeFileSync(path.join(declared.artifacts, 'kept.txt'), 'kept\n');
  fs.writeFileSync(path.join(declared.artifacts, 'deliverables.json'), JSON.stringify({ files: ['kept.txt', 'mockups/home.png'] }));

  const without = checkRun(plain);
  const withIt = checkRun(declared);
  const a = summaryOf(without);
  const b = summaryOf(withIt);
  assert.equal(a.deliverables, null, without.stderr);
  assert.equal(b.deliverables.status, 'incomplete', withIt.stderr);
  assert.equal(b.deliverables.manifest, `hb-deliverables/DH-1/${RUN}/manifest.json`);
  assert.deepEqual(b.deliverables.items.map((i) => [i.path, i.status]), [['kept.txt', 'preserved'], ['mockups/home.png', 'missing']]);
  assert.equal(fs.readFileSync(path.join(declared.p, `hb-deliverables/DH-1/${RUN}/files/kept.txt`), 'utf8'), 'kept\n');
  const lines = withIt.stderr.split('\n').filter((l) => l.startsWith('deliverables: '));
  assert.deepEqual(lines, ['deliverables: incomplete: mockups/home.png: missing; the run did not write this file; start a new run of the task to make it']);
  assert.ok(!without.stderr.includes('deliverables: '), without.stderr);
  assert.equal(b.verdict, a.verdict);
  assert.equal(withIt.status, without.status);
});
