import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { clone, fixtures, git, run } from './backlog-helpers.mjs';

const RACE = pathToFileURL(path.join(import.meta.dirname, 'lock-race.mjs')).href;
const ledgerOf = (remote) => git(remote, 'rev-parse', 'refs/heads/hb/backlog');
const claimReceipts = (p, commit) => git(p.remote, 'ls-tree', '-r', '--name-only', commit, 'receipts/DH-1').split('\n').filter((f) => f.includes('-claim-'));

// `hb task claim DH-1` as a program whose ledger pushes lose to another writer, who writes `file` before each of the
// first `mode` pushes ('always': every push). The waits between attempts are cut to 1 ms.
function claim(mode, file) {
  const p = fixtures.ready();
  const other = clone(p.root, p.remote, 'rival');
  const before = ledgerOf(p.remote);
  const r = run(p.project, ['claim', 'DH-1'], { as: 'codex:w1', nodeArgs: ['--import', RACE],
    env: { HB_TEST_RACE: mode, HB_TEST_RACE_OTHER: other, HB_TEST_RACE_FILE: file, HB_TEST_LEDGER_WAIT_MS: '1' } });
  return { p, r, before, tip: ledgerOf(p.remote) };
}

test('unrelated writes: a claim that loses its first six pushes to another task\'s records is rebuilt each time and recorded', () => {
  const { p, r, before, tip } = claim('6', 'receipts/DH-2/race.txt');
  assert.equal(r.status, 0, r.stderr);
  // Six rival writes, then the claim on top of the last of them.
  assert.equal(git(p.remote, 'rev-list', '--count', `${before}..${tip}`), '7');
  assert.equal(git(p.remote, 'log', '-1', '--format=%s', `${tip}^`), 'concurrent write of receipts/DH-2/race.txt');
  assert.equal(claimReceipts(p, tip).length, 1);
});

test('own write: a claim whose every push loses to a write of its own task\'s receipts stops after five attempts and names the last moving commit', () => {
  const { p, r, before, tip } = claim('always', 'receipts/DH-1/race.txt');
  assert.equal(r.status, 75, r.stderr);
  assert.equal(git(p.remote, 'rev-list', '--count', `${before}..${tip}`), '5');
  assert.match(r.stderr, /contention: the ledger moved during 5 attempts/);
  assert.ok(r.stderr.includes(`${tip.slice(0, 12)} "concurrent write of receipts/DH-1/race.txt"`), r.stderr);
  assert.deepEqual(claimReceipts(p, tip), []);
});
