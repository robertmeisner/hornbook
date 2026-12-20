// DH-1635: hb run --check of a final run reports its declared deliverables and prints each one it could not keep, with
// the same verdict and exit code as a run that declares none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { HB, RUN, checkRun, stage } from './run-retrospective-helpers.mjs';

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

test('selected media survive repeated checks and artifact cleanup in the JSON listing', () => {
  const s = stage({ workflow: 'harness-check', improvement: QUIET, seed: false });
  const previews = ['image.png', 'sample.wav', 'clip.mp4'];
  const files = [...previews, 'draft.png'];
  for (const file of files) fs.writeFileSync(path.join(s.artifacts, file), file);
  fs.writeFileSync(path.join(s.artifacts, 'deliverables.json'), JSON.stringify({ files, previews }));
  const { deliverables, verdict } = summaryOf(checkRun(s));
  assert.equal(deliverables.status, 'complete', JSON.stringify(deliverables.items));
  const manifest = JSON.parse(fs.readFileSync(path.join(s.p, deliverables.manifest)));
  assert.deepEqual(deliverables, { ...manifest, manifest: deliverables.manifest });
  assert.deepEqual(manifest.items.filter(i => i.preview === true).map(i => i.path), previews);
  const again = summaryOf(checkRun(s));
  assert.equal(again.verdict, verdict);
  assert.deepEqual(again.deliverables, deliverables);
  fs.rmSync(s.artifacts, { recursive: true });
  const listed = JSON.parse(execFileSync(process.execPath, [HB, 'deliverables', 'list', '--json', '--project', s.p], { cwd: s.p, windowsHide: true }));
  assert.deepEqual(listed, files.map((file, index) => ({
    kind: 'output', path: `hb-deliverables/DH-1/${RUN}/files/${file}`, sha256: manifest.items[index].sha256,
    task: 'DH-1', run: RUN, status: 'preserved', ...(previews.includes(file) && { preview: true }),
  })));
});
