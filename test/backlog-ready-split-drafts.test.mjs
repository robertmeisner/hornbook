// hb task ready refuses a task whose last groom run left split drafts at its current version (DH-1274).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ledgerTip, setup, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { parseTask, renderTask, sha256 } from '../components/backlog/lib/format.mjs';
import { statePath } from '../src/names.mjs';

const PO = 'human:robert';
const COORD = 'claude:coord';
const hash32 = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 32);
const gateSplitHash = (dir, names) => sha256(names.map((f) => `${f}\0${hash32(fs.readFileSync(path.join(dir, f)))}\n`).join('')).slice(0, 32);
const status = (project, id = 'DH-1') => task(project, ['status', id, '--json']);

let seq = 0;
// A settled groom run of DH-1 at its current version, as hb run --check leaves it: the artifacts with `drafts` split
// drafts in round 1, a launch line and a settled line in runs.jsonl, and the run's draft and grill node receipts.
function groomRun(project, { drafts = 2 } = {}) {
  const id = 'DH-1';
  const run = `0000000${++seq}-1111-2222-3333-444444444444`;
  const artifacts = tmp();
  const round = path.join(artifacts, 'rounds', '1');
  const split = path.join(round, 'split');
  fs.mkdirSync(split, { recursive: true });
  const raw = fs.readFileSync(taskPath(project, id), 'utf8');
  const parent = parseTask(raw);
  const version = status(project).version;
  fs.writeFileSync(path.join(round, 'proposal.md'), raw);
  const names = Array.from({ length: drafts }, (_, i) => `${i + 1}.md`);
  names.forEach((name, i) => fs.writeFileSync(path.join(split, name), renderTask({ ...parent.meta, id: `${id}.${i + 1}`, title: `Child ${i + 1}`, status: 'TO DO', dependencies: [] }, parent.sections)));
  writeJsonFile(round, 'round.json', { n: 1, version });
  for (const reviewer of ['grill-structure', 'grill-risk']) writeJsonFile(round, `${reviewer}.json`, { node: reviewer, round: 1, version, findings: [] });
  writeJsonFile(artifacts, 'task.json', { id, version });
  writeJsonFile(artifacts, 'run-record.json', {
    run, workflow: 'hornbook-groom', status: 'completed', verdict: 'passed', problems: [], artifacts,
    outputs: {
      'check-proposal-r1': `round 1: proposal version ${version} sha256 ${hash32(fs.readFileSync(path.join(round, 'proposal.md')))}${drafts ? `\nround 1: split ${drafts} sha256 ${gateSplitHash(split, names)}` : ''}`,
      'save-grills-r1': ['grill-structure', 'grill-risk'].map((r) => `${r} round 1 sha256 ${hash32(fs.readFileSync(path.join(round, `${r}.json`)))}`).join('\n'),
    },
    provenance: { provider: 'stub', requestedModel: 'stub' },
  });
  const runs = statePath(project, 'runs.jsonl');
  fs.appendFileSync(runs, `${JSON.stringify({ launch: true, run, workflow: 'hornbook-groom', task: id, at: '2026-12-01T00:00:00Z' })}\n`);
  fs.appendFileSync(runs, `${JSON.stringify({ run, workflow: 'hornbook-groom', verdict: 'passed', artifacts, at: '2026-12-01T00:01:00Z' })}\n`);
  const actor = (node) => ({ id: `archon:${run}:${node}`, kind: 'workflow-node', host: 'stub', model: 'stub', session: `${run}:${node}` });
  const receipts = [
    { task: id, type: 'draft', run, node: 'draft-r1', role: 'drafter', taskVersion: version, actor: actor('draft-r1') },
    ...['grill-structure', 'grill-risk'].map((r) => ({ task: id, type: 'grill', run, node: `${r}-r1`, role: 'reviewer', taskVersion: version, findings: [], round: 1, actor: actor(`${r}-r1`) })),
  ];
  task(project, ['record-batch', '--file', writeJsonFile(tmp(), 'batch.json', { receipts })], { as: COORD });
  return { run, artifacts };
}

test('ready refuses a task whose last groom left split drafts', () => {
  const p = setup(1);
  const { run } = groomRun(p.project);
  const before = ledgerTip(p.remote);
  const message = task(p.project, ['ready', 'DH-1', '--channel', 'chat: approve'], { as: PO, fail: true });
  assert.match(message, new RegExp(`DH-1 was split by groom run ${run}: its last round holds 2 child drafts; create the children with hb task split DH-1 --run ${run} --as <po-or-coordinator>, or change the task text to deliver it whole`));
  assert.equal(ledgerTip(p.remote), before, 'a refusal writes nothing');
  assert.notEqual(status(p.project).stage, 'READY');

  // The command it names works, and each child it creates is approved as usual.
  task(p.project, ['split', 'DH-1', '--run', run], { as: PO });
  task(p.project, ['ready', 'DH-2', '--channel', 'chat: approve the child'], { as: PO });
  assert.equal(status(p.project, 'DH-2').stage, 'READY');
});

test('ready still approves when no drafts can be found', () => {
  const p = setup(1);
  groomRun(p.project, { drafts: 0 });
  task(p.project, ['ready', 'DH-1', '--channel', 'chat: approve'], { as: PO });
  assert.equal(status(p.project).stage, 'READY');

  const q = setup(1);
  const { artifacts } = groomRun(q.project);
  fs.rmSync(artifacts, { recursive: true });
  task(q.project, ['ready', 'DH-1', '--channel', 'chat: approve'], { as: PO });
  assert.equal(status(q.project).stage, 'READY');
});

test('a decline is recorded and a changed task text lifts the refusal', () => {
  const p = setup(1);
  groomRun(p.project);
  task(p.project, ['ready', 'DH-1', '--decline', '--channel', 'chat: not this one'], { as: PO });
  const decisions = task(p.project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'po-decision');
  assert.deepEqual(decisions.map((r) => JSON.parse(fs.readFileSync(path.join(p.project, 'backlog', r.receipt), 'utf8')).outcome), ['decline']);

  // A normative edit gives a version no round settled at; a fresh grill of it is then approved.
  const file = taskPath(p.project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Do DH-1.', 'Deliver DH-1 whole.'));
  task(p.project, ['save', 'DH-1', '--json'], { as: COORD });
  task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  task(p.project, ['ready', 'DH-1', '--channel', 'chat: approve'], { as: PO });
  assert.equal(status(p.project).stage, 'READY');
});
