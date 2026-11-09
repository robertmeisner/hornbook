import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(path, 'utf8');
test('coordinator references describe supported delivery and recovery', () => {
  const playbook = read('components/delivery/skills/hb-delivery/coordinator-playbook.md');
  const examples = read('components/delivery/skills/hb-delivery/receipt-examples.md');
  for (const text of ['hb deliver APP-1 --as', 'acceptance-required', 'ancestor', 'harness-integrate', 'hb run --cancel', 'scope-change', 'independent']) assert.ok(playbook.includes(text), text);
  for (const text of ['## Grill', '## Review', '## Code recheck', '## Task recheck', '## Verify', '## Adjudication confirmation', '--digest']) assert.ok(examples.includes(text), text);
  for (const file of ['components/delivery/skills/hb-delivery/SKILL.md', 'docs/guide.md', 'README.md']) assert.match(read(file), /coordinator-playbook\.md/);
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
      const link = read(skill).match(/\[coordinator playbook\]\(([^)]+)\)/);
      assert.ok(link, `${surface} links the playbook`);
      assert.equal(read(path.resolve(path.dirname(skill), link[1])), read('components/delivery/skills/hb-delivery/coordinator-playbook.md'));
    }
  }
});
