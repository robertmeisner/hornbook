// DH-2881: the page Runs on all systems (`/combined-runs`) over stand-in reports: what runs now, the earlier runs, the
// links, the filters and what an old, missing or damaged report says. The page clock is fixed; no server, Archon, network
// or provider runs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { runSources } from '../src/ui-run-sources.mjs';
import { sha256 } from '../src/util.mjs';

const T0 = Date.parse('2026-10-01T10:00:00.000Z');
const MIN = 60000;
const iso = (ms) => new Date(T0 + ms).toISOString();
const source = (project, system = 'windows', machine = 'Studio') => ({ machine, system, project, file: `${machine}-${system}-${project}.json` });
const run = (id, status, more = {}) => ({ run: sha256(id), attempt: sha256(`${id}#1`), at: iso(-3 * MIN), status, task: 'DH-1', workflow: 'hornbook-task', ...more });
const report = (s, runs, more = {}) => ({ version: 1, system: s.system, project: s.project, observedAt: iso(0), warnings: [], runs, ...more });

// `files` pairs each source with its report, null for one that cannot be read. Returns { page, show }: show gives the html.
function panel(files, projects = [], host = 'wsl') {
  const held = new Map([[path.resolve('sources.json'), files.map(([s]) => s)], ...files.map(([s, r]) => [path.resolve(s.file), r])]);
  const page = runSources('sources.json', (file) => { if (!held.get(file)) throw Error('private read error'); return held.get(file); }, host);
  return { page, show: (query = '', ms = 0) => page(new URLSearchParams(query), T0 + ms, projects) };
}
// A project of this panel whose run journal holds `runs`.
function project(key, runs = []) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'ui-all-runs-'));
  const file = statePath(dir, 'runs.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, runs.map((id) => `${JSON.stringify({ launch: true, run: id, attempt: 1, at: iso(-3 * MIN) })}\n`).join(''));
  return { key, name: key, dir };
}

const text = (html) => html.replace(/<[^>]+>/g, '').replaceAll('\u00a0', ' ').replaceAll('&amp;', '&').trim();
const section = (html, id) => new RegExp(`<section[^>]* id="${id}"[\\s\\S]*?</section>`).exec(html)?.[0] ?? '';
const now = (html) => section(html, 'running-now');
const earlier = (html) => section(html, 'earlier-runs');
// Each run row as { cells: their markup, text: their words }.
const rows = (html) => [...html.matchAll(/<tr data-key="[^"]*">([\s\S]*?)<\/tr>/g)].map((m) => {
  const cells = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]);
  return { html: m[0], cells, text: cells.map(text) };
});
const links = (html) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1].replaceAll('&amp;', '&'));
const tasks = (html) => rows(html).map((r) => r.text[0]).sort();

test('what runs now comes first, and ten reports of 100 runs stay one short page', () => {
  const files = Array.from({ length: 10 }, (_, n) => {
    const s = source(`project-${n}`);
    // The unfinished run is the oldest of its report.
    return [s, report(s, Array.from({ length: 100 }, (_x, i) => run(`${n}-${i}`, i ? 'passed' : 'running', { at: iso(i ? -(i * 10 + n) * 1000 : -90 * MIN), task: `DH-${n * 100 + i + 1}` })))];
  });
  const { page, show } = panel(files);
  const first = show();
  assert.equal(rows(first).length, 35);
  assert.deepEqual(rows(first).slice(0, 10).map((r) => /sign-running/.test(r.html)), Array(10).fill(true), 'the unfinished runs lead');
  assert.equal(rows(now(first)).length, 10);
  assert.match(text(earlier(first)), /Runs 1–25 of 990/);
  // Newest first across the reports: the run i of project n ended i * 10 + n seconds ago.
  const order = Array.from({ length: 50 }, (_, i) => `DH-${(i % 10) * 100 + Math.floor(i / 10) + 2}`);
  assert.deepEqual(rows(earlier(first)).map((r) => r.text[0]), order.slice(0, 25));
  const next = links(earlier(first)).find((h) => h.includes('page=2'));
  const second = show(next.split('?')[1]);
  assert.deepEqual(rows(earlier(second)).map((r) => r.text[0]), order.slice(25));
  assert.match(text(earlier(second)), /Runs 26–50 of 990/);
  assert.equal(page.count(T0).count, 10, 'the counter equals the list');
  assert.match(text(show('page=99')), /No runs on page 99.*Go to page 1/s);
});

test('a row reads like a run in the other views, without a code or a raw time', () => {
  const [shop, books] = [source('shop'), source('books', 'wsl')];
  const states = [['running', 'running', 'Running'], ['paused', 'paused', 'Paused'], ['passed', 'done', 'Passed'], ['blocked', 'failed', 'Blocked'], ['failed', 'failed', 'Failed'],
    ['launch-failed', 'failed', 'Not started'], ['cancelled', 'stopped', 'Cancelled'], ['unknown', 'not-yet', 'No result']];
  const { show } = panel([[shop, report(shop, states.map(([status]) => run(status, status)))], [books, report(books, [run('b', 'passed', { task: undefined, workflow: undefined })])]]);
  const html = show();
  assert.equal(html.match(/<table class="[^"]*\brun-list\b/g).length, 2, 'both lists are the shared run list');
  assert.deepEqual([...now(html).matchAll(/<th>([^<]*)<\/th>/g)].map((m) => m[1]), ['Task', 'Project', 'Workflow', 'State', 'When', 'System']);
  for (const [status, sign, word] of states) {
    const row = rows(html).find((r) => r.text[1] === 'shop' && r.text[3].endsWith(word));
    assert.ok(row, status);
    assert.match(row.cells[3], new RegExp(`class="sign sign-${sign}"`), `${status} has its sign`);
    assert.equal(row.html.match(/<td class="run-lead">/g).length, 2, 'task and project lead the card');
    assert.deepEqual([row.text[0], row.text[2], row.text[4], row.text[5]], ['DH-1', 'task', '3 min ago', 'Windows']);
  }
  assert.doesNotMatch(html, /[a-f0-9]{64}(?![^<]*"[^<>]*>)/, 'no code in the text');
  for (const [, title] of html.matchAll(/title="([^"]*)"/g)) assert.doesNotMatch(title, /[a-f0-9]{32}/, 'no code in a hover text');
  assert.doesNotMatch(text(html), /\d{4}-\d\d-\d\dT/, 'no raw UTC time');
  assert.doesNotMatch(html, /Studio/, 'one machine is not named');
});

test('a machine is named only where several report, and a column that would repeat one value is left out', () => {
  const [studio, cafe] = [source('shop'), source('shop', 'windows', 'Café Nord')];
  const two = panel([[studio, report(studio, [run('a', 'running')])], [cafe, report(cafe, [run('b', 'passed')])]]).show();
  assert.deepEqual(rows(two).map((r) => r.text.at(-1)), ['Windows (Studio)', 'Windows (Café Nord)']);
  assert.doesNotMatch(two, /<th>Project<\/th>/, 'one project');
  const one = panel([[studio, report(studio, [run('a', 'running')])]]).show();
  assert.deepEqual([...one.matchAll(/<th>([^<]*)<\/th>/g)].map((m) => m[1]), ['Task', 'Workflow', 'State', 'When']);
});

test('a run opens where its project is on this panel, by its journal first and by its name for the task alone', () => {
  // The panel knows the project as `my.shop`; the report calls it `my-shop` and, in the second round, `shop-wsl`.
  const id = 'aaaaaaaa-0000-4000-8000-000000000001';
  const shop = project('my.shop', [id]);
  for (const [key, taskOfSecond] of [['my-shop', '/p/my.shop/task/DH-2'], ['shop-wsl', null]]) {
    const [mine, other] = [source(key, 'wsl'), source('elsewhere')];
    const { show } = panel([[mine, report(mine, [run(id, 'passed'), run('another', 'passed', { task: 'DH-2', at: iso(-4 * MIN) })])], [other, report(other, [run('third', 'passed', { task: 'DH-3', at: iso(-5 * MIN) })])]], [shop]);
    const [first, second, third] = rows(show());
    assert.deepEqual(links(first.html), ['/p/my.shop/task/DH-1', `/p/my.shop/workflows/run/${id}`], key);
    assert.deepEqual(links(second.html), taskOfSecond ? [taskOfSecond] : [], key);
    assert.deepEqual(links(third.html), []);
    assert.deepEqual([third.text[0], third.text[2]], ['DH-3', 'task'], 'the same words without a link');
    assert.doesNotMatch(text(first.html) + [...first.html.matchAll(/title="([^"]*)"/g)].map((m) => m[1]).join(), /aaaaaaaa/, 'the run number is in the address only');
  }
});

test('a run that the journal gains later gets its link', () => {
  const shop = project('shop');
  const s = source('other-name', 'wsl');
  const { show } = panel([[s, report(s, [run('late', 'running')])]], [shop]);
  assert.deepEqual(links(rows(show())[0].html), []);
  fs.appendFileSync(statePath(shop.dir, 'runs.jsonl'), `${JSON.stringify({ launch: true, run: 'late', attempt: 1 })}\n`);
  assert.deepEqual(links(rows(show())[0].html), ['/p/shop/task/DH-1', '/p/shop/workflows/run/late']);
});

test('a person finds a task or only the failed runs, and every link keeps the other filters', () => {
  const [shop, books] = [source('shop'), source('books', 'wsl')];
  const many = Array.from({ length: 60 }, (_, i) => run(`m${i}`, 'failed', { task: 'DH-7', at: iso(-(i + 10) * MIN) }));
  const { show } = panel([[shop, report(shop, [run('a', 'running'), run('b', 'blocked', { task: 'DH-11' }), run('c', 'launch-failed', { task: 'DH-3' }), run('d', 'passed', { task: 'DH-4' }), run('e', 'failed', { task: 'DH-5' }), run('f', 'unknown', { task: 'DH-6' })])],
    [books, report(books, [run('g', 'passed'), ...many])]]);
  for (const typed of ['DH-1', 'dh-1', '1', '+1+']) assert.deepEqual(tasks(show(`task=${typed}`)), ['DH-1', 'DH-1'], typed);
  assert.deepEqual(tasks(show('state=failed&project=shop')), ['DH-11', 'DH-3', 'DH-5']);
  assert.deepEqual(tasks(show('state=running')), ['DH-1']);
  assert.deepEqual(tasks(show('state=passed')), ['DH-1', 'DH-4']);
  assert.deepEqual(tasks(show('state=other')), ['DH-6']);

  const query = 'task=DH-7&state=failed&project=books&system=wsl&page=2';
  const page = show(query);
  assert.match(text(page), /Runs 26–50 of 60/);
  const of = (href) => Object.fromEntries(new URLSearchParams(href.split('?')[1]));
  const kept = { task: 'DH-7', state: 'failed', project: 'books', system: 'wsl' };
  const [prev, next] = ['prev', 'next'].map((rel) => new RegExp(`rel="${rel}" href="([^"]*)"`).exec(page)[1].replaceAll('&amp;', '&'));
  assert.deepEqual(of(prev), { ...kept, page: '1' });
  assert.deepEqual(of(next), { ...kept, page: '3' });
  const groups = [...page.matchAll(/<div class="fchips" role="group" aria-label="([^"]*)">([\s\S]*?)<\/div>/g)];
  assert.deepEqual(groups.map((g) => g[1]), ['State', 'Project', 'System'], 'one machine is no choice');
  for (const [, name, chips] of groups) {
    const { [name.toLowerCase()]: _own, ...others } = kept;
    for (const href of links(chips)) {
      const { [name.toLowerCase()]: _value, ...rest } = of(href);
      assert.deepEqual(rest, others, `${name}: ${href}`);
    }
  }
  assert.match(page, /<input type="hidden" name="state" value="failed"/, 'the task field keeps them too');
  assert.match(page, /<details[^>]* open>\s*<summary>Find a task or filter the runs<\/summary>/);
  assert.match(show(), /<details[^>]*(?<! open)>\s*<summary>Find a task or filter the runs<\/summary>/, 'folded without a filter');

  for (const none of ['task=DH-999', 'machine=nowhere', 'state=nowhere', 'task=nowhere', 'page=2&project=nowhere']) {
    const empty = show(none);
    assert.deepEqual(rows(empty), [], none);
    assert.match(empty, /<p class="empty">No run matches this filter\. <a href="\/combined-runs">Show all runs<\/a><\/p>/, none);
    assert.doesNotMatch(empty, /nowhere/, 'a made-up value is not repeated');
  }
});

test('an old report is told in one sentence and never passes off its runs as running', () => {
  const [good, old] = [source('shop'), source('books', 'wsl')];
  const { page, show } = panel([[good, report(good, [run('a', 'running')], { observedAt: iso(1) })], [old, report(old, [run('b', 'running', { task: 'DH-2' }), run('c', 'failed', { task: 'DH-3' })])]]);
  const edge = show('', 3 * MIN);
  assert.doesNotMatch(edge, /class="unavailable"/, 'three minutes is still current');
  assert.deepEqual(tasks(now(edge)), ['DH-1', 'DH-2']);
  const html = show('', 3 * MIN + 1);
  const said = [...html.matchAll(/<p class="unavailable">([\s\S]*?)<\/p>/g)].map((m) => text(m[1]));
  assert.equal(said.length, 1);
  assert.match(said[0], /^books on WSL last reported 3 min ago; check /);
  assert.deepEqual(tasks(now(html)), ['DH-1'], "the good report's run stays");
  assert.deepEqual(rows(earlier(html)).map((r) => [r.text[0], r.text[3]]), [['DH-2', '○Last seen running'], ['DH-3', '✕Failed']]);
  assert.equal(page.count(T0 + 3 * MIN + 1).count, 1);
  assert.deepEqual(tasks(show('state=running', 3 * MIN + 1)), ['DH-1']);
});

test('an unreadable report, damaged entries and a project without a report each get their own plain line', () => {
  const [bad, damaged] = [source('books'), source('shop', 'wsl')];
  const shop = project('shop', ['a']), garden = project('garden', ['g']), empty = project('empty');
  const { show } = panel([[bad, null], [damaged, report(damaged, [run('a', 'passed')], { warnings: ['journal-damage'] })]], [shop, garden, empty]);
  const html = show();
  assert.match(text(/<p class="unavailable">([\s\S]*?)<\/p>/.exec(html)[1]), /^The report of books on Windows is missing or cannot be used; check /);
  assert.doesNotMatch(html, /journal-damage|private/);
  const quiet = [...html.slice(html.lastIndexOf('</table>')).matchAll(/<p class="muted">([\s\S]*?)<\/p>/g)].map((m) => m[1]);
  assert.equal(quiet.length, 2, 'both lines stand below the lists');
  assert.match(text(quiet[0]), /shop on WSL.*without a note there, nothing needs doing/);
  assert.deepEqual(links(quiet[0]), ['/p/shop/workflows']);
  assert.match(text(quiet[1]), /garden/);
  assert.deepEqual(links(quiet[1]), ['/p/garden/workflows'], 'a project without runs of its own misses nothing');
});
