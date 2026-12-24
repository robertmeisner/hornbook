// DH-1463: the hb ui manual's pages for Overview, Tasks, Decisions, Documents and Help, and the "How this works" links
// those views carry. The pages test reads the Markdown shipped under docs/guide/manual/; the links test serves one real
// fixture project (a task with criteria, an open question, an open finding and review advice, one decision and one
// committed document) through the page, with a fake console, and follows every link to the manual page it names.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, setup, task, taskPath } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { boxFor, install, optionsFor, output, pageUrl, readAt, startUi } from './ui-page-helpers.mjs';
import { MANUAL_DIR } from '../src/ui-manual.mjs';

const PAGES = ['overview', 'tasks', 'decisions', 'documents', 'help'];
const PARTS = ['What it shows', 'The rule', 'How to use it'];

test('each view page has a section per panel, each with what it shows, the rule and how to use it', () => {
  for (const page of PAGES) {
    const file = path.join(MANUAL_DIR, `${page}.md`);
    assert.ok(fs.existsSync(file), `docs/guide/manual/${page}.md exists`);
    const sections = fs.readFileSync(file, 'utf8').split(/^## /m).slice(1);
    assert.ok(sections.length, `${page}.md has a section per panel`);
    for (const section of sections) {
      const head = section.slice(0, section.indexOf('\n')).trim();
      const parts = section.split(/^### /m).slice(1).map((p) => ({ head: p.slice(0, p.indexOf('\n')).trim(), body: p.slice(p.indexOf('\n')) }));
      assert.deepEqual(parts.map((p) => p.head), PARTS, `${page}.md "${head}" has the three parts in order`);
      for (const p of parts) assert.match(p.body, /[A-Za-z][^.]*\.(\s|$)/, `${page}.md "${head}" has a sentence under "${p.head}"`);
    }
  }
});

const page = (name) => fs.readFileSync(path.join(MANUAL_DIR, `${name}.md`), 'utf8');
// A page's text as read: links and code marks reduced to their words.
const plain = (md) => md.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '').replace(/\s+/g, ' ').trim();

// DH-2880: a chapter opens with what it is about, then short points.
test('Documents, Decisions, Improvements, Help and the index open with two or three plain sentences and hold no long paragraph', () => {
  for (const name of ['index', 'documents', 'decisions', 'improvements', 'help']) {
    const text = page(name);
    const [, opening] = /^# [^\n]+\n([\s\S]*?)^## /m.exec(text);
    const lead = plain(opening.trim().split(/\n\s*\n/)[0]);
    const sentences = lead.split(/(?<=[.!?])\s+(?=[A-Z])/).filter(Boolean);
    assert.ok(sentences.length === 2 || sentences.length === 3, `${name}: its first paragraph has two or three sentences: ${lead}`);
    assert.doesNotMatch(opening.split(/\n\s*\n/).filter((p) => p.trim())[0], /\/p\/|https?:|`/, `${name}: without an address or code`);
    // A paragraph is a run of lines between blank lines; each point of a list is one of its own.
    for (const part of text.replace(/^[-*] |^\d+\. /gm, '\n$&').split(/\n\s*\n/)) {
      const words = plain(part).split(' ').length;
      assert.ok(words <= 80, `${name}: a paragraph of ${words} words: ${plain(part).slice(0, 80)}`);
    }
  }
});

test('the glossary says what a landing and a recheck are, linked to the words they use', () => {
  const entry = (name) => new RegExp(`^## ${name}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(page('glossary'))[1];
  const landing = plain(entry('Landing')), recheck = plain(entry('Recheck'));
  assert.match(landing, /one or more finished tasks/, landing);
  assert.match(landing, /checks them (?:together )?once/, landing);
  assert.doesNotMatch(landing, /one task at a time/, landing);
  for (const word of ['recheck', 'acceptance']) assert.ok(entry('Landing').includes(`](#${word})`), `Landing links ${word}`);
  assert.match(recheck, /landing[^.]*when[^.]*merge changed the reviewed patch/, recheck);
  assert.match(entry('Recheck'), /\[[^\]]+\]\(#landing\)/, 'Recheck links Landing');
  assert.match(entry('Recheck'), /\[[^\]]+\]\(#review\)/, 'Recheck links Review');
});

// DH-1 has criteria, an open question, a blocker finding (open) and a should finding (advice); one decision is recorded
// and docs/guide.md is committed.
function fixture() {
  const p = setup(1);
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'ui-manual-work-'));
  const put = (name, value) => { fs.writeFileSync(path.join(dir, name), value); return path.join(dir, name); };
  task(p.project, ['record', 'DH-1', 'grill', '--file', put('g.json', JSON.stringify({ findings: [{ id: 'F1', severity: 'blocker', text: 'Open finding.' }, { id: 'F2', severity: 'should', text: 'Advice.' }] }))], { as: 'claude:reviewer' });
  const file = taskPath(p.project, 'DH-1');
  fs.writeFileSync(file, `${fs.readFileSync(file, 'utf8').trimEnd()}\n\n## Open Questions\n\n<!-- SECTION:HB_QUESTIONS:BEGIN -->\n- [ ] Which way?\n<!-- SECTION:HB_QUESTIONS:END -->\n`);
  task(p.project, ['save', 'DH-1', '--json'], { as: 'claude:coord' });
  task(p.project, ['decision', 'record', '--title', 'A choice', '--context', put('c.txt', 'Context.'), '--decision', put('d.txt', 'Use it.')], { as: 'claude:coord' });
  fs.mkdirSync(path.join(p.project, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(p.project, 'docs', 'guide.md'), '# Guide\n\nThe guide.\n');
  git(p.project, 'add', 'docs/guide.md');
  git(p.project, 'commit', '-qm', 'docs');
  return p;
}

// Every "How this works" link of a body as `page#anchor`, and the one that sits right after `after` (an end tag).
const links = (html) => [...html.matchAll(/<a class="how-link" href="\/p\/shop\/manual\/([^"#]+)(?:#([^"]*))?" aria-label="How this works" title="How this works">\?<\/a>/g)].map((m) => `${m[1]}#${m[2] ?? ''}`);
const after = (html, close) => {
  const m = new RegExp(`${close}\\s*<a class="how-link" href="/p/shop/manual/([^"#]+)(?:#([^"]*))?" aria-label="How this works" title="How this works">\\?</a>`).exec(html);
  return m && `${m[1]}#${m[2] ?? ''}`;
};

test('Overview, Tasks, a task, Decisions, a decision, Documents and Help link their title and panels to existing manual sections', async (t) => {
  const shop = install(fixture(), { name: 'shop' });
  const out = output();
  startUi(t, [shop], optionsFor(boxFor('manual-work'), out, { signals: new EventEmitter() }));
  const url = await pageUrl(out);
  const at = (route) => readAt(new URL(route, url).toString());
  const decision = /href="\/p\/shop\/decision\/([^"]+)"/.exec(await at('/p/shop/decisions'))?.[1];
  assert.ok(decision, 'the fixture decision is listed');
  // [address, the title's closing tag, the title link, the panels' [heading, link]]
  const views = [
    ['/p/shop/overview', '<h1>Overview</h1>', 'overview#overview', [['Needs you', 'overview#needs-you'], ['Running now', 'overview#running-now'], ['Done, last 24 hours <span class="badge">0</span>', 'overview#done-last-24-hours'], ['Quality and cost', 'overview#quality-and-cost']]],
    ['/p/shop/tasks?layout=board', '<h1>Tasks</h1>', 'tasks#stage-columns', []],
    ['/p/shop/tasks', '<h1>Tasks</h1>', 'connections#the-links-diagram', []],
    ['/p/shop/task/DH-1', '<h2 class="pane-title"[^>]*>DH-1 Task 1</h2>', 'tasks#a-tasks-page', [['Description', 'tasks#description'], ['Open questions', 'tasks#open-questions'], ['Acceptance criteria', 'tasks#acceptance-criteria'], ['Open findings', 'tasks#open-findings'], ['Review advice', 'tasks#review-advice'], ['History', 'tasks#history']]],
    // DH-1728: the Decisions page keeps one How this works link, on its title.
    ['/p/shop/decisions', '<h1>Decisions</h1>', 'decisions#decisions', []],
    [`/p/shop/decision/${decision}`, '<h1>A choice</h1>', 'decisions#a-decision', []],
    ['/p/shop/docs', '<h1>Documents <span class="badge">1</span></h1>', 'documents#the-index', []],
    ['/p/shop/docs?q=guide', '<h1>Documents <span class="badge">1</span></h1>', 'documents#search', []],
    ['/p/shop/docs/docs/guide.md', '<p class="crumb"><a href="/p/shop/docs">Documents</a> / docs/guide.md', 'documents#a-document', []],
    ['/p/shop/help', '<h1>Help</h1>', 'help#the-help-view', []],
  ];
  const manual = new Map();
  for (const [address, title, titleLink, panels] of views) {
    const body = await at(address);
    assert.equal(after(body, title), titleLink, `${address}: the title carries its "How this works" link`);
    for (const [heading, link] of panels) assert.equal(after(body, `<h2>${heading}</h2>`), link, `${address}: ${heading} carries its "How this works" link`);
    for (const link of links(body)) {
      const [page, anchor] = link.split('#');
      if (!manual.has(page)) manual.set(page, await at(`/p/shop/manual/${page}`));
      assert.ok(manual.get(page).includes(`id="${anchor}"`), `${address}: ${link} names a heading of the manual page ${page}`);
    }
  }
});
