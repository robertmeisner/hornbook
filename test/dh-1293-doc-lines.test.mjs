import { uiItem } from './changed-guides.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// DH-1293: the hb ui text is one short line per view, so tasks about different views merge without a conflict. DH-1440
// folded Board and Backlog into Tasks, so neither has a line of its own.
const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const DOCS = {
  'docs/guide/runs.md': {
    // DH-1433: the view text moved to one guide page per view; runs.md keeps the page-wide bullets.
    views: [],
    phrases: ['--legacy-console', '`ui-page.json`', '`keepOnSwitch`', '`X-Frame-Options: DENY`', '`src/ui-views.mjs`',
      '`ui.menu`', '`/api/health`', '`N need you`', 'Live of all projects at `/live`', '](ui-fun-mode.md)',
      'it stops only a console it started itself'],
  },
  // DH-1536: the README's feature list moved to docs/guide/features.md, its links rewritten to resolve from docs/guide/.
  'docs/guide/features.md': {
    // The feature list cuts one sentence at its clauses, which open with a verb, so a view is named in its bullet's lead clause.
    leadClause: true,
    views: ['Live', 'Tasks', 'Workflows', 'Documents', 'Improvements', 'Metrics', 'Setup', 'Decisions'],
    phrases: ['`/live`', '`/p/<project>/tasks`', '`/p/<project>/task/<id>`', '`?links=1`',
      '`/p/<project>/docs`', '`/p/<project>/setup`', 'decisions are still made in the chat',
      "one link to Archon's console for controls", 'It never changes a task, claim or ledger.'],
  },
};

// DH-1433: each view's own guide page, with phrases from its text in the old runs.md list.
const PAGES = {
  // Live keeps the file name of its first name, Fun mode.
  'fun-mode': ['`/p/<project>/live`', 'what waits for a person', 'every finished task'],
  // DH-1442: the Connections page folded into the Tasks page's Links layout.
  tasks: ['`/p/<project>/tasks`', '`/p/<project>/task/<id>`', '`?layout=list`', 'gives as `stageSince`',
    '`?links=1`', '`/p/<project>/connections`', '`?focus=<id>`', 'highlights the whole path'],
  documents: ['`/p/<project>/docs/<path>`', '`hb task docs refresh`'],
  decisions: ['`/p/<project>/decisions`', 'decisions are still made in the chat'],
  workflows: ['The Workflows view shows one table', '\n## The Workflows view in hb ui\n', '\n## The run detail in hb ui\n', '**Artifacts**'],
  metrics: ['`/p/<project>/metrics`', 'The Metrics dashboard answers five questions', '`/p/<project>/metrics/effort-ladder`'],
  setup: ['`/p/<project>/setup`', '`hb outdated` stays separate'],
  improvements: ['`/p/<project>/improvements`', '`No lesson recorded yet`', '`/p/<project>/improvements/run/<run id>`'],
};
const VIEWS = Object.keys(PAGES);
const title = (view) => (view === 'fun-mode' ? 'Live' : view[0].toUpperCase() + view.slice(1));

function item(file) {
  const result = uiItem(file, read(file).split('\n'));
  assert.ok(result, `${file} has no hb ui item`);
  return result;
}

test('the hb ui text is one short line per view', () => {
  for (const file of Object.keys(DOCS)) {
    const { lead, nested, limit } = item(file);
    for (const line of [lead, ...nested]) {
      assert.ok(line.length <= limit, `${file}: a line of the hb ui item is ${line.length} characters, over ${limit}: ${line.slice(0, 80)}`);
    }
  }
});

test('each view has its own line', () => {
  for (const [file, { views, leadClause }] of Object.entries(DOCS)) {
    const bullets = item(file).nested.map((line) => line.replace(/^ +- /, ''));
    for (const view of views) {
      const starts = leadClause
        ? (text) => new RegExp(`\\b${view}\\b`).test(text.split('(')[0])
        : (text) => new RegExp(`^(?:(?:The|A|An) )?${view}\\b`).test(text);
      assert.ok(bullets.some(starts), `${file}: no nested hb ui bullet starts with the ${view} view`);
    }
  }
});

test('no sentence of the hb ui text is lost', () => {
  for (const [file, { phrases }] of Object.entries(DOCS)) {
    const { lead, nested } = item(file);
    const text = [lead, ...nested].join('\n');
    for (const phrase of phrases) assert.ok(text.includes(phrase), `${file}: the hb ui item lost ${phrase}`);
  }
});

test('each view has its own guide page with its text', () => {
  for (const [view, phrases] of Object.entries(PAGES)) {
    const file = `docs/guide/ui-${view}.md`;
    assert.ok(fs.existsSync(path.join(root, file)), `${file} exists`);
    const text = read(file);
    assert.equal(text.split('\n')[0], `# Hornbook guide: hb ui ${title(view)}${view === 'fun-mode' ? '' : ' view'}`, `${file} starts with its title line`);
    for (const phrase of phrases) assert.ok(text.includes(phrase), `${file} holds ${phrase}`);
  }
});

test("the features page's hb ui item names each view in one bullet that links its page", () => {
  const { lead, nested } = item('docs/guide/features.md');
  assert.match(lead, /own guide page/, 'the lead line points at the pages');
  for (const view of VIEWS) {
    const link = `](ui-${view}.md)`;
    const bullets = nested.filter((line) => line.includes(link));
    assert.equal(bullets.length, 1, `docs/guide/features.md: one hb ui bullet links ${link}`);
    const words = bullets[0].replace(/\[[^\]]*\]\([^)]*\)/g, '');
    assert.match(words, new RegExp(`\\b${title(view)}\\b`, 'i'), `docs/guide/features.md: the bullet linking ${link} names the ${title(view)} view`);
  }
});

test('the hb ui item of runs.md keeps no view bullet and links all eleven pages in one bullet', () => {
  const bullets = item('docs/guide/runs.md').nested.map((line) => line.replace(/^ +- /, ''));
  const named = new RegExp(`^(?:(?:The|A|An) )?(?:${VIEWS.map(title).join('|')})\\b`);
  assert.deepEqual(bullets.filter((text) => named.test(text)), [], 'no nested bullet starts with a view name');
  const linking = bullets.filter((text) => VIEWS.every((view) => text.includes(`](ui-${view}.md)`)));
  assert.equal(linking.length, 1, 'one bullet links all eleven pages');
});

test('the delivery guidance states the one-section-per-feature rule', () => {
  const rule = 'ocumentation that many tasks extend keeps one paragraph, list item or section per feature, never one long line';
  assert.ok(read('components/delivery/skills/hb-delivery/coordinator-playbook.md').includes(`d${rule}`));
  const parallel = read('docs/guide/parallel.md').split('\n').find((line) => line.startsWith('- **Conflicts in long lines:**'));
  assert.ok(parallel, 'docs/guide/parallel.md has no Conflicts in long lines bullet');
  assert.match(parallel, new RegExp(`[Dd]${rule}`));
});
