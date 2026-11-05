// Per-step token accounting, the step table and the generated part of docs/costs.md (DH-23).
import { describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { accounting, renderCosts, stepTable } from '../src/costs.mjs';
import { updateCostRecord } from '../src/archon.mjs';
import { TEST_TMP } from './temp-root.mjs';

const provider = (input, cacheRead, output, cost) => ({
  spend: { tokens: { source: 'provider', value: { input, output, cacheRead, cacheWrite: 0 } }, ...(cost !== undefined && { costUsd: cost }) },
});
const unavailable = (reason) => ({ spend: { tokens: { source: 'unavailable', reason }, costUsd: { source: 'unavailable', reason } } });
const usd = (value) => ({ source: 'provider', value });
const node = (nodeId, state, execution) => ({ nodeId, state, ...(execution && { execution }) });
const NULLS = { input: null, cacheRead: null, nonCached: null, output: null, costUsd: null };

describe('accounting', () => {
  test('each node keeps its reported counts; anything invalid or missing is unknown, never zero', () => {
    const t = accounting({ nodes: [
      node('plan', 'completed', provider(100, 40, 10, usd(0.25))),
      node('zero', 'completed', provider(0, 0, 0, usd(0))),
      node('load', 'completed', unavailable('not_applicable')),
      node('fix-r3', 'skipped', unavailable('not_applicable')),
      node('implement', 'running', unavailable('not_reported')),
      node('bare', 'completed'),
      node('neg', 'completed', provider(-1, 0, 5)),
      node('frac', 'completed', provider(10, 0, 1.5)),
      node('text', 'completed', provider('100', 0, 5)),
      node('over', 'completed', provider(100, 200, 5, usd(0.1))),
      node('review', 'failed', provider(10, 0, 5, usd(-1))),
      node('cost-text', 'completed', provider(10, 10, 5, usd('0.3'))),
    ] });
    assert.deepEqual(t.nodes, [
      { node: 'plan', state: 'completed', use: 'reported', input: 100, cacheRead: 40, nonCached: 60, output: 10, costUsd: 0.25, includedIn: null },
      { node: 'zero', state: 'completed', use: 'reported', input: 0, cacheRead: 0, nonCached: 0, output: 0, costUsd: 0, includedIn: null },
      { node: 'load', state: 'completed', use: 'none', ...NULLS, includedIn: null },
      { node: 'fix-r3', state: 'skipped', use: 'none', ...NULLS, includedIn: null },
      { node: 'implement', state: 'running', use: 'unknown', ...NULLS, includedIn: null },
      { node: 'bare', state: 'completed', use: 'unknown', ...NULLS, includedIn: null },
      { node: 'neg', state: 'completed', use: 'unknown', ...NULLS, includedIn: null },
      { node: 'frac', state: 'completed', use: 'unknown', ...NULLS, includedIn: null },
      { node: 'text', state: 'completed', use: 'unknown', ...NULLS, includedIn: null },
      // An unknown node may still carry a provider-reported cost.
      { node: 'over', state: 'completed', use: 'unknown', ...NULLS, costUsd: 0.1, includedIn: null },
      { node: 'review', state: 'failed', use: 'reported', input: 10, cacheRead: 0, nonCached: 10, output: 5, costUsd: null, includedIn: null },
      { node: 'cost-text', state: 'completed', use: 'reported', input: 10, cacheRead: 10, nonCached: 0, output: 5, costUsd: null, includedIn: null },
    ]);
    // A counted reported node without a cost makes the total cost unknown.
    assert.deepEqual(t.total, { input: 120, cacheRead: 50, nonCached: 70, output: 20, costUsd: null, steps: { reported: 4, unknown: 6 } });
    // No metadata totals: the run is all unknown, and it never fills in a node or the total.
    assert.deepEqual(t.run, { input: null, cacheRead: null, output: null, costUsd: null });
  });

  test('an aggregate counts its loop once; its children are marked and left out of the total (run c9859315)', () => {
    const nodes = [
      node('load', 'completed', unavailable('not_applicable')),
      node('refine-cycle', 'completed', { accounting: 'aggregate', ...provider(2254240, 1936640, 24923, { source: 'unavailable', reason: 'incomplete' }) }),
      node('refine-cycle.draft', 'completed', provider(500000, 400000, 9000, usd(1))),
      node('refine-cycle.grill-risk', 'completed', provider(352089, 300000, 4000)),
      node('refine-cycle.notes', 'completed', unavailable('not_reported')),
    ];
    const t = accounting({ metadata: { total_tokens_in: 2254240, total_cache_read_tokens: 1936640, total_tokens_out: 24923 }, nodes });
    assert.deepEqual(t.nodes.map((n) => [n.node, n.use, n.includedIn]), [
      ['load', 'none', null], ['refine-cycle', 'reported', null], ['refine-cycle.draft', 'reported', 'refine-cycle'],
      ['refine-cycle.grill-risk', 'reported', 'refine-cycle'], ['refine-cycle.notes', 'unknown', 'refine-cycle'],
    ]);
    // Archon's run total, not the 3,106,329 that counting the children too would give; an unknown child does not make it partial.
    assert.deepEqual(t.total, { input: 2254240, cacheRead: 1936640, nonCached: 317600, output: 24923, costUsd: null, steps: { reported: 1, unknown: 0 } });
    assert.equal(t.run.input, 2254240);
    // A sibling whose ID only shares the prefix is counted on its own.
    const sibling = accounting({ nodes: [...nodes, node('refine-cycle-summary', 'completed', provider(10, 0, 1))] });
    assert.equal(sibling.nodes.at(-1).includedIn, null);
    assert.equal(sibling.total.input, 2254250);
  });

  test('the total cost is the sum when every counted reported node has one', () => {
    const t = accounting({ nodes: [node('a', 'completed', provider(1, 0, 1, usd(0.25))), node('b', 'completed', provider(1, 1, 1, usd(0.5)))] });
    assert.equal(t.total.costUsd, 0.75);
  });

  test('run totals follow the validity rules of a node', () => {
    const run = (metadata) => accounting({ metadata, nodes: [] }).run;
    assert.deepEqual(run({ total_tokens_in: 1.5, total_cache_read_tokens: -1, total_tokens_out: '3', total_cost_usd: -2 }), { input: null, cacheRead: null, output: null, costUsd: null });
    assert.deepEqual(run({ total_tokens_in: 5, total_cache_read_tokens: 10, total_tokens_out: 3, total_cost_usd: 0.5 }), { input: null, cacheRead: null, output: null, costUsd: 0.5 });
    assert.deepEqual(run({ total_tokens_in: 0, total_tokens_out: 0 }), { input: 0, cacheRead: null, output: 0, costUsd: null });
  });

  test('a malformed detail gives an empty snapshot instead of throwing', () => {
    for (const detail of [null, {}, { nodes: 'x' }, { nodes: [null, { nodeId: 'a', execution: { spend: 5 } }] }]) {
      assert.doesNotThrow(() => accounting(detail));
    }
    assert.deepEqual(accounting({}).total, { input: null, cacheRead: null, nonCached: null, output: null, costUsd: null, steps: { reported: 0, unknown: 0 } });
  });
});

describe('stepTable', () => {
  test('rows for used and unknown nodes, an aggregate child marked, a partial total and the Archon run total', () => {
    const text = stepTable(accounting({
      metadata: { total_tokens_in: 1000, total_tokens_out: 50, total_cost_usd: 0.254 },
      nodes: [
        node('load', 'completed', unavailable('not_applicable')),
        node('cycle', 'completed', { accounting: 'aggregate', ...provider(900, 600, 40, usd(0.25)) }),
        node('cycle.draft', 'completed', provider(400, 300, 20)),
        node('implement', 'running', unavailable('not_reported')),
      ],
    }));
    assert.equal(text, [
      'node                               state      input (all)   cached  non-cached   output      USD',
      'cycle                              completed          900      600         300       40    $0.25',
      'cycle.draft (in cycle)             completed          400      300         100       20  unknown',
      'implement                          running        unknown  unknown     unknown  unknown  unknown',
      'partial: 1 steps with unknown use                     900      600         300       40    $0.25',
      'Archon run total                                     1000  unknown     unknown       50    $0.25',
    ].join('\n'));
    assert.ok(!/\b0\b/.test(text.split('\n')[3]), 'an unknown value is never shown as 0');
  });

  test('the total row says total when every counted node reported, and no reported use when none did', () => {
    const label = (nodes) => stepTable(accounting({ nodes })).split('\n').at(-2).split('  ')[0];
    assert.equal(label([node('a', 'completed', provider(3, 1, 1))]), 'total');
    assert.equal(label([node('load', 'completed', unavailable('not_applicable'))]), 'no reported use');
    assert.equal(label([node('a', 'completed', unavailable('not_reported')), node('b', 'failed')]), 'no reported use');
    assert.match(stepTable(accounting({ nodes: [node('a', 'completed', provider(3, 1, 1))], metadata: { total_tokens_in: 3, total_cache_read_tokens: 1 } })),
      /Archon run total\s+3\s+1\s+2\s+unknown\s+unknown$/);
  });
});

const at = (start, ms) => ({ started_at: start, completed_at: new Date(Date.parse(start) + ms).toISOString() });
// Newest first, as Archon lists them; two runs still going are left out.
const RUNS = [
  { id: 'r7777777-x', workflow_name: 'harness-task', user_message: 'DH-7 x', status: 'cancelled', started_at: '2026-11-02T00:00:00.000Z', metadata: { total_tokens_in: 5, total_cache_read_tokens: 10, total_tokens_out: 3, total_cost_usd: 0.5 } },
  { id: 'r3333333-x', workflow_name: 'harness-task', user_message: 'Backlog task DH-2 (version y): T', status: 'completed', ...at('2026-11-01T11:00:00.000Z', 128 * 60000), metadata: { total_tokens_in: 1326000, total_tokens_out: 13000, total_cost_usd: 1.005000000001 } },
  { id: 'r5555555-x', workflow_name: 'harness-task', user_message: 'DH-5', status: 'running', started_at: '2026-11-01T12:00:00.000Z' },
  { id: 'r6666666-x', workflow_name: 'harness-task', user_message: 'DH-6', status: 'paused', started_at: '2026-11-01T12:00:00.000Z' },
  { id: 'r1111111-x', workflow_name: 'harness-groom', user_message: 'Backlog task DH-10 (version x): T', status: 'completed', ...at('2026-11-01T10:00:00.000Z', 29999), metadata: { total_tokens_in: 4999, total_cache_read_tokens: 0, total_tokens_out: 1499, total_cost_usd: 1.004999999999 } },
  { id: 'r2222222-x', workflow_name: 'harness-adjudicate', user_message: 'DH-2 task', status: 'completed', ...at('2026-11-01T09:00:00.000Z', 30000), metadata: { total_tokens_in: 5000, total_cache_read_tokens: 1000, total_tokens_out: 1500, total_cost_usd: 1.005 } },
  { id: 'r4444444-x', workflow_name: 'harness-selftest', user_message: 'selftest FAIL', status: 'failed', ...at('2026-11-01T08:00:00.000Z', 60000) },
];
const LIST = { runs: RUNS, total: RUNS.length, counts: {}, scopeFallback: false };
// Each value is rounded half up on its own; sums use the raw values (DH-2 input 5,000 + 1,326,000 is 1.33M, not 0.01M + 1.33M),
// and USD sums are exact decimals (1.004999999999 + 1.005 + 1.005000000001 + 0.5 is $3.52, not the float $3.51).
const GENERATED = `
## Per task

| Task | Runs | Workflows | Time | Input, all | Cached | Non-cached | Output | USD |
|---|---|---|---|---|---|---|---|---|
| DH-2 | 2 | adjudicate, task | 2h 09m | 1.33M | 0.00M | 0.00M | 15k | $2.01 |
| DH-7 | 1 | task | – | – | – | – | – | $0.50 |
| DH-10 | 1 | groom | 0m | 0.00M | 0.00M | 0.00M | 1k | $1.00 |
| (no task) | 1 | selftest | 1m | – | – | – | – | – |
| **Total** | 5 | selftest, adjudicate, groom, task | 2h 10m | 1.34M | 0.00M | 0.01M | 16k | $3.52 |

## Per run

| Run | Started (UTC) | Workflow | Task | Status | Time | Input, all | Cached | Non-cached | Output | USD |
|---|---|---|---|---|---|---|---|---|---|---|
| r4444444 | 2026-11-01 08:00 | harness-selftest | (no task) | failed | 1m | – | – | – | – | – |
| r2222222 | 2026-11-01 09:00 | harness-adjudicate | DH-2 | completed | 1m | 0.01M | 0.00M | 0.00M | 2k | $1.01 |
| r1111111 | 2026-11-01 10:00 | harness-groom | DH-10 | completed | 0m | 0.00M | 0.00M | 0.00M | 1k | $1.00 |
| r3333333 | 2026-11-01 11:00 | harness-task | DH-2 | completed | 2h 08m | 1.33M | – | – | 13k | $1.01 |
| r7777777 | 2026-11-02 00:00 | harness-task | DH-7 | cancelled | – | – | – | – | – | $0.50 |

`;

describe('renderCosts', () => {
  test('per-task and per-run tables with half-up rounding, missing values as dashes and settled runs only', () => {
    assert.deepEqual(renderCosts(LIST), { text: GENERATED, runs: 5 });
  });

  test('USD rounds half up on the decimal the provider wrote, below, at and above a half cent', () => {
    const one = (v) => renderCosts({ runs: [{ id: 'a', status: 'completed', metadata: { total_cost_usd: v } }], total: 1 }).text.split('\n').at(-3).split(' | ').at(-1);
    assert.deepEqual([1.004999999999, 1.005, 1.005000000001, 2.7195930000000006, 0, 1e-7].map(one), ['$1.00 |', '$1.01 |', '$1.01 |', '$2.72 |', '$0.00 |', '$0.00 |']);
  });

  test('a list that may be incomplete is refused', () => {
    assert.deepEqual(renderCosts({ runs: RUNS.slice(1), total: RUNS.length }), { refused: `Archon listed ${RUNS.length - 1} of ${RUNS.length} runs` });
    assert.deepEqual(renderCosts({ ...LIST, scopeFallback: true }), { refused: "Archon's run list fell back to another scope" });
    assert.deepEqual(renderCosts({ runs: RUNS }), { refused: "Archon's run list has no total" });
    assert.deepEqual(renderCosts(null), { refused: "Archon's run list is unreadable" });
  });
});

describe('updateCostRecord', () => {
  const BEGIN = '<!-- hb:costs:begin -->\n';
  const END = '<!-- hb:costs:end -->\n';
  // Bytes outside the markers include a non-UTF-8 byte and CRLF, so only an exact byte copy keeps them.
  const head = Buffer.concat([Buffer.from('# Costs\r\n\nkept by hand \xff\n', 'latin1'), Buffer.from(BEGIN)]);
  const tail = Buffer.from(`${END}\n## Backlog command times\n\nhand-kept – text\n`);
  const project = (content) => {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'costs-'));
    if (content !== undefined) {
      fs.mkdirSync(path.join(dir, 'docs'));
      fs.writeFileSync(path.join(dir, 'docs/costs.md'), content);
    }
    return dir;
  };
  const record = (dir) => fs.readFileSync(path.join(dir, 'docs/costs.md'));
  const temps = (dir) => fs.readdirSync(path.join(dir, 'docs')).filter((f) => f.endsWith('.tmp'));
  const file = Buffer.concat([head, Buffer.from('old tables\n\n'), tail]);

  test('replaces only the text between the markers', () => {
    const dir = project(file);
    assert.deepEqual(updateCostRecord(dir, () => LIST), { updated: 5 });
    assert.deepEqual(record(dir), Buffer.concat([head, Buffer.from(GENERATED), tail]));
    assert.deepEqual(temps(dir), []);
    // A second run over the same list writes the same bytes.
    updateCostRecord(dir, () => LIST);
    assert.deepEqual(record(dir), Buffer.concat([head, Buffer.from(GENERATED), tail]));
  });

  test('a project without the file or without both markers is left alone and Archon is not asked', () => {
    const list = mock.fn(() => LIST);
    for (const content of [undefined, '# Costs\n', `# Costs\n${BEGIN}x\n`, `# Costs\n${END}x\n${BEGIN}`, `# Costs\n ${BEGIN}x\n${END}`]) {
      const dir = project(content);
      assert.deepEqual(updateCostRecord(dir, list), { skipped: true });
      if (content === undefined) assert.ok(!fs.existsSync(path.join(dir, 'docs')));
      else assert.equal(record(dir).toString(), content);
    }
    assert.equal(list.mock.callCount(), 0);
  });

  test('a failed, truncated or fallen-back list leaves the file unchanged', () => {
    const cases = [
      [() => { throw new Error('exited 1: boom'); }, 'archon workflow runs failed: exited 1: boom'],
      [() => ({ ...LIST, total: RUNS.length + 1 }), `Archon listed ${RUNS.length} of ${RUNS.length + 1} runs`],
      [() => ({ ...LIST, scopeFallback: true }), "Archon's run list fell back to another scope"],
    ];
    for (const [list, error] of cases) {
      const dir = project(file);
      assert.deepEqual(updateCostRecord(dir, list), { error });
      assert.deepEqual(record(dir), file);
      assert.deepEqual(temps(dir), []);
    }
  });

  test('a failed rename removes the temporary file and leaves the record as it was', (t) => {
    const dir = project(file);
    t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); });
    assert.deepEqual(updateCostRecord(dir, () => LIST), { error: 'EBUSY: resource busy or locked' });
    assert.deepEqual(record(dir), file);
    assert.deepEqual(temps(dir), []);
  });
});
