// DH-2326: a run's page badge follows a resumed run. A recorded `paused` verdict yields to Archon's live active status,
// so a run answered and resumed reads Running; a run Archon still holds paused reads Paused, and any other verdict wins.
// Synthetic runs of the detail fixture (test/ui-run-detail-helpers.mjs) and an Archon run list stand-in; no real Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { statePath } from '../src/names.mjs';
import { ID, detailFixture } from './ui-run-detail-helpers.mjs';
import { MIN, iso, page, runObject } from './ui-workflow-helpers.mjs';

const writeJson = (file, v) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v)); };
// Run 30 paused, was answered and runs again; 31 paused and Archon still holds it paused; 32 passed while Archon lists it running.
const RUNS = [[30, 'paused', 'running'], [31, 'paused', 'paused'], [32, 'passed', 'running']];

let f;
test.before(async () => {
  const live = (dir) => RUNS.map(([n, , status]) => runObject({ id: ID(n), workflow: 'fixture-build', status, origin: fs.realpathSync(dir), codebase: { id: 'cb1' }, startedAt: 0 }));
  // Archon's run list and its `workflow get` answer for one run, as a page with no console reads them.
  f = await detailFixture({ runList: async (dir) => ({ runs: live(dir) }), runRead: async (dir, id) => live(dir).find((x) => x.id === id) });
  const rows = RUNS.flatMap(([n, verdict]) => {
    const art = path.join(f.ws, 'artifacts', 'runs', ID(n));
    writeJson(path.join(art, 'run-record.json'), { run: ID(n), workflow: 'fixture-build', status: verdict === 'paused' ? 'paused' : 'completed', verdict, startedAt: iso(0),
      nodes: { prepare: 'completed', implement: verdict === 'paused' ? 'running' : 'completed' } });
    return [{ launch: `l${n}`, run: ID(n), workflow: 'fixture-build', task: 'DH-1' },
      { run: ID(n), workflow: 'fixture-build', task: 'DH-1', verdict, artifacts: art, at: iso(5 * MIN), startedAt: iso(0) }];
  });
  // The answer to run 30's decision, recorded after its paused verdict, as hb run --answer writes it.
  rows.push({ run: ID(30), workflow: 'fixture-build', decisionWait: { node: 'implement', form: 'coordinator', items: 1, startedAt: iso(5 * MIN), answeredAt: iso(6 * MIN), durationMs: MIN }, at: iso(6 * MIN) });
  fs.appendFileSync(statePath(f.dir, 'runs.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
});
test.after(() => f?.close());

const title = async (n) => { const body = await page(f.url, `/p/shop/workflows/run/${ID(n)}`); return body.slice(body.indexOf('<h1>'), body.indexOf('</h1>') + 5); };

test('a resumed run reads Running, not Paused', async () => {
  const h = await title(30);
  assert.match(h, /Running<\/span><\/h1>/, `the title badge reads Running: ${h}`);
  assert.ok(!h.includes('Paused'), `no Paused badge: ${h}`);
});

test('a run still waiting reads Paused', async () => {
  const h = await title(31);
  assert.match(h, /Paused<\/span><\/h1>/, `the title badge reads Paused: ${h}`);
});

test('a finished run reads its verdict whatever Archon lists', async () => {
  const h = await title(32);
  assert.match(h, /Passed<\/span><\/h1>/, `the title badge reads Passed: ${h}`);
  assert.ok(!h.includes('Running'), `no Running badge: ${h}`);
});
