// DH-2262: hb task landed --same-tree. On a private workflow route a project may publish one release commit whose files
// are exactly those of the accepted work but none of its history; the landing is recorded when the public commit's tree
// equals the tree of the accepted integration commit or of a later private integration commit that contains it. Every
// new private-route receipt names its test and the private commit compared. Offline: local bare remotes only.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateReceipt } from '../components/backlog/lib/state.mjs';
import { advance, git, ledgerTip, makeReady, setup, sharedSnapshot, task } from './backlog-helpers.mjs';
import { guideText } from './guide-text.mjs';
import { privateMain, privateRoute, publicHb } from './private-route-fixture.mjs';

// Throwaway ledgers do not need git's automatic gc or maintenance, which starts a process per commit and fetch.
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const COORD = 'claude:coord';
const CHANNEL = 'chat 2026-12-16: "the owner published release 1.0"';

// DH-1 and DH-2 are DONE, integrated on main one after the other, with the manifest the private route rewrites.
const built = () => sharedSnapshot('landed same-tree', () => {
  const p = setup(2);
  for (const id of ['DH-1', 'DH-2']) {
    makeReady(p.project, id);
    task(p.project, ['claim', id], { as: 'codex:w1' });
    advance(p.project, id, 'DONE');
  }
  git(p.project, 'fetch', '-q', 'origin');
  git(p.project, 'checkout', '-q', '-B', 'main', 'origin/main');
  fs.writeFileSync(path.join(p.project, 'harness.json'), '{ "name": "landed" }\n');
  git(p.project, 'add', 'harness.json');
  git(p.project, 'commit', '-qm', 'manifest');
  git(p.project, 'push', '-q', 'origin', 'HEAD:main');
  return p;
});

const integratedOf = (s, id) => JSON.parse(git(s.privateRepo, 'show', `refs/heads/hb/backlog:${task(s.project, ['history', id, '--json']).history.findLast((r) => r.type === 'verify').receipt}`)).integrated;
// The owner's release commit: the tree of `of` with no parent, published on origin's `release` branch.
const publish = (s, of) => {
  const commit = git(s.project, 'commit-tree', `${of}^{tree}`, '-m', 'release 1.0');
  git(s.project, 'push', '-q', 'origin', `${commit}:refs/heads/release`);
  return commit;
};
const landed = (s, ids, commit, extra = ['--same-tree'], opts = {}) => task(s.project, ['landed', ...ids, '--on', 'release', '--commit', commit, '--channel', CHANNEL, ...extra], { as: COORD, ...opts });
const landingOf = (s, id) => {
  const { landings } = task(s.project, ['show', id, '--json']);
  assert.equal(landings.length, 1, `${id} has one counted landing`);
  return { entry: landings[0], receipt: JSON.parse(git(s.privateRepo, 'show', `refs/heads/hb/backlog:${landings[0].receipt}`)) };
};

describe('hb task landed --same-tree', () => {
  test('a same-tree release commit of the accepted commit is recorded', () => {
    const s = privateRoute(built());
    const integrated = integratedOf(s, 'DH-1');
    const release = publish(s, integrated);
    assert.equal(git(s.project, 'rev-list', '--count', release), '1', 'the release commit holds none of the private history');
    assert.match(landed(s, ['DH-1'], release), /recorded the landing of DH-1 on release/);
    const { entry, receipt } = landingOf(s, 'DH-1');
    assert.deepEqual([receipt.type, receipt.commit, receipt.integrated, receipt.test, receipt.compared], ['landing', release, integrated, 'same-tree', integrated]);
    assert.deepEqual([entry.commit, entry.test, entry.compared], [release, 'same-tree', integrated]);
    // The receipt passes the reader's check, and `show` lists it, so the counting that ignores unknown keys counts it.
    assert.deepEqual(validateReceipt(receipt), []);
    assert.equal(publicHb(s), '');
  });

  test('a release commit matching a later private commit that contains the accepted one is recorded', () => {
    const s = privateRoute(built());
    const head = privateMain(s);
    const release = publish(s, head);
    assert.match(landed(s, ['DH-1', 'DH-2'], release), /recorded the landing of DH-1, DH-2 on release/);
    for (const id of ['DH-1', 'DH-2']) {
      const { entry, receipt } = landingOf(s, id);
      assert.deepEqual([receipt.integrated, receipt.test, receipt.compared], [integratedOf(s, id), 'same-tree', head]);
      assert.deepEqual([entry.test, entry.compared], ['same-tree', head]);
    }
  });

  test('a tree that matches no accepted commit, and --same-tree on the default route, are refused', () => {
    const p = built();
    const main = git(p.project, 'rev-parse', 'origin/main');
    const before = ledgerTip(p.remote);
    const err = task(p.project, ['landed', 'DH-1', '--on', 'main', '--commit', main, '--channel', CHANNEL, '--same-tree'], { as: COORD, fail: true });
    assert.match(err, /--same-tree is accepted only on a private workflow route/);
    assert.equal(ledgerTip(p.remote), before, 'nothing is written on the default route');
    const s = privateRoute(p);
    const tip = ledgerTip(s.privateRepo);
    const release = publish(s, git(s.project, 'rev-list', '--max-parents=0', 'HEAD'));
    const refused = landed(s, ['DH-1'], release, ['--same-tree'], { fail: true });
    assert.match(refused, new RegExp(`DH-1: the tree of ${release} on origin/release matches neither its accepted integration commit ${integratedOf(s, 'DH-1').slice(0, 12)} nor a later commit of hb-private/main that contains it; the same-tree test`));
    assert.equal(ledgerTip(s.privateRepo), tip, 'nothing is written');
  });

  test('a private integration branch that cannot be fetched is refused', () => {
    const s = privateRoute(built());
    const release = publish(s, privateMain(s));
    git(s.privateRepo, 'update-ref', '-d', 'refs/heads/main');
    const tip = ledgerTip(s.privateRepo);
    // The ledger read already fetches the verify's integration branch, so its loss shows first as the task no longer DONE;
    // the command's own fetch refuses with the branch's name only when it goes between that read and the write.
    assert.match(landed(s, ['DH-1'], release, ['--same-tree'], { fail: true }), /nothing recorded:\n {2}DH-1: it is VERIFY, not DONE/);
    assert.equal(ledgerTip(s.privateRepo), tip, 'nothing is written');
  });

  test('without --same-tree a private-route landing records the contains test', () => {
    const s = privateRoute(built());
    const integrated = integratedOf(s, 'DH-1');
    const main = git(s.project, 'rev-parse', 'refs/remotes/origin/main');
    assert.match(task(s.project, ['landed', 'DH-1', '--on', 'main', '--commit', main, '--channel', CHANNEL], { as: COORD }), /recorded the landing of DH-1 on main/);
    const { entry, receipt } = landingOf(s, 'DH-1');
    assert.deepEqual([receipt.test, receipt.compared], ['contains', integrated]);
    assert.deepEqual([entry.test, entry.compared], ['contains', integrated]);
  });

  test('a landing receipt names a known test and a full private commit, and same-tree needs it', () => {
    const base = { task: 'DH-1', type: 'landing', at: '2026-12-16T10:00:00.000Z', harness: {}, role: 'coordinator', actor: { id: COORD, kind: 'agent', host: 'claude', session: 's', model: 'm' },
      branch: 'main', commit: 'a'.repeat(40), verify: 'receipts/DH-1/v.json', integrated: 'b'.repeat(40), channel: 'chat' };
    assert.deepEqual(validateReceipt(base), []);
    assert.deepEqual(validateReceipt({ ...base, test: 'contains', compared: 'b'.repeat(40) }), []);
    assert.deepEqual(validateReceipt({ ...base, test: 'same-tree', compared: 'c'.repeat(40) }), []);
    assert.match(validateReceipt({ ...base, test: 'similar', compared: 'b'.repeat(40) }).join(), /test is contains or same-tree/);
    assert.match(validateReceipt({ ...base, test: 'contains', compared: 'b'.repeat(12) }).join(), /compared must be a full 40-character commit id/);
    assert.match(validateReceipt({ ...base, test: 'same-tree' }).join(), /a same-tree landing names the private commit compared/);
  });

  test('help and guide describe --same-tree', () => {
    const p = built();
    assert.match(task(p.project, ['help', 'landed']), /landed <id>\.\.\. --on <branch> --commit <sha> \[--pr <url>\] --channel "<words>" \[--same-tree\]/);
    assert.ok(guideText().includes('--same-tree'));
  });
});
