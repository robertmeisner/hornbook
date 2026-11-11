import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { sessionProblems, fastLaneSessionProblems } from '../src/archon.mjs';
import { buildRelease } from '../src/build.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { skillsComponent } from './skill-fixtures.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));

// --- sessionProblems ---

const node = (nodeId, sessionOrigin, sessionIds = [], state = 'completed') => ({ nodeId, state, sessionIds, ...(sessionOrigin && { execution: { binding: { sessionOrigin } } }) });
const SESSIONS = { 'review-r1': 'fresh', 'review-r2': { resume: 'review-r1' } };

test('sessionProblems: a run that started each session as declared has no problem', () => {
  assert.deepEqual(sessionProblems([node('review-r1', 'fresh', ['a']), node('review-r2', 'resumed', ['b'])], SESSIONS), []);
});

test('sessionProblems: a fresh node that resumed, a continued node that started fresh, and a reused session are mismatches', () => {
  assert.deepEqual(sessionProblems([node('review-r1', 'resumed', ['a']), node('review-r2', 'fresh', ['b'])], SESSIONS), [
    'session mismatch: review-r1 was resumed, expected fresh',
    'session mismatch: review-r2 was fresh, expected resumed from review-r1',
  ]);
  assert.deepEqual(sessionProblems([node('review-r1', 'fresh', ['a']), node('review-r2', 'resumed', ['a'])], SESSIONS), ['session mismatch: review-r2 reused the session of review-r1']);
  assert.deepEqual(sessionProblems([node('review-r1', 'fresh'), node('review-r2', 'resume-failed-cold')], SESSIONS), ['session mismatch: review-r2 was resume-failed-cold, expected resumed from review-r1']);
});

test('sessionProblems: a missing origin is unrecorded; nodes that did not complete or are not declared are ignored', () => {
  assert.deepEqual(sessionProblems([node('review-r1')], SESSIONS), ['session mismatch: review-r1 was unrecorded, expected fresh']);
  assert.deepEqual(sessionProblems([node('review-r1', 'resumed', [], 'failed'), node('review-r2', 'fresh', [], 'skipped'), node('plan', 'resumed')], SESSIONS), []);
  assert.deepEqual(sessionProblems([node('review-r1', 'resumed')], {}), []);
});

// --- model-mapping fallback ---

// A project building the real harness-task workflow, with an optional workflow-models.yaml.
function project(models) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'sessions-'));
  const components = (c) => path.join(REPO, 'components', c);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'claude', model: 'opus', effort: 'high', workflowSkills: ['ds-blueprint', 'ds-principles', 'ds-blast-radius', 'ponytail', 'hb-testing'] },
    components: {
      core: { kind: 'plugin', source: { type: 'local', path: components('core') } },
      policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: components('backlog') } },
      skills: skillsComponent(fs.mkdtempSync(path.join(TEST_TMP, 'skills-'))),
      workflows: { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'harness-task'] },
    },
  });
  if (models) writeFile(path.join(dir, 'workflow-models.yaml'), models);
  return dir;
}

const fixContexts = (rel) => {
  const yaml = fs.readFileSync(path.join(rel, 'archon/harness/harness-task/harness-task.yaml'), 'utf8');
  return [1, 2, 3].map((r) => yaml.match(new RegExp(`^  - id: fix-r${r}\\n[^]*?^    context: (.*)$`, 'm'))[1]);
};

test('a fix mapped to another provider, model or effort than implement starts fresh and is reported; a matching one resumes', async () => {
  for (const fix of ['codex/gpt-6.1-sol high', 'claude/sonnet high', 'claude/opus low']) {
    const built = await buildRelease(project(`default: claude/opus high\nharness-task.fix: ${fix}\n`), { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'o-')) });
    assert.deepEqual(fixContexts(built.dir), ['fresh', 'fresh', 'fresh'], fix);
    const fallbacks = { 'harness-task': [{ node: 'fix', source: 'implement' }] };
    assert.deepEqual(built.sessionFallbacks, fallbacks, fix);
    assert.deepEqual(readJson(path.join(built.dir, 'release.json')).sessionFallbacks, fallbacks, fix);
    assert.equal(readJson(path.join(built.dir, 'release.json')).sessions['harness-task']['fix-r1'], 'fresh');
  }
  for (const models of ['default: claude/opus high\nharness-task.fix: claude/opus high\n', undefined]) {
    const built = await buildRelease(project(models), { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'o-')) });
    assert.deepEqual(fixContexts(built.dir), Array(3).fill('{ resume: implement }'), String(models));
    assert.deepEqual(built.sessionFallbacks, {});
    assert.deepEqual(readJson(path.join(built.dir, 'release.json')).sessionFallbacks, {});
  }
});

test('hb build prints the session fallbacks, also when the build is unchanged', () => {
  const dir = project('default: claude/opus high\nharness-task.fix: codex/gpt-6.1-sol high\n');
  const env = { ...process.env, HB_HOME: process.env.HB_HOME };
  for (const unchanged of [false, true]) {
    const r = spawnSync(process.execPath, [path.join(REPO, 'bin/hb.mjs'), 'build', '--project', dir], { encoding: 'utf8', env, windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.unchanged, unchanged);
    assert.deepEqual(out.sessionFallbacks, { 'harness-task': [{ node: 'fix', source: 'implement' }] });
  }
});


test('fast lane requires a recorded reviewer session distinct from the implementer', () => {
  assert.deepEqual(fastLaneSessionProblems([node('implement', 'fresh', ['a']), node('review-r1', 'fresh', ['b'])]), []);
  assert.match(fastLaneSessionProblems([node('implement', 'fresh', ['a']), node('review-r1', 'fresh', ['a'])]).join(), /session/);
  assert.match(fastLaneSessionProblems([node('implement', 'fresh', []), node('review-r1', 'fresh', ['b'])]).join(), /session/);
});
