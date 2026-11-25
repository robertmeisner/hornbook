import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runEnv } from '../../src/archon.mjs';
import { parseNodes } from '../../src/models.mjs';
import { sharedWorkflowFile, workflowLayout } from '../../src/names.mjs';
import { readRelease } from '../../src/project.mjs';
import { walk } from '../../src/util.mjs';

const routeField = /^(fallbackModel|providerConfig|env)$/;
const scalar = value => value?.trim().replace(/^(['"])([^'"]+)\1$/, '$2');

export function localClaudeEnv(gateway, model) {
  return {
    ANTHROPIC_BASE_URL: gateway,
    ANTHROPIC_API_KEY: 'benchmark-placeholder',
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    ANTHROPIC_SMALL_FAST_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
}

export function verifyRenderedModels(workflows, { provider, model }) {
  const bindings = {};
  for (const [name, source] of Object.entries(workflows)) {
    const { lines, nodes, owner } = parseNodes(source);
    if (lines.some(line => /^(fallbackModel|providerConfig|env):/.test(line))) {
      throw new Error(`Cannot verify a single model and route for ${name}`);
    }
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
      if (node.keys.some(key => routeField.test(key.name))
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
  const identity = JSON.parse(readFileSync(sharedWorkflowFile(dir, 'identity.json'), 'utf8'));
  if (identity.release !== id || !/^[a-f0-9]{64}$/.test(identity.lockFingerprint) || identity.lockFingerprint !== release.lockFingerprint) {
    throw new Error('Selected release has an inconsistent lock fingerprint');
  }
  const root = join(dir, workflowLayout(dir).release);
  const sources = Object.fromEntries(walk(root).filter(file => file.endsWith('.yaml') && !file.startsWith('.shared/'))
    .map(file => [file, readFileSync(join(root, file), 'utf8')]));
  const workflows = ['hornbook-groom', 'hornbook-task'].map(name => `${name}/${name}.yaml`);
  for (const workflow of workflows) {
    if (!sources[workflow]) throw new Error(`Selected release is missing ${workflow}`);
  }
  const bindings = verifyRenderedModels(sources, { provider, model });
  for (const workflow of workflows) {
    if (!Object.keys(bindings).some(step => step.startsWith(`${workflow}.`))) {
      throw new Error(`Selected release has no verifiable model steps in ${workflow}`);
    }
  }

  // A fresh child environment keeps user-level agent settings and credentials out of this route calculation.
  if (provider !== 'claude') throw new Error('Only the Claude Code route is supported');
  const url = new URL(gateway);
  if (url.protocol !== 'http:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Expected an internal HTTP gateway origin without credentials');
  }
  const expected = localClaudeEnv(url.origin, model);
  const route = runEnv(release, expected);
  if (Object.entries(expected).some(([key, value]) => route[key] !== value)) {
    throw new Error('Selected release overrides the benchmark gateway or model');
  }
  return { id, content: release.content, lockFingerprint: release.lockFingerprint, bindings, gateway: url.origin };
}
