import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runEnv } from '../../src/archon.mjs';
import { parseNodes } from '../../src/models.mjs';
import { sharedWorkflowFile, workflowLayout } from '../../src/names.mjs';
import { readRelease } from '../../src/project.mjs';
import { walk } from '../../src/util.mjs';

const routeField = /^(fallbackModel|providerConfig|env)$/;
const composedNode = /^(hb_rounds|loop_group|include|workflow|uses)$/;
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
    const refuse = step => { throw new Error(`Cannot verify a single model and route for ${step}`); };
    // shortcut: releases use block node lists with simple IDs; refuse other YAML shapes until a full parser is needed.
    const { lines, nodes, owner } = parseNodes(source.replaceAll('\r\n', '\n').replaceAll(
      /^(  - id: )(['"])([\w-]+)\2(?=[ \t]*(?:[ \t]#.*)?$)/gm, '$1$3'));
    const defaults = {};
    const headers = new Set();
    let inNodes = false;
    for (const [i, line] of lines.entries()) {
      if (!line.trim() || line.trimStart().startsWith('#')) continue;
      if (/^\S/.test(line)) {
        const key = /^(['"]?)([\w-]+)\1[ \t]*:[ \t]*(.*)$/.exec(line);
        if (!key || headers.has(key[2]) || routeField.test(key[2])) refuse(name);
        headers.add(key[2]);
        inNodes = key[2] === 'nodes';
        if (inNodes && !/^(?:#.*)?$/.test(key[3].trim())) refuse(name);
        if (key[2] === 'provider' || key[2] === 'model') defaults[key[2]] = scalar(key[3]);
      } else if (inNodes && /^ {2}\S/.test(line)) {
        if (!/^ {2}- id: [\w-]+(?:[ \t]+#.*)?[ \t]*$/.test(line) || owner[i]?.line !== i) refuse(name);
      } else if (inNodes && /^ {4}\S/.test(line)) {
        if (!owner[i]?.keys.some(key => key.line === i)) refuse(name);
      } else if (inNodes && /^ (?:\S| {2}\S)|^\t/.test(line)) {
        refuse(name);
      }
    }
    if (!headers.has('nodes')) refuse(name);
    const ids = new Set();
    for (const node of nodes) {
      const step = `${name}.${node.id}`;
      const keys = node.keys.map(key => key.name);
      if (ids.has(node.id) || new Set(keys).size !== keys.length || keys.some(key => composedNode.test(key))) refuse(step);
      ids.add(node.id);
      if (!node.ai && !keys.includes('command')) continue;
      const field = (key) => {
        const entry = node.keys.find(entry => entry.name === key);
        return entry && scalar(lines[entry.line].slice(lines[entry.line].indexOf(':') + 1));
      };
      if (keys.some(key => routeField.test(key)) ||
          lines.some((line, i) => owner[i] === node && /^ {6,8}(['"]?)(model|provider|fallbackModel|providerConfig|env)\1[ \t]*:/.test(line))) refuse(step);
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
