import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// DH-1293: the hb ui text is one short line per view, so tasks about different views merge without a conflict.
const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const DOCS = {
  'docs/guide/runs.md': {
    lead: '`hb ui [--project <dir>]...',
    limit: 2500,
    views: ['Backlog', 'Board', 'Tasks', 'Connections', 'Documents', 'Improvements', 'Metrics', 'Decisions'],
    phrases: ['--legacy-console', '`/p/<project>/decisions`', '`ui-page.json`', '`keepOnSwitch`', '`X-Frame-Options: DENY`',
      '`src/ui-views.mjs`', 'one `git grep` of the pinned ledger revision', '`?focus=<id>`', '`/p/<project>/docs/<path>`',
      '`No lesson recorded yet`', '`/p/<project>/metrics/effort-ladder`', '`ui.menu`', '`/api/health`', '`N need you`',
      'All projects Overview at `/overview`', 'it stops only a console it started itself'],
  },
  'docs/readme-reference.md': {
    lead: '`hb ui [--project <dir>]...',
    limit: 2500,
    views: ['Backlog', 'Connections', 'Workflows', 'Documents', 'Improvements', 'Metrics', 'Setup', 'Decisions'],
    phrases: ['--legacy-console', '`/p/<project>/decisions`', '`ui-page.json`', '`/p/<project>/setup`', '`X-Frame-Options: DENY`',
      '`/p/<project>/workflows/run/<run id>`', '`?focus=<id>`', '`/p/<project>/docs/<path>`', '`retrospective.json`',
      '`/p/<project>/metrics/effort-ladder`', '`ui.menu`', '`/api/health`', '`restart-required`', 'an additive field the Improvements view uses'],
  },
  'README.md': {
    lead: '`hb ui` opens one read-only page',
    limit: 700,
    // The README cuts one sentence at its clauses, which open with a verb, so a view is named in its bullet's lead clause.
    leadClause: true,
    views: ['Overview', 'Tasks', 'Board', 'Connections', 'Workflows', 'Documents', 'Improvements', 'Metrics', 'Setup', 'Decisions'],
    phrases: ['`/overview`', '`/p/<project>/tasks`', '`/p/<project>/board`', '`/p/<project>/connections`', '`1 blocker`',
      '`/p/<project>/docs`', '`pass rate a% -> b%`', '"being computed"', '`/p/<project>/setup`', 'decisions are still made in the chat',
      "one link to Archon's console for controls", 'It never changes a task, claim or ledger.'],
  },
};

// The hb ui item: its lead line and the nested bullets directly under it.
function item(file) {
  const lines = read(file).split('\n');
  const at = lines.findIndex((line) => line.replace(/^- /, '').startsWith(DOCS[file].lead));
  assert.notEqual(at, -1, `${file} has no hb ui item`);
  let end = at + 1;
  while (end < lines.length && /^ {2,}- /.test(lines[end])) end += 1;
  return { lead: lines[at], nested: lines.slice(at + 1, end) };
}

test('the hb ui text is one short line per view', () => {
  for (const [file, { limit }] of Object.entries(DOCS)) {
    const { lead, nested } = item(file);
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

test('the delivery guidance states the one-section-per-feature rule', () => {
  const rule = 'ocumentation that many tasks extend keeps one paragraph, list item or section per feature, never one long line';
  assert.ok(read('components/delivery/skills/hb-delivery/coordinator-playbook.md').includes(`d${rule}`));
  const parallel = read('docs/guide/parallel.md').split('\n').find((line) => line.startsWith('- **Conflicts in long lines:**'));
  assert.ok(parallel, 'docs/guide/parallel.md has no Conflicts in long lines bullet');
  assert.match(parallel, new RegExp(`[Dd]${rule}`));
});
