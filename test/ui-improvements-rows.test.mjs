// DH-1832: the Improvements page reads evenly: one row layout for every entry (log rows, suggestions, lessons and the
// retrospective's proposals), each date and decision once, titles wrapped to two lines, runs named by their workflow.
// In-process: a plain project folder with a run journal and recorded artifacts, and a stubbed pinned ledger read.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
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

test('each delivery group has a radio filter and All restores every group', () => {
  const log = section('Optimisation log');
  assert.match(log, /type="radio" name="delivery" value="All" checked>All <strong>5/);
  for (const name of ['In progress', 'Planned', 'Done', 'Paused', 'Closed', 'Unmapped']) {
    assert.ok(log.includes(`type="radio" name="delivery" value="${name}"${name === 'Unmapped' ? '>' : ' disabled>'}`));
    assert.ok(IMPROVEMENTS_VIEW.style.includes(`input[value="${name}"]:checked)~[data-delivery]:not([data-delivery="${name}"]){display:none}`));
  }
  assert.ok(log.includes('<div data-delivery="Unmapped">'));
  assert.ok(!IMPROVEMENTS_VIEW.style.includes('input[value="All"]'));
});

test('each row carries its decision independently of task delivery', () => {
  const rows = logRows();
  for (const [id, decision] of Object.entries({ O1: 'keep', O2: 'still measuring', O3: 'drop', O4: 'keep', O5: 'retired' })) {
    assert.equal(rows[id].group, 'Unmapped');
    assert.ok(rows[id].summary.includes(`>${decision}</span>`));
    assert.match(rows[id].card, /<dt>Decision<\/dt><dd><span class="opt-status[^"]*">[^<]+<\/span><\/dd>/, `${id}: the card's Decision fact`);
  }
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
