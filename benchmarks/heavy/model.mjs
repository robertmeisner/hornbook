import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runEnv } from '../../src/archon.mjs';
import { parseNodes } from '../../src/models.mjs';
import { workflowLayout } from '../../src/names.mjs';
import { readRelease } from '../../src/project.mjs';
import { walk } from '../../src/util.mjs';

const scalar = value => value?.trim().replace(/^(['"])([^'"]+)\1$/, '$2');

export function verifyRenderedModels(workflows, { provider, model }) {
  const bindings = {};
  for (const [name, source] of Object.entries(workflows)) {
    const { lines, nodes, owner } = parseNodes(source);
    const defaults = Object.fromEntries(lines.flatMap(line => {
      const match = /^(provider|model):\s+(.+)$/.exec(line);
      return match ? [[match[1], scalar(match[2])]] : [];
    }));
    for (const node of nodes.filter(node => node.ai)) {
      const field = (key) => {
        const entry = node.keys.find(entry => entry.name === key);
        return entry && scalar(lines[entry.line].slice(lines[entry.line].indexOf(':') + 1));
      };
      const step = `${name}.${node.id}`;
      if (node.keys.some(key => key.name === 'fallbackModel' || key.name === 'providerConfig' || key.name === 'env')
          || lines.some((line, i) => owner[i] === node && /^ {8}(model|provider|fallbackModel|env):/.test(line))) {
        throw new Error(`Cannot verify a single model and route for ${step}`);
      }
      if ((field('provider') ?? defaults.provider) !== provider || (field('model') ?? defaults.model) !== model) {
        throw new Error(`Model mismatch at ${step}`);
      }
      bindings[step] = { provider, model };
    }
  }
  return bindings;
}

export function inspectRelease(project, id, { provider, model, gateway }) {
  if (typeof id !== 'string' || !/^[\w+-][\w.+-]*$/.test(id)) throw new Error('Expected an installed release ID');
  const { release, dir } = readRelease(project, id);
  if (release?.id !== id || !/^[a-f0-9]{64}$/.test(release.content)) {
    throw new Error('Selected release is missing or its content cannot be verified');
  }
  const root = join(dir, workflowLayout(dir).release);
  const sources = Object.fromEntries(walk(root).filter(file => /^[\w-]+\/[\w-]+\.yaml$/.test(file))
    .map(file => [file.split('/')[0], readFileSync(join(root, file), 'utf8')]));
  for (const workflow of ['hornbook-groom', 'hornbook-task']) {
    if (!sources[workflow]) throw new Error(`Selected release is missing ${workflow}`);
  }
  const bindings = verifyRenderedModels(sources, { provider, model });
  for (const workflow of ['hornbook-groom', 'hornbook-task']) {
    if (!Object.keys(bindings).some(step => step.startsWith(`${workflow}.`))) {
      throw new Error(`Selected release has no verifiable model steps in ${workflow}`);
    }
  }

  // A fresh child environment keeps user-level agent settings and credentials out of this route calculation.
  if (provider !== 'claude') throw new Error('Codex gateway routing through the selected Archon release is unverified');
  const url = new URL(gateway);
  if (url.protocol !== 'http:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Expected an internal HTTP gateway origin without credentials');
  }
  const route = runEnv(release, { ANTHROPIC_BASE_URL: url.origin, ANTHROPIC_API_KEY: 'benchmark-placeholder' });
  if (route.ANTHROPIC_BASE_URL !== url.origin) throw new Error('Selected release overrides the benchmark gateway');
  return { id, content: release.content, lockFingerprint: release.lockFingerprint, bindings, gateway: url.origin };
}
