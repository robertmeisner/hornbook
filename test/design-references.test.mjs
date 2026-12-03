import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { parseNodes } from '../src/models.mjs';
import { walk, writeJson } from '../src/util.mjs';
import { skillsComponent } from './skill-fixtures.mjs';

process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));
const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);
const local = (p) => ({ kind: 'plugin', source: { type: 'local', path: p } });
const FRAMES = 'node .claude/skills/hb-read-guard/skills/hb-frames/frames.mjs';
const WORKFLOWS = ['hornbook-groom', 'hornbook-task'];

// One project folder per case; `write` rewrites its manifest, so two builds can share one tree.
function project() {
  return fs.mkdtempSync(path.join(TEST_TMP, 'hb-design-'));
}
function write(dir, { refs, guard = true, agents = ['claude', 'codex'], workflows = true } = {}) {
  writeJson(path.join(dir, 'harness.json'), {
    name: 'design', version: '1.0.0', agents,
    archon: { provider: 'claude', model: 'opus', effort: 'high', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'hb-project-shape'] },
    ...(refs !== undefined && { designReferences: refs }),
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
      'read-guard': { ...local(components('hb-read-guard')), ...(!guard && { enabled: false }) },
      ...(workflows && {
        skills: skillsComponent(path.join(dir, 'skills')),
        workflows: { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', ...WORKFLOWS] },
      }),
    },
  });
  return dir;
}
const build = async (dir, out) => (await buildRelease(dir, { outDir: path.join(dir, out) })).dir;
const read = (rel, f) => fs.readFileSync(path.join(rel, f), 'utf8').replace(/\r\n/g, '\n');
const rendered = (rel, w) => read(rel, `archon/hornbook/${w}/${w}.yaml`);
const designLine = (text) => text.split('\n').find((l) => l.includes('Design references:'));

// The text of every rendered node whose id is `id` or one of its unrolled rounds (`id-r1`, ...).
function nodeTexts(text, id) {
  const { lines, nodes, owner } = parseNodes(text);
  const ids = nodes.map((n) => n.id).filter((n) => n === id || new RegExp(`^${id}-r\\d+$`).test(n));
  assert.ok(ids.length, `node ${id} is rendered`);
  return ids.map((n) => [n, lines.filter((_, i) => owner[i]?.id === n).join('\n')]);
}

test('designReferences is validated', () => {
  const dir = project();
  const load = (refs) => {
    writeJson(path.join(dir, 'harness.json'), { name: 'design', version: '1.0.0', components: {}, designReferences: refs });
    return loadManifest(dir);
  };
  assert.deepEqual(load(['docs/mockups', '/abs/ui']).designReferences, ['docs/mockups', '/abs/ui']);
  for (const bad of ['docs', [''], [3], ['a$b'], ['a{{b'], ['a}}b']]) {
    assert.throws(() => load(bad), /designReferences/, JSON.stringify(bad));
  }
});

// Built once and read by the two tests below.
let withRefs;
const refsBuild = () => (withRefs ??= build(write(project(), { refs: ['/abs/ui'] }), 'out'));

test('the built text names the references', async () => {
  const rel = await refsBuild();
  const policy = read(rel, 'policy.md');
  for (const want of ['Design references:', '/abs/ui', FRAMES]) assert.ok(designLine(policy)?.includes(want), `policy.md: ${want}`);
  const task = rendered(rel, 'hornbook-task');
  for (const id of ['implement', 'implement-continue', 'fix']) {
    for (const [n, body] of nodeTexts(task, id)) {
      assert.ok(body.includes('Design references:') && body.includes('/abs/ui') && body.includes(FRAMES), `hornbook-task ${n}`);
    }
  }
  for (const [n, body] of nodeTexts(rendered(rel, 'hornbook-groom'), 'grill-risk')) {
    const system = body.split('\n').find((l) => l.trimStart().startsWith('systemPrompt:'));
    assert.ok(system?.includes('Design references:') && system.includes('/abs/ui') && system.includes(FRAMES), `hornbook-groom ${n}`);
  }
});

test('no references, no change', async () => {
  const dir = project();
  const absent = await build(write(dir, {}), 'out-absent');
  const empty = await build(write(dir, { refs: [] }), 'out-empty');
  assert.equal(read(empty, 'policy.md'), read(absent, 'policy.md'));
  // The provenance line carries a digest that covers the lock fingerprint, so it is masked as in workflow-plugins.test.mjs.
  const masked = (r, f) => read(r, f).replace(/(gate\.mjs verify \S+) [0-9a-f]{64}/g, '$1 <digest>');
  const yamls = (r) => walk(path.join(r, 'archon/hornbook')).filter((f) => f.endsWith('.yaml')).sort();
  assert.deepEqual(yamls(empty), yamls(absent));
  assert.ok(yamls(absent).length >= WORKFLOWS.length);
  for (const f of yamls(absent)) assert.equal(masked(empty, `archon/hornbook/${f}`), masked(absent, `archon/hornbook/${f}`), f);
  for (const r of [absent, empty]) {
    assert.ok(!read(r, 'policy.md').includes('Design references'));
    for (const f of yamls(r)) assert.ok(!read(r, `archon/hornbook/${f}`).includes('Design references'), f);
  }
});

test('with the guard component disabled', async () => {
  const enabled = await refsBuild();
  assert.ok(fs.existsSync(path.join(enabled, 'claude/hb-read-guard/skills/hb-frames/frames.mjs')));
  // The policy alone carries the line, so these builds leave the workflows out.
  const disabled = await build(write(project(), { refs: ['/abs/ui'], guard: false, workflows: false }), 'out');
  assert.ok(!fs.existsSync(path.join(disabled, 'claude/hb-read-guard')));
  // A Codex-only build ships no Claude plugin folder, so the frames command it would name does not exist there either.
  const codex = await build(write(project(), { refs: ['/abs/ui'], agents: ['codex'], workflows: false }), 'out');
  for (const [name, rel] of [['disabled', disabled], ['codex only', codex]]) {
    const line = designLine(read(rel, 'policy.md'));
    assert.ok(line?.includes('/abs/ui') && line.includes('Read'), `${name}: ${line}`);
    assert.ok(!line.includes('frames.mjs'), `${name}: ${line}`);
  }
});
