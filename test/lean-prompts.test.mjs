import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, renderLeanBlocks } from '../src/build.mjs';
import { validate } from '../src/manifest.mjs';
import { parseNodes } from '../src/models.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';

// DH-1429: `leanPrompts` renders a listed step's lean blocks only on a frontier-class model; every other render keeps the full text.
const FIXTURE = path.join(import.meta.dirname, 'fixtures/lean-prompts');
const SHIPPED = path.join(import.meta.dirname, '../components/workflows/hornbook-task/hornbook-task.yaml');
process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));
const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

// A copy of the fixture project with `leanPrompts` set when given and, when given, a workflow-models.yaml.
function project({ leanPrompts, models } = {}) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'lean-'));
  fs.cpSync(FIXTURE, dir, { recursive: true });
  const m = readJson(path.join(dir, 'harness.json'));
  if (leanPrompts !== undefined) m.leanPrompts = leanPrompts;
  writeJson(path.join(dir, 'harness.json'), m);
  if (models !== undefined) writeFile(path.join(dir, 'workflow-models.yaml'), models);
  return dir;
}

// The rendered lines one node owns, by id.
function nodeText(text, id) {
  const { lines, owner } = parseNodes(text);
  return lines.filter((_, i) => owner[i]?.id === id).join('\n');
}

async function render(options) {
  const dir = project(options);
  const rel = (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
  return read(path.join(rel, 'archon/hornbook/lean-flow/lean-flow.yaml'));
}

const MARKER = /\{\{(end-)?(full|lean)-only\}\}/;
const OPUS = 'default: claude/opus high\n';

test('a listed step on a frontier model renders its lean block and budget; the shipped review keeps its gating lines', async () => {
  const text = await render({ leanPrompts: ['lean-flow.review'], models: OPUS });
  const review = nodeText(text, 'review');
  assert.match(review, /LEAN-TEXT/);
  assert.match(review, /^ *Tool-call budget: 7\b/m);
  assert.doesNotMatch(review, /FULL-TEXT/);
  assert.match(review, /Return the findings\./);
  assert.doesNotMatch(text, MARKER);

  const shipped = renderLeanBlocks(read(SHIPPED), 'hornbook-task.yaml', new Set(['review']));
  const lean = nodeText(shipped, 'review');
  assert.match(lean, /^ *Tool-call budget: 40\b/m);
  for (const line of ['findings-ledger.json', 'reproduction.json', 'post-fix', 'Round-3 rule', 'coverage', 'message.md', 'run-input.json']) {
    assert.ok(lean.includes(line), `the lean review keeps ${line}`);
  }
  assert.ok(lean.length < nodeText(renderLeanBlocks(read(SHIPPED), 'hornbook-task.yaml'), 'review').length, 'the lean review is shorter');
  assert.doesNotMatch(shipped, MARKER);
});

test('the full block renders when leanPrompts is unset, the step is unlisted, its model is not frontier, or there is no mapping', async () => {
  const cases = {
    unset: { models: OPUS },
    unlisted: { leanPrompts: ['lean-flow.other'], models: OPUS },
    sonnet: { leanPrompts: ['lean-flow.review'], models: 'default: claude/sonnet high\n' },
    'no mapping': { leanPrompts: ['lean-flow.review'] },
  };
  for (const [name, options] of Object.entries(cases)) {
    const text = await render(options);
    const review = nodeText(text, 'review');
    assert.match(review, /FULL-TEXT/, name);
    assert.doesNotMatch(review, /LEAN-TEXT/, name);
    assert.doesNotMatch(text, /Tool-call budget/, name);
    assert.doesNotMatch(text, MARKER, name);
  }
  const shipped = nodeText(renderLeanBlocks(read(SHIPPED), 'hornbook-task.yaml'), 'review');
  assert.match(shipped, /Put leanness findings in advice only, never in blockers\./);
  assert.doesNotMatch(shipped, /Tool-call budget|-only\}\}/);
});

test('a non-array leanPrompts, an unknown step and an unmatched or nested marker are refused, naming them', async () => {
  const base = { name: 'x', version: '1.0.0', components: {} };
  assert.throws(() => validate({ ...base, leanPrompts: 'lean-flow.review' }), /leanPrompts must be an array/);
  assert.throws(() => validate({ ...base, leanPrompts: ['lean-flow.review', ''] }), /leanPrompts\[1\]/);
  validate({ ...base, leanPrompts: ['lean-flow.review'] });

  await assert.rejects(render({ leanPrompts: ['lean-flow.nope'], models: OPUS }), /leanPrompts: lean-flow\.nope names no AI node/);
  await assert.rejects(render({ leanPrompts: ['lean-flow.start'] }), /leanPrompts: lean-flow\.start names no AI node/);

  const node = (body) => `nodes:\n  - id: review\n    prompt: |\n${body.map((l) => `      ${l}`).join('\n')}\n`;
  assert.throws(() => renderLeanBlocks(node(['{{full-only}}', 'text']), 'f.yaml'), /f\.yaml: line 4: \{\{full-only\}\} has no \{\{end-full-only\}\}/);
  assert.throws(() => renderLeanBlocks(node(['text', '{{end-lean-only}}']), 'f.yaml'), /f\.yaml: review: line 5: \{\{end-lean-only\}\} has no open/);
  assert.throws(() => renderLeanBlocks(node(['{{full-only}}', '{{end-lean-only}}']), 'f.yaml'), /has no open \{\{lean-only\}\}/);
  assert.throws(() => renderLeanBlocks(node(['{{full-only}}', '{{lean-only}}', '{{end-lean-only}}', '{{end-full-only}}']), 'f.yaml'), /markers do not nest/);
  assert.throws(() => renderLeanBlocks(node(['text {{lean-only}}']), 'f.yaml'), /must stand alone on its line/);
});
