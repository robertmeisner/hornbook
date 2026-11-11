// A receipt type this hb does not know, as a newer release writes one before a rollback: it is left out of every gate,
// path-ownership and verify still answer for the whole ledger, and verify names it once as a warning.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildModel } from '../components/backlog/lib/state.mjs';
import { fixtures, git, task } from './backlog-helpers.mjs';

const REL = 'receipts/DH-1/20261111T090000Z-from-a-newer-hb-00000000.json';
const NEWER = { task: 'DH-1', type: 'from-a-newer-hb', at: '2026-11-11T09:00:00.000Z', actor: { id: 'claude:coord', kind: 'agent', host: 'claude', session: 's-coord', model: 'm' }, role: 'coordinator', harness: { release: 'test', scriptHash: 'test' } };
const WARNING = `${REL}: receipt type from-a-newer-hb is not known to this hb (written by a newer hb); it is not counted`;

test('the model leaves a receipt of an unknown type out and names it as written by a newer hb; a receipt without a type stays an error', () => {
  const model = buildModel(new Map([[REL, JSON.stringify(NEWER)]]), new Map());
  assert.deepEqual([model.errors, model.newer, model.receipts.get('DH-1')], [[], [WARNING], undefined]);
  const typeless = buildModel(new Map([[REL, JSON.stringify({ ...NEWER, type: undefined })]]), new Map());
  assert.deepEqual([typeless.errors.length, typeless.newer], [1, []]);
});

test('with such a receipt on the ledger, path-ownership answers, the task is unchanged, and verify names it once as a warning', () => {
  const p = fixtures.claimed();
  const before = task(p.project, ['status', 'DH-1', '--json']);
  const wt = path.join(p.project, 'backlog');
  fs.mkdirSync(path.dirname(path.join(wt, REL)), { recursive: true });
  fs.writeFileSync(path.join(wt, REL), `${JSON.stringify(NEWER, null, 2)}\n`);
  git(wt, 'add', '-A');
  git(wt, 'commit', '-qm', 'a receipt a newer hb wrote');
  git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
  assert.ok(Array.isArray(task(p.project, ['path-ownership', 'DH-1', 'src/x.mjs', '--json']).paths), 'path-ownership reads the whole ledger and answers');
  const after = task(p.project, ['status', 'DH-1', '--json']);
  assert.deepEqual([after.stage, after.version], [before.stage, before.version]);
  const verified = task(p.project, ['verify', '--json'], { anyExit: true });
  assert.deepEqual(verified.warnings.filter((w) => w.includes('from-a-newer-hb')), [WARNING]);
  assert.deepEqual(verified.problems.filter((x) => x.includes('from-a-newer-hb')), []);
});
