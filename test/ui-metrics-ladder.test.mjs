// DH-1786: the Metrics ladders (Effort ladder, Class ladder, Provider). The view's route is called in-process with fixture
// reports (no hb metrics child, no server, no network): the default step, model and class follow the current period's
// step-time sample sizes, the period box reads UTC days, a count of one is singular, and the choices fold above the table.
import assert from 'node:assert/strict';
import test from 'node:test';
import { METRICS_VIEW } from '../src/ui-metrics.mjs';

const NOW = Date.parse('2026-12-01T15:00:00Z');
const SINCE = '2026-11-24T00:00:00.000Z';
const UNTIL = '2026-12-01T00:00:00.000Z';
const OPUS = { provider: 'claude', model: 'claude-opus-5-5', class: 'frontier', effort: 'high' };
const SONNET = { provider: 'claude', model: 'claude-sonnet-5-5', class: 'mid', effort: 'medium' };
const stepRow = (cohort, workflow, node, sampleSize) => ({ measureId: 'timing.step.ms', cohort, dimensions: { workflow, node }, value: 1000, sampleSize, eligibleCount: sampleSize, sourceCoverage: 'complete' });

// Steps in order: hornbook-groom.draft (no step-time row), hornbook-task.implement (1 opus + 3 sonnet runs) and
// hornbook-task.review (2 opus runs over two rounds). Rows the ladder leaves out never count: an unknown-cohort review row
// and a previous-period draft row would otherwise win.
function defaultReport() {
  return {
    schemaVersion: 2, measures: {},
    projects: [{
      project: '/p', coverage: {}, cohortChange: { onlyCurrent: [], onlyPrevious: [] },
      cohorts: [
        { key: 'a', workflow: 'hornbook-task', steps: [{ step: 'implement', ...OPUS }, { step: 'review', ...OPUS }] },
        { key: 'b', workflow: 'hornbook-task', steps: [{ step: 'implement', ...SONNET }, { step: 'review', ...SONNET }] },
        { key: 'g', workflow: 'hornbook-groom', steps: [{ step: 'draft', provider: 'codex', model: 'gpt-6.2-sol', class: 'frontier', effort: 'low' }] },
      ],
      current: { since: SINCE, until: UNTIL, rows: [
        stepRow('a', 'hornbook-task', 'implement', 1), stepRow('b', 'hornbook-task', 'implement', 3),
        stepRow('a', 'hornbook-task', 'review-r1', 1), stepRow('a', 'hornbook-task', 'review-r2', 1),
        stepRow('unknown', 'hornbook-task', 'review', 10),
      ] },
      previous: { since: '2026-11-17T00:00:00.000Z', until: SINCE, rows: [stepRow('g', 'hornbook-groom', 'draft', 50)] },
    }],
  };
}

const stat = (value) => ({ value, sampleSize: 1 });
const column = { column: 'class mid', cohorts: ['b'], runs: 1, tasks: ['DH-1'], firstPass: stat(1), reviewRounds: stat(1), blockerFindings: stat(0), rework: stat(0),
  usd: { step: stat(1), run: stat(2) }, tokens: { step: {}, run: {} }, wallMs: stat(1000) };
const viewOf = (columns) => ({ schemaVersion: 2, projects: [{ project: '/p', coverage: { journal: { status: 'readable' } }, since: SINCE, until: UNTIL, columns,
  excluded: { unknownRuns: 1, unknownTasks: 1, mixedTasks: 2, outsideRuns: 1 } }] });

function readerOf(base = defaultReport(), columns = [column]) {
  const calls = [];
  const read = async (project, args) => { calls.push(args); return args.includes('--view') ? viewOf(columns) : base; };
  return { calls, read };
}

// Renders an address of a new project until no read is pending.
async function render(read, view, search = '') {
  const project = { key: 'shop', dir: '/nowhere' };
  for (let i = 0; i < 100; i++) {
    const html = await METRICS_VIEW.route({ project, parts: ['p', 'shop', 'metrics', view], query: new URLSearchParams(search), ctx: { now: NOW }, metrics: read });
    if (!html.includes(' data-pending>')) return html;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`/p/shop/metrics/${view} still has a read pending`);
}
const viewCall = (calls) => calls.filter((args) => args.includes('--view')).at(-1);

test('#1 each ladder view opens on the step with the most runs in the period, and an address step wins', async () => {
  for (const [view, extra] of [['effort-ladder', ['--model', 'claude/claude-sonnet-5-5']], ['class-ladder', []], ['provider', ['--class', 'mid']]]) {
    const reader = readerOf();
    await render(reader.read, view);
    assert.deepEqual(viewCall(reader.calls), ['--view', view, '--step', 'hornbook-task.implement', ...extra], `${view} opens on the step that ran most`);
    const asked = readerOf();
    await render(asked.read, view, 'step=hornbook-groom.draft');
    assert.deepEqual(viewCall(asked.calls).slice(0, 4), ['--view', view, '--step', 'hornbook-groom.draft'], `${view} reads the address's step`);
  }
  const none = defaultReport();
  none.projects[0].current.rows = [];
  const fallback = readerOf(none);
  await render(fallback.read, 'class-ladder');
  assert.deepEqual(viewCall(fallback.calls), ['--view', 'class-ladder', '--step', 'hornbook-groom.draft'], 'with no step-time row the first step in order stays the default');
});

test('#2 the model and the class that ran the chosen step most are the defaults; an address value wins', async () => {
  const effort = readerOf();
  await render(effort.read, 'effort-ladder', 'step=hornbook-task.implement');
  assert.deepEqual(viewCall(effort.calls), ['--view', 'effort-ladder', '--step', 'hornbook-task.implement', '--model', 'claude/claude-sonnet-5-5']);
  const provider = readerOf();
  await render(provider.read, 'provider', 'step=hornbook-task.implement');
  assert.deepEqual(viewCall(provider.calls), ['--view', 'provider', '--step', 'hornbook-task.implement', '--class', 'mid']);
  const asked = readerOf();
  await render(asked.read, 'effort-ladder', 'step=hornbook-task.implement&model=claude/claude-opus-5-5');
  assert.deepEqual(viewCall(asked.calls).slice(-2), ['--model', 'claude/claude-opus-5-5'], 'the address model wins');
});

test('#3 the period box reads UTC days, with the exact bounds in its title', async () => {
  const html = await render(readerOf().read, 'class-ladder');
  const box = html.match(/<div class="period"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? '';
  const visible = box.replace(/<[^>]*>/g, ' ');
  assert.match(visible, /Nov 24 to Nov 30/, `the period reads as dates: ${box}`);
  assert.doesNotMatch(visible, /\d{4}-\d\d-\d\dT/, 'no ISO timestamp in the visible text');
  assert.match(box, new RegExp(`title="${SINCE} to ${UNTIL}"`), 'the exact start and end stay in the title');
});

test('#4 a count of one is singular in the column line and the left-out line', async () => {
  const html = await render(readerOf().read, 'class-ladder');
  assert.match(html, /; 1 run, 1 task<\/span>/, 'the column line');
  assert.match(html, /Left out of every column: 1 unknown run, 1 unknown task, 2 mixed tasks and 1 run outside the selection\./);
});

test('#5 the choices sit in a closed fold naming the choice, and the comparison comes before the left-out line', async () => {
  for (const columns of [[column], []]) {
    const html = await render(readerOf(defaultReport(), columns).read, 'effort-ladder');
    const fold = html.match(/<details class="ladder-choices"[^>]*>[\s\S]*?<\/details>/)?.[0] ?? '';
    assert.ok(fold.includes('<span class="picker-name">Step</span>') && fold.includes('<span class="picker-name">Model</span>'), `the Step and Model links sit in the fold: ${html.slice(0, 600)}`);
    assert.doesNotMatch(fold.match(/<details[^>]*>/)[0], /\bopen\b/, 'the fold is closed');
    const summary = fold.match(/<summary>([\s\S]*?)<\/summary>/)?.[1] ?? '';
    assert.ok(summary.includes('hornbook-task.implement') && summary.includes('claude/claude-sonnet-5-5'), `the summary names the choice: ${summary}`);
    const compared = columns.length ? html.indexOf('<table class="metrics ladder">') : html.indexOf('No run of this step in the period');
    const left = html.indexOf('Left out of every column');
    assert.ok(compared >= 0 && left > compared, 'the comparison comes before the left-out line');
    assert.ok(html.indexOf('Sources:') > compared, 'the Sources line follows the comparison');
  }
});

// DH-1808: the ladder cells use the dashboard's forms; counts and the missing mark stay as they were.
const big = { ...column, firstPass: { value: 0.9307228915662651, sampleSize: 166 }, usd: { step: { value: 643.704627, sampleSize: 166 }, run: stat(2) },
  tokens: { step: { input: { value: 1174792072, sampleSize: 166 } }, run: {} }, wallMs: { value: 1260000, sampleSize: 166 } };
const cells = (html) => html.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? '';

test('#6 the ladder reads a rate as a percentage and money as dollars with cents', async () => {
  const html = await render(readerOf(defaultReport(), [big]).read, 'provider');
  const row = cells(html);
  assert.match(row, /<td><strong>93%<\/strong> <span class="meta">sample 166<\/span><\/td>/, `the first-pass rate reads as a percentage: ${row}`);
  assert.match(row, /<td><strong>\$643\.70<\/strong> <span class="meta">sample 166<\/span><\/td>/, 'the step cost reads as dollars with cents');
  assert.ok(!html.includes('0.9307228915662651') && !html.includes('643.704627'), 'neither raw number appears in the page');
});

test('#7 the ladder reads tokens short with the exact count on hover and a wall time in minutes', async () => {
  const row = cells(await render(readerOf(defaultReport(), [big]).read, 'provider'));
  assert.match(row, /input <strong><span title="1,174,792,072 tokens">1\.2B<\/span><\/strong> <span class="meta">sample 166<\/span>/, `the step input reads short, its exact count on hover: ${row}`);
  assert.match(row, /<td><strong>21 min 00 s<\/strong> <span class="meta">sample 166<\/span><\/td>/, 'the median run wall time reads in minutes');
  assert.match(row, /<td><strong>0<\/strong> <span class="unit">findings<\/span>/, 'a count stays a whole number with its unit');
});

test('#8 a value the report lacks still reads missing with its sample size', async () => {
  const row = cells(await render(readerOf(defaultReport(), [{ ...column, firstPass: { value: null, sampleSize: 0 } }]).read, 'provider'));
  assert.match(row, /<td><span class="gap">missing<\/span> <span class="meta">sample 0<\/span><\/td>/, `the first-pass rate reads missing: ${row}`);
});
