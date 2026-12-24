import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateReceipt } from '../components/backlog/lib/state.mjs';
import { guideText } from './guide-text.mjs';

const read = path => readFileSync(path, 'utf8');
test('coordinator references describe supported delivery and recovery', () => {
  const playbook = read('components/delivery/skills/hb-delivery/coordinator-playbook.md');
  const examples = read('components/delivery/skills/hb-delivery/receipt-examples.md');
  for (const text of ['hb deliver APP-1 --as', 'acceptance-required', 'ancestor', 'hornbook-integrate', 'hb run --cancel', 'scope-change', 'independent']) assert.ok(playbook.includes(text), text);
  for (const text of ['## Grill', '## Review', '## Code recheck', '## Task recheck', '## Verify', '## Adjudication confirmation', '--digest']) assert.ok(examples.includes(text), text);
  for (const file of ['components/delivery/skills/hb-delivery/SKILL.md', 'docs/guide.md', 'docs/readme-reference.md']) assert.match(file === 'docs/guide.md' ? guideText() : read(file), /coordinator-playbook\.md/);
});

test('foreground delivery and its bound acceptance stand in one chapter', () => {
  const chapters = read('components/delivery/skills/hb-delivery/coordinator-playbook.md').split(/^## /m).slice(1);
  const headings = chapters.map((chapter) => chapter.slice(0, chapter.indexOf('\n')));
  assert.ok(!headings.includes('Deliver a reviewed task'), 'the second chapter "Deliver a reviewed task" is gone');
  const accepting = chapters.flatMap((chapter, i) =>
    [...chapter.matchAll(/^hb task accept .*--expect-verify .*--expect-integrated /gm)].map(() => headings[i]));
  assert.deepEqual(accepting, ['Foreground delivery']);
});

// The fallback payloads must pass the same validator `hb task record` uses, or a coordinator following them cannot record.
test('documented receipt examples pass the installed validator', () => {
  const text = read('components/delivery/skills/hb-delivery/receipt-examples.md');
  const sections = new Map(text.split(/^## /m).slice(1).map((s) => [s.slice(0, s.indexOf('\n')), s]));
  const types = { Grill: 'grill', Review: 'review', 'Code recheck': 'recheck', 'Task recheck': 'recheck', Verify: 'verify', 'Adjudication confirmation': 'adjudication' };
  const placeholders = new Map();
  const fill = (v) => {
    if (typeof v === 'string' && /^<.+>$/.test(v)) {
      if (!placeholders.has(v)) placeholders.set(v, `value${placeholders.size}`);
      return placeholders.get(v);
    }
    if (Array.isArray(v)) return v.map(fill);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]));
    return v;
  };
  for (const [heading, type] of Object.entries(types)) {
    const section = sections.get(heading);
    assert.ok(section, `missing example ${heading}`);
    const json = section.match(/`(\{[^`]*\})`/)?.[1];
    assert.ok(json, `${heading} documents a JSON payload`);
    const payload = fill(JSON.parse(json));
    const bound = type === 'grill' || (type === 'recheck' && payload.subject === 'task') ? { taskVersion: 'version' } : {};
    const receipt = { task: 'APP-1', type, at: '2026-01-01T00:00:00.000Z', role: 'reviewer', harness: 'test', ...bound, ...payload, actor: { id: 'claude:reviewer', kind: 'agent', host: 'claude', session: 'session', model: 'model' } };
    assert.deepEqual(validateReceipt(receipt), [], `${heading}: ${json}`);
  }
});

test('offline release packages both references on both surfaces', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { TEST_TMP } = await import('./temp-root.mjs');
  const { buildRelease } = await import('../src/build.mjs');
  const { writeJson } = await import('../src/util.mjs');
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-dh161-'));
  const component = name => path.resolve('components', name);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    checks: { ok: 'node -e 0' },
    components: {
      core: { kind: 'plugin', source: { type: 'local', path: component('core') } },
      policy: { kind: 'policy', source: { type: 'local', path: component('policy') } },
      delivery: { kind: 'plugin', source: { type: 'local', path: component('delivery') }, codexSkills: ['hb-delivery'] },
    },
  });
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  for (const name of ['coordinator-playbook.md', 'receipt-examples.md']) {
    const source = read(`components/delivery/skills/hb-delivery/${name}`);
    for (const surface of ['claude/hb-delivery/skills/hb-delivery', 'skills/hb-delivery']) assert.equal(read(path.join(built.dir, surface, name)), source);
  }
  for (const entry of ['policy.md', 'claude/hb-core/policy.md', 'skills/hb-guide/SKILL.md']) {
    const text = read(path.join(built.dir, entry));
    assert.match(text, /open `hb-delivery` and follow its coordinator playbook link/i);
    for (const surface of ['claude/hb-delivery/skills/hb-delivery', 'skills/hb-delivery']) {
      const skill = path.join(built.dir, surface, 'SKILL.md');
      const link = read(skill).match(/\[[^\]]+\]\((coordinator-playbook\.md(?:#[^)]*)?)\)/);
      assert.ok(link, `${surface} links the playbook`);
      assert.equal(read(path.resolve(path.dirname(skill), link[1].split('#')[0])), read('components/delivery/skills/hb-delivery/coordinator-playbook.md'));
    }
  }
});
