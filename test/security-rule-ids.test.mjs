import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);
const out = () => fs.mkdtempSync(path.join(TEST_TMP, 'o-'));

// A project with the shipped core, policy and backlog components, plus the extra components the test names.
function builder(extra) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-rids-'));
  const own = extra(dir);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    checks: { ok: 'node -e 0' },
    components: {
      core: { kind: 'plugin', source: { type: 'local', path: components('core') } },
      policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: components('backlog') } },
      ...own,
    },
  });
  return dir;
}

test('a component rule is read as data: its import-time code never runs, and a duplicate still refuses the build', async () => {
  const sentinel = path.join(TEST_TMP, 'sentinel.txt');
  const project = builder((dir) => {
    const rules = path.join(dir, 'rules');
    // Sorted first, so the build that executed rule files would run this one before it met the duplicate.
    writeFile(path.join(rules, 'a-side-effect.mjs'), `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(sentinel)}, 'ran');\nexport default { id: 'writes-at-import', check: () => [] };\n`);
    writeFile(path.join(rules, 'z-duplicate.mjs'), "export default { id: 'stale', check: () => [] };\n");
    return { mine: { kind: 'backlog-rules', source: { type: 'local', path: rules } } };
  });
  await assert.rejects(buildRelease(project, { outDir: out() }), /grooming rule stale from mine duplicates one from backlog/);
  assert.equal(fs.existsSync(sentinel), false, 'the rule file is data at build time, so its import-time code did not run');
});

test('a rule id that is not a literal fails the build naming the file and the literal-id convention', async () => {
  const project = builder((dir) => {
    const rules = path.join(dir, 'rules');
    writeFile(path.join(rules, 'computed.mjs'), "const suffix = '-rule';\nexport default { id: 'computed' + suffix, check: () => [] };\n");
    return { mine: { kind: 'backlog-rules', source: { type: 'local', path: rules } } };
  });
  await assert.rejects(buildRelease(project, { outDir: out() }), (err) => {
    assert.match(err.message, /rules[\\/]mine[\\/]computed\.mjs/);
    assert.match(err.message, /no literal rule id/);
    assert.match(err.message, /id: 'name'/);
    return true;
  });
});
