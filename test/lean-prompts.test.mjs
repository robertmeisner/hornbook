import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { builtNodes } from './built-nodes.mjs';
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

// A copy of the fixture project with `leanPrompts` and `providerProfiles` set when given and, when given, a workflow-models.yaml.
function project({ leanPrompts, models, providerProfiles } = {}) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'lean-'));
  fs.cpSync(FIXTURE, dir, { recursive: true });
  const m = readJson(path.join(dir, 'harness.json'));
  if (leanPrompts !== undefined) m.leanPrompts = leanPrompts;
  if (providerProfiles !== undefined) m.providerProfiles = providerProfiles;
  writeJson(path.join(dir, 'harness.json'), m);
  if (models !== undefined) writeFile(path.join(dir, 'workflow-models.yaml'), models);
  return dir;
}

// The rendered lines one node owns, by id.
function nodeText(text, id) {
  const { lines, owner } = parseNodes(text);
  return lines.filter((_, i) => owner[i]?.id === id).join('\n');
}

async function release(options) {
  const dir = project(options);
  return (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
}
const render = async (options) => read(path.join(await release(options), 'archon/hornbook/lean-flow/lean-flow.yaml'));

const MARKER = /\{\{(end-)?(full|lean)-only\}\}/;
const OPUS = 'default: claude/opus high\n';

test('a listed step on a frontier model renders its lean block; the shipped review keeps its gating lines and has no limit on tool calls', async () => {
  const text = await render({ leanPrompts: ['lean-flow.review'], models: OPUS });
  const review = nodeText(text, 'review');
  assert.match(review, /LEAN-TEXT/);
  assert.match(review, /^ *Tool-call budget: 7\b/m);
  assert.doesNotMatch(review, /FULL-TEXT/);
  assert.match(review, /Return the findings\./);
  assert.doesNotMatch(text, MARKER);

  const shipped = renderLeanBlocks(read(SHIPPED), 'hornbook-task.yaml', new Set(['review']));
  const lean = nodeText(shipped, 'review');
  assert.doesNotMatch(lean, /Tool-call budget/);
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

// DH-2827: the build step has a short form too, chosen by the step's own model and written into the release's record.
const MIXED = `${OPUS}hornbook-task.review: claude/sonnet high\n`;

test('a strong model builds from a clearly shorter instruction, and a review on a mid model keeps its full text', async () => {
  const [full, short, mixedFull, mixed] = await Promise.all([[false, OPUS], [true, OPUS], [false, MIXED], [true, MIXED]].map(([lean, models]) => builtNodes('hornbook-task', lean, models)));
  const saved = 1 - short.implement.length / full.implement.length;
  assert.ok(saved >= 0.15, `the short build step is ${(saved * 100).toFixed(1)} percent shorter`);
  assert.equal(mixed.implement, short.implement, 'the build follows its own model');
  for (const round of ['review-r1', 'review-r2', 'review-r3']) {
    assert.notEqual(short[round], full[round], `${round} is short on a frontier model`);
    assert.equal(mixed[round], mixedFull[round], `${round} on a mid model keeps its full text`);
  }
});

test('the short and the full build text differ only in the lean-code and the testing block', async () => {
  const opening = (skill) => `The \`${skill}\` skill follows`;
  // The text of a build step without the two blocks, and the blocks themselves. Each ends where the next skill opens.
  const cut = (text) => {
    const at = ['ponytail', 'hb-engineering', 'hb-testing', 'hb-project-shape'].map((skill) => text.indexOf(opening(skill)));
    assert.ok(at[0] > 0 && at.every((n, i) => i === 0 || n > at[i - 1]), `the four skills follow in order: ${at}`);
    return { rest: [text.slice(0, at[0]), text.slice(at[1], at[2]), text.slice(at[3])], blocks: [text.slice(at[0], at[1]), text.slice(at[2], at[3])] };
  };
  const [full, short] = (await Promise.all([builtNodes('hornbook-task'), builtNodes('hornbook-task', true)])).map((nodes) => cut(nodes.implement));
  full.blocks.forEach((block, i) => assert.ok(short.blocks[i].length < block.length, `block ${i + 1} has a short form`));
  assert.deepEqual(short.rest, full.rest);
});

test('the release records the steps that got a short text, by default and for each profile, and a listed step without one as full', async () => {
  const recordOf = async (options) => readJson(path.join(await release(options), 'release.json')).shortSteps;
  const listed = ['lean-flow.review', 'lean-flow.other'];
  assert.deepEqual(await recordOf({ leanPrompts: listed, models: OPUS }), { default: { 'lean-flow': ['review'] } });
  assert.deepEqual(await recordOf({ models: OPUS }), { default: { 'lean-flow': [] } });
  const profile = (model) => ({ mapping: { default: `claude/${model} high` }, accounts: { claude: { claudeConfigDir: path.join(TEST_TMP, `account-${model}`) } } });
  const providerProfiles = { profiles: { strong: profile('opus'), middle: profile('sonnet') }, allowed: ['middle', 'strong'] };
  assert.deepEqual(await recordOf({ leanPrompts: listed, models: OPUS, providerProfiles }), {
    default: { 'lean-flow': ['review'] }, profiles: { middle: { 'lean-flow': [] }, strong: { 'lean-flow': ['review'] } },
  });
});
