// DH-549: a workflow step whose work is light names its own default effort with hb_effort; the groom synthesis does.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { applyModels, parseModels, readModelSet, resolveModels } from '../src/models.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/models');
process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));

const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const ARCHON = { provider: 'claude', model: 'opus', effort: 'max' };
// The fixture workflow with a hint on its plan step.
const hinted = (level) => read(path.join(FIXTURE, 'workflows/fixture-flow/fixture-flow.yaml')).replace('  - id: plan\n', `  - id: plan\n    hb_effort: ${level}\n`);
const resolve = (mapping, text = hinted('low')) => resolveModels(parseModels(mapping, 'test'), { 'fixture-flow': text }, ARCHON, ['claude', 'codex'])['fixture-flow'];

test('a hint stands in for archon.effort, and an effort in the mapping wins over it', () => {
  const plain = resolve('default: claude/opus\n');
  assert.equal(plain.plan.effort, 'low');
  assert.equal(plain.review.effort, 'max', 'a step without a hint keeps archon.effort');
  assert.equal(resolve('default: claude/opus max\n').plan.effort, 'max');
  assert.equal(resolve('default: claude/opus\nplan: claude/opus xhigh\n').plan.effort, 'xhigh');
  assert.throws(() => resolve('default: claude/opus\n', hinted('tiny')), { message: 'fixture-flow: node plan has hb_effort tiny; use one of low, medium, high, xhigh, max' });
});

test('the rendered step carries the effort and no hint line, with a mapping and without one', async () => {
  const text = hinted('low');
  const rendered = applyModels(text, resolve('default: claude/opus\n'), 'claude');
  assert.doesNotMatch(rendered, /hb_effort/);
  assert.match(rendered, /^  - id: plan\n    provider: claude\n    model: "opus"\n    effort: low\n    depends_on: \[start\]$/m);

  // A project without a mapping: the hint becomes the step's own effort line.
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'effort-'));
  fs.cpSync(FIXTURE, dir, { recursive: true, filter: (src) => path.resolve(src) !== path.join(FIXTURE, 'golden') });
  fs.writeFileSync(path.join(dir, 'workflows/fixture-flow/fixture-flow.yaml'), text);
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  const flow = read(path.join(built.dir, 'archon/hornbook/fixture-flow/fixture-flow.yaml'));
  assert.doesNotMatch(flow, /hb_effort/);
  assert.match(flow, /^  - id: plan\n    effort: low\n    depends_on: \[start\]$/m);

  // The same check as with a mapping: a value that is no effort never reaches the rendered effort line.
  fs.writeFileSync(path.join(dir, 'workflows/fixture-flow/fixture-flow.yaml'), hinted('tiny'));
  await assert.rejects(buildRelease(dir, { outDir: path.join(dir, 'out2') }), { message: 'fixture-flow: node plan has hb_effort tiny; use one of low, medium, high, xhigh, max' });
});

test('the groom synthesis runs at medium under a set that names no effort', () => {
  const dir = path.join(REPO, 'components/workflows');
  const workflows = Object.fromEntries(fs.readdirSync(dir).filter((w) => fs.existsSync(path.join(dir, w, `${w}.yaml`))).map((w) => [w, read(path.join(dir, w, `${w}.yaml`))]));
  const groom = resolveModels(readModelSet('deepseek-only'), workflows, ARCHON, ['claude', 'codex'])['hornbook-groom'];
  assert.equal(groom.synthesize.effort, 'medium');
  for (const step of ['draft', 'grill-structure', 'grill-risk']) assert.equal(groom[step].effort, 'max', step);
});
