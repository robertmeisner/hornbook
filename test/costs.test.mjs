// Per-step token accounting, the step table and the generated part of docs/costs.md (DH-23).
import { describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { estimateFromCosts } from '../src/build.mjs';
import os from 'node:os';
import { accounting, renderCosts, renderProfileCosts, stepTable } from '../src/costs.mjs';
import { updateCostRecord } from '../src/run-costs.mjs';
import { stoppedSpend } from '../src/verdict-recording.mjs';
import { statePath } from '../src/names.mjs';
import { TEST_TMP } from './temp-root.mjs';

const provider = (input, cacheRead, output, cost) => ({
  spend: { tokens: { source: 'provider', value: { input, output, cacheRead, cacheWrite: 0 } }, ...(cost !== undefined && { costUsd: cost }) },
});
const unavailable = (reason) => ({ spend: { tokens: { source: 'unavailable', reason }, costUsd: { source: 'unavailable', reason } } });
const usd = (value) => ({ source: 'provider', value });
const node = (nodeId, state, execution) => ({ nodeId, state, ...(execution && { execution }) });
const NULLS = { input: null, cacheRead: null, nonCached: null, output: null, costUsd: null };
// A step bound to claude/deepseek-flash with its own token split, start and Claude CLI figure.
const DEEPSEEK_SPLIT = { input: 2_000_000, cacheRead: 1_000_000, output: 1_000_000 };
const deepseekNode = (nodeId, tokens, cost, start = '2026-11-30T02:00:00.000Z') => node(nodeId, 'completed', {
  binding: { provider: 'claude', model: { requested: 'deepseek-flash' } },
  spend: { tokens: { source: 'provider', value: { ...tokens, cacheWrite: 0 } }, costUsd: usd(cost) },
});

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

  // DH-1223: a DeepSeek node is priced from its recorded split; the CLI figure is kept as cliEstimateUsd.
  test('a DeepSeek node carries the table price with the CLI figure in cliEstimateUsd, and the run carries both', () => {
    const t = accounting({
      metadata: { total_tokens_in: 2_000_000, total_cache_read_tokens: 1_000_000, total_tokens_out: 1_000_000, total_cost_usd: 54.39 },
      nodes: [deepseekNode('plan', DEEPSEEK_SPLIT, 54.39)],
    });
    assert.equal(t.nodes[0].costUsd, 1.506);
    assert.equal(t.nodes[0].cliEstimateUsd, 54.39);
    assert.equal(t.total.costUsd, 1.506);
    assert.deepEqual(t.run, { input: 2_000_000, cacheRead: 1_000_000, output: 1_000_000, costUsd: 1.506, cliEstimateUsd: 54.39 });
  });

  test('a DeepSeek node with a missing or invalid split keeps its provider figure', () => {
    const t = accounting({ nodes: [deepseekNode('plan', { input: 10, cacheRead: 20, output: 0 }, 54.39)] });
    assert.deepEqual([t.nodes[0].use, t.nodes[0].costUsd, t.nodes[0].cliEstimateUsd], ['unknown', 54.39, 54.39]);
  });

  test('run totals follow the validity rules of a node', () => {
    const run = (metadata) => accounting({ metadata, nodes: [] }).run;
    assert.deepEqual(run({ total_tokens_in: 1.5, total_cache_read_tokens: -1, total_tokens_out: '3', total_cost_usd: -2 }), { input: null, cacheRead: null, output: null, costUsd: null });
    assert.deepEqual(run({ total_tokens_in: 5, total_cache_read_tokens: 10, total_tokens_out: 3, total_cost_usd: 0.5 }), { input: null, cacheRead: null, output: null, costUsd: 0.5 });
    assert.deepEqual(run({ total_tokens_in: 0, total_tokens_out: 0 }), { input: 0, cacheRead: null, output: 0, costUsd: null });
    // DH-1277: Archon's own token-unknown mark is kept, so the reports can fall back to the complete step sum.
    assert.deepEqual(run({ total_tokens_in: 5, total_tokens_out: 3, total_tokens_unknown: true }), { input: 5, cacheRead: null, output: 3, costUsd: null, unknown: true });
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

  // DH-1223: the total row is the priced total, and Archon's CLI-valued row is named an estimate.
  test('a DeepSeek run shows the priced total and names the Archon row a Claude CLI estimate', () => {
    const text = stepTable(accounting({
      metadata: { total_tokens_in: 2_000_000, total_cache_read_tokens: 1_000_000, total_tokens_out: 1_000_000, total_cost_usd: 54.39 },
      nodes: [deepseekNode('plan', DEEPSEEK_SPLIT, 54.39)],
    }));
    assert.match(text, /^total\s+2000000\s+1000000\s+1000000\s+1000000\s+\$1\.51$/m);
    assert.match(text, /^Archon run total \(Claude CLI estimate\)\s+2000000\s+1000000\s+1000000\s+1000000\s+\$54\.39$/m);
  });
});

const at = (start, ms) => ({ started_at: start, completed_at: new Date(Date.parse(start) + ms).toISOString() });
// Newest first, as Archon lists them; two runs still going are left out.
const RUNS = [
  { id: 'r7777777-x', workflow_name: 'hornbook-task', user_message: 'DH-7 x', status: 'cancelled', started_at: '2026-11-02T00:00:00.000Z', metadata: { total_tokens_in: 5, total_cache_read_tokens: 10, total_tokens_out: 3, total_cost_usd: 0.5 } },
  { id: 'r3333333-x', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-2 (version y): T', status: 'completed', ...at('2026-11-01T11:00:00.000Z', 128 * 60000), metadata: { total_tokens_in: 1326000, total_tokens_out: 13000, total_cost_usd: 1.005000000001 } },
  { id: 'r5555555-x', workflow_name: 'hornbook-task', user_message: 'DH-5', status: 'running', started_at: '2026-11-01T12:00:00.000Z' },
  { id: 'r6666666-x', workflow_name: 'hornbook-task', user_message: 'DH-6', status: 'paused', started_at: '2026-11-01T12:00:00.000Z' },
  { id: 'r1111111-x', workflow_name: 'hornbook-groom', user_message: 'Backlog task DH-10 (version x): T', status: 'completed', ...at('2026-11-01T10:00:00.000Z', 29999), metadata: { total_tokens_in: 4999, total_cache_read_tokens: 0, total_tokens_out: 1499, total_cost_usd: 1.004999999999 } },
  { id: 'r2222222-x', workflow_name: 'hornbook-adjudicate', user_message: 'DH-2 task', status: 'completed', ...at('2026-11-01T09:00:00.000Z', 30000), metadata: { total_tokens_in: 5000, total_cache_read_tokens: 1000, total_tokens_out: 1500, total_cost_usd: 1.005 } },
  { id: 'r4444444-x', workflow_name: 'hornbook-selftest', user_message: 'selftest FAIL', status: 'failed', ...at('2026-11-01T08:00:00.000Z', 60000) },
];
const LIST = { runs: RUNS, total: RUNS.length, counts: {}, scopeFallback: false };
// Each value is rounded half up on its own; sums use the raw values (DH-2 input 5,000 + 1,326,000 is 1.33M, not 0.01M + 1.33M),
// and USD sums are exact decimals (1.004999999999 + 1.005 + 1.005000000001 + 0.5 is $3.52, not the float $3.51).
const GENERATED = `
## Per task

USD in every table below is the AI client's list-price estimate, not a bill, except a DeepSeek run, whose USD is hb's table price for its recorded tokens; its Claude CLI figure is kept as an estimate in the run record; – means none was reported.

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
| r4444444 | 2026-11-01 08:00 | hornbook-selftest | (no task) | failed | 1m | – | – | – | – | – |
| r2222222 | 2026-11-01 09:00 | hornbook-adjudicate | DH-2 | completed | 1m | 0.01M | 0.00M | 0.00M | 2k | $1.01 |
| r1111111 | 2026-11-01 10:00 | hornbook-groom | DH-10 | completed | 0m | 0.00M | 0.00M | 0.00M | 1k | $1.00 |
| r3333333 | 2026-11-01 11:00 | hornbook-task | DH-2 | completed | 2h 08m | 1.33M | – | – | 13k | $1.01 |
| r7777777 | 2026-11-02 00:00 | hornbook-task | DH-7 | cancelled | – | – | – | – | – | $0.50 |

`;

describe('renderCosts', () => {
  test('per-task and per-run tables with half-up rounding, missing values as dashes and settled runs only', () => {
    assert.deepEqual(renderCosts(LIST), { text: GENERATED, runs: 5 });
  });

  test('USD rounds half up on the decimal the provider wrote, below, at and above a half cent', () => {
    const one = (v) => renderCosts({ runs: [{ id: 'a', status: 'completed', metadata: { total_cost_usd: v } }], total: 1 }).text.split('\n').at(-3).split(' | ').at(-1);
    assert.deepEqual([1.004999999999, 1.005, 1.005000000001, 2.7195930000000006, 0, 1e-7].map(one), ['$1.00 |', '$1.01 |', '$1.01 |', '$2.72 |', '$0.00 |', '$0.00 |']);
  });

  // DH-1223: a DeepSeek run's page USD is the priced figure its run log recorded, not Archon's CLI figure.
  test("a DeepSeek run's Per run and Per task USD come from the priced map", () => {
    const RUNS_D = [{ id: 'd1111111-x', workflow_name: 'hornbook-task', user_message: 'DH-9 x', status: 'completed', ...at('2026-11-30T02:00:00.000Z', 60000),
      metadata: { total_tokens_in: 2_000_000, total_cache_read_tokens: 1_000_000, total_tokens_out: 1_000_000, total_cost_usd: 54.39 } }];
    const text = renderCosts({ runs: RUNS_D, total: 1 }, null, null, new Map([['d1111111-x', 1.506]])).text;
    assert.match(text, /^\| d1111111 \| 2026-11-30 02:00 \| hornbook-task \| DH-9 \| completed \| 1m \| 2\.00M \| 1\.00M \| 1\.00M \| 1000k \| \$1\.51 \|$/m);
    assert.match(text, /^\| DH-9 \| 1 \| task \| 1m \| 2\.00M \| 1\.00M \| 1\.00M \| 1000k \| \$1\.51 \|$/m);
    // Without the map, or with one that does not name the run, Archon's own total stays.
    assert.match(renderCosts({ runs: RUNS_D, total: 1 }).text, /\| \$54\.39 \|$/m);
    assert.match(renderCosts({ runs: RUNS_D, total: 1 }, null, null, new Map([['other', 1]])).text, /\| \$54\.39 \|$/m);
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

// Sizes for the fixture's tasks: DH-2 and DH-10 have runs, DH-7 has one run and no delivered size, DH-99 has no runs.
const SIZES = { ledger: 'a'.repeat(40), tasks: [
  { id: 'DH-2', chars: 5000, class: 'S', criteria: 2, steps: 3, paths: 1, files: 4, lines: { code: 10, tests: 20, docs: 5 }, groomRounds: 1, reviewRounds: 2 },
  { id: 'DH-10', chars: 15000, class: 'L', criteria: 9, steps: 4, paths: 3, files: 6, lines: { code: 100, tests: 0, docs: 0 }, groomRounds: 0, reviewRounds: null },
  { id: 'DH-7', chars: 1000, class: 'S', criteria: 1, steps: 1, paths: 1, files: null, lines: { code: null, tests: null, docs: null }, groomRounds: 0, reviewRounds: null },
  { id: 'DH-99', chars: 9000, class: 'M', criteria: 1, steps: 1, paths: 1, files: 1, lines: { code: 1, tests: 0, docs: 0 }, groomRounds: 0, reviewRounds: null },
] };
const SIZE_SECTIONS = `## Size per task

| Task | Class | Run text | Criteria | Plan steps | Paths | Files | Code | Tests | Docs | Groom rounds | Review rounds | Runs | Time | Non-cached | USD |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| DH-2 | S | 5,000 | 2 | 3 | 1 | 4 | 10 | 20 | 5 | 1 | 2 | 2 | 2h 09m | 0.00M | $2.01 |
| DH-10 | L | 15,000 | 9 | 4 | 3 | 6 | 100 | 0 | 0 | 0 | – | 1 | 0m | 0.00M | $1.00 |
| DH-7 | S | 1,000 | 1 | 1 | 1 | – | – | – | – | 0 | – | 1 | – | – | $0.50 |
| DH-99 | M | 9,000 | 1 | 1 | 1 | 1 | 1 | 0 | 0 | 0 | – | – | – | – | – |

## Size per class

| Class | Tasks | Run text | Files | Lines | Runs | Time | Non-cached | USD |
|---|---|---|---|---|---|---|---|---|
| S | 2 | 3,000 | 4 | 35 | 2 | 2h 09m | 0.00M | $1.26 |
| M | 1 | 9,000 | 1 | 1 | – | – | – | – |
| L | 1 | 15,000 | 6 | 100 | 1 | 0m | 0.00M | $1.00 |
| XL | 0 | – | – | – | – | – | – | – |

`;

describe('renderCosts with the task sizes', () => {
  test('the size tables sit between Per task and Per run, with the Per task figures and the means of each class', () => {
    assert.equal(renderCosts(LIST, SIZES).text, GENERATED.replace('## Per run', `${SIZE_SECTIONS}## Per run`));
    assert.equal(renderCosts(LIST, null).text, GENERATED, 'without sizes the record is unchanged');
  });

  test('every class has a row, even with no tasks, and its values are dashes', () => {
    const text = renderCosts({ runs: [], total: 0 }, { ledger: 'x', tasks: [] }).text;
    assert.ok(text.includes('## Size per class\n\n| Class | Tasks | Run text | Files | Lines | Runs | Time | Non-cached | USD |\n|---|---|---|---|---|---|---|---|---|\n'
      + ['S', 'M', 'L', 'XL'].map((c) => `| ${c} | 0 | – | – | – | – | – | – | – |`).join('\n')));
    assert.ok(text.includes('## Size per task\n\n| Task | Class | Run text | Criteria | Plan steps | Paths | Files | Code | Tests | Docs | Groom rounds | Review rounds | Runs | Time | Non-cached | USD |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n\n## Size per class'));
  });
});

describe('a cancelled run and the USD legend', () => {
  // The cancelled runs have a completed_at, which is when someone cancelled them: 10 hours and 2 hours after they started.
  const metadata = { total_tokens_in: 4000000, total_cache_read_tokens: 1000000, total_tokens_out: 500000, total_cost_usd: 0.25 };
  const run = (id, task, status, start, minutes, meta = {}) => ({ id: `${id}-x`, workflow_name: 'hornbook-task', user_message: `${task} x`, status, ...at(start, minutes * 60000), metadata: meta });
  const RUNS_C = [
    run('c4444444', 'DH-21', 'cancelled', '2026-11-03T13:00:00.000Z', 120),
    run('c3333333', 'DH-20', 'failed', '2026-11-03T12:30:00.000Z', 5),
    run('c2222222', 'DH-20', 'completed', '2026-11-03T12:00:00.000Z', 10),
    run('c1111111', 'DH-20', 'cancelled', '2026-11-03T00:00:00.000Z', 600, metadata),
  ];
  const SIZES_C = { ledger: 'a'.repeat(40), tasks: ['DH-20', 'DH-21'].map((id) => (
    { id, chars: 1000, class: 'S', criteria: 1, steps: 1, paths: 1, files: 2, lines: { code: 1, tests: 1, docs: 1 }, groomRounds: 0, reviewRounds: null })) };
  const text = renderCosts({ runs: RUNS_C, total: RUNS_C.length }, SIZES_C).text;
  const rowsOf = (prefix) => text.split('\n').filter((l) => l.startsWith(prefix));

  test('a cancelled run is a dash in Time and adds no time to its task, the Total row or a class mean; its tokens and USD still count', () => {
    assert.deepEqual(rowsOf('| c'), [
      '| c1111111 | 2026-11-03 00:00 | hornbook-task | DH-20 | cancelled | – | 4.00M | 1.00M | 3.00M | 500k | $0.25 |',
      '| c2222222 | 2026-11-03 12:00 | hornbook-task | DH-20 | completed | 10m | – | – | – | – | – |',
      '| c3333333 | 2026-11-03 12:30 | hornbook-task | DH-20 | failed | 5m | – | – | – | – | – |',
      '| c4444444 | 2026-11-03 13:00 | hornbook-task | DH-21 | cancelled | – | – | – | – | – | – |',
    ]);
    assert.deepEqual([...rowsOf('| DH-2'), ...rowsOf('| **Total**'), ...rowsOf('| S |')], [
      '| DH-20 | 3 | task | 15m | 4.00M | 1.00M | 3.00M | 500k | $0.25 |',
      '| DH-21 | 1 | task | – | – | – | – | – | – |',
      '| DH-20 | S | 1,000 | 1 | 1 | 1 | 2 | 1 | 1 | 1 | 0 | – | 3 | 15m | 3.00M | $0.25 |',
      '| DH-21 | S | 1,000 | 1 | 1 | 1 | 2 | 1 | 1 | 1 | 0 | – | 1 | – | – | – |',
      '| **Total** | 4 | task | 15m | 4.00M | 1.00M | 3.00M | 500k | $0.25 |',
      '| S | 2 | 1,000 | 2 | 3 | 2 | 15m | 3.00M | $0.25 |',
    ]);
  });

  test('one line under ## Per task calls USD a list-price estimate and not a bill, names a DeepSeek run table price, and all four USD headers stay USD', () => {
    const lines = text.split('\n');
    const legend = lines[lines.indexOf('## Per task') + 2];
    assert.match(legend, /^USD in every table below is the AI client's list-price estimate, not a bill, except a DeepSeek run, whose USD is hb's table price for its recorded tokens; its Claude CLI figure is kept as an estimate in the run record; – means none was reported\.$/);
    assert.equal(lines[lines.indexOf('## Per task') + 1], '', 'the legend is directly under the heading, after the blank line');
    assert.equal(lines[lines.indexOf('## Per task') + 3], '', 'and it is one line');
    const headers = lines.filter((l) => /^\| (Task|Class|Run) \|/.test(l));
    assert.equal(headers.length, 4);
    for (const h of headers) assert.match(h, /\| USD \|$/);
  });

  test('estimateFromCosts over the generated text reads Time and USD from the completed runs, as before', () => {
    assert.deepEqual(estimateFromCosts(renderCosts(LIST, SIZES).text), {
      label: 'estimate',
      source: 'docs/costs.md',
      workflows: {
        'hornbook-adjudicate': { runs: 1, seconds: 60, usd: 1.01 },
        'hornbook-groom': { runs: 1, seconds: 0, usd: 1 },
        'hornbook-task': { runs: 1, seconds: 7680, usd: 1.01 },
      },
      classes: { S: { tasks: 2, seconds: 7740, usd: 1.26 }, L: { tasks: 1, seconds: 0, usd: 1 } },
    });
  });
});

describe('updateCostRecord with the task sizes', () => {
  const BEGIN = '<!-- hb:costs:begin -->\n';
  const END = '<!-- hb:costs:end -->\n';
  const head = Buffer.from(`# Costs\n\n${BEGIN}`);
  const tail = Buffer.from(`${END}\nhand-kept\n`);
  const file = Buffer.concat([head, Buffer.from('old\n'), tail]);
  const project = (content = file) => {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'costs-sizes-'));
    fs.mkdirSync(path.join(dir, 'docs'));
    fs.writeFileSync(path.join(dir, 'docs/costs.md'), content);
    return dir;
  };
  const record = (dir) => fs.readFileSync(path.join(dir, 'docs/costs.md'));
  // A stub task script with the given body, where the release has or has not got `sizes`.
  const script = (dir, body) => {
    fs.mkdirSync(path.join(dir, '.harness/bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.harness/bin/task.mjs'), body);
  };

  test('a reader that returns sizes writes the tables; the reader is not called without the markers or with a refused list', () => {
    const dir = project(Buffer.from('# Costs\nno markers\n'));
    const reader = mock.fn(() => SIZES);
    assert.deepEqual(updateCostRecord(dir, () => LIST, reader), { skipped: true });
    assert.equal(reader.mock.callCount(), 0);

    const marked = project();
    const refused = mock.fn(() => SIZES);
    for (const list of [() => { throw new Error('boom'); }, () => ({ ...LIST, scopeFallback: true }), () => ({ ...LIST, total: LIST.runs.length + 1 })]) {
      const before = record(marked);
      assert.match(updateCostRecord(marked, list, refused).error, /^(archon workflow runs failed: boom|Archon's run list fell back to another scope|Archon listed \d+ of \d+ runs)$/);
      assert.deepEqual(record(marked), before);
    }
    assert.equal(refused.mock.callCount(), 0, 'the reader runs only after the run list is accepted');

    const ok = project();
    assert.deepEqual(updateCostRecord(ok, () => LIST, () => SIZES), { updated: 5 });
    assert.equal(record(ok).toString(), `${head}${renderCosts(LIST, SIZES).text}${tail}`);
  });

  test('a reader failure leaves the record unchanged and names the reason', () => {
    const dir = project();
    assert.deepEqual(updateCostRecord(dir, () => LIST, () => { throw new Error('task sizes: no ledger'); }), { error: 'sizes: task sizes: no ledger' });
    assert.deepEqual(record(dir), file);
  });

  test('a project with no task script, or a release whose script answers the usage text, gets the record without the tables', () => {
    const bare = project();
    assert.deepEqual(updateCostRecord(bare, () => LIST), { updated: 5 });
    assert.equal(record(bare).toString(), `${head}${GENERATED}${tail}`);

    const old = project();
    script(old, "process.stdout.write('usage: task.mjs <command> [args]\\n  init\\n'); process.exitCode = 1;\n");
    assert.deepEqual(updateCostRecord(old, () => LIST), { updated: 5 });
    assert.equal(record(old).toString(), `${head}${GENERATED}${tail}`);
  });

  test('a script that prints the sizes is read, and a script that fails otherwise leaves the record unchanged', () => {
    const good = project();
    script(good, `process.stdout.write(${JSON.stringify(JSON.stringify(SIZES))});\n`);
    assert.deepEqual(updateCostRecord(good, () => LIST), { updated: 5 });
    assert.equal(record(good).toString(), `${head}${renderCosts(LIST, SIZES).text}${tail}`);

    const bad = project();
    script(bad, "process.stderr.write('ledger is unreadable\\n'); process.exitCode = 2;\n");
    assert.deepEqual(updateCostRecord(bad, () => LIST), { error: 'sizes: ledger is unreadable' });
    assert.deepEqual(record(bad), file);

    const garbled = project();
    script(garbled, "process.stdout.write('not json');\n");
    assert.match(updateCostRecord(garbled, () => LIST).error, /^sizes: task sizes printed no readable JSON: /);
    assert.deepEqual(record(garbled), file);
  });
});

describe('the class USD mean', () => {
  test('averages the unrounded task totals and rounds once: $0.004 and $0.005 average $0.0045, which is $0.00, not $0.01', () => {
    const run = (id, cost) => ({ id, workflow_name: 'hornbook-task', user_message: `${id} x`, status: 'completed', started_at: '2026-11-01T10:00:00.000Z', completed_at: '2026-11-01T10:01:00.000Z', metadata: { total_cost_usd: cost } });
    const task = (id) => ({ id, chars: 1000, class: 'S', criteria: 1, steps: 1, paths: 1, files: null, lines: { code: null, tests: null, docs: null }, groomRounds: 0, reviewRounds: null });
    const text = renderCosts({ runs: [run('DH-21', 0.004), run('DH-22', 0.005)], total: 2 }, { ledger: 'a'.repeat(40), tasks: [task('DH-21'), task('DH-22')] }).text;
    // Each task keeps its own rounded figure in both tables.
    assert.ok(text.includes('| DH-21 | S | 1,000 | 1 | 1 | 1 | – | – | – | – | 0 | – | 1 | 1m | – | $0.00 |'), text);
    assert.ok(text.includes('| DH-22 | S | 1,000 | 1 | 1 | 1 | – | – | – | – | 0 | – | 1 | 1m | – | $0.01 |'), text);
    assert.ok(text.includes('| S | 2 | 1,000 | – | – | 1 | 1m | – | $0.00 |'), text);
  });
});

// Runs the spend limit stopped (DH-966): s1 and s4 have no Archon total, s2 and s3 have one.
const stopped = (id, task, status, cost) => ({ id, workflow_name: 'hornbook-task', user_message: `Backlog task ${task} (version x): T`, status, ...at('2026-11-03T10:00:00.000Z', 3600000),
  metadata: { total_tokens_in: 1000, total_cache_read_tokens: 0, total_tokens_out: 100, ...(cost !== undefined && { total_cost_usd: cost }) } });
const STOPPED = { runs: [stopped('s4444444-x', 'DH-31', 'failed'), stopped('s3333333-x', 'DH-31', 'failed', 2.5), stopped('s2222222-x', 'DH-30', 'completed', 1.5), stopped('s1111111-x', 'DH-30', 'failed')], total: 4 };
const cells = (text, run) => text.split('\n').find((l) => l.startsWith(`| ${run.slice(0, 8)} |`)).split(' | ').slice(5).join(' | ');
const row = (text, task) => text.split('\n').find((l) => l.startsWith(`| ${task} |`));

describe('a run the spend limit stopped', () => {
  test('a run without an Archon total takes the known spend, marked partial in its own cell and plain in the sums, rounded half up', () => {
    const text = renderCosts(STOPPED, null, new Map([['s1111111-x', 30.384535], ['s4444444-x', 1.005]])).text;
    assert.match(cells(text, 's1111111'), /\| \$30\.38 partial \|$/);
    assert.match(cells(text, 's4444444'), /\| \$1\.01 partial \|$/);
    // 30.384535 + 1.5 is $31.88, 2.5 + 1.005 is $3.51 (3.505 half up), and the total is exact: 35.389535 is $35.39.
    assert.match(row(text, 'DH-30'), /\| \$31\.88 \|$/);
    assert.match(row(text, 'DH-31'), /\| \$3\.51 \|$/);
    assert.match(row(text, '**Total**'), /\| \$35\.39 \|$/);
    // The marker is in the run's own cell only; the token columns of the run stay as they are.
    assert.equal(text.match(/partial/g).length, 2);
    const before = (run, t) => cells(t, run).split(' | ').slice(0, -1).join(' | ');
    assert.equal(before('s1111111', text), before('s1111111', renderCosts(STOPPED).text));
  });

  test("Archon's own total wins without a marker; a value that is not above 0, or a run the map does not name, stays a dash", () => {
    const text = renderCosts(STOPPED, null, new Map([['s3333333-x', 99], ['s1111111-x', 0], ['s4444444-x', Number.NaN], ['gone', 5]])).text;
    assert.match(cells(text, 's3333333'), /\| \$2\.50 \|$/);
    assert.match(cells(text, 's1111111'), /\| – \|$/);
    assert.match(cells(text, 's4444444'), /\| – \|$/);
    assert.ok(!text.includes('partial'));
    // Without the map, with an empty one or with something that is not a map, the page is what it is without them.
    for (const none of [undefined, null, new Map(), {}, [['s1111111-x', 1]]]) assert.equal(renderCosts(STOPPED, null, none).text, renderCosts(STOPPED).text);
  });

  describe('updateCostRecord', () => {
    const BEGIN = '<!-- hb:costs:begin -->\n';
    const tail = '<!-- hb:costs:end -->\n';
    const project = (log) => {
      const dir = fs.mkdtempSync(path.join(TEST_TMP, 'costs-stopped-'));
      fs.mkdirSync(path.join(dir, 'docs'));
      fs.writeFileSync(path.join(dir, 'docs/costs.md'), `# Costs\n${BEGIN}old\n${tail}`);
      if (log !== undefined) {
        fs.mkdirSync(path.dirname(statePath(dir, 'runs.jsonl')), { recursive: true });
        fs.writeFileSync(statePath(dir, 'runs.jsonl'), log);
      }
      return dir;
    };
    const record = (dir) => fs.readFileSync(path.join(dir, 'docs/costs.md'), 'utf8');
    const lines = (...rows) => `${rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')}\n`;
    // s1: an early stop line without usd, then two with it (the last wins), then a line that is no stop; s2 has Archon's total;
    // s3's stop is empty, s4's usd is 0, and s5 has no stop; s6 is not in the list.
    const LOG = lines(
      { run: 's1111111-x', workflow: 'hornbook-task', stopped: 'run limit $30.00 reached', at: 'a' },
      { run: 's1111111-x', stopped: 'run limit $30.00 reached', usd: 30.384535 },
      'not json {',
      { run: 's1111111-x', stopped: 'run limit $30.00 reached', usd: 31.5 },
      { run: 's1111111-x', stopped: null, usd: 99 },
      { run: 's2222222-x', stopped: 'run limit', usd: 12.5 },
      { run: 's3333333-x', stopped: '', usd: 5 },
      { run: 's4444444-x', stopped: 'run limit', usd: 0 },
      { run: 's5555555-x', usd: 8 },
      { run: 's6666666-x', stopped: 'run limit', usd: '7' },
      [1, 2],
    );
    const LIST4 = { runs: [stopped('s2222222-x', 'DH-30', 'failed', 1.5), stopped('s1111111-x', 'DH-30', 'failed')], total: 2 };

    test('stoppedSpend keeps only run-log lines with a non-empty stop and a usd above 0, the last one of a run winning', () => {
      assert.deepEqual(stoppedSpend(project(LOG)), new Map([['s1111111-x', 31.5], ['s2222222-x', 12.5]]));
      assert.deepEqual(stoppedSpend(project()), new Map(), 'a missing run log names nothing');
    });

    test('the record takes the map from the run log, Archon keeps its own total, and a missing run log leaves the page as it is without the map', () => {
      const dir = project(LOG);
      assert.deepEqual(updateCostRecord(dir, () => LIST4), { updated: 2 });
      assert.equal(record(dir), `# Costs\n${BEGIN}${renderCosts(LIST4, null, new Map([['s1111111-x', 31.5]])).text}${tail}`);
      assert.match(cells(record(dir), 's1111111'), /\| \$31\.50 partial \|$/);
      assert.match(cells(record(dir), 's2222222'), /\| \$1\.50 \|$/);

      const bare = project();
      assert.deepEqual(updateCostRecord(bare, () => LIST4), { updated: 2 });
      assert.equal(record(bare), `# Costs\n${BEGIN}${renderCosts(LIST4).text}${tail}`);
    });

    test("the record takes a finished DeepSeek run's priced USD from the run log", () => {
      const dir = project(lines({ run: 'd1111111-x', verdict: 'passed', deepseek: true, usd: 1.506, tokens: 4000000 }));
      const DS = { runs: [stopped('d1111111-x', 'DH-40', 'completed', 54.39)], total: 1 };
      assert.deepEqual(updateCostRecord(dir, () => DS), { updated: 1 });
      assert.match(cells(record(dir), 'd1111111'), /\| \$1\.51 \|$/);
      // The Per task row takes the same priced figure, not Archon's 54.39 CLI total.
      assert.match(row(record(dir), 'DH-40'), /\| \$1\.51 \|$/);
    });

    test('a run log that cannot be read leaves the record unchanged and names the reason', () => {
      const dir = project();
      const before = record(dir);
      assert.deepEqual(updateCostRecord(dir, () => LIST4, undefined, undefined, () => { throw new Error('boom'); }), { error: 'run log: boom' });
      fs.mkdirSync(statePath(dir, 'runs.jsonl'), { recursive: true });
      assert.match(updateCostRecord(dir, () => LIST4).error, /^run log: EISDIR/);
      assert.equal(record(dir), before);
    });
  });
});

describe('cost by recorded profile', () => {
  const PBEGIN = '<!-- hb:costs:profiles:begin -->\n';
  const PEND = '<!-- hb:costs:profiles:end -->\n';
  const CBEGIN = '<!-- hb:costs:begin -->\n';
  const CEND = '<!-- hb:costs:end -->\n';
  const PROFILE_HEAD = '# Profiles \xff\r\nkept\n';
  const PROFILE_TAIL = `${PEND}\nhand-kept – text\n`;
  const jsonl = (...rows) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
  const meta = (cost) => ({ total_tokens_in: 1000000, total_cache_read_tokens: 400000, total_tokens_out: 100000, ...(cost !== undefined && { total_cost_usd: cost }) });
  const settled = (id, task, status, metadata) => ({ ...stopped(id, task, status), metadata });
  // p1: profile alpha, $1.50. p2: alpha, no Archon total but a spend stop with $4.25 known. p3: beta, cancelled, so its time is unknown.
  // p4: no journal line at all (legacy). p5: its launch line and its record name two profiles. p6: no tokens and no USD. p7: not settled.
  const PLIST = { runs: [
    settled('p1111111-a', 'DH-60', 'completed', meta(1.5)),
    settled('p2222222-a', 'DH-60', 'failed', meta()),
    settled('p3333333-a', 'DH-61', 'cancelled', meta(2)),
    settled('p4444444-a', 'DH-61', 'completed', meta(0.25)),
    settled('p5555555-a', 'DH-62', 'completed', meta(1)),
    settled('p6666666-a', 'DH-62', 'failed', {}),
    settled('p7777777-a', 'DH-62', 'running', meta(9)),
  ], total: 7 };
  const launch = (run, release, profile) => ({ run, release, profile: { id: profile } });

  // A disposable project with a state folder, both cost files marked, and a journal naming each run's release and profile.
  const project = ({ costs = true, profiles = true } = {}) => {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'costs-profiles-'));
    fs.mkdirSync(path.join(dir, 'docs'));
    if (costs) fs.writeFileSync(path.join(dir, 'docs/costs.md'), `# Costs\n${CBEGIN}old\n${CEND}tail\n`);
    if (profiles) fs.writeFileSync(path.join(dir, 'docs/costs-profiles.md'), Buffer.concat([Buffer.from(PROFILE_HEAD, 'latin1'), Buffer.from(`${PBEGIN}old\n${PROFILE_TAIL}`)]));
    const art = path.join(dir, 'art-p5');
    fs.mkdirSync(art);
    fs.writeFileSync(path.join(art, 'run-record.json'), JSON.stringify({ run: 'p5555555-a', profile: { id: 'beta' } }));
    const other = path.join(dir, 'art-other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'run-record.json'), JSON.stringify({ run: 'someone-else', profile: { id: 'beta' } }));
    fs.mkdirSync(path.dirname(statePath(dir, 'runs.jsonl')), { recursive: true });
    fs.writeFileSync(statePath(dir, 'runs.jsonl'), jsonl(
      launch('p1111111-a', 'r1', 'alpha'), { run: 'p1111111-a', verdict: 'passed', release: 'r1' },
      launch('p2222222-a', 'r1', 'alpha'), { run: 'p2222222-a', stopped: 'run limit $5.00 reached', usd: 4.25 },
      launch('p3333333-a', 'r1', 'beta'),
      // A record that names another run is not read: only the journal's own lines count.
      launch('p6666666-a', 'r2', 'beta'), { run: 'p6666666-a', verdict: 'failed', release: 'r2', artifacts: 'art-other' },
      launch('p5555555-a', 'r2', 'alpha'), { run: 'p5555555-a', verdict: 'passed', release: 'r2', artifacts: 'art-p5' },
    ));
    return dir;
  };
  const read = (dir, rel) => fs.readFileSync(path.join(dir, rel));
  const rowsOf = (text) => text.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Release')).map((l) => l.split(' | '));
  const cellsOf = (text, release, profile) => text.split('\n').find((l) => l.startsWith(`| ${release} | ${profile} |`));

  test('the companion file is generated between its own markers, byte-exact outside them, and costs.md is unchanged', () => {
    const dir = project();
    assert.deepEqual(updateCostRecord(dir, () => PLIST, () => null, undefined, undefined), { updated: 6 });
    const text = read(dir, 'docs/costs-profiles.md');
    const spent = new Map([['p2222222-a', 4.25]]);
    const body = renderProfileCosts(PLIST, new Map([
      ['p1111111-a', { release: 'r1', profile: 'alpha' }], ['p2222222-a', { release: 'r1', profile: 'alpha' }], ['p3333333-a', { release: 'r1', profile: 'beta' }],
      ['p5555555-a', { release: 'r2', profile: 'unknown' }], ['p6666666-a', { release: 'r2', profile: 'beta' }],
    ]), spent).text;
    assert.deepEqual(text, Buffer.concat([Buffer.from(PROFILE_HEAD, 'latin1'), Buffer.from(PBEGIN), Buffer.from(body), Buffer.from(PROFILE_TAIL)]));
    assert.equal(read(dir, 'docs/costs.md').toString(), `# Costs\n${CBEGIN}${renderCosts(PLIST, null, spent).text}${CEND}tail\n`);
    assert.ok(!fs.existsSync(statePath(dir, 'costs.lock')));
    assert.deepEqual(fs.readdirSync(path.join(dir, 'docs')).filter((f) => f.endsWith('.tmp')), []);
  });

  test('each release and profile row adds the settled runs by the Per task rules, and its Total equals the Per task Total', () => {
    const dir = project();
    updateCostRecord(dir, () => PLIST, () => null);
    const profiles = read(dir, 'docs/costs-profiles.md').toString();
    // alpha on r1: p1 (1h, $1.50) and p2 (1h, partial $4.25 added plain). beta on r1: p3 is cancelled, so its time is a dash.
    assert.match(cellsOf(profiles, 'r1', 'alpha'), /^\| r1 \| alpha \| 2 \| 2h 00m \| 2\.00M \| 0\.80M \| 1\.20M \| 200k \| \$5\.75 \|$/);
    assert.match(cellsOf(profiles, 'r1', 'beta'), /^\| r1 \| beta \| 1 \| – \| /);
    // p4 has no journal line at all and p5 names two profiles: both are unknown, never guessed. p6's record names another run.
    assert.match(cellsOf(profiles, 'unknown', 'unknown'), /^\| unknown \| unknown \| 1 \| /);
    assert.match(cellsOf(profiles, 'r2', 'unknown'), /^\| r2 \| unknown \| 1 \| /);
    assert.match(cellsOf(profiles, 'r2', 'beta'), /^\| r2 \| beta \| 1 \| 1h 00m \| – \| – \| – \| – \| – \|$/);
    assert.ok(!profiles.includes('p7777777'), 'a running run is not settled');
    const costs = read(dir, 'docs/costs.md').toString();
    const total = (t) => t.split('\n').find((l) => l.startsWith('| **Total** |')).split(' | ').slice(-6).join(' | ');
    assert.equal(total(profiles), total(costs));
    assert.equal(rowsOf(profiles).find((r) => r[0] === '| **Total**')[2], '6');
  });

  test('a project with neither file marked is skipped without asking Archon, and one marked file is updated alone', () => {
    const list = mock.fn(() => PLIST);
    const none = project({ costs: false, profiles: false });
    assert.deepEqual(updateCostRecord(none, list), { skipped: true });
    assert.equal(list.mock.callCount(), 0);
    const profilesOnly = project({ costs: false });
    assert.deepEqual(updateCostRecord(profilesOnly, list, () => { throw new Error('sizes are not read'); }), { updated: 6 });
    assert.ok(!fs.existsSync(path.join(profilesOnly, 'docs/costs.md')));
    const costsOnly = project({ profiles: false });
    assert.deepEqual(updateCostRecord(costsOnly, list, () => null), { updated: 6 });
    assert.ok(!fs.existsSync(path.join(costsOnly, 'docs/costs-profiles.md')));
    // `only` leaves the other marked file alone.
    const both = project();
    const before = read(both, 'docs/costs.md');
    assert.deepEqual(updateCostRecord(both, list, undefined, undefined, undefined, undefined, { only: 'profiles' }), { updated: 6 });
    assert.deepEqual(read(both, 'docs/costs.md'), before);
  });

  test('the companion survives a prior-release retained updater that read costs.md early and renames it over costs.md last', () => {
    const dir = project();
    const costsFile = path.join(dir, 'docs/costs.md');
    // The retained updater reads costs.md before the current updater writes.
    const retained = fs.readFileSync(costsFile);
    assert.deepEqual(updateCostRecord(dir, () => PLIST, () => null), { updated: 6 });
    const generated = read(dir, 'docs/costs-profiles.md');
    // The retained updater writes its own regeneration of the older snapshot last; it knows only costs.md.
    const tmp = `${costsFile}.retained.tmp`;
    fs.writeFileSync(tmp, retained);
    fs.renameSync(tmp, costsFile);
    assert.deepEqual(read(dir, 'docs/costs-profiles.md'), generated, 'the companion is not touched by the retained write');
    assert.deepEqual(read(dir, 'docs/costs.md'), retained);
    // The refresh after the retained check reconciles both files with the settled runs again.
    assert.deepEqual(updateCostRecord(dir, () => PLIST, () => null), { updated: 6 });
    assert.deepEqual(read(dir, 'docs/costs-profiles.md'), generated);
    assert.match(read(dir, 'docs/costs.md').toString(), /\| p1111111 \|/);
    // A refresh of the companion alone leaves the retained costs.md as it was.
    fs.writeFileSync(costsFile, retained);
    assert.deepEqual(updateCostRecord(dir, () => PLIST, undefined, undefined, undefined, undefined, { only: 'profiles' }), { updated: 6 });
    assert.deepEqual(read(dir, 'docs/costs.md'), retained);
    assert.deepEqual(read(dir, 'docs/costs-profiles.md'), generated);
  });

  test('the cost lock serialises updaters: a live holder blocks, a gone holder is taken over, and the lock is released', () => {
    const dir = project();
    const lock = statePath(dir, 'costs.lock');
    const before = read(dir, 'docs/costs-profiles.md');
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, host: os.hostname() }));
    const list = mock.fn(() => PLIST);
    assert.deepEqual(updateCostRecord(dir, list, () => null, undefined, undefined, undefined, { lockMs: 120 }), { error: 'cost lock is held by another process' });
    assert.equal(list.mock.callCount(), 0);
    assert.deepEqual(read(dir, 'docs/costs-profiles.md'), before);
    // A holder on another host is never judged gone.
    fs.writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 1, host: 'elsewhere' }));
    assert.match(updateCostRecord(dir, list, () => null, undefined, undefined, undefined, { lockMs: 120 }).error, /held by another process/);
    // This host reports the pid gone: the lock is taken over.
    fs.writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 1, host: os.hostname() }));
    assert.deepEqual(updateCostRecord(dir, list, () => null, undefined, undefined, undefined, { lockMs: 120 }), { updated: 6 });
    assert.ok(!fs.existsSync(lock));
    // The lock is also released after a refusal.
    assert.deepEqual(updateCostRecord(dir, () => ({ ...PLIST, total: 99 }), () => null), { error: 'Archon listed 7 of 99 runs' });
    assert.ok(!fs.existsSync(lock));
  });

  test('a refused list, an unreadable attribution or a failed rename leaves both files as they were', (t) => {
    const dir = project();
    const files = () => ['docs/costs.md', 'docs/costs-profiles.md'].map((f) => read(dir, f));
    const before = files();
    assert.deepEqual(updateCostRecord(dir, () => ({ ...PLIST, scopeFallback: true }), () => null), { error: "Archon's run list fell back to another scope" });
    assert.deepEqual(updateCostRecord(dir, () => PLIST, () => null, undefined, undefined, undefined, { attribution: () => { throw new Error('boom'); } }), { error: 'run log: boom' });
    assert.deepEqual(files(), before);
    t.mock.method(fs, 'renameSync', () => { throw new Error('EBUSY'); });
    assert.deepEqual(updateCostRecord(dir, () => PLIST, () => null), { error: 'EBUSY' });
    assert.deepEqual(files(), before);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'docs')).filter((f) => f.endsWith('.tmp')), []);
  });
});
