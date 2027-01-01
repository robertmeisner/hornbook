// DH-3159: a landing whose run ended without its own record, or with a record that was cut off.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { COORD, hb, journal } from './integrate-helpers.mjs';
import { closing, cutOff, said } from './integrate-late-helpers.mjs';

test('an interrupted landing whose run ended without its own record is finished by the command hb names', async (t) => {
  const check = [['--check'], 1, 'run-failed'], wait = [['--wait'], 1, 'run-failed'], close = [['--check', '--close'], 0, 'closed'];
  // The commit the landing was pinned to is gone, or the hb of the release it started on is not here.
  const gone = (a) => a.journalAt({ target: 'd'.repeat(40) });
  const otherHb = (a) => {
    const { project } = a.p, active = path.join(project, '.harness/active.json');
    git(project, 'checkout', '-q', '--detach');
    fs.writeFileSync(active, JSON.stringify({ ...JSON.parse(fs.readFileSync(active, 'utf8')), builder: { revision: 'e'.repeat(40), fingerprint: 'e'.repeat(64) } }));
    git(project, 'commit', '-qam', 'an activation by another hb');
    const target = git(project, 'rev-parse', 'HEAD');
    git(project, 'checkout', '-q', 'main');
    a.journalAt({ target });
  };
  for (const [[args, status, code], why, set] of [
    [check], [wait], [close],
    [check, 'its record was cut off', (a) => a.record(true)], [wait, 'its record was cut off', (a) => a.record(true)],
    [check, 'its target commit is gone', gone], [wait, 'its target commit is gone', gone], [close, 'its target commit is gone', gone],
    [check, 'the hb of its release is not here', otherHb], [close, 'the hb of its release is not here', otherHb],
  ]) await t.test([args.join(' '), why].filter(Boolean).join(': '), async (t) => {
    const a = await cutOff(t);
    set?.(a);
    a.engine('failed');
    const r = a.say(args[0], a.run, ...args.slice(1), '--as', COORD);
    assert.deepEqual([r.status, journal(a.p, a.run).refusal?.code], [status, code], said(r));
    await a.landsAnew();
  });

  await t.test('a run that completed goes to the hb of its release, with a missing or a cut-off record', async (t) => {
    const a = await cutOff(t);
    otherHb(a);
    a.engine('completed');
    const before = a.journalAt({ target: journal(a.p, a.run).target });
    for (const cut of [false, true]) {
      if (cut) a.record(true);
      const r = a.say('--check', a.run, '--as', COORD);
      assert.equal(r.status, 1, said(r));
      assert.match(said(r), /recorded revision e{40} is unavailable .*hb host import/);
      a.unchanged(before, `cut off: ${cut}`);
    }
    // The command that brings that hb here answers with a refusal of its own, also beside --close.
    const brought = hb(a.p, ['host', 'import', '--check', a.run, '--close']);
    assert.equal(brought.status, 1, said(brought));
    assert.doesNotMatch(said(brought), /Cannot read properties/);
  });

  // DH-3170: a run that completed is finished by the hb of its release alone, so without that release, or the commit that names
  // it, and without a record there is nothing left to finish it with.
  const noRelease = (a) => {
    const { project } = a.p;
    git(project, 'checkout', '-q', '--detach');
    for (const name of ['active', 'ledger']) {
      const file = path.join(project, `.harness/${name}.json`);
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), release: 'gone' }));
    }
    git(project, 'commit', '-qam', 'an activation whose release is gone');
    const target = git(project, 'rev-parse', 'HEAD');
    git(project, 'checkout', '-q', 'main');
    a.journalAt({ target, release: 'gone' });
  };
  for (const [why, set] of [['its target commit is gone', gone], ['its release is gone', noRelease]]) await t.test(`a run that completed without its own record names the closing command when ${why}`, async (t) => {
    const a = await cutOff(t);
    set(a);
    a.engine('completed');
    const { target, release } = journal(a.p, a.run);
    const before = a.journalAt({ target, release });
    for (const how of ['--check', '--wait']) {
      const r = a.say(how, a.run, '--as', COORD);
      assert.equal(r.status, 1, said(r));
      assert.match(said(r), /has no readable provenance; restore its recorded artifacts/);
      assert.ok(said(r).includes(closing(a.run)), said(r));
      a.unchanged(before, how);
    }
    // A landing that has begun its update may have moved the branch: the same refusal as ever, and no way to close it.
    const begun = a.journalAt({ target, release, phase: 'intent' });
    const r = a.say('--check', a.run, '--as', COORD);
    assert.match(said(r), /has no readable provenance; restore its recorded artifacts and retry$/m);
    assert.doesNotMatch(said(r), /--close/);
    a.unchanged(begun, 'its update has begun');
    a.journalAt({ target, release });
    const closed = a.say('--check', a.run, '--close', '--as', COORD);
    assert.deepEqual([closed.status, journal(a.p, a.run).refusal?.code], [0, 'closed'], said(closed));
    await a.landsAnew();
  });

  await t.test('from its update intent on, or under another release, the missing record keeps its refusal', async (t) => {
    const a = await cutOff(t);
    a.engine('failed');
    for (const change of [{ phase: 'intent' }, { phase: 'refused', refusal: { code: 'push-failed', kind: 'retry', from: 'intent' } }, { release: 'another' }]) {
      const before = a.journalAt(change);
      const r = a.say('--check', a.run, '--as', COORD);
      assert.equal(r.status, 1, said(r));
      assert.match(said(r), /has no readable provenance; restore its recorded artifacts/);
      a.unchanged(before, JSON.stringify(change));
    }
  });
});
