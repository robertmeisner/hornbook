// DH-2202: a ledger history read rewrites the kept replay only when none is usable or the ledger is `keepEvery` commits
// past its tip; reads in between replay the newer commits in memory and answer as a fresh replay does.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { makeLedgerFixture } from './ledger-history-fixture.mjs';

const keptFile = (f) => path.join(f.project, '.git', 'hb', 'cache', 'history-replay-2.bin');
const data = ({ tipModel, ...rest }) => ({ ...rest, tasks: tipModel.tasks, receipts: tipModel.receipts });

function moved(name) {
  const f = makeLedgerFixture(name);
  f.ledger.init('2026-11-01T00:00:00Z');
  const t1 = f.ledger.taskSpec('APP-1', { created_date: '2026-11-02 00:00' });
  f.ledger.commit('2026-11-02T01:00:00Z', [[t1.file, t1.raw],
    f.ledger.receipt('APP-1', 'draft', 'claude:drafter', 'coordinator', '2026-11-02T00:00:00Z', { taskVersion: t1.version })]);
  readLedgerHistory(f.project);
  const kept = fs.readFileSync(keptFile(f));
  const t2 = f.ledger.taskSpec('APP-2', { created_date: '2026-11-02 02:00' });
  f.ledger.commit('2026-11-02T02:00:00Z', [[t2.file, t2.raw]]);
  f.ledger.commit('2026-11-02T03:00:00Z', [
    f.ledger.receipt('APP-2', 'draft', 'claude:drafter', 'coordinator', '2026-11-02T03:00:00Z', { taskVersion: t2.version })]);
  return { f, kept };
}

test('AC #2 two new ledger commits leave the kept replay byte-identical and answer as a fresh replay', () => {
  const { f, kept } = moved('replay-keep-few');
  const read = readLedgerHistory(f.project);
  assert.ok(fs.readFileSync(keptFile(f)).equals(kept), 'the kept replay is not rewritten');
  assert.equal(read.commits.length, 4);
  fs.rmSync(keptFile(f));
  assert.deepEqual(data(read), data(readLedgerHistory(f.project)));
});

test('AC #2 with keepEvery 2, two new ledger commits rewrite the kept replay', () => {
  const { f, kept } = moved('replay-keep-every');
  const read = readLedgerHistory(f.project, { keepEvery: 2 });
  assert.ok(!fs.readFileSync(keptFile(f)).equals(kept), 'the kept replay is rewritten');
  const again = fs.readFileSync(keptFile(f));
  assert.deepEqual(data(readLedgerHistory(f.project)), data(read));
  assert.ok(fs.readFileSync(keptFile(f)).equals(again), 'a read at the kept tip rewrites nothing');
});
