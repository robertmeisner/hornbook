import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, gate, git, makeReady, refine, task, tmp, viaProgram, writeJsonFile } from './backlog-helpers.mjs';

const status = (p, id) => task(p, ['status', id, '--json']);

describe('backlog authority and pauses', () => {
  test('only the role holder may reject, change scope, resume or delegate; pause ignores what follows', () => {
    const { project } = fixtures.ready();
    task(project, ['reject', 'DH-1', '--to', 'REFINING', '--reason', 'no', '--channel', 'x'], { as: 'codex:w1' });
    task(project, ['scope-change', 'DH-1', '--reason', 'wider', '--channel', 'x'], { as: 'codex:w1' });
    let s = status(project, 'DH-1');
    assert.equal(s.stage, 'READY');
    assert.equal(s.ignored.length, 2);
    task(project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w1', fail: true }), /paused/);
    task(project, ['resume', 'DH-1', '--channel', 'x'], { as: 'codex:w1' });
    task(project, ['resume', 'DH-1', '--channel', 'x'], { as: 'claude:coord' });
    task(project, ['resume', 'DH-1', '--channel', 'x'], { as: 'human:mallory' });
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
    task(project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    makeReady(project, 'DH-1');
    const s = status(project, 'DH-1');
    assert.equal(s.stage, 'REFINING');
    assert.ok(s.ignored.some((x) => /paused/.test(x.reason)));
  });

  test('a regrill scope change drops the Grill too', () => {
    const { project } = fixtures.ready();
    task(project, ['scope-change', 'DH-1', '--reason', 'rethink', '--regrill', '--channel', 'x'], { as: 'human:robert' });
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /no grill receipt/);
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
});
