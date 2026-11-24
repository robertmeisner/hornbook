// The sonnet-only model set: every AI step on Claude Sonnet at high effort through Claude Code.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { loadManifest } from '../src/manifest.mjs';
import { readModelSet, resolveModels } from '../src/models.mjs';
import { guideText } from './guide-text.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const dir = path.join(REPO, 'components/workflows');
const workflows = Object.fromEntries(fs.readdirSync(dir).filter((w) => fs.existsSync(path.join(dir, w, `${w}.yaml`)))
  .map((w) => [w, fs.readFileSync(path.join(dir, w, `${w}.yaml`), 'utf8')]));
const AGENTS = ['claude', 'codex'];
const archon = (effort) => ({ provider: 'claude', model: 'sonnet', effort });

test('sonnet-only puts every AI step of the shipped workflows on claude/sonnet at high effort', () => {
  const models = resolveModels(readModelSet('sonnet-only'), workflows, archon('high'), AGENTS);
  const picks = Object.entries(models).flatMap(([w, nodes]) => Object.entries(nodes).map(([n, pick]) => [`${w}.${n}`, pick]));
  assert.ok(picks.some(([step]) => step === 'hornbook-task.implement'));
  assert.ok(picks.some(([step]) => step === 'hornbook-groom.draft'));
  for (const [step, pick] of picks) assert.deepEqual(pick, { provider: 'claude', model: 'sonnet', effort: 'high' }, step);
});

test('a project whose archon.effort is not high is refused, naming the loop step, the set and both efforts', () => {
  assert.throws(() => resolveModels(readModelSet('sonnet-only'), workflows, archon('max'), AGENTS),
    /hornbook-task: node \S+ is a loop node and Archon ignores node effort there; model set sonnet-only:2: default asks for effort high but the manifest's archon\.effort is max/);
});

test("this repository's own model set resolves with its own archon settings", () => {
  const manifest = loadManifest(REPO);
  assert.ok(manifest.modelSet, 'harness.json names no modelSet, so there is nothing to resolve');
  resolveModels(readModelSet(manifest.modelSet), workflows, manifest.archon, manifest.agents);
});

test("hb brief has implement guidance for this repository's own configuration, and it claims no measurement it lacks", () => {
  const manifest = loadManifest(REPO);
  const mapped = manifest.modelSet && resolveModels(readModelSet(manifest.modelSet), workflows, manifest.archon, manifest.agents)['hornbook-task'].implement;
  const pick = mapped ?? manifest.archon;
  const { entries } = JSON.parse(fs.readFileSync(path.join(REPO, 'docs/model-guidance.json'), 'utf8'));
  const own = entries.filter((e) => e.step === 'hornbook-task.implement' && ['provider', 'model', 'effort'].every((k) => e[k] === pick[k]));
  assert.equal(own.length, 1, `${pick.provider}/${pick.model} ${pick.effort}`);
  const sonnet = entries.find((e) => e.provider === 'claude' && e.model === 'sonnet' && e.effort === 'high');
  assert.match(sonnet.observation, /^No build has run on this configuration yet\./);
  assert.match(sonnet.recommendation, /^Not measured: /);
});

test('the guide and the README describe sonnet-only', () => {
  for (const f of ['docs/guide.md', 'docs/readme-reference.md']) {
    const text = (f === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(REPO, f), 'utf8')).replace(/\s+/g, ' ');
    for (const phrase of [/`sonnet-only`/, /`claude\/sonnet` at high effort/, /signed in/, /`archon\.effort`[^.]*`high`|`high`[^.]*`archon\.effort`/]) assert.match(text, phrase, `${f}: ${phrase}`);
  }
});
