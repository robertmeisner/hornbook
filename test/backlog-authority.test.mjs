import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, gate, git, makeReady, refine, task, tmp, viaProgram, writeJsonFile } from './backlog-helpers.mjs';

const status = (p, id) => task(p, ['status', id, '--json']);

describe('backlog authority and pauses', () => {
  test('a release recorded while the task is paused ends the claim, and the pause stays', () => {
    const { project } = fixtures.claimed();
    assert.ok(status(project, 'DH-1').claim);
    task(project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    task(project, ['release', 'DH-1', '--reason', 'the claimant stopped'], { as: 'claude:coord' });
    const s = status(project, 'DH-1');
    assert.equal(s.claim, null);
    assert.equal(s.condition, 'PAUSED');
    assert.ok(!s.ignored.some((x) => /release/.test(x.receipt)));
  });

  test('only the role holder may reject, change scope, resume or delegate; pause ignores what follows', () => {
    const { project } = fixtures.ready();
    task(project, ['reject', 'DH-1', '--to', 'REFINING', '--reason', 'no', '--channel', 'x'], { as: 'codex:w1' });
    task(project, ['scope-change', 'DH-1', '--reason', 'wider', '--channel', 'x'], { as: 'codex:w1' });
    let s = status(project, 'DH-1');
    assert.equal(s.stage, 'READY');
    assert.equal(s.ignored.length, 2);
    task(project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w1', fail: true }), /paused/);
    // DH-433: a resume that does not count is refused with its reason and exit 1, and writes nothing.
    const receipts = () => task(project, ['history', '--task', 'DH-1', '--json']).history.length;
    const before = receipts();
    for (const who of ['codex:w1', 'claude:coord', 'human:mallory']) {
      assert.match(task(project, ['resume', 'DH-1', '--channel', 'x'], { as: who, fail: true }), new RegExp(`${who} may not resume DH-1: .*nothing recorded`));
    }
    assert.equal(receipts(), before);
    assert.equal(status(project, 'DH-1').condition, 'PAUSED', 'an agent, the coordinator agent and an unrelated person cannot resume');
    task(project, ['resume', 'DH-1', '--channel', 'chat: go'], { as: 'human:robert' });
    s = status(project, 'DH-1');
    assert.equal(s.condition, null);
    // A delegation counts only from the role holder, here the PO human:robert.
    task(project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', 'claude:x', '--channel', 'x'], { as: 'human:mallory' });
    task(project, ['delegate', '*', '--role', 'po', '--delegate', 'claude:deputy', '--channel', 'chat: you may approve'], { as: 'human:robert' });
    task(project, ['new', 'Second'], { as: 'claude:coord' });
    refine(project, 'DH-2', 'claude:coord');
    const t = tmp();
    task(project, ['record', 'DH-2', 'grill', '--file', writeJsonFile(t, 'g.json', { findings: [] })], { as: 'codex:rev', env: { HB_SESSION: 'r' } });
    task(project, ['ready', 'DH-2', '--channel', 'deputy approval'], { as: 'claude:deputy' });
    assert.equal(status(project, 'DH-2').stage, 'READY', 'a ledger-wide delegation from the PO counts');
  });

  test('a paused task does not advance on receipts recorded while paused', () => {
    const { project } = fixtures.tasks(1);
    // The Grill and its adjudication, as makeReady records them, without the PO's approval.
    const review = () => {
      const dir = tmp();
      task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g.json', { findings: [{ id: 'F1', severity: 'should', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
      const g = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'grill').at(-1).receipt;
      task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(dir, 'a.json', { subject: 'task', dispositions: [{ receipt: g, finding: 'F1', disposition: 'accepted', note: 'no change needed' }] })], { as: 'claude:coord' });
    };
    task(project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    review();
    assert.match(task(project, ['ready', 'DH-1', '--channel', 'chat: "Publish READY"'], { as: 'human:robert', fail: true }), /DH-1 is paused; a PO decision counts only after the task is resumed/);
    assert.match(task(project, ['ready', 'DH-1', '--channel', 'chat: hold', '--decline'], { as: 'human:robert', fail: true }), /DH-1 is paused; a PO decision counts only after the task is resumed/);
    let s = status(project, 'DH-1');
    assert.equal(s.stage, 'REFINING');
    assert.ok(s.ignored.some((x) => /paused/.test(x.reason)));
    task(project, ['resume', 'DH-1', '--channel', 'chat: go'], { as: 'human:robert' });
    // The Grill and adjudication are recorded again after the resume; the newest Grill is the one adjudicated.
    review();
    task(project, ['ready', 'DH-1', '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
    s = status(project, 'DH-1');
    assert.equal(s.stage, 'READY');
  });

  test('a regrill scope change drops the Grill too, and its time is on the list row until a later scope change without --regrill', () => {
    const { project } = fixtures.ready();
    const regrill = () => task(project, ['list', '--json']).tasks.find((t) => t.id === 'DH-1').regrill;
    const scopeChange = () => git(project, 'ls-tree', '--name-only', 'origin/hb/backlog', 'receipts/DH-1/').split('\n').filter((f) => f.includes('-scope-change-')).at(-1);
    assert.equal(regrill(), null);
    // A scope change that does not count, because its actor is not the PO, asks for nothing.
    task(project, ['scope-change', 'DH-1', '--reason', 'rethink', '--regrill', '--channel', 'x'], { as: 'codex:w1' });
    assert.equal(regrill(), null);
    task(project, ['scope-change', 'DH-1', '--reason', 'rethink', '--regrill', '--channel', 'x'], { as: 'human:robert' });
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /no grill receipt/);
    assert.equal(regrill(), JSON.parse(git(project, 'show', `origin/hb/backlog:${scopeChange()}`)).at);
    task(project, ['scope-change', 'DH-1', '--reason', 'wider', '--channel', 'x'], { as: 'human:robert' });
    assert.equal(regrill(), null);
  });

  // A process: the read-only guard and the script-differs check are the program's own, on its .harness/bin copy.
  test('writes are refused under HB_READONLY and when the script differs from the active release', () => viaProgram(() => {
    const { project } = fixtures.tasks(1);
    assert.match(task(project, ['new', 'x'], { as: 'claude:coord', env: { HB_READONLY: '1' }, fail: true }), /only read/);
    const origin = git(project, 'remote', 'get-url', 'origin');
    assert.match(task(project, ['new', 'x'], { as: 'claude:coord', env: { HB_READONLY: origin }, fail: true }), /only read/, "the run's own ledger is read-only");
    task(project, ['new', 'Other ledger'], { as: 'claude:coord', env: { HB_READONLY: 'C:/somewhere/else.git' } });
    assert.ok(task(project, ['list', '--json'], { env: { HB_READONLY: '1' } }).tasks.length);
    fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ files: { '.harness/bin/task.mjs': '0'.repeat(64) } }));
    assert.match(task(project, ['new', 'x'], { as: 'claude:coord', fail: true }), /differs from the active release/);
  }));

  test('save follows a renamed task file', () => {
    const { project } = fixtures.tasks(1);
    const dir = path.join(project, 'backlog/tasks');
    const old = fs.readdirSync(dir).find((f) => f.startsWith('dh-1'));
    fs.renameSync(path.join(dir, old), path.join(dir, 'dh-1 - Renamed.md'));
    task(project, ['save', 'DH-1'], { as: 'claude:coord' });
    const files = git(project, 'ls-tree', '--name-only', 'origin/hb/backlog', 'tasks/').split('\n');
    assert.ok(files.includes('tasks/dh-1 - Renamed.md'));
    assert.ok(!files.includes(`tasks/${old}`));
  });

  describe('delegation feedback and coordinators', () => {
    const delegate = (project, scope, who, as) => task(project, ['delegate', scope, '--role', 'coordinator', '--delegate', who, '--channel', 'chat: delegate', '--json'], { as });
    const coordinators = (project, id) => task(project, ['show', id, '--json']).coordinators;
    const twoTasks = () => {
      const { project } = fixtures.tasks(2);
      refine(project, 'DH-1', 'claude:coord', { coordinator: 'human:lead' });
      return project;
    };

    test('an agent delegation is recorded, reported as granting no authority, and lists no coordinator', () => {
      const project = twoTasks();
      const r = delegate(project, 'DH-1', 'codex:deputy', 'claude:coord');
      assert.equal(r.effective, false);
      assert.deepEqual(r.tasks, []);
      assert.match(r.route, /as human:<holder>.*appoint-coordinator/);
      const text = task(project, ['delegate', 'DH-1', '--role', 'coordinator', '--delegate', 'codex:deputy', '--channel', 'chat: again'], { as: 'claude:coord' });
      assert.match(text, /recorded delegation for DH-1, but it grants no authority.*hb task delegate DH-1.*appoint-coordinator/);
      assert.deepEqual(coordinators(project, 'DH-1'), []);
    });

    test('the coordinator person delegating for a task or for * lists the delegate for that task only', () => {
      const project = twoTasks();
      const r = delegate(project, 'DH-1', 'codex:deputy', 'human:lead');
      assert.deepEqual([r.effective, r.tasks], [true, ['DH-1']]);
      assert.deepEqual(coordinators(project, 'DH-1'), ['codex:deputy']);
      assert.deepEqual(coordinators(project, 'DH-2'), [], 'a delegation for another task adds nothing');
      const wide = delegate(project, '*', 'codex:wide', 'human:lead');
      assert.deepEqual([wide.effective, wide.tasks], [true, ['DH-1']], 'only the task whose coordinator is the delegating person');
      assert.match(task(project, ['delegate', '*', '--role', 'coordinator', '--delegate', 'codex:wide', '--channel', 'x'], { as: 'human:lead' }), /effective.*DH-1.*applies only to the tasks where the delegating person holds the role/);
      assert.deepEqual(coordinators(project, 'DH-1').sort(), ['codex:deputy', 'codex:wide']);
      assert.deepEqual(coordinators(project, 'DH-2'), []);
    });

    test('a delegation by a person who does not hold the role is reported ineffective and lists nothing', () => {
      const project = twoTasks();
      const r = delegate(project, 'DH-1', 'codex:deputy', 'human:mallory');
      assert.deepEqual([r.effective, r.tasks], [false, []]);
      const wide = delegate(project, '*', 'codex:deputy', 'human:mallory');
      assert.deepEqual([wide.effective, wide.tasks], [false, []]);
      assert.deepEqual(coordinators(project, 'DH-1'), []);
    });

    test('an owner-backed appointment still appears in coordinators', () => {
      const project = twoTasks();
      task(project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', 'codex:deputy', '--channel', 'chat: delegated'], { as: 'human:robert' });
      task(project, ['appoint-coordinator', 'DH-1', '--delegate', 'codex:deputy', '--channel', 'chat: appointed'], { as: 'codex:deputy' });
      assert.deepEqual(coordinators(project, 'DH-1'), ['codex:deputy']);
      assert.deepEqual(coordinators(project, 'DH-2'), []);
    });

    test('an omitted --role is judged as the coordinator role it is recorded with', () => {
      const project = twoTasks();
      const run = (as, who) => task(project, ['delegate', 'DH-1', '--delegate', who, '--channel', 'chat: delegate', '--json'], { as });
      const ok = run('human:lead', 'codex:deputy');
      assert.deepEqual([ok.effective, ok.tasks], [true, ['DH-1']]);
      assert.deepEqual(coordinators(project, 'DH-1'), ['codex:deputy']);
      const bad = run('claude:coord', 'codex:other');
      assert.equal(bad.effective, false);
      assert.match(bad.route, /--role coordinator /);
      assert.doesNotMatch(JSON.stringify(bad), /undefined/);
    });

    test('an agent that holds the role itself cannot delegate it; an appointee who is also the coordinator field stays listed', () => {
      const project = twoTasks();
      assert.equal(delegate(project, 'DH-2', 'codex:x', 'claude:coord').effective, false, 'the agent holds the coordinator role of DH-2, but only a person delegates');
      refine(project, 'DH-2', 'claude:coord', { coordinator: 'codex:deputy' });
      task(project, ['delegate', 'DH-2', '--role', 'owner', '--delegate', 'codex:deputy', '--channel', 'chat: delegated'], { as: 'human:robert' });
      task(project, ['appoint-coordinator', 'DH-2', '--delegate', 'codex:deputy', '--channel', 'chat: appointed'], { as: 'codex:deputy' });
      assert.deepEqual(coordinators(project, 'DH-2'), ['codex:deputy']);
    });

    test('the effect of a po or owner delegation is reported too', () => {
      const { project } = fixtures.tasks(1);
      const r = task(project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', 'codex:x', '--channel', 'c', '--json'], { as: 'human:robert' });
      assert.deepEqual([r.effective, r.tasks], [true, ['DH-1']]);
      const bad = task(project, ['delegate', 'DH-1', '--role', 'po', '--delegate', 'codex:x', '--channel', 'c', '--json'], { as: 'claude:coord' });
      assert.equal(bad.effective, false);
    });
  });
});
