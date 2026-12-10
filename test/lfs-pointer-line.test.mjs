import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { parseNodes } from '../src/models.mjs';
import { walk, writeJson } from '../src/util.mjs';
import { skillsComponent } from './skill-fixtures.mjs';

process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));
const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);
const LINE = '- Git LFS pointers:';

// One project per setting, built once and shared by the cases below; `lfs` undefined leaves the key out.
const builds = {};
function release(lfs) {
  const key = JSON.stringify(lfs ?? null);
  return (builds[key] ??= (async () => {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-lfs-line-'));
    writeJson(path.join(dir, 'harness.json'), {
      name: 'lfs-line', version: '1.0.0', agents: ['claude', 'codex'],
      archon: { provider: 'claude', model: 'opus', effort: 'high', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'hb-project-shape'] },
      ...(lfs !== undefined && { lfs }),
      components: {
        policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
        'read-guard': { kind: 'plugin', source: { type: 'local', path: components('hb-read-guard') } },
        skills: skillsComponent(path.join(dir, 'skills')),
        workflows: { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'hornbook-task'] },
      },
    });
    return (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
  })());
}
const read = (rel, f) => fs.readFileSync(path.join(rel, f), 'utf8').replace(/\r\n/g, '\n');
const pointerLines = (text) => text.split('\n').filter((l) => l.startsWith(LINE));

// The text of every rendered node whose id is `id` or one of its unrolled rounds (`id-r1`, ...).
function nodeTexts(text, id) {
  const { lines, nodes, owner } = parseNodes(text);
  const ids = nodes.map((n) => n.id).filter((n) => n === id || new RegExp(`^${id}-r\\d+$`).test(n));
  assert.ok(ids.length, `node ${id} is rendered`);
  return ids.map((n) => [n, lines.filter((_, i) => owner[i]?.id === n).join('\n')]);
}

test('a pointers release names the line', async () => {
  const lines = pointerLines(read(await release({ runs: 'pointers' }), 'policy.md'));
  assert.equal(lines.length, 1, 'one Git LFS pointers line');
  for (const want of ['version https://git-lfs.github.com/spec/v1', 'checkSetup', 'git lfs checkout']) assert.ok(lines[0].includes(want), want);
});

test('the build and review steps carry it', async () => {
  const rel = await release({ runs: 'pointers' });
  const [line] = pointerLines(read(rel, 'policy.md'));
  const task = read(rel, 'archon/hornbook/hornbook-task/hornbook-task.yaml');
  for (const id of ['implement', 'implement-continue', 'fix']) {
    for (const [n, body] of nodeTexts(task, id)) assert.ok(body.includes(line), `hornbook-task ${n}`);
  }
  for (const [n, body] of nodeTexts(task, 'review')) {
    const system = body.split('\n').find((l) => l.trimStart().startsWith('systemPrompt:'));
    assert.ok(system?.includes(line.slice(2)), `hornbook-task ${n} systemPrompt`);
  }
});

test('ordinary releases are unchanged', async () => {
  const absent = await release(undefined);
  const content = await release({ runs: 'content' });
  assert.equal(read(content, 'policy.md'), read(absent, 'policy.md'));
  // The provenance line carries a digest that covers the lock fingerprint, so it is masked as in design-references.test.mjs.
  const masked = (r, f) => read(r, f).replace(/(gate\.mjs verify \S+) [0-9a-f]{64}/g, '$1 <digest>');
  const yamls = (r) => walk(path.join(r, 'archon/hornbook')).filter((f) => f.endsWith('.yaml')).sort();
  assert.deepEqual(yamls(content), yamls(absent));
  assert.ok(yamls(absent).length >= 1);
  for (const f of yamls(absent)) assert.equal(masked(content, `archon/hornbook/${f}`), masked(absent, `archon/hornbook/${f}`), f);
  for (const r of [absent, content]) {
    assert.ok(!read(r, 'policy.md').includes('Git LFS pointers:'));
    for (const f of yamls(r)) assert.ok(!read(r, `archon/hornbook/${f}`).includes('Git LFS pointers:'), f);
  }
});
