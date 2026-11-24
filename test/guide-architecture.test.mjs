// The guide's architecture diagram must name every component and workflow directory, label every arrow,
// and have a sentence for every box, so it cannot go stale when a directory is added or renamed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { guideText } from './guide-text.mjs';

const root = path.join(import.meta.dirname, '..');
const guide = guideText();
const dirs = (rel) => fs.readdirSync(path.join(root, rel), { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name);
const FENCE = /^```mermaid\r?\n([\s\S]*?)^```[ \t]*$/gm;
const ARROW = /(?:-->|-\.->|==>|---)/;

// First line of every box label and subgraph title: where a piece is named. Edge labels are not looked at,
// and `hb/backlog` does not name the backlog component.
function headings(diagram) {
  const out = [];
  for (const m of diagram.matchAll(/^\s*(?:subgraph\s+)?\w+\s*\["([^"]*)"\]/gm)) out.push(m[1].split('<br/>')[0]);
  return out;
}
const names = (heading, name) => new RegExp(`(?<![\\w/-])${name}(?![\\w/-])`).test(heading);

// Every problem in a guide text; an empty list passes.
function problems(text, componentDirs, workflowDirs) {
  const blocks = [...text.matchAll(FENCE)];
  if (blocks.length !== 1) return [`expected exactly one mermaid block, found ${blocks.length}`];
  const out = [];
  const diagram = blocks[0][1];
  const heads = headings(diagram);
  for (const n of [...componentDirs, ...workflowDirs]) {
    if (!heads.some((h) => names(h, n))) out.push(`no box is named ${n}`);
  }
  for (const line of diagram.split(/\r?\n/)) {
    if (ARROW.test(line) && !/\|"[^"|]+"\|/.test(line)) out.push(`arrow without a label: ${line.trim()}`);
  }
  const prose = text.slice(blocks[0].index + blocks[0][0].length).split(/^#{2,3} /m)[0];
  for (const h of heads) {
    if (!new RegExp(`\\*\\*${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:?\\*\\*`).test(prose)) out.push(`no sentence for ${h}`);
  }
  if (text.includes('hb build ──► release')) out.push('the old ASCII sketch is still there');
  return out;
}

const real = [dirs('components'), dirs('components/workflows')];
const withoutLine = (text, start) => text.split('\n').filter((l) => !l.trimStart().startsWith(start)).join('\n');

test('the real guide has a complete, labelled diagram with a sentence per box', () => {
  assert.deepEqual(problems(guide, ...real), []);
  assert.ok(real[0].length >= 7 && real[1].length >= 6, 'the directory lists were read');
});

test('a component box whose name still occurs elsewhere in the diagram fails', () => {
  // `backlog` stays in the ledger box `hb/backlog` and in edge labels; neither names the component.
  const found = problems(withoutLine(guide, 'backlog["'), ...real);
  assert.ok(found.includes('no box is named backlog'), found.join('\n'));
});

test('a missing workflow box fails', () => {
  const found = problems(withoutLine(guide, 'groom["'), ...real);
  assert.ok(found.includes('no box is named hornbook-groom'), found.join('\n'));
});

test('a directory the diagram does not know fails', () => {
  assert.deepEqual(problems(guide, [...real[0], 'new-part'], real[1]), ['no box is named new-part']);
});

test('an unlabelled arrow fails', () => {
  const found = problems(guide.replace('core -->|"loads the policy into"| claude', 'core --> claude'), ...real);
  assert.deepEqual(found, ['arrow without a label: core --> claude']);
});

test('a second mermaid block or the old sketch fails', () => {
  assert.match(problems(`${guide}\n\`\`\`mermaid\nflowchart TD\n\`\`\`\n`, ...real)[0], /found 2/);
  assert.deepEqual(problems(guide.replace('## How it works', '## How it works\n\ncomponents ──► hb build ──► release'), ...real), ['the old ASCII sketch is still there']);
});

test('a box without a sentence fails', () => {
  assert.deepEqual(problems(guide.replace('- **hb-shell-guard:**', '- hb-shell-guard'), ...real), ['no sentence for hb-shell-guard']);
});
