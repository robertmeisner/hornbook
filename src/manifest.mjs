import path from 'node:path';
import { resolveLimits } from './limits.mjs';
import { modelSets } from './models.mjs';
import { ALLOWED } from './retrospect.mjs';
import { exists, readJson, writeJson } from './util.mjs';

export const MANIFEST = 'harness.json';
export const LOCK = 'harness.lock.json';
const KINDS = new Set(['plugin', 'skills', 'workflows', 'policy', 'tool', 'backlog', 'backlog-rules']);

function absolutize(components, baseDir) {
  for (const c of Object.values(components)) {
    if (c?.source?.type === 'local') c.source.baseDir = baseDir;
  }
  return components;
}

// Checked per layer, before the merge, so an invalid inherited value cannot hide behind a valid override.
function checkOptimisation(o) {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) throw new Error(`${MANIFEST}: optimisation must be an object`);
  for (const [k, v] of Object.entries(o)) {
    if (k !== 'halfLifeDays') throw new Error(`${MANIFEST}: optimisation.${k} is not a setting`);
    if (!(Number.isFinite(v) && v > 0)) throw new Error(`${MANIFEST}: optimisation.halfLifeDays must be a positive number`);
  }
}

const builderRoot = path.resolve(import.meta.dirname, '..');

function resolveExtends(ref, baseDir) {
  const file = ref.startsWith('hb:') ? path.join(builderRoot, 'profiles', ref.slice(3)) : path.resolve(baseDir, ref);
  return exists(path.join(file, MANIFEST)) ? path.join(file, MANIFEST) : file;
}

// Merge order is base first, then the extending project; components merge by id.
export function loadManifest(projectDir) {
  const load = (file) => {
    const raw = readJson(file);
    const tb = raw.testBudget;
    if ('testBudget' in raw && (tb === null || typeof tb !== 'object' || Array.isArray(tb))) throw new Error(`${MANIFEST}: testBudget must be an object`);
    if ('optimisation' in raw) checkOptimisation(raw.optimisation);
    const lim = raw.limits;
    if ('limits' in raw && (lim === null || typeof lim !== 'object' || Array.isArray(lim))) throw new Error(`${MANIFEST}: limits must be an object`);
    const imp = raw.improvement;
    if ('improvement' in raw && (imp === null || typeof imp !== 'object' || Array.isArray(imp))) throw new Error(`${MANIFEST}: improvement must be an object`);
    const dir = path.dirname(file);
    const own = { ...raw, components: absolutize(structuredClone(raw.components ?? {}), dir) };
    if (!raw.extends) {
      own.components = Object.fromEntries(Object.entries(own.components).filter(([, c]) => c));
      return own;
    }
    const base = load(resolveExtends(raw.extends, dir));
    const components = { ...base.components };
    for (const [id, c] of Object.entries(own.components)) {
      if (c === null) delete components[id];
      else components[id] = { ...components[id], ...c };
    }
    return {
      ...base,
      ...own,
      components,
      archon: { ...base.archon, ...own.archon },
      checks: { ...base.checks, ...own.checks },
      testBudget: { ...base.testBudget, ...own.testBudget },
      optimisation: { ...base.optimisation, ...own.optimisation },
      limits: { ...base.limits, ...own.limits },
      ...((base.improvement || own.improvement) && { improvement: { ...base.improvement, ...own.improvement } }),
      policy: { append: [...(base.policy?.append ?? []), ...(own.policy?.append ?? [])] },
    };
  };
  const manifest = load(path.join(projectDir, MANIFEST));
  validate(manifest);
  return manifest;
}

export function validate(m) {
  const fail = (msg) => {
    throw new Error(`${MANIFEST}: ${msg}`);
  };
  if (!m.name) fail('name is required');
  if (!/^\d+\.\d+\.\d+$/.test(m.version ?? '')) fail('version must be x.y.z');
  if (m.jev !== undefined && typeof m.jev !== 'boolean') fail('jev must be true or false');
  for (const [id, c] of Object.entries(m.components)) {
    if (!KINDS.has(c.kind)) fail(`${id}: unknown kind ${c.kind}`);
    if (!['git', 'local', 'github-release'].includes(c.source?.type)) fail(`${id}: unknown source type`);
    if (c.kind === 'tool' && c.source.type !== 'github-release') fail(`${id}: tools need a github-release source`);
    if (c.source.type === 'github-release' && !c.assets) fail(`${id}: assets required`);
  }
  if (m.modelSet != null) {
    if (typeof m.modelSet !== 'string') fail('modelSet must be a set name or null');
    if (!modelSets().includes(m.modelSet)) fail(`modelSet ${m.modelSet} is not a model set; use one of ${modelSets().join(', ')}`);
  }
  resolveLimits(m.limits);
  for (const [k, v] of Object.entries(m.improvement ?? {})) {
    if (!Object.hasOwn(ALLOWED, k)) fail(`improvement.${k} is not a setting`);
    if (!ALLOWED[k].includes(v)) fail(`improvement.${k} must be ${ALLOWED[k].slice(0, -1).join(', ')} or ${ALLOWED[k].at(-1)}`);
  }
  if (m.optimisation !== undefined) checkOptimisation(m.optimisation);
  for (const [k, v] of Object.entries(m.testBudget ?? {})) {
    if (!['suiteSeconds', 'fileSeconds'].includes(k)) fail(`testBudget.${k} is not a setting`);
    if (v !== null && !(typeof v === 'number' && v > 0)) fail(`testBudget.${k} must be a positive number or null`);
  }
}

export const readProjectManifest = (dir) => readJson(path.join(dir, MANIFEST));
export const writeProjectManifest = (dir, m) => writeJson(path.join(dir, MANIFEST), m);
