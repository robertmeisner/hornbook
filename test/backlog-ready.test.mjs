import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { clone, commitOnTaskBranch, gate, git, makeProject, makeReady, refine, setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

describe('backlog ready', () => {
  test('READY needs an independent grill, adjudication and the PO, in that order', () => {
    const { project } = setup();
    const t = tmp();
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /no grill/);
    task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(t, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'x' }] })], { as: 'claude:coord' });
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /grill by the drafter/);
    task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(t, 'g2.json', { findings: [{ id: 'F2', severity: 'should', text: 'y' }] })], { as: 'codex:rev', env: { HB_SESSION: 'r1' } });
    task(project, ['ready', 'DH-1', '--channel', 'early'], { as: 'human:robert' });
    let reasons = gate(project, 'DH-1', 'READY').reasons.join();
    assert.match(reasons, /unadjudicated material findings/);
    const grills = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'grill').map((r) => r.receipt);
    task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'task', dispositions: grills.flatMap((g, i) => [{ receipt: g, finding: i ? 'F2' : 'F1', disposition: 'accepted' }]) })], { as: 'claude:coord' });
    reasons = gate(project, 'DH-1', 'READY').reasons.join();
    assert.doesNotMatch(reasons, /unadjudicated/);
    assert.match(reasons, /predates the last adjudication/);
    task(project, ['ready', 'DH-1', '--channel', 'chat'], { as: 'claude:someone' });
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /is not the PO/);
    task(project, ['ready', 'DH-1', '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
    assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'READY');
  });


  test('a normative edit after READY needs a recheck and a new PO decision; whitespace does not', () => {
    const { project } = setup();
    makeReady(project, 'DH-1');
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
    const { project } = setup();
    makeReady(project, 'DH-1');
    task(project, ['scope-change', 'DH-1', '--reason', 'wider', '--channel', 'chat'], { as: 'human:robert' });
    const reasons = gate(project, 'DH-1', 'READY').reasons.join();
    assert.doesNotMatch(reasons, /no grill/);
    assert.match(reasons, /no PO approval/);
  });

});
