// DH-2161: a second approval of a version whose READY approval already stands writes nothing, names the standing
// approval and exits 0. Throwaway ledgers from the shared READY fixture; no network, no provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, ledgerTip, run, task } from './backlog-helpers.mjs';

const PO = 'human:robert';
const approvals = (project) => task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'po-decision');

test('a second approval of an approved version leaves the ledger untouched and says so', () => {
  const { project, remote } = fixtures.ready();
  const [first] = approvals(project);
  const tip = ledgerTip(remote);
  const res = run(project, ['ready', 'DH-1', '--channel', 'chat: "again"'], { as: PO });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(ledgerTip(remote), tip);
  const version = task(project, ['status', 'DH-1', '--json']).version;
  assert.match(res.stdout, new RegExp(`^DH-1 is already approved at version ${version.slice(0, 12)} by ${PO} in ${first.receipt} \\(.+\\); nothing recorded\\n$`));
  assert.equal(res.stderr, '');
  assert.equal(approvals(project).length, 1);
});

test('the --json form names the approval that already stands', () => {
  const { project, remote } = fixtures.ready();
  const [first] = approvals(project);
  const tip = ledgerTip(remote);
  const res = run(project, ['ready', 'DH-1', '--channel', 'chat: "again"', '--json'], { as: PO });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(ledgerTip(remote), tip);
  const out = JSON.parse(res.stdout);
  assert.equal(out.unchanged, true);
  assert.equal(out.approval, first.receipt);
  assert.equal(out.id, 'DH-1');
  assert.equal(out.version, task(project, ['status', 'DH-1', '--json']).version);
});
