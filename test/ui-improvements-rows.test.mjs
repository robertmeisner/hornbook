// DH-1832: the Improvements page reads evenly: one row layout for every entry (log rows, suggestions, lessons and the
// retrospective's proposals), each date and decision once, titles wrapped to two lines, runs named by their workflow.
// In-process: a plain project folder with a run journal and recorded artifacts, and a stubbed pinned ledger read. The
// result filters (DH-2880) are also drawn in a headless browser, skipped with the lookup's reason where there is none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { findBrowser, openBrowser } from './ui-drawn-browser.mjs';
import { shell } from '../src/ui-shell.mjs';
import { withPage } from '../src/ui-inspect.mjs';
import { IMPROVEMENTS_VIEW, improvementsView } from '../src/ui-improvements.mjs';

const DAY = '2026-12-10';
const ENTRIES = [
  { id: 'O1', option: 'Lanes of 12', status: 'works', lastConfirmed: DAY, evidence: [{ date: DAY, actor: 'a', text: `${DAY} lane 12 took 40 min.` }] },
  { id: 'O2', option: 'Smaller grill model', status: 'unclear', lastConfirmed: DAY, evidence: [{ date: DAY, actor: 'a', text: `${DAY}: held on the next batch.` }] },
  { id: 'O3', option: 'Compress context', status: 'fails', lastConfirmed: '2026-12-08', evidence: [] },
  { id: 'O4', option: 'Cache the suite', status: 'works', lastConfirmed: '2026-10-01', flagged: true, evidence: [] },
  { id: 'O5', option: 'Something odd', status: 'retired', lastConfirmed: '2026-12-07', evidence: [] },
];

// The project: a hornbook-task run and a run with no workflow, each with one suggestion, a passed retrospective with two proposals.
function project() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'rows-'));
  fs.mkdirSync(path.join(dir, '.hornbook'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'hornbook.json'), '{}');
  const folder = (id) => { const f = path.join(dir, 'artifacts', 'runs', id); fs.mkdirSync(f, { recursive: true }); return f; };
  const rows = [];
  for (const [id, workflow] of [['run-a', 'hornbook-task'], ['run-b', null]]) {
    const f = folder(id);
    fs.mkdirSync(path.join(f, 'suggestions'));
    fs.writeFileSync(path.join(f, 'suggestions', 'implement.json'), JSON.stringify([{ kind: 'task', change: `Change of ${id}`, evidence: 'e' }]));
    fs.writeFileSync(path.join(f, 'provenance.json'), JSON.stringify({ task: 'none' }));
    rows.push({ run: id, ...(workflow ? { workflow } : {}), verdict: 'passed', artifacts: f, at: '2026-12-09T10:00:00.000Z' });
  }
  const retro = folder('retro-1');
  fs.writeFileSync(path.join(retro, 'proposals.json'), JSON.stringify([{ kind: 'task', title: 'Split the long file', description: 'd' }, { kind: 'optimisation', option: 'Cache the suite' }]));
  rows.push({ run: 'retro-1', workflow: 'hornbook-retro', verdict: 'passed', at: '2026-12-09T12:00:00.000Z', artifacts: retro });
  fs.writeFileSync(path.join(dir, '.hornbook', 'runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return { key: 'shop', dir, ledger: 'rows' };
}

const TASKS = [{ id: 'DH-1', title: 'Claims go stale', stage: 'IDEA', labels: ['improvement'] }, { id: 'DH-2', title: 'Intake one', stage: 'IDEA', labels: ['intake'] }];
const read = (args) => ({ optimise: { entries: ENTRIES, halfLifeDays: 7 }, list: { tasks: TASKS }, report: { done: [] } }[args[0]] ?? { sections: { notes: '- 2026-11-05: A lesson' } });
const body = improvementsView(project(), { read, now: Date.parse('2026-12-10T12:00:00.000Z') });

const section = (heading) => {
  const at = body.indexOf(`<h2>${heading}`);
  assert.ok(at >= 0, `the page has the ${heading} section`);
  return body.slice(at, body.indexOf('</section>', at));
};
// Each log row by its entry id: its summary, its card and the group it sits under.
const logRows = () => {
  const out = {};
  for (const [, group, html] of section('Optimisation log').matchAll(/<h3 class="opt-group">([^<]+)<\/h3>([\s\S]*?)(?=<h3 class="opt-group">|$)/g)) {
    for (const m of html.matchAll(/<details class="opt-row">(<summary[^>]*>[\s\S]*?<\/summary>)([\s\S]*?<\/article>)<\/details>/g)) out[m[2].match(/id="entry-(\w+)"/)[1]] = { group, summary: m[1], card: m[2] };
  }
  return out;
};
// Every rule of the view's style whose selector names the class.
const rulesFor = (name) => [...IMPROVEMENTS_VIEW.style.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, sel]) => new RegExp(`\\.${name}(?![\\w-])`).test(sel)).map(([, sel, rule]) => ({ sel: sel.trim(), rule }));
const count = (text, part) => text.split(part).length - 1;

test('one row layout: log rows, suggestions, lessons and retrospective proposals all carry imp-row under one grid rule', () => {
  const rows = logRows();
  assert.deepEqual(Object.keys(rows).sort(), ['O1', 'O2', 'O3', 'O4', 'O5']);
  for (const [id, row] of Object.entries(rows)) assert.match(row.summary, /^<summary class="imp-row">/, `${id}: the log row summary`);
  const items = (html) => [...html.matchAll(/<li class="([^"]*)">/g)].map((m) => m[1]);
  assert.deepEqual(items(section('Suggestions from runs').replace(/<details[\s\S]*?<\/details>/g, '')), ['imp-row', 'imp-row'], 'each suggestion');
  assert.deepEqual(items(section('Lessons on tasks')), ['imp-row', 'imp-row'], 'each lesson');
  const proposals = section('Delivery retrospective').slice(section('Delivery retrospective').indexOf('<h3>'));
  assert.deepEqual(items(proposals), ['imp-row', 'imp-row'], 'each retrospective proposal');
  assert.ok(!/opt-row>summary\{|class="imp-item"|imp-item\{/.test(body + IMPROVEMENTS_VIEW.style), 'no other row layout is left');
  const grids = rulesFor('imp-row').filter((r) => r.sel === '.imp-row' && r.rule.includes('display:grid'));
  assert.equal(grids.length, 1, 'one .imp-row grid rule');
  assert.match(IMPROVEMENTS_VIEW.style, /@media \(max-width:600px\)\{[^\n]*\.imp-row\{grid-template-columns:minmax\(0,1fr\)\}/, 'on a phone the right-hand part moves under the title');
});

test('a date shows once: a leading day equal to the line\'s day is left out of the row and the Evidence line', () => {
  const rows = logRows();
  for (const id of ['O1', 'O2']) {
    assert.equal(count(rows[id].summary, DAY), 0, `${id}: the evidence day is folded`);
    const line = rows[id].card.match(/<details class="more">[\s\S]*?<li>([\s\S]*?)<\/li>/)[1];
    assert.equal(count(line, DAY), 1, `${id}: the day once in its Evidence line`);
  }
  assert.ok(rows.O1.card.includes('lane 12 took 40 min.') && rows.O2.card.includes('held on the next batch.'), 'the rest of each line stays');
});

// DH-2880 changed the next two tests: the filters and the groups are the results, not the state of the linked tasks.
test('Worked, Failed and Unclear are the filters with their numbers, and All restores every group', () => {
  const log = section('Optimisation log');
  const filters = [...log.matchAll(/<input type="radio" name="result" value="([^"]+)"( checked| disabled)?>\1 <strong>(\d+)<\/strong>/g)].map((m) => [m[1], m[3], m[2]?.trim()]);
  assert.deepEqual(filters, [['All', '5', 'checked'], ['Worked', '2', undefined], ['Failed', '1', undefined], ['Unclear', '1', undefined]]);
  assert.ok(!(log + IMPROVEMENTS_VIEW.style + IMPROVEMENTS_VIEW.help).includes('Unmapped'), 'the word Unmapped is gone');
  assert.ok(!IMPROVEMENTS_VIEW.style.includes('input[value="All"]'));
});

test('each row stands under its result and names it, whatever its tasks do', () => {
  const rows = logRows();
  for (const [id, result, group = result] of [['O1', 'Worked'], ['O2', 'Unclear'], ['O3', 'Failed'], ['O4', 'Worked'], ['O5', 'retired', 'No result recorded']]) {
    assert.equal(rows[id].group, group, id);
    assert.ok(rows[id].summary.includes(`>${result}</span>`), `${id}: ${rows[id].summary}`);
    assert.match(rows[id].card, /<dt>Result<\/dt><dd><span class="opt-status[^"]*">[^<]+<\/span><\/dd>/, `${id}: the card's Result fact`);
  }
});

// Eleven entries that worked, seven that failed (one of them overdue), six unclear and one with no result: each result
// holds more than the list first shows.
const MANY = [['works', 11], ['fails', 7], ['unclear', 6], [undefined, 1]].flatMap(([status, n]) =>
  Array.from({ length: n }, (_, i) => ({ id: `${status ?? 'none'}${i}`, option: `Option ${i}`, status, lastConfirmed: DAY, flagged: status === 'fails' && i === 0, evidence: [] })));
let lookup;
try { lookup = findBrowser(); } catch (e) { lookup = { error: e }; }
let browser = null;

describe('the result filters, drawn', { skip: lookup.reason ?? false }, () => {
  before(async () => { if (lookup.binary) browser = await openBrowser(lookup.binary); });
  after(async () => { await browser?.close(); });

  test('one click on a result shows every entry of it and no other, with no further fold, and All is the way back', async () => {
    if (lookup.error) throw lookup.error;
    const p = { ...project(), name: 'shop', needsYou: [], agentQueue: [] };
    const many = (args) => (args[0] === 'optimise' ? { entries: MANY, halfLifeDays: 7 } : read(args));
    const file = path.join(TEST_TMP, 'improvements.html');
    fs.writeFileSync(file, shell([p], p, 'improvements', improvementsView(p, { read: many, now: Date.parse('2026-12-10T12:00:00.000Z') }), { views: [IMPROVEMENTS_VIEW], pagePort: 0, running: 0 }));
    // Clicks the filter whose label starts with the name, then reads the rows a person sees and the folds left to open.
    const choose = (name) => {
      const label = [...document.querySelectorAll('.opt-filter label')].find((l) => l.textContent.trim().startsWith(name));
      if (!label) return null;
      label.click();
      const seen = (el) => el.checkVisibility({ contentVisibilityAuto: true }) && el.getBoundingClientRect().height > 2;
      const rows = [...document.querySelectorAll('.opt-row')].filter(seen);
      return { count: label.querySelector('strong').textContent, ids: rows.map((r) => r.querySelector('article').id.slice(6)), tall: rows.every((r) => r.querySelector('summary').getBoundingClientRect().height > 20),
        folds: [...document.querySelectorAll('.opt-filter~div details.more>summary')].filter((s) => /^Show /.test(s.textContent) && seen(s)).length };
    };
    for (const width of [1440, 390]) {
      await withPage(browser, pathToFileURL(file).href, { width }, async ({ evaluate }) => {
        const click = (name) => evaluate(`(${choose})(${JSON.stringify(name)})`);
        for (const [name, status, n] of [['Worked', 'works', 11], ['Failed', 'fails', 7], ['Unclear', 'unclear', 6]]) {
          const got = await click(name);
          assert.ok(got, `${width}: there is a filter ${name}`);
          assert.equal(got.count, String(n), `${name} says its number`);
          assert.deepEqual(got.ids.toSorted(), MANY.filter((e) => e.status === status).map((e) => e.id).toSorted(), `${width} ${name}: every entry of the result and no other`);
          assert.ok(got.tall, `${width} ${name}: each row is drawn in full`);
          assert.equal(got.folds, 0, `${width} ${name}: nothing left to unfold`);
        }
        const all = await click('All');
        assert.equal(all.ids.length, 5 + 5 + 5 + 1, `${width}: All shows the short lists again`);
        assert.equal(all.folds, 3, `${width}: with the rest of each behind its fold`);
        assert.ok(all.ids.indexOf('fails0') === 5, `${width}: the overdue entry leads its group`);
      });
    }
  });
});

test('titles wrap instead of being cut to one, and no link is capped at 12 characters', () => {
  for (const name of ['opt-short', 'imp-title']) {
    const rules = rulesFor(name);
    assert.ok(rules.length, `.${name} is styled`);
    assert.ok(rules.every((r) => !r.rule.includes('white-space:nowrap')), `.${name} never keeps to one line`);
    assert.ok(rules.some(r => r.rule.includes('overflow-wrap:anywhere')));
    if (name === 'imp-title') assert.ok(rules.some(r => r.rule.includes('-webkit-line-clamp:2')));
  }
  assert.ok(!IMPROVEMENTS_VIEW.style.includes('12ch'), 'no rule caps a link at 12 characters');
});

test('runs are named by their workflow: the suggestion link reads the workflow with the run id as its title, and a run with none keeps its id', () => {
  const card = section('Suggestions from runs');
  assert.ok(card.includes('<a class="task-link" href="/p/shop/improvements/run/run-a" title="run-a">hornbook-task</a>'), 'the workflow names the run');
  assert.ok(card.includes('<a class="task-link" href="/p/shop/improvements/run/run-b" title="run-b">run-b</a>'), 'no workflow: the run id');
});
