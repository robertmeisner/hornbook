// DH-168: a task page shows its owner's acceptance: ticks on its criteria and Definition of Done items, and one record in
// its Final Summary, both as the receipts decide. Fixtures are built once per name and copied per test.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { advance, fixtures, git, ledgerTip, link, makeProject, makeReady, refine, run, sharedSnapshot, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { armRace, second } from './backlog-optimisation-helpers.mjs';

// Throwaway ledgers do not need git's automatic gc or maintenance, which starts a process per commit and fetch.
Object.assign(process.env, { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false', GIT_CONFIG_KEY_2: 'core.fsync', GIT_CONFIG_VALUE_2: 'none', GIT_CONFIG_KEY_3: 'core.looseCompression', GIT_CONFIG_VALUE_3: '0' });

const CO = 'claude:coord';
const ROBERT = 'human:robert';
// Reads skip the fetch: each test's writes have already updated the clone's ledger ref.
const show = (p, id = 'DH-1') => task(p, ['show', id, '--json', '--no-fetch']);
const status = (p, id = 'DH-1') => task(p, ['status', id, '--json', '--no-fetch']);
const history = (p, id = 'DH-1') => task(p, ['history', '--task', id, '--json', '--no-fetch']).history;
const lastOf = (p, id, type) => history(p, id).filter((r) => r.type === type).at(-1);
const ticked = (text) => /^- \[x\] #1 /m.test(text);
const unticked = (text) => !/- \[x\]|hb-acceptance/.test(text);

// The task file as the ledger holds it at its tip.
const onLedger = ({ project, remote }, id) => git(remote, 'show', `hb/backlog:tasks/${path.basename(taskPath(project, id))}`);

// One ledger commit made by hand, as a migration or an older release could leave: files are written whole.
function ledgerCommit({ project }, files, message = 'hand edit') {
  const wt = path.join(project, 'backlog');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(wt, rel)), { recursive: true });
    fs.writeFileSync(path.join(wt, rel), text);
  }
  git(wt, 'add', '-A');
  git(wt, 'commit', '-qm', message);
  git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
}

// A receipt for a hand-made commit; the actor is named as the commands name one.
const receipt = (id, type, fields, actor = ROBERT, role = 'owner') => ({
  task: id, type, at: '2026-11-07T09:00:00.000Z', actor: { id: actor, kind: actor.startsWith('human:') ? 'human' : 'agent', host: actor.split(':')[0], session: `s-${actor}`, model: 'm' },
  role, harness: { release: 'test', scriptHash: 'test' }, ...fields,
});
const receiptFile = (id, type, data) => ({ [`receipts/${id}/hand-${type}.json`]: `${JSON.stringify(data, null, 2)}\n` });
const taskRel = (p, id) => `tasks/${path.basename(taskPath(p.project, id))}`;
// The task text with its Final Summary replaced by body, or with a Final Summary added when the file has none.
const withSummary = (text, body) => (text.includes('<!-- SECTION:FINAL_SUMMARY:BEGIN -->')
  ? text.replace(/(<!-- SECTION:FINAL_SUMMARY:BEGIN -->)[\s\S]*?(<!-- SECTION:FINAL_SUMMARY:END -->)/, `$1\n${body}\n$2`)
  : `${text}\n## Final Summary\n\n<!-- SECTION:FINAL_SUMMARY:BEGIN -->\n${body}\n<!-- SECTION:FINAL_SUMMARY:END -->\n`);
const verifyFields = (p, id) => {
  const v = lastOf(p.project, id, 'verify');
  return JSON.parse(fs.readFileSync(path.join(p.project, 'backlog', v.receipt), 'utf8'));
};

// DH-1 at ACCEPTANCE with a second verify receipt whose checks name a result and a source.
const leafVerify = () => sharedSnapshot('acc-leaf-verify', () => {
  const p = fixtures.at('ACCEPTANCE');
  const { integrated, integration, range, reviewedHead } = verifyFields(p, 'DH-1');
  const file = writeJsonFile(tmp(), 'v.json', { integrated, integration, range, reviewedHead, checks: [{ name: 'test', exitCode: 0 }, { name: 'lint', result: 'pass', source: 'ci' }] });
  task(p.project, ['record', 'DH-1', 'verify', '--file', file], { as: CO });
  return p;
});

// DH-1 accepted by its owner, with its record.
const leafDone = () => sharedSnapshot('acc-leaf-done', () => {
  const p = leafVerify();
  task(p.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: ROBERT });
  return p;
});

// DH-1 at ACCEPTANCE with the owner's delegation to human:deputy, as an accept by that delegate needs it.
const leafDelegated = () => sharedSnapshot('acc-leaf-delegated', () => {
  const p = leafVerify();
  task(p.project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', 'human:deputy', '--channel', 'chat: away'], { as: ROBERT });
  return p;
});

// DH-2 is the parent of DH-1, which is DONE and accepted. DH-2 has a verify receipt written by hand and no decision.
const parentChild = () => sharedSnapshot('acc-parent-child', () => {
  const p = leafDone();
  task(p.project, ['new', 'Parent'], { as: CO });
  refine(p.project, 'DH-2', CO);
  link(p.project, 'DH-1', 'DH-2');
  ledgerCommit(p, receiptFile('DH-2', 'verify', receipt('DH-2', 'verify', {
    integrated: 'a'.repeat(40), integration: 'main', range: { base: 'b'.repeat(40), head: 'a'.repeat(40) }, reviewedHead: 'a'.repeat(40), checks: [{ name: 'test', exitCode: 0 }],
  }, CO, 'coordinator')), 'parent verify');
  return p;
});

// The parent DH-2 accepted by its owner, so its own decision names its version.
const parentAccepted = () => sharedSnapshot('acc-parent-accepted', () => {
  const p = parentChild();
  task(p.project, ['accept', 'DH-2', '--channel', 'chat: ok'], { as: ROBERT });
  return p;
});

// Three empty-owner tasks at ACCEPTANCE, each claimed by a different builder, built once and copied per run.
const ownerDefaults = () => sharedSnapshot('acc-owner-defaults', () => {
  const p = makeProject();
  const { project } = p;
  task(project, ['init', '--prefix', 'DH'], { as: CO });
  for (const id of ['DH-1', 'DH-2', 'DH-3']) {
    task(project, ['new', `Task ${id}`], { as: CO });
    refine(project, id, CO, { owner: '' });
  }
  for (const [id, as] of [['DH-1', 'codex:w1'], ['DH-2', 'codex:w2'], ['DH-3', 'codex:w3']]) {
    makeReady(project, id);
    task(project, ['claim', id], { as });
    advance(project, id, 'ACCEPTANCE');
  }
  return p;
});

describe('acceptance on the task page', () => {
  test('an owner accept ticks every criterion and Definition of Done item, and the record names the version, the verify receipt, its checks and the reviews before it; a later write leaves it unchanged', () => {
    const p = leafDone();
    const text = onLedger(p, 'DH-1');
    const version = show(p.project).version;
    assert.match(text, /^- \[x\] #1 It works$/m);
    assert.match(text, /^- \[x\] #1 Tests pass$/m);
    const decision = lastOf(p.project, 'DH-1', 'owner-decision');
    for (const line of [
      '```hb-acceptance', 'accepted by: human:robert (owner)', `version: ${version}`, 'checks:', 'name: test; exitCode: 0', 'name: lint; result: pass; source: ci',
      `decision: receipt: ${decision.receipt}; at: ${decision.at}; channel: chat: ok; scope: as reviewed; residuals: none`,
    ]) assert.ok(text.includes(line), line);
    assert.match(text, /^verify: receipt: receipts\/DH-1\/\S+; integrated: [0-9a-f]{40}; integration: main; range: [0-9a-f]{40}\.\.[0-9a-f]{40}; reviewedHead: [0-9a-f]{40}$/m);
    assert.match(text, /^reviews:\nreceipt: receipts\/DH-1\/\S+; type: review; by: claude:reviewer; at: .*; base: [0-9a-f]{40}; head: [0-9a-f]{40}$/m);
    assert.equal(JSON.parse(fs.readFileSync(path.join(p.project, 'backlog', decision.receipt), 'utf8')).taskVersion, version);
    assert.equal(status(p.project).stage, 'DONE');
    // A later write that touches the task leaves the ticks and the record byte for byte unchanged.
    task(p.project, ['delegate', 'DH-1', '--role', 'po', '--delegate', 'human:pat', '--channel', 'chat: x'], { as: ROBERT });
    assert.equal(onLedger(p, 'DH-1'), text);
  });

  test('a delegate accept names the delegation that authorised it, and ticks the same way', () => {
    const p = leafDelegated();
    task(p.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: 'human:deputy' });
    const delegation = lastOf(p.project, 'DH-1', 'delegation').receipt;
    const text = onLedger(p, 'DH-1');
    assert.ok(text.includes(`accepted by: human:deputy (delegate; delegation ${delegation})`), text);
    assert.ok(ticked(text));
    assert.equal(status(p.project).stage, 'DONE');
  });

  test('checklist items without a number, and with an upper-case mark, are ticked and unticked like the others', () => {
    const p = leafVerify();
    const text = onLedger(p, 'DH-1');
    // The marks and numbers are not part of the text the version compares, so this commit keeps the version.
    ledgerCommit(p, { [taskRel(p, 'DH-1')]: text.replace('- [ ] #1 It works', '- [X] It works').replace('- [ ] #1 Tests pass', '- [X] Tests pass') }, 'marks');
    const version = show(p.project).version;
    task(p.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: ROBERT });
    const accepted = onLedger(p, 'DH-1');
    assert.equal(show(p.project).version, version);
    assert.ok(/^- \[x\] It works$/m.test(accepted) && /^- \[x\] Tests pass$/m.test(accepted), accepted);
    task(p.project, ['reject', 'DH-1', '--to', 'VERIFY', '--reason', 'not yet', '--channel', 'chat: no'], { as: ROBERT });
    assert.ok(/^- \[ \] It works$/m.test(onLedger(p, 'DH-1')) && /^- \[ \] Tests pass$/m.test(onLedger(p, 'DH-1')));
  });

  test('a READY task, an acceptance made while paused, and one by a stranger get the receipt only, or nothing', () => {
    const ready = fixtures.ready();
    assert.match(task(ready.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: ROBERT, fail: true }), /no verify receipt/);
    assert.ok(unticked(onLedger(ready, 'DH-1')));

    const paused = leafVerify();
    task(paused.project, ['pause', 'DH-1', '--reason', 'away'], { as: CO });
    // Each receipt is written, and the accept fails because it leaves the task short of DONE (DH-1864).
    assert.match(task(paused.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: ROBERT, fail: true }), /DH-1 is at ACCEPTANCE, not DONE: no owner acceptance/);
    assert.equal(lastOf(paused.project, 'DH-1', 'owner-decision').outcome, 'accept');
    assert.ok(unticked(onLedger(paused, 'DH-1')));
    assert.equal(status(paused.project).stage, 'ACCEPTANCE');

    const stranger = leafVerify();
    assert.match(task(stranger.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: 'claude:stranger', fail: true }), /not DONE: claude:stranger is not the owner/);
    assert.equal(lastOf(stranger.project, 'DH-1', 'owner-decision').actor.id, 'claude:stranger');
    assert.ok(unticked(onLedger(stranger, 'DH-1')));
    assert.equal(status(stranger.project).stage, 'ACCEPTANCE');
  });

  test('the record goes into the Final Summary: a placeholder is replaced, and hand text above the record stays', () => {
    for (const [body, kept] of [['None yet.', null], ['Hand note.', 'Hand note.']]) {
      const p = leafVerify();
      const file = taskPath(p.project, 'DH-1');
      fs.writeFileSync(file, withSummary(fs.readFileSync(file, 'utf8'), body));
      task(p.project, ['save', 'DH-1'], { as: CO });
      task(p.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: ROBERT });
      const text = onLedger(p, 'DH-1');
      assert.equal(text.includes('None yet.'), false);
      assert.ok(text.includes('```hb-acceptance'));
      if (kept) assert.ok(text.indexOf(kept) < text.indexOf('```hb-acceptance'), text);
    }
  });

  test('a reject, a scope change and a new version clear the ticks and remove the record, in the same commit', () => {
    const cases = {
      reject: [(p) => task(p.project, ['reject', 'DH-1', '--to', 'VERIFY', '--reason', 'not yet', '--channel', 'chat: no'], { as: ROBERT }), 'owner-decision'],
      'scope change': [(p) => task(p.project, ['scope-change', 'DH-1', '--reason', 'changed', '--channel', 'chat: yes'], { as: ROBERT }), 'scope-change'],
      'new version': [(p) => {
        const file = taskPath(p.project, 'DH-1');
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Do DH-1.', 'Do DH-1 again.'));
        task(p.project, ['save', 'DH-1'], { as: CO });
      }, 'draft'],
    };
    for (const [name, [act, type]] of Object.entries(cases)) {
      const p = leafDone();
      const before = { version: show(p.project).version, count: history(p.project).length, tip: ledgerTip(p.remote) };
      act(p);
      const text = onLedger(p, 'DH-1');
      const now = status(p.project);
      const afterHistory = history(p.project);
      assert.ok(unticked(text), name);
      assert.equal(text.includes('## Final Summary'), true, `${name}: the section stays`);
      assert.match(text, new RegExp(`^status: ${now.stage}$`, 'm'), name);
      assert.notEqual(now.stage, 'DONE', name);
      assert.equal(afterHistory.length, before.count + 1, name);
      assert.equal(afterHistory.filter((r) => r.type === type).at(-1).type, type, name);
      assert.equal(show(p.project).version === before.version, name !== 'new version', name);
      assert.notEqual(ledgerTip(p.remote), before.tip, name);
    }
  });

  test("a parent's criteria change clears its ticks while its children stay DONE; reopening and accepting its child restores them", () => {
    const changed = parentAccepted();
    assert.ok(ticked(onLedger(changed, 'DH-2')));
    const file = taskPath(changed.project, 'DH-2');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('It works', 'It works twice'));
    task(changed.project, ['save', 'DH-2'], { as: CO });
    assert.ok(unticked(onLedger(changed, 'DH-2')));
    assert.equal(status(changed.project, 'DH-2').stage, 'DONE');
    assert.ok(ticked(onLedger(changed, 'DH-1')));

    const reopened = parentAccepted();
    const version = show(reopened.project, 'DH-2').version;
    // ACCEPTANCE keeps the verify receipt, so the child can be accepted again without a new verify.
    task(reopened.project, ['reject', 'DH-1', '--to', 'ACCEPTANCE', '--reason', 'reopen', '--channel', 'chat: no'], { as: ROBERT });
    assert.equal(status(reopened.project, 'DH-2').stage, 'ACCEPTANCE');
    assert.ok(unticked(onLedger(reopened, 'DH-2')));
    task(reopened.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: ROBERT });
    const text = onLedger(reopened, 'DH-2');
    assert.equal(status(reopened.project, 'DH-2').stage, 'DONE');
    assert.ok(ticked(text));
    assert.ok(text.includes(`version: ${version}`));
  });

  test('a decision that names no version binds a leaf whose text is unchanged, and never a parent', () => {
    const leaf = leafVerify();
    const verify = lastOf(leaf.project, 'DH-1', 'verify').receipt;
    ledgerCommit(leaf, receiptFile('DH-1', 'owner-decision', receipt('DH-1', 'owner-decision', { outcome: 'accept', verify, channel: 'chat: ok', scope: 'as reviewed', residuals: 'none' })), 'hand decision');
    task(leaf.project, ['delegate', 'DH-1', '--role', 'po', '--delegate', 'human:pat', '--channel', 'chat: x'], { as: ROBERT });
    const text = onLedger(leaf, 'DH-1');
    assert.ok(ticked(text));
    assert.ok(text.includes('version: none recorded'));

    const parent = parentChild();
    const parentVerify = lastOf(parent.project, 'DH-2', 'verify').receipt;
    ledgerCommit(parent, receiptFile('DH-2', 'owner-decision', receipt('DH-2', 'owner-decision', { outcome: 'accept', verify: parentVerify, channel: 'chat: ok', scope: 'as reviewed', residuals: 'none' })), 'hand decision');
    task(parent.project, ['delegate', 'DH-2', '--role', 'po', '--delegate', 'human:pat', '--channel', 'chat: x'], { as: ROBERT });
    assert.ok(unticked(onLedger(parent, 'DH-2')));
    assert.equal(status(parent.project, 'DH-2').stage, 'DONE');
  });

  test('a migrated DONE leaf whose decision named no version stays unticked once its criteria change', () => {
    const p = leafVerify();
    const verify = lastOf(p.project, 'DH-1', 'verify').receipt;
    ledgerCommit(p, {
      ...receiptFile('DH-1', 'migrated', receipt('DH-1', 'migrated', { legacyStage: 'DONE', history: 'hand migration' }, CO, 'coordinator')),
      ...receiptFile('DH-1', 'owner-decision', receipt('DH-1', 'owner-decision', { outcome: 'accept', verify, channel: 'chat: ok', scope: 'as reviewed', residuals: 'none' })),
    }, 'migrate and decide');
    assert.equal(status(p.project).stage, 'DONE');
    const text = onLedger(p, 'DH-1');
    ledgerCommit(p, { [taskRel(p, 'DH-1')]: text.replace('It works', 'It works twice') }, 'criteria change');
    task(p.project, ['delegate', 'DH-1', '--role', 'po', '--delegate', 'human:pat', '--channel', 'chat: x'], { as: ROBERT });
    assert.equal(status(p.project).stage, 'DONE');
    assert.ok(unticked(onLedger(p, 'DH-1')));
  });

  test('a save over hand-ticked text on a READY task drops the ticks, says so, and changes no version or receipt', () => {
    const p = fixtures.ready();
    const file = taskPath(p.project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('- [ ] #1 It works', '- [x] #1 It works'));
    const version = show(p.project).version;
    const hist = history(p.project);
    const before = status(p.project);
    const res = run(p.project, ['save', 'DH-1'], { as: CO });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /^note: DH-1: the ticks and Final Summary record were set from the owner's acceptance/m);
    assert.ok(unticked(onLedger(p, 'DH-1')));
    assert.equal(show(p.project).version, version);
    assert.deepEqual(history(p.project), hist);
    assert.deepEqual([status(p.project).stage, status(p.project).gates], [before.stage, before.gates]);
  });

  test('a save of a checkout that already matches the ledger drops an unsupported tick and says so', () => {
    const p = fixtures.ready();
    // An older release left a tick on an unaccepted task; the checkout holds the same text, so the save changes nothing given.
    ledgerCommit(p, { [taskRel(p, 'DH-1')]: onLedger(p, 'DH-1').replace('- [ ] #1 It works', '- [x] #1 It works') }, 'older tick');
    assert.ok(ticked(onLedger(p, 'DH-1')));
    const version = show(p.project).version;
    const res = run(p.project, ['save', 'DH-1'], { as: CO });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /^note: DH-1: the ticks and Final Summary record were set from the owner's acceptance/m);
    assert.ok(unticked(onLedger(p, 'DH-1')));
    assert.equal(show(p.project).version, version);
  });

  test('a damaged record is replaced: an unclosed opening fence ends at the next blank line, and text after it stays', () => {
    const junk = '```hb-acceptance\nversion: old\n\nHand text after.';
    const accepted = leafDone();
    ledgerCommit(accepted, { [taskRel(accepted, 'DH-1')]: withSummary(onLedger(accepted, 'DH-1'), junk) }, 'damage the record');
    task(accepted.project, ['delegate', 'DH-1', '--role', 'po', '--delegate', 'human:pat', '--channel', 'chat: x'], { as: ROBERT });
    const once = onLedger(accepted, 'DH-1');
    assert.equal(once.split('```hb-acceptance').length, 2, once);
    assert.ok(once.includes('Hand text after.'));
    assert.ok(!once.includes('version: old'));
    task(accepted.project, ['delegate', 'DH-1', '--role', 'po', '--delegate', 'human:pat', '--channel', 'chat: x'], { as: ROBERT });
    assert.equal(onLedger(accepted, 'DH-1'), once);

    const open = leafVerify();
    ledgerCommit(open, { [taskRel(open, 'DH-1')]: withSummary(onLedger(open, 'DH-1'), junk) }, 'damage the record');
    task(open.project, ['delegate', 'DH-1', '--role', 'po', '--delegate', 'human:pat', '--channel', 'chat: x'], { as: ROBERT });
    const text = onLedger(open, 'DH-1');
    assert.ok(text.includes('Hand text after.'));
    assert.ok(!text.includes('hb-acceptance'));
  });

  test('backfill-acceptance ticks the stripped task in one commit, reports the DONE task with no acceptance, and a second run writes nothing', () => {
    const p = leafDone();
    task(p.project, ['new', 'Task 2'], { as: CO });
    refine(p.project, 'DH-2', CO);
    ledgerCommit(p, receiptFile('DH-2', 'migrated', receipt('DH-2', 'migrated', { legacyStage: 'DONE', history: 'hand migration' }, CO, 'coordinator')), 'migrate DH-2');
    const text = onLedger(p, 'DH-1');
    ledgerCommit(p, { [taskRel(p, 'DH-1')]: text.replace(/- \[x\]/g, '- [ ]').replace(/```hb-acceptance\n[\s\S]*?\n```\n/, '') }, 'strip the record');
    assert.ok(unticked(onLedger(p, 'DH-1')));
    const state = () => ['DH-1', 'DH-2'].map((id) => [show(p.project, id).version, history(p.project, id), status(p.project, id).stage, status(p.project, id).gates]);
    const before = state();

    const first = task(p.project, ['backfill-acceptance', '--as', CO, '--json']);
    assert.deepEqual([first.unchanged, first.changed, first.skipped], [false, ['DH-1'], ['DH-2']]);
    assert.ok(ticked(onLedger(p, 'DH-1')));
    assert.deepEqual(state(), before);

    const tip = ledgerTip(p.remote);
    const second = task(p.project, ['backfill-acceptance', '--as', CO, '--json']);
    assert.deepEqual([second.unchanged, second.changed, second.skipped], [true, [], ['DH-2']]);
    assert.equal(ledgerTip(p.remote), tip);
    assert.match(task(p.project, ['backfill-acceptance', '--as', CO]), /nothing changed/);
  });

  test("a scope change on a child clears its parent's ticks; the parent follows its child back", () => {
    const p = parentAccepted();
    assert.ok(ticked(onLedger(p, 'DH-2')));
    task(p.project, ['scope-change', 'DH-1', '--reason', 'changed', '--channel', 'chat: yes'], { as: ROBERT });
    assert.ok(unticked(onLedger(p, 'DH-2')));
    // The child falls back to REFINING (its PO approval is gone), and the parent follows it.
    assert.equal(status(p.project, 'DH-1').stage, 'REFINING');
    assert.equal(status(p.project, 'DH-2').stage, 'REFINING');
  });

  // DH-711: a task with an empty owner field takes the project's owner default. Each decision stays judged by the owner
  // in force when it was made; a hand-over of the default applies only to what is not decided yet.
  test('the default owner sees and accepts an empty-owner task with ticks; a hand-over leaves earlier decisions standing', () => {
    const p = ownerDefaults();
    const { project } = p;
    task(project, ['role-default', 'owner=human:ann', '--channel', 'chat: "I accept, as ann"'], { as: 'human:ann' });
    const start = (as) => JSON.parse(run(project, ['start', '--as', as, '--json']).stdout);
    const ann = start('human:ann');
    assert.deepEqual([ann.roles.owner, ann.next?.stage], [3, 'ACCEPTANCE']);
    task(project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: 'human:ann' });
    assert.ok(ticked(onLedger(p, 'DH-1')) && onLedger(p, 'DH-1').includes('accepted by: human:ann (owner)'));
    task(project, ['reject', 'DH-2', '--to', 'VERIFY', '--reason', 'not yet', '--channel', 'chat: no'], { as: 'human:ann' });
    task(project, ['role-default', 'owner=human:bob', '--channel', 'chat: "bob accepts from now on"'], { as: 'human:ann' });
    // ann's acceptance and rejection stand; a later write keeps DH-1's ticks.
    assert.deepEqual(['DH-1', 'DH-2', 'DH-3'].map((id) => status(project, id).stage), ['DONE', 'VERIFY', 'ACCEPTANCE']);
    task(project, ['delegate', 'DH-1', '--role', 'po', '--delegate', 'human:pat', '--channel', 'chat: x'], { as: ROBERT });
    assert.ok(ticked(onLedger(p, 'DH-1')));
    // What is not decided waits for bob: ann's acceptance no longer counts there.
    run(project, ['accept', 'DH-3', '--channel', 'chat: ok'], { as: 'human:ann' });
    assert.equal(status(project, 'DH-3').stage, 'ACCEPTANCE');
    assert.equal(start('human:bob').next?.task, 'DH-3');
    // bob makes an agent the owner, through the coordinator with his words; that agent accepts what another agent built.
    task(project, ['role-default', 'owner=claude:accepter', '--channel', 'chat: "claude:accepter accepts for me", said bob'], { as: CO });
    task(project, ['accept', 'DH-3', '--channel', 'my check of the integrated result'], { as: 'claude:accepter' });
    assert.equal(status(project, 'DH-3').stage, 'DONE');
    assert.ok(onLedger(p, 'DH-3').includes('accepted by: claude:accepter (owner)'));
  });
});

// DH-395: the delegated acceptance an authorized agent records itself binds the exact task version, verify receipt and
// integrated head it assessed, inside the ledger's own compare-and-swap. A refusal writes nothing.
describe('a bound owner decision', () => {
  const expectedOf = (p, id = 'DH-1') => {
    const verify = lastOf(p.project, id, 'verify').receipt;
    return { version: show(p.project, id).version, verify, integrated: verifyFields(p, id).integrated };
  };
  const acceptArgs = (id, { version, verify, integrated }, channel = 'chat: yes') => ['accept', id, '--channel', channel, '--expect-version', version, '--expect-verify', verify, '--expect-integrated', integrated];
  const refusal = (p, args, match, as = ROBERT) => {
    const before = { tip: ledgerTip(p.remote), count: history(p.project).length, text: onLedger(p, 'DH-1') };
    const err = task(p.project, args, { as, fail: true });
    assert.match(err, match);
    assert.equal(ledgerTip(p.remote), before.tip, 'a refused decision moved the ledger');
    assert.equal(history(p.project).length, before.count, 'a refused decision wrote a receipt');
    assert.equal(onLedger(p, 'DH-1'), before.text, 'a refused decision changed the task page');
  };

  test('accepts when the task, verify and integrated head all match, and the decision names the verify it assessed', () => {
    const p = leafVerify();
    const expected = expectedOf(p);
    task(p.project, acceptArgs('DH-1', expected), { as: ROBERT });
    const decision = lastOf(p.project, 'DH-1', 'owner-decision');
    const stored = JSON.parse(fs.readFileSync(path.join(p.project, 'backlog', decision.receipt), 'utf8'));
    assert.equal(stored.verify, expected.verify);
    assert.equal(stored.taskVersion, expected.version);
    assert.equal(status(p.project).stage, 'DONE');
    assert.ok(ticked(onLedger(p, 'DH-1')));
  });

  test('accepts a unique integrated commit and retries by receipt without another decision', () => {
    const p = fixtures.at('ACCEPTANCE');
    const expected = expectedOf(p);
    task(p.project, acceptArgs('DH-1', { ...expected, verify: expected.integrated }), { as: ROBERT });
    const decision = lastOf(p.project, 'DH-1', 'owner-decision');
    const stored = JSON.parse(fs.readFileSync(path.join(p.project, 'backlog', decision.receipt), 'utf8'));
    assert.equal(stored.verify, expected.verify);
    const tip = ledgerTip(p.remote);
    task(p.project, acceptArgs('DH-1', expected), { as: ROBERT });
    assert.equal(ledgerTip(p.remote), tip);
  });

  test('accepts when the acting actor is a current owner delegate, and an identical retry writes nothing twice', () => {
    const p = leafDelegated();
    const expected = expectedOf(p);
    task(p.project, acceptArgs('DH-1', expected), { as: 'human:deputy' });
    assert.equal(status(p.project).stage, 'DONE');
    assert.equal(lastOf(p.project, 'DH-1', 'owner-decision').actor.id, 'human:deputy');
    const tip = ledgerTip(p.remote);
    const count = history(p.project).length;
    task(p.project, acceptArgs('DH-1', expected), { as: 'human:deputy' });
    assert.equal(ledgerTip(p.remote), tip);
    assert.equal(history(p.project).length, count);
  });

  test('refuses a changed task version, verify, and integrated head, and an actor with no authority', () => {
    const p = leafVerify();
    const expected = expectedOf(p);
    refusal(p, acceptArgs('DH-1', { ...expected, version: '0'.repeat(64) }), /is at version .*not the expected/);
    refusal(p, acceptArgs('DH-1', { ...expected, verify: 'receipts/DH-1/not-the-verify.json' }), /the verify to accept is .*not the expected/);
    refusal(p, acceptArgs('DH-1', { ...expected, integrated: 'f'.repeat(40) }), /the integrated result is .*not the expected/);
    refusal(p, acceptArgs('DH-1', expected), /may not decide DH-1/, 'claude:stranger');
    assert.equal(status(p.project).stage, 'ACCEPTANCE');
  });

  test('refuses while the task is paused, so a decision waits for the resume', () => {
    const p = leafVerify();
    task(p.project, ['pause', 'DH-1', '--reason', 'away'], { as: CO });
    refusal(p, acceptArgs('DH-1', expectedOf(p)), /is paused; an owner decision counts only after the task is resumed/);
    assert.equal(status(p.project).stage, 'ACCEPTANCE');
  });

  test('a new verify recorded before the decision refuses the stale bound values', () => {
    const p = leafVerify();
    const expected = expectedOf(p);
    const next = verifyFields(p, 'DH-1');
    task(p.project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(tmp(), 'v3.json', {
      integrated: next.integrated, integration: next.integration, range: next.range, reviewedHead: next.reviewedHead, checks: [{ name: 'ci', exitCode: 0 }],
    })], { as: CO });
    refusal(p, acceptArgs('DH-1', expected), /the verify to accept is .*not the expected/);
    refusal(p, acceptArgs('DH-1', { ...expected, verify: expected.integrated }), /the verify to accept is .*not the expected/);
  });

  test('a concurrent ledger advance during the accept retries its write and refuses on the new verify', () => {
    const p = fixtures.at('ACCEPTANCE');
    const expected = expectedOf(p);
    const other = second(p, 'other');
    task(other.project, ['list', '--json']);
    const next = verifyFields(p, 'DH-1');
    const file = writeJsonFile(tmp(), 'v-race.json', { ...next, checks: [{ name: 'test', exitCode: 0 }, { name: 'ci', exitCode: 0 }] });
    armRace(other, p, ['record', 'DH-1', 'verify', '--file', file, '--as', CO]);
    const res = run(p.project, acceptArgs('DH-1', { ...expected, verify: expected.integrated }), { as: ROBERT });
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /the verify to accept is .*not the expected/);
    // The competing verify is the last one, and no decision for it was written.
    const after = task(other.project, ['history', '--task', 'DH-1', '--json']);
    assert.equal(after.history.filter((r) => r.type === 'owner-decision').length, 0);
    assert.notEqual(after.history.filter((r) => r.type === 'verify').at(-1).receipt, expected.verify);
    assert.equal(status(p.project).stage, 'ACCEPTANCE');
  });
});

// DH-629: the latest authorized rejection stays in the derived status, with its receipt, return stage and reason, until
// a later valid acceptance clears it, so the next hornbook-task run can carry it into the rework and its review.
describe('the outstanding rejection', () => {
  const rejectNote = (p) => status(p.project).rejection;
  const rejection = (p) => history(p.project).filter((r) => r.type === 'owner-decision' && r.outcome === 'reject').at(-1);
  const reject = (p, to, ...extra) => task(p.project, ['reject', 'DH-1', '--to', to, '--channel', 'chat: no', ...extra], { as: ROBERT });

  test('is absent before any rejection, then names the latest rejection receipt, return stage and reason', () => {
    const p = leafVerify();
    assert.equal('rejection' in status(p.project), false);
    reject(p, 'REVIEW', '--reason', 'The export still truncates names');
    assert.deepEqual(rejectNote(p), { receipt: rejection(p).receipt, returnTo: 'REVIEW', reason: 'The export still truncates names' });
    // The receipt keeps the reason whole.
    assert.equal(JSON.parse(fs.readFileSync(path.join(p.project, 'backlog', rejection(p).receipt), 'utf8')).reason, 'The export still truncates names');
    // A later rejection replaces the earlier one.
    reject(p, 'REVIEW', '--reason', 'The import drops a row');
    assert.deepEqual(rejectNote(p), { receipt: rejection(p).receipt, returnTo: 'REVIEW', reason: 'The import drops a row' });
  });

  test('records an omitted reason as null, and a later authorized owner or delegate acceptance clears it', () => {
    const p = leafVerify();
    reject(p, 'ACCEPTANCE');
    assert.deepEqual(rejectNote(p), { receipt: rejection(p).receipt, returnTo: 'ACCEPTANCE', reason: null });
    task(p.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: ROBERT });
    assert.equal('rejection' in status(p.project), false);
    assert.equal(status(p.project).stage, 'DONE');

    const d = leafVerify();
    task(d.project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', 'human:deputy', '--channel', 'chat: away'], { as: ROBERT });
    reject(d, 'ACCEPTANCE', '--reason', 'Fix the header');
    task(d.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: 'human:deputy' });
    assert.equal('rejection' in status(d.project), false);
    assert.equal(status(d.project).stage, 'DONE');
  });

  test('an unauthorized or stale acceptance does not clear it', () => {
    const p = leafVerify();
    reject(p, 'ACCEPTANCE', '--reason', 'Fix the header');
    // A stranger's acceptance is recorded but cannot finish the task, so it cannot clear the rejection either.
    assert.match(task(p.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: 'claude:stranger', fail: true }), /not DONE: claude:stranger is not the owner/);
    assert.equal(status(p.project).stage, 'ACCEPTANCE');
    assert.equal(rejectNote(p).reason, 'Fix the header');
    task(p.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: ROBERT });
    assert.equal('rejection' in status(p.project), false);

    // An acceptance that names an older verify is stale: a newer verify exists, so the task stays in ACCEPTANCE.
    const s = leafVerify();
    reject(s, 'ACCEPTANCE', '--reason', 'Fix the footer');
    const oldVerify = lastOf(s.project, 'DH-1', 'verify').receipt;
    const next = verifyFields(s, 'DH-1');
    task(s.project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(tmp(), 'v2.json', { ...next, checks: [{ name: 'ci', exitCode: 0 }] })], { as: CO });
    ledgerCommit(s, receiptFile('DH-1', 'owner-decision', receipt('DH-1', 'owner-decision', { outcome: 'accept', verify: oldVerify, taskVersion: show(s.project).version, channel: 'chat: ok' })), 'stale accept');
    const fetched = task(s.project, ['status', 'DH-1', '--json']);
    assert.equal(fetched.stage, 'ACCEPTANCE');
    assert.equal(fetched.rejection.reason, 'Fix the footer');
    task(s.project, ['accept', 'DH-1', '--channel', 'chat: ok'], { as: ROBERT });
    assert.equal('rejection' in status(s.project), false);
    assert.equal(status(s.project).stage, 'DONE');
  });

  test('a scope change and an unfinished release do not lose it', () => {
    const p = leafVerify();
    reject(p, 'REVIEW', '--reason', 'Rework the export');
    assert.equal(rejectNote(p).reason, 'Rework the export');
    // The release is unfinished because the task is below VERIFY at it: it ends the claim and keeps the rejection.
    task(p.project, ['release', 'DH-1', '--reason', 'stopping for now'], { as: ROBERT });
    assert.equal(rejectNote(p).reason, 'Rework the export');
    task(p.project, ['scope-change', 'DH-1', '--reason', 'narrow the scope', '--channel', 'chat: yes'], { as: ROBERT });
    assert.equal(rejectNote(p).reason, 'Rework the export');
  });

  // DH-3199: hb pump, hb deliver and the next step refine a task again that its owner sent back to be refined.
  test('a task sent back to REFINING carries the time of that decision until the product owner approves it again', () => {
    const row = (p) => task(p.project, ['list', '--json', '--no-fetch']).tasks.find((t) => t.id === 'DH-1');
    const p = leafVerify();
    reject(p, 'REFINING', '--reason', 'The text asks for the wrong export');
    const { at } = rejection(p);
    assert.ok(at);
    assert.deepEqual([row(p).stage, row(p).sentBack], ['REFINING', at]);
    // A correction by hand records a draft of its own and keeps the time.
    const before = show(p.project).version;
    task(p.project, ['edit', 'DH-1', '--file', writeJsonFile(tmp(), 'changes.json', { scope: 'The other export.' })], { as: CO });
    assert.equal(row(p).sentBack, at);
    refine(p.project, 'DH-1', CO, { description: 'Export the other table.' });
    assert.notEqual(show(p.project).version, before);
    assert.equal(row(p).sentBack, at);
    // The approval ends it for good: the scope change takes the approval out of the counted receipts, not its effect.
    task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer' });
    task(p.project, ['ready', 'DH-1', '--channel', 'chat: yes'], { as: ROBERT });
    assert.equal(row(p).stage, 'READY');
    task(p.project, ['scope-change', 'DH-1', '--reason', 'narrow the scope', '--channel', 'chat: yes'], { as: ROBERT });
    assert.deepEqual([row(p).stage, row(p).sentBack ?? null], ['REFINING', null]);

    const build = leafVerify();
    reject(build, 'IMPLEMENTING', '--reason', 'The export still truncates names');
    assert.deepEqual([row(build).stage, row(build).sentBack ?? null], ['READY', null], 'it waits for a new claim');
    task(build.project, ['scope-change', 'DH-1', '--reason', 'narrow the scope', '--channel', 'chat: yes'], { as: ROBERT });
    assert.deepEqual([row(build).stage, row(build).sentBack ?? null], ['REFINING', null]);
  });
});
