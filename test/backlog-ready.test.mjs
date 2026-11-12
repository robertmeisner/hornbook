import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { clone, commitOnTaskBranch, fixtures, gate, git, makeProject, refine, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

describe('backlog ready', () => {
  test('READY needs an independent grill, adjudication and the PO, in that order', () => {
    const { project } = fixtures.tasks(1);
    const t = tmp();
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /no grill/);
    task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(t, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'x' }] })], { as: 'claude:coord' });
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /grill by the drafter/);
    task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(t, 'g2.json', { findings: [{ id: 'F2', severity: 'blocker', text: 'y' }] })], { as: 'codex:rev', env: { HB_SESSION: 'r1' } });
    // The PO's approval is refused while a material finding is open, and nothing is recorded.
    assert.match(task(project, ['ready', 'DH-1', '--channel', 'early'], { as: 'human:robert', fail: true }), /DH-1 is not READY: unadjudicated material findings/);
    let reasons = gate(project, 'DH-1', 'READY').reasons.join();
    assert.match(reasons, /unadjudicated material findings/);
    const grills = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'grill').map((r) => r.receipt);
    task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'task', dispositions: grills.flatMap((g, i) => [{ receipt: g, finding: i ? 'F2' : 'F1', disposition: 'accepted' }]) })], { as: 'claude:coord' });
    reasons = gate(project, 'DH-1', 'READY').reasons.join();
    assert.doesNotMatch(reasons, /unadjudicated/);
    assert.match(reasons, /no PO approval/);
    assert.match(task(project, ['ready', 'DH-1', '--channel', 'chat'], { as: 'claude:someone', fail: true }), /claude:someone may not decide DH-1; only the PO \(human:robert\) or a delegate it recorded may/);
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /no PO approval/);
    task(project, ['ready', 'DH-1', '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
    assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'READY');
  });


  test('a normative edit after READY needs a recheck and a new PO decision; whitespace does not', () => {
    const { project } = fixtures.ready();
    const file = path.join(project, 'backlog/tasks', fs.readdirSync(path.join(project, 'backlog/tasks')).find((f) => f.startsWith('dh-1')));
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\n/g, '\r\n').replace('Do DH-1.', 'Do DH-1.  '));
    assert.equal(task(project, ['save', 'DH-1', '--json'], { as: 'claude:coord' }).version, null);
    assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'READY');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Do DH-1.', 'Do DH-1 and more.'));
    task(project, ['save', 'DH-1'], { as: 'claude:coord' });
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /no recheck/);
    assert.ok(task(project, ['groom', 'DH-1', '--json']).findings.some((f) => f.rule === 'ready-invalidated'));
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'r.json', { subject: 'task', findings: [] })], { as: 'codex:rev', env: { HB_SESSION: 'r2' } });
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /the PO declined this version|no PO approval/);
    task(project, ['ready', 'DH-1', '--channel', 'ok'], { as: 'human:robert' });
    assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'READY');
  });


  test('a scope change drops READY but keeps the Grill', () => {
    const { project } = fixtures.ready();
    task(project, ['scope-change', 'DH-1', '--reason', 'wider', '--channel', 'chat'], { as: 'human:robert' });
    const reasons = gate(project, 'DH-1', 'READY').reasons.join();
    assert.doesNotMatch(reasons, /no grill/);
    assert.match(reasons, /no PO approval/);
  });

});
