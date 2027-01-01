// DH-2821: without a word on the card or in the settings, a task's size follows the class of the model that builds by
// default, as the release records it; and a build of a large task on a weaker model says so and goes on.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setField } from '../components/backlog/lib/format.mjs';
import { buildRelease } from '../src/build.mjs';
import { statePath } from '../src/names.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { git, run, setup, task, taskPath } from './backlog-helpers.mjs';
import { ID, startBuild } from './stub-launch.mjs';
import { TEST_TMP } from './temp-root.mjs';
process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));

const PO = 'human:robert';
const sizeLine = (project) => task(project, ['brief']).split('\n').find((l) => l.includes('task size:'))?.trim() ?? '';
// Makes `release` the active one of `project`.
const activate = (project, release) => {
  writeJson(statePath(project, 'active.json'), { release: release.id });
  writeJson(statePath(project, 'releases', release.id, 'release.json'), release);
};
const built = (model, cls) => ({ id: 'rel-1', buildModels: { default: { model, class: cls } } });

test('without a setting the size follows the class of the model that builds by default', () => {
  const { project } = setup(1);
  for (const [release, start] of [
    [built('claude-opus-5-5', 'frontier'), 'task size: large (from claude-opus-5-5, the model that builds, class frontier); criteria 8,'],
    [built('claude-sonnet-5-5', 'mid'), 'task size: small (from claude-sonnet-5-5, the model that builds, class mid); criteria 5 '],
    [built('gpt-6.1-terra', 'light'), 'task size: small (from gpt-6.1-terra, the model that builds, class light); criteria 5 '],
    [built('some-model', 'unknown'), 'task size: small (from some-model, the model that builds, class unknown); criteria 5 '],
    [{ id: 'rel-1' }, "task size: small (hb's default); criteria 5 "],
  ]) {
    activate(project, release);
    assert.ok(sizeLine(project).startsWith(start), `${sizeLine(project)} / ${start}`);
  }
});

test('a linked worktree without a release reads the release of the main checkout', () => {
  const { project } = setup(1);
  activate(project, built('claude-opus-5-5', 'frontier'));
  const linked = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'linked-')), 'wt');
  git(project, 'worktree', 'add', '-q', '--detach', linked);
  assert.ok(!fs.existsSync(statePath(linked, 'releases')));
  assert.match(sizeLine(linked), /^task size: large \(from claude-opus-5-5/);
});

test('a checkout keeps to the release its active.json names, and says once when that one is nowhere', () => {
  const { project } = setup(1);
  const linked = path.join(fs.mkdtempSync(path.join(TEST_TMP, 'linked-')), 'wt');
  git(project, 'worktree', 'add', '-q', '--detach', linked);
  writeJson(statePath(linked, 'active.json'), { release: 'rel-1' });
  activate(project, built('claude-sonnet-5-5', 'mid'));
  activate(project, { ...built('claude-opus-5-5', 'frontier'), id: 'rel-2' });
  assert.match(sizeLine(linked), /^task size: small \(from claude-sonnet-5-5/, 'the release of the run, which lies in the main checkout');
  fs.rmSync(statePath(project, 'releases/rel-1'), { recursive: true });
  const { status, stdout, stderr } = run(linked, ['brief']);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /task size: small \(hb's default\)/);
  assert.equal(stderr.match(/release rel-1/g)?.length, 1, stderr);
});

test('the setting wins over the model and the card over both, and a write stores no word that came from the release', () => {
  const { project, remote } = setup(1);
  activate(project, built('claude-opus-5-5', 'frontier'));
  const size = () => task(project, ['show', 'DH-1', '--json']).aims.taskSize;
  assert.equal(size(), 'large');
  // A changed release is seen at once, also by a read that keeps its results.
  activate(project, built('claude-sonnet-5-5', 'mid'));
  assert.equal(size(), 'small');
  activate(project, built('claude-opus-5-5', 'frontier'));
  task(project, ['set', 'parallel.max', '4'], { as: PO });
  const stored = JSON.parse(git(remote, 'show', 'hb/backlog:hb.json'));
  assert.deepEqual([stored.parallel.max, stored.taskSize, stored.taskLimits, stored.maxRunChars], [4, undefined, undefined, undefined]);
  task(project, ['set', 'taskSize', 'small'], { as: PO });
  assert.equal(size(), 'small');
  assert.match(sizeLine(project), /^task size: small \(the setting taskSize\)/);
  fs.writeFileSync(taskPath(project, 'DH-1'), setField(fs.readFileSync(taskPath(project, 'DH-1'), 'utf8'), 'taskSize', 'large'));
  task(project, ['save', 'DH-1'], { as: 'claude:coord' });
  assert.equal(size(), 'large');
});

test('hb brief reads the record hb\'s own build writes: the model\'s class counts, not the profile\'s label, and modelClasses first', async () => {
  const profiles = {
    work: { mapping: { default: 'claude/sonnet high' }, modelClass: 'frontier', accounts: { claude: { claudeConfigDir: '~/accounts/work' } } },
  };
  for (const [modelClasses, word, cls] of [[undefined, 'small', 'mid'], [{ sonnet: 'frontier' }, 'large', 'frontier']]) {
    const source = fs.mkdtempSync(path.join(TEST_TMP, 'class-build-'));
    fs.cpSync(path.join(import.meta.dirname, 'fixtures/models'), source, { recursive: true });
    writeJson(path.join(source, 'harness.json'), { ...readJson(path.join(source, 'harness.json')), providerProfiles: { profiles, allowed: ['work'] }, ...(modelClasses && { modelClasses }) });
    const { dir } = await buildRelease(source, { outDir: path.join(source, 'out') });
    const { project } = setup(1);
    activate(project, readJson(path.join(dir, 'release.json')));
    assert.ok(sizeLine(project).startsWith(`task size: ${word} (from sonnet, the model that builds, class ${cls});`), sizeLine(project));
  }
});

test('a build of a large task on a mid or light model prints one sentence before the start and goes on', () => {
  const sentences = (taskSize, record) => startBuild({ aims: { taskSize }, buildModels: record && { default: record } }).said.filter((l) => l.includes('sized large'));
  for (const [model, cls] of [['claude-sonnet-5-5', 'mid'], ['gpt-6.1-terra', 'light']]) {
    const said = sentences('large', { model, class: cls });
    assert.equal(said.length, 1, cls);
    for (const part of [ID, model, `class ${cls}`, 'the build goes on']) assert.ok(said[0].includes(part), `${said[0]} / ${part}`);
    assert.deepEqual(sentences('small', { model, class: cls }), []);
  }
  assert.deepEqual(sentences('large', { model: 'claude-opus-5-5', class: 'frontier' }), []);
  assert.deepEqual(sentences('large', { model: 'some-model', class: 'unknown' }), []);
  assert.deepEqual(sentences('large', undefined), []);
});
