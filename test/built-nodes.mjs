import fs from 'node:fs';
import path from 'node:path';
import { buildRelease } from '../src/build.mjs';
import { parseNodes } from '../src/models.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.resolve(import.meta.dirname, '..');
const local = (kind, dir, include) => ({ kind, source: { type: 'local', path: path.join(root, dir) }, include });

// Builds one shipped workflow and returns the text of each of its steps, by step id. `lean` lists the build and review steps under
// `leanPrompts`; `models` is the project's workflow-models.yaml.
export async function builtNodes(flow, lean = false, models = 'default: claude/opus high\n') {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'built-nodes-'));
  const build = flow === 'hornbook-task';
  const skills = build ? ['hb-engineering', 'hb-testing', 'hb-project-shape'] : ['hb-project-shape', 'hb-testing'];
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'opus', effort: 'high', workflowSkills: build ? [...skills, 'ponytail'] : skills },
    leanPrompts: lean ? ['hornbook-task.implement', 'hornbook-task.review'] : [],
    components: {
      policy: local('policy', 'components/policy'),
      backlog: local('backlog', 'components/backlog'),
      deliverySkills: local('skills', 'components/delivery/skills', skills),
      ...(build && { rules: local('skills', '.claude/skills/hb-ponytail/skills', ['ponytail']) }),
      workflows: local('workflows', 'components/workflows', ['.shared', flow]),
    },
  });
  writeFile(path.join(dir, 'workflow-models.yaml'), models);
  const release = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  const { lines, nodes } = parseNodes(fs.readFileSync(path.join(release.dir, 'archon/hornbook', flow, flow + '.yaml'), 'utf8'));
  return Object.fromEntries(nodes.map((n, i) => [n.id, lines.slice(n.line, nodes[i + 1]?.line).join('\n')]));
}
