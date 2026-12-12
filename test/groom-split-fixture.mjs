// A settled groom run that left split drafts, as hb run --check leaves it (DH-1274), shared by the tests of hb task
// ready's refusal and of the ledger brief's split decision (DH-1909). Not a test file: npm test runs *.test.mjs only.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { parseTask, renderTask, sha256 } from '../components/backlog/lib/format.mjs';
import { statePath } from '../src/names.mjs';

const COORD = 'claude:coord';
const hash32 = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 32);
const gateSplitHash = (dir, names) => sha256(names.map((f) => `${f}\0${hash32(fs.readFileSync(path.join(dir, f)))}\n`).join('')).slice(0, 32);

let seq = 0;
// A settled groom run of task `id` at its current version: the artifacts with `drafts` split drafts in round 1, a launch
// line and a settled line in runs.jsonl, and the run's draft and grill node receipts. `status` and `verdict` are the run
// record's, the verdict also the settled line's (DH-1948).
export function groomRun(project, { drafts = 2, id = 'DH-1', status = 'completed', verdict = 'passed' } = {}) {
  const run = `0000000${++seq}-1111-2222-3333-444444444444`;
  const artifacts = tmp();
  const round = path.join(artifacts, 'rounds', '1');
  const split = path.join(round, 'split');
  fs.mkdirSync(split, { recursive: true });
  const raw = fs.readFileSync(taskPath(project, id), 'utf8');
  const parent = parseTask(raw);
  const version = task(project, ['status', id, '--json']).version;
  fs.writeFileSync(path.join(round, 'proposal.md'), raw);
  const names = Array.from({ length: drafts }, (_, i) => `${i + 1}.md`);
  names.forEach((name, i) => fs.writeFileSync(path.join(split, name), renderTask({ ...parent.meta, id: `${id}.${i + 1}`, title: `Child ${i + 1}`, status: 'TO DO', dependencies: [] }, parent.sections)));
  writeJsonFile(round, 'round.json', { n: 1, version });
  for (const reviewer of ['grill-structure', 'grill-risk']) writeJsonFile(round, `${reviewer}.json`, { node: reviewer, round: 1, version, findings: [] });
  writeJsonFile(artifacts, 'task.json', { id, version });
  writeJsonFile(artifacts, 'run-record.json', {
    run, workflow: 'hornbook-groom', status, verdict, problems: [], artifacts,
    outputs: {
      'check-proposal-r1': `round 1: proposal version ${version} sha256 ${hash32(fs.readFileSync(path.join(round, 'proposal.md')))}${drafts ? `\nround 1: split ${drafts} sha256 ${gateSplitHash(split, names)}` : ''}`,
      'save-grills-r1': ['grill-structure', 'grill-risk'].map((r) => `${r} round 1 sha256 ${hash32(fs.readFileSync(path.join(round, `${r}.json`)))}`).join('\n'),
    },
    provenance: { provider: 'stub', requestedModel: 'stub' },
  });
  const runs = statePath(project, 'runs.jsonl');
  fs.appendFileSync(runs, `${JSON.stringify({ launch: true, run, workflow: 'hornbook-groom', task: id, at: '2026-12-01T00:00:00Z' })}\n`);
  fs.appendFileSync(runs, `${JSON.stringify({ run, workflow: 'hornbook-groom', verdict, artifacts, at: '2026-12-01T00:01:00Z' })}\n`);
  const actor = (node) => ({ id: `archon:${run}:${node}`, kind: 'workflow-node', host: 'stub', model: 'stub', session: `${run}:${node}` });
  const receipts = [
    { task: id, type: 'draft', run, node: 'draft-r1', role: 'drafter', taskVersion: version, actor: actor('draft-r1') },
    ...['grill-structure', 'grill-risk'].map((r) => ({ task: id, type: 'grill', run, node: `${r}-r1`, role: 'reviewer', taskVersion: version, findings: [], round: 1, actor: actor(`${r}-r1`) })),
  ];
  task(project, ['record-batch', '--file', writeJsonFile(tmp(), 'batch.json', { receipts })], { as: COORD });
  return { run, artifacts };
}
