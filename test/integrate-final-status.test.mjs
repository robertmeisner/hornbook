import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { check, COORD, fixture, hb, integrate, journal, journalFiles, refusal, ROOT, useArchon, verifies } from './integrate-helpers.mjs';

test('a finding recorded before the receipt blocks completion until adjudicated, without duplicating the receipt', async () => {
  const p = fixture();
  useArchon(p);
  process.env.HB_TEST_INTEGRATE_HOOK_BEFORE_RECORD = `node "${path.join(ROOT, 'test/fixtures/integrate/move-task.mjs').replaceAll(path.sep, '/')}" "${p.project.replaceAll(path.sep, '/')}" finding`;
  try {
    assert.equal(await refusal(integrate(p)), 'acceptance-blocked');
  } finally {
    delete process.env.HB_TEST_INTEGRATE_HOOK_BEFORE_RECORD;
  }
  const run = journalFiles(p)[0].replace('.json', '');
  assert.deepEqual([journal(p, run).phase, journal(p, run).refusal.from], ['refused', 'recorded']);
  assert.equal(verifies(p).length, 1);
  const blocked = hb(p, ['run', '--check', run, '--as', COORD]);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /range-differs/);
  assert.equal(journal(p, run).refusal.from, 'recorded');
  const recheck = task(p.project, ['history', '--task', 'DH-1', '--json']).history.filter((h) => h.type === 'recheck').at(-1).receipt;
  const file = writeJsonFile(tmp(), 'adjudication.json', { subject: 'code', dispositions: [{ receipt: recheck, finding: 'F1', disposition: 'rejected', note: 'not applicable' }] });
  task(p.project, ['record', 'DH-1', 'adjudication', '--file', file], { as: COORD });
  assert.equal((await check(p, run)).recorded.status, 'ACCEPTANCE');
  assert.equal(journal(p, run).phase, 'done');
  assert.equal(verifies(p).length, 1);
});
