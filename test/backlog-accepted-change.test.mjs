// DH-2001: `hb task show --json` names the change a task's owner first accepted (`acceptedChange`), the range of the
// verify receipt its first acceptance names, so work returned after acceptance is judged on the change that was returned
// and not on its repair. Local fixture project, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { advance, git, makeReady, setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });

const OWNER = 'human:robert';
const receipt = (project, ledger, file) => JSON.parse(git(project, 'show', `${ledger}:${file}`));

test('show --json names the first accepted change, not the repair accepted after a return', () => {
  const p = setup(1);
  makeReady(p.project, 'DH-1');
  task(p.project, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(p.project, 'DH-1', 'DONE');
  const first = task(p.project, ['show', 'DH-1', '--json']);
  const firstVerify = receipt(p.project, first.ledger, first.accepted);

  task(p.project, ['reject', 'DH-1', '--to', 'VERIFY', '--reason', 'the total is wrong', '--channel', 'chat: no'], { as: OWNER });
  fs.writeFileSync(path.join(p.project, 'repair.txt'), 'repair\n');
  git(p.project, 'add', 'repair.txt');
  git(p.project, 'commit', '-qm', 'repair DH-1');
  git(p.project, 'push', '-q', 'origin', 'main');
  const repaired = git(p.project, 'rev-parse', 'HEAD');
  task(p.project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(tmp(), 'v.json', { integrated: repaired, integration: 'main', range: { base: firstVerify.range.head, head: repaired }, reviewedHead: firstVerify.reviewedHead, checks: [{ name: 'test', exitCode: 0 }] })], { as: 'claude:coord' });
  task(p.project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'code', head: repaired, findings: [] })], { as: 'claude:reviewer' });
  task(p.project, ['accept', 'DH-1', '--channel', 'chat: accepted again'], { as: OWNER });

  const shown = task(p.project, ['show', 'DH-1', '--json']);
  assert.equal(shown.derived.stage, 'DONE');
  assert.notEqual(shown.accepted, first.accepted, 'the second acceptance names another verify');
  assert.equal(receipt(p.project, shown.ledger, shown.accepted).range.head, repaired);
  const decision = task(p.project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'owner-decision' && r.outcome === 'accept');
  assert.deepEqual(shown.acceptedChange, {
    base: firstVerify.range.base, head: firstVerify.range.head, integrated: firstVerify.integrated, verify: first.accepted, at: receipt(p.project, shown.ledger, decision.receipt).at,
  });
});

test('show --json gives a null acceptedChange to a task that has no acceptance', () => {
  const p = setup(1);
  assert.equal(task(p.project, ['show', 'DH-1', '--json']).acceptedChange, null);
});
