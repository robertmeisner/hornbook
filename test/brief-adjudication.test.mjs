import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { brief, briefText } from '../src/brief.mjs';
import { makeProject } from './backlog-helpers.mjs';

test('an inspected adjudication remains visible until its adjudication receipt is recorded', () => {
  const { project, root } = makeProject();
  const script = path.join(project, '.harness/bin/task.mjs');
  const backlog = path.join(root, 'brief.json');
  fs.writeFileSync(script, `import fs from 'node:fs'; console.log(fs.readFileSync(${JSON.stringify(backlog)}, 'utf8'));`);
  const writeBacklog = (runs) => fs.writeFileSync(backlog, JSON.stringify({ runs, next: [], claims: [], delegations: [], text: 'backlog' }));
  const log = path.join(root, 'logs', 'run.jsonl');
  const artifacts = path.join(root, 'artifacts/runs/run-adj');
  fs.mkdirSync(artifacts, { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'proposal.json'), '{}');
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), JSON.stringify({ run: 'run-adj', verdict: 'passed', at: '2026-01-01T00:00:00Z' }));
  const archon = { runs: () => [{ id: 'run-adj', workflow_name: 'harness-adjudicate', status: 'completed', user_message: 'DH-1', transcript_path: log }] };
  const options = { fetch: false, now: '2026-01-02T00:00:00Z', archon };
  writeBacklog([]);
  const inspected = brief(project, options);
  assert.deepEqual(inspected.runs.toRecord, [{ kind: 'adjudication', run: 'run-adj', workflow: 'harness-adjudicate', task: 'DH-1', status: 'completed', action: 'inspect: hb run --check run-adj --as <coordinator>' }]);
  assert.match(briefText(inspected), /runs to record\n  run-adj harness-adjudicate DH-1 inspect:/);
  writeBacklog([{ run: 'run-adj', type: 'run' }]);
  assert.deepEqual(brief(project, options).runs.toRecord, inspected.runs.toRecord);
  writeBacklog([{ run: 'run-adj', type: 'adjudication' }]);
  const confirmed = brief(project, options);
  assert.deepEqual(confirmed.runs.toRecord, []);
  assert.match(briefText(confirmed), /runs to record\nnone/);
});

test('an unreadable adjudication is reported while other runs remain visible', () => {
  const { project, root } = makeProject();
  const script = path.join(project, '.harness/bin/task.mjs');
  fs.writeFileSync(script, `console.log(${JSON.stringify(JSON.stringify({ runs: [], next: [], claims: [], delegations: [], text: 'backlog' }))});`);
  fs.mkdirSync(path.join(root, 'artifacts/runs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts/runs/run-unreadable'), 'not a directory');
  const archon = {
    runs: () => [
      { id: 'run-unreadable', workflow_name: 'harness-adjudicate', status: 'completed', transcript_path: path.join(root, 'logs', 'run.jsonl') },
      { id: 'run-broken', workflow_name: 'harness-adjudicate', status: 'completed' },
      { id: 'run-task', workflow_name: 'harness-task', status: 'completed' },
      { id: 'run-absent', workflow_name: 'harness-adjudicate', status: 'completed', transcript_path: path.join(root, 'logs', 'run.jsonl') },
    ],
    get: () => { throw new Error('detail unavailable'); },
  };
  const result = brief(project, { fetch: false, now: '2026-01-02T00:00:00Z', archon });
  const expectUnreadable = (value) => {
    assert.match(value.runs.toRecord.unavailable[0], /^adjudication run-unreadable: ENOTDIR/);
    return value.runs.toRecord.unavailable[0];
  };
  assert.deepEqual(result.runs.toRecord, {
    entries: [{ kind: 'run', run: 'run-task', workflow: 'harness-task', task: null, status: 'completed', action: 'record: hb run --check run-task --as <you>' }],
    unavailable: [expectUnreadable(result), 'adjudication run-broken: detail unavailable'],
  });
  assert.match(briefText(result), /unavailable: adjudication run-broken: detail unavailable/);
  assert.match(briefText(result), /run-task harness-task/);
});
