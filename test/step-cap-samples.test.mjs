// DH-1054: a run the step cap stopped counts in the sample the next cap is derived from, end to end through
// buildRelease: the newest 20 passed runs of the workflow plus every cap-stopped run of it, whose stopped node gives its
// one sample. A run blocked for another reason, another node of a cap-stopped run, and a missing or unreadable record
// add no sample and never fail the build.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { LIMITS_FILE } from '../src/limits.mjs';
import { statePath } from '../src/names.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const local = (c) => path.join(ROOT, 'components', c);

const WORKFLOW = `name: demo
description: demo workflow
provider: claude
model: m
effort: high
nodes:
  - id: gate # hb:gate
    bash: echo ok
  - id: draft
    depends_on: [gate]
    context: fresh
    prompt: write it
  - id: judge
    depends_on: [draft]
    context: fresh
    prompt: judge it
`;

function project() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'cap-samples-'));
  writeFile(path.join(dir, 'flows/demo/demo.yaml'), WORKFLOW);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'cap', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'm', effort: 'high' },
    limits: { stepUsd: 10 },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: local('policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: 'flows' } },
    },
  });
  return dir;
}

// One run as its record and newest journal line; `nodes` is each node's provider-reported USD. A cap-stopped run reports
// the stop reason in the record and the journal line, as a real run does. Writing the same id twice appends a second
// journal line over the same record, as a resumed run does.
function run(dir, id, nodes, { workflow = 'demo', verdict = 'passed', stopped } = {}) {
  const artifacts = path.join(dir, 'runs', id);
  fs.mkdirSync(artifacts, { recursive: true });
  const names = Object.keys(nodes);
  writeJson(path.join(artifacts, 'run-record.json'), {
    workflow, verdict, ...(stopped && { stopped }),
    steps: Object.fromEntries(names.map((node) => [node, { provider: 'claude', model: 'm', state: 'completed' }])),
    bindings: Object.fromEntries(names.map((node) => [node, { provider: 'claude', requestedModel: 'm', effort: 'high' }])),
    spend: { nodes: Object.fromEntries(names.map((node) => [node, { usd: nodes[node], tokens: 10 }])) },
  });
  const file = statePath(dir, 'runs.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ run: id, workflow, verdict, ...(stopped && { stopped }), artifacts })}\n`);
}

const build = async (dir) => (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
const capsOf = (out) => readJson(path.join(out, LIMITS_FILE)).stepCaps;

test('AC1: eight passed runs at $1 and two at $2 plus a cap-stopped run at $4.20 record usd 4.2 from 11 samples', async () => {
  const dir = project();
  [1, 1, 1, 1, 1, 1, 1, 1, 2, 2].forEach((usd, i) => run(dir, `r${i}`, { draft: usd }));
  run(dir, 'killed', { draft: 4.2 }, { verdict: 'blocked', stopped: 'step draft reached its $4.2 cap' });
  assert.deepEqual(capsOf(await build(dir)), {
    demo: { draft: { usd: 4.2, samples: 11 }, judge: { usd: 10, samples: 0 } },
  });
});

test('AC2: a cap-stopped run older than 20 newer passed runs is never cut by the 20-run window', async () => {
  const dir = project();
  run(dir, 'killed', { draft: 4.2 }, { verdict: 'blocked', stopped: 'step draft reached its $4.2 cap' });
  for (let i = 0; i < 20; i++) run(dir, `r${i}`, { draft: 1 });
  assert.deepEqual(capsOf(await build(dir)), {
    demo: { draft: { usd: 4.2, samples: 21 }, judge: { usd: 10, samples: 0 } },
  });
});

test('AC3: a run blocked for another reason adds no sample, and a cap-stopped run logged twice counts once', async () => {
  const dir = project();
  [1, 1, 1, 1, 1, 1, 1, 1, 2, 2].forEach((usd, i) => run(dir, `r${i}`, { draft: usd }));
  run(dir, 'failed', { draft: 9 }, { verdict: 'blocked' });
  run(dir, 'limited', { draft: 9 }, { verdict: 'blocked', stopped: 'run limit $30.00 of $30.00 reached after step draft' });
  run(dir, 'twice', { draft: 4.2 }, { verdict: 'blocked', stopped: 'step draft reached its $4.2 cap' });
  run(dir, 'twice', { draft: 4.2 }, { verdict: 'blocked', stopped: 'step draft reached its $4.2 cap' });
  assert.deepEqual(capsOf(await build(dir)), {
    demo: { draft: { usd: 4.2, samples: 11 }, judge: { usd: 10, samples: 0 } },
  });
});

test('only the stopped node of a cap-stopped run gives a sample, never its other nodes', async () => {
  const dir = project();
  for (let i = 0; i < 5; i++) run(dir, `k${i}`, { draft: 4.2, judge: 3 }, { verdict: 'blocked', stopped: 'step draft reached its $4.2 cap' });
  assert.deepEqual(capsOf(await build(dir)), {
    demo: { draft: { usd: 8.4, samples: 5 }, judge: { usd: 10, samples: 0 } },
  });
});

test('a cap-stopped run with a missing, unreadable or unmeasured record adds no sample and never fails the build', async () => {
  const dir = project();
  [1, 1, 1, 1, 1, 1, 1, 1, 2, 2].forEach((usd, i) => run(dir, `r${i}`, { draft: usd }));
  const stopped = 'step draft reached its $4.2 cap';
  run(dir, 'killed', { draft: 4.2 }, { verdict: 'blocked', stopped });
  run(dir, 'gone', { draft: 4.2 }, { verdict: 'blocked', stopped });
  fs.rmSync(path.join(dir, 'runs/gone/run-record.json'));
  run(dir, 'bad', { draft: 4.2 }, { verdict: 'blocked', stopped });
  fs.writeFileSync(path.join(dir, 'runs/bad/run-record.json'), 'not json');
  run(dir, 'zero', { draft: 0 }, { verdict: 'blocked', stopped });
  assert.deepEqual(capsOf(await build(dir)), {
    demo: { draft: { usd: 4.2, samples: 11 }, judge: { usd: 10, samples: 0 } },
  });
});
