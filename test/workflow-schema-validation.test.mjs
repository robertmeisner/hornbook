import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { buildRelease } from '../src/build.mjs';
import { readJson, writeJson } from '../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..');
const local = (name) => path.join(root, 'components', name);

// Walk each output schema by indentation, including objects nested under array items or properties.
function checkSchemas(yaml) {
  const lines = yaml.split('\n');
  const indent = (line) => line.match(/^ */)[0].length;
  const endOf = (start) => {
    let end = start + 1;
    while (end < lines.length && (!lines[end].trim() || indent(lines[end]) > indent(lines[start]))) end++;
    return end;
  };
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s+output_format:\s*$/.test(lines[i])) continue;
    const end = endOf(i);
    for (let j = i + 1; j < end; j++) {
      if (!/^\s+type: object\s*$/.test(lines[j])) continue;
      const level = indent(lines[j]);
      let objectEnd = j + 1;
      while (objectEnd < end && (!lines[objectEnd].trim() || indent(lines[objectEnd]) >= level)) objectEnd++;
      const siblings = lines.slice(j + 1, objectEnd).filter((line) => indent(line) === level);
      const properties = siblings.find((line) => /^\s+properties:\s*$/.test(line));
      const required = siblings.find((line) => /^\s+required:/.test(line));
      assert.ok(properties && required, 'object must declare properties and required');
      const propertyStart = lines.indexOf(properties, j + 1);
      const names = lines.slice(propertyStart + 1, endOf(propertyStart))
        .filter((line) => indent(line) === level + 2)
        .map((line) => line.match(/^\s+([\w-]+):/)[1]);
      const match = required.match(/^\s+required: \[([^\]]*)\]\s*$/);
      assert.ok(match, 'required must be an inline list');
      assert.deepEqual(match[1].split(',').map((name) => name.trim()).sort(), names.sort());
    }
    i = end - 1;
  }
}

test('candidate workflows validate with pinned Archon and all review properties required', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'candidate-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'candidate', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'm', effort: 'low', workflowSkills: ['ds-blueprint', 'ds-principles', 'ds-blast-radius', 'ponytail', 'hb-testing'] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: local('policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: local('workflows') } },
      skills: skillsComponent(path.join(dir, 'skills')),
    },
  });
  assert.equal(spawnSync('git', ['init', '-q', dir], { windowsHide: true }).status, 0);
  const release = (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
  const workflows = path.join(dir, '.archon/workflows/harness');
  fs.cpSync(path.join(release, 'archon/harness'), workflows, { recursive: true });
  const pin = readJson(path.join(root, 'harness.lock.json')).components.archon;
  const bin = path.join(process.env.HB_TEST_REAL_HOME, '.dev-harness/tools/archon', pin.version, pin.assets[`${process.platform}-${process.arch}`].name);
  const receipt = path.join(process.env.ARCHON_HOME, 'plugins/installed/coleam00/Archon/plugins/provider-claude/receipt.json');
  fs.mkdirSync(path.dirname(receipt), { recursive: true });
  fs.copyFileSync(path.join(root, 'test/fixtures/archon/provider-claude/receipt.json'), receipt);
  const task = path.join(workflows, 'harness-task/harness-task.yaml');
  const yaml = fs.readFileSync(task, 'utf8');
  const check = (text) => {
    for (const node of text.split(/(?=  - id: review-r[123]\n)/).slice(1)) {
      const review = node.split(/\n  - id:/)[0];
      assert.match(review, /required: \[verdict, findings, coverage\]/);
      assert.match(review, /For each finding in an earlier round/);
      assert.match(review, /Return coverage: \[\] only when there are neither accepted code findings nor findings from earlier rounds/);
    }
    assert.equal((text.match(/  - id: review-r[123]\n/g) || []).length, 3);
  };
  check(yaml);
  for (const name of Object.keys(readJson(path.join(release, 'release.json')).gates)) {
    checkSchemas(fs.readFileSync(path.join(workflows, name, `${name}.yaml`), 'utf8'));
  }
  assert.throws(() => checkSchemas(yaml.replace('required: [verdict, findings, coverage]', 'required: [verdict, findings]')));
  assert.throws(() => checkSchemas(yaml.replace('required: [receipt, finding, result]', 'required: [receipt, finding]')));
  assert.throws(() => check(yaml.replace('required: [verdict, findings, coverage]', 'required: [verdict, findings]')));
  for (const name of Object.keys(readJson(path.join(release, 'release.json')).gates)) {
    const result = spawnSync(bin, ['validate', 'workflows', name, '--cwd', dir], { encoding: 'utf8', env: { ...process.env, DO_NOT_TRACK: '1', NODE_OPTIONS: '' }, windowsHide: true });
    assert.equal(result.status, 0, `${name}: ${result.stdout} ${result.stderr} ${result.error ?? ''}`);
  }
});
