import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildModel, countedReceipts, deriveTask } from '../components/backlog/lib/state.mjs';
import { commitOnTaskBranch, fixtures, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

test('a later integration finding blocks ledger-only acceptance', () => {
  const { project } = fixtures.at('DONE');
  git(project, 'checkout', '-q', 'main');
  git(project, 'pull', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(project, 'advance.txt'), 'advance\n');
  git(project, 'add', 'advance.txt');
  git(project, 'commit', '-qm', 'advance');
  git(project, 'push', '-q', 'origin', 'main');
  const head = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'finding.json', { subject: 'code', head, findings: [{ id: 'I1', severity: 'blocker', text: 'broken' }] })], { as: 'claude:reviewer' });
  const history = task(project, ['history', '--task', 'DH-1', '--json']).history;
  const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const files = new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)]));
  const recheck = history.filter((r) => r.type === 'recheck').at(-1).receipt;
  assert.equal(JSON.parse(files.get(recheck)).branch, false);
  const order = new Map(history.map((r, index) => [r.receipt, { index }]));
  const state = deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true });
  assert.notEqual(state.stage, 'DONE');
  assert.ok(state.open.code.some((f) => f.finding === 'I1'));
});


test('a later unresolved recheck reopens an accepted finding', () => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const status = () => task(project, ['status', 'DH-1', '--json']);
  const base = status().batchBaseline;
  const first = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'review.json', { base, head: first, findings: [{ id: 'F1', severity: 'blocker', text: 'broken' }] })], { as: 'claude:reviewer' });
  const source = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'accepted.json', { subject: 'code', dispositions: [{ receipt: source, finding: 'F1', disposition: 'accepted' }] })], { as: 'claude:coord' });
  const recheck = (head, result) => task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, `${result}.json`, { subject: 'code', head, findings: [], coverage: [{ receipt: source, finding: 'F1', result }] })], { as: 'claude:reviewer' });
  recheck(commitOnTaskBranch(project, 'DH-1'), 'resolved');
  assert.equal(status().stage, 'VERIFY');
  recheck(commitOnTaskBranch(project, 'DH-1'), 'unresolved');
  const state = status();
  assert.equal(state.stage, 'REVIEW');
  assert.equal(state.repairs.find((r) => r.receipt === source && r.finding === 'F1').repair, null);
  assert.match(JSON.stringify(state.gates), /accepted findings need independent repair evidence/);
});


test('integration coverage supersedes branch repair for acceptance, including ledger-only', () => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const status = () => task(project, ['status', 'DH-1', '--json']);
  const base = status().batchBaseline;
  const first = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'r.json', { base, head: first, findings: [{ id: 'F1', severity: 'blocker', text: 'broken' }] })], { as: 'claude:reviewer' });
  const source = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: [{ receipt: source, finding: 'F1', disposition: 'accepted' }] })], { as: 'claude:coord' });
  const recheck = (head, result) => task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head, findings: [], coverage: [{ receipt: source, finding: 'F1', result }] })], { as: 'claude:reviewer' });
  const reviewedHead = commitOnTaskBranch(project, 'DH-1');
  recheck(reviewedHead, 'resolved');
  git(project, 'checkout', '-q', 'main');
  const before = git(project, 'rev-parse', 'HEAD');
  git(project, 'merge', '-q', '--no-ff', '-m', 'integrate', 'origin/hb/task/DH-1');
  git(project, 'push', '-q', 'origin', 'main');
  const integrated = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead, checks: [{ name: 'test', exitCode: 0 }] })], { as: 'claude:coord' });
  const advanceIntegration = (content) => {
    fs.writeFileSync(path.join(project, 'integration.txt'), content);
    git(project, 'add', 'integration.txt');
    git(project, 'commit', '-qm', content);
    git(project, 'push', '-q', 'origin', 'main');
    return git(project, 'rev-parse', 'HEAD');
  };
  recheck(advanceIntegration('unresolved'), 'unresolved');
  const ledgerState = () => {
    const history = task(project, ['history', '--task', 'DH-1', '--json']).history;
    const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
    return deriveTask(buildModel(new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)])), new Map(history.map((r, index) => [r.receipt, { index }]))), 'DH-1', { repo: null, ledgerOnly: true });
  };
  for (const state of [status(), ledgerState()]) {
    assert.equal(state.stage, 'VERIFY');
    assert.equal(state.repairs.find((r) => r.receipt === source && r.finding === 'F1').repair, null);
    assert.match(JSON.stringify(state.gates), /accepted integration findings need independent repair evidence/);
  }
  const repaired = advanceIntegration('resolved');
  recheck(repaired, 'resolved');
  for (const state of [status(), ledgerState()]) {
    assert.ok(state.repairs.find((r) => r.receipt === source && r.finding === 'F1').repair);
    assert.match(JSON.stringify(state.gates), /verify must follow repair evidence/);
  }
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v2.json', { integrated: repaired, integration: 'main', range: { base: before, head: repaired }, reviewedHead, checks: [{ name: 'test', exitCode: 0 }] })], { as: 'claude:coord' });
  task(project, ['accept', 'DH-1', '--channel', 'chat: accepted'], { as: 'human:robert' });
  assert.equal(status().stage, 'DONE');
  assert.equal(ledgerState().stage, 'DONE');
});


test('successive branch repairs stay finished without Git', () => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  const first = commitOnTaskBranch(project, 'DH-1');
  const findings = ['A', 'B'].map((id) => ({ id, severity: 'blocker', text: id }));
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'review.json', { base, head: first, findings })], { as: 'claude:reviewer' });
  const source = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: findings.map(({ id }) => ({ receipt: source, finding: id, disposition: 'accepted' })) })], { as: 'claude:coord' });
  let reviewedHead;
  for (const finding of ['A', 'B']) {
    reviewedHead = commitOnTaskBranch(project, 'DH-1');
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head: reviewedHead, findings: [], coverage: [{ receipt: source, finding, result: 'resolved' }] })], { as: 'claude:reviewer' });
  }
  git(project, 'checkout', '-q', 'main');
  const before = git(project, 'rev-parse', 'HEAD');
  git(project, 'merge', '-q', '--no-ff', '-m', 'integrate', 'origin/hb/task/DH-1');
  git(project, 'push', '-q', 'origin', 'main');
  const integrated = git(project, 'rev-parse', 'HEAD');
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead, checks: [] })], { as: 'claude:coord' });
  task(project, ['accept', 'DH-1', '--channel', 'chat: accepted'], { as: 'human:robert' });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'DONE');
  const history = task(project, ['history', '--task', 'DH-1', '--json']).history;
  const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const files = new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)]));
  const order = new Map(history.map((r, index) => [r.receipt, { index }]));
  assert.equal(deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true }).stage, 'DONE');
  const verifyFile = history.filter((r) => r.type === 'verify').at(-1).receipt;
  const verify = JSON.parse(files.get(verifyFile));
  assert.ok(verify.repairedTaskHeads.length >= 2);
  delete verify.repairedTaskHeads;
  files.set(verifyFile, JSON.stringify(verify));
  assert.notEqual(deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true }).stage, 'DONE');
  assert.equal(task(project, ['release', 'DH-1', '--reason', 'finished', '--json'], { as: 'claude:coord' }).finished, true);
});

test('successive integration repairs stay finished without Git', () => {
  const { project } = fixtures.at('DONE');
  const t = tmp();
  git(project, 'checkout', '-q', 'main');
  git(project, 'pull', '-q', 'origin', 'main');
  const reviewedHead = task(project, ['status', 'DH-1', '--json']).reviewedHead;
  const before = git(project, 'rev-parse', 'HEAD');
  const advance = (content) => {
    fs.writeFileSync(path.join(project, 'integration-repair.txt'), content);
    git(project, 'add', 'integration-repair.txt');
    git(project, 'commit', '-qm', content);
    git(project, 'push', '-q', 'origin', 'main');
    return git(project, 'rev-parse', 'HEAD');
  };
  const findings = ['A', 'B'].map((id) => ({ id, severity: 'blocker', text: id }));
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'finding.json', { subject: 'code', head: advance('finding'), findings })], { as: 'claude:reviewer' });
  const source = task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'recheck').at(-1).receipt;
  task(project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(t, 'a.json', { subject: 'code', dispositions: findings.map(({ id }) => ({ receipt: source, finding: id, disposition: 'accepted' })) })], { as: 'claude:coord' });
  let integrated;
  for (const finding of ['A', 'B']) {
    integrated = advance(`repair ${finding}`);
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'c.json', { subject: 'code', head: integrated, findings: [], coverage: [{ receipt: source, finding, result: 'resolved' }] })], { as: 'claude:reviewer' });
  }
  task(project, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t, 'v.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead, checks: [] })], { as: 'claude:coord' });
  task(project, ['accept', 'DH-1', '--channel', 'chat: accepted'], { as: 'human:robert' });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'DONE');
  const history = task(project, ['history', '--task', 'DH-1', '--json']).history;
  const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const files = new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)]));
  const order = new Map(history.map((r, index) => [r.receipt, { index }]));
  assert.equal(deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true }).stage, 'DONE');
  const verifyFile = history.filter((r) => r.type === 'verify').at(-1).receipt;
  const verify = JSON.parse(files.get(verifyFile));
  assert.ok(verify.repairedIntegrationHeads.length >= 2);
  delete verify.repairedIntegrationHeads;
  files.set(verifyFile, JSON.stringify(verify));
  assert.notEqual(deriveTask(buildModel(files, order), 'DH-1', { repo: null, ledgerOnly: true }).stage, 'DONE');
  assert.equal(task(project, ['release', 'DH-1', '--reason', 'finished', '--json'], { as: 'claude:coord' }).finished, true);
});


test('a branch recheck finding prevents finished release without Git', () => {
  const { project } = fixtures.claimed();
  const t = tmp();
  const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  const head = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(t, 'review.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
  const newer = commitOnTaskBranch(project, 'DH-1');
  task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(t, 'recheck.json', { subject: 'code', head: newer, findings: [{ id: 'F1', severity: 'blocker', text: 'broken' }] })], { as: 'claude:reviewer' });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'REVIEW');
  assert.equal(task(project, ['release', 'DH-1', '--reason', 'unfinished', '--json'], { as: 'claude:coord' }).finished, false);
  const history = task(project, ['history', '--task', 'DH-1', '--json']).history;
  const names = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog').split('\n');
  const files = new Map(names.map((name) => [name, git(project, 'show', `origin/hb/backlog:${name}`)]));
  const source = history.filter((r) => r.type === 'recheck').at(-1).receipt;
  const legacy = JSON.parse(files.get(source));
  delete legacy.branch;
  files.set(source, JSON.stringify(legacy));
  const model = buildModel(files, new Map(history.map((r, index) => [r.receipt, { index }])));
  assert.equal(countedReceipts(model, 'DH-1').finished.size, 0);
});
