// The model class of a model ID for `hb metrics` cohorts (DH-1176). A project's own `modelClasses` map wins over this table;
// a model neither names is `unknown`. Classes are descriptive labels for comparing like with like, never a ranking.
import fs from 'node:fs';
import { baseManifestPath } from './names.mjs';

export const MODEL_CLASSES = ['frontier', 'mid', 'light'];
export const SHIPPED_CLASSES = Object.freeze({
  'claude-opus-5-6': 'frontier', 'claude-opus-5-5': 'frontier', opus: 'frontier', 'gpt-6.2-sol': 'frontier', 'openai/gpt-6.2-sol': 'frontier',
  'gpt-6.3-astra': 'frontier', 'gpt-6.1-sol': 'frontier', 'google/gemini-4-neon': 'frontier',
  'claude-sonnet-5-5': 'mid', sonnet: 'mid',
  'claude-haiku-5-5': 'light', haiku: 'light', 'gpt-6.1-terra': 'light', 'openai/gpt-6.1-terra': 'light', 'deepseek-flash': 'light',
});

// The refusal text for a `modelClasses` value, or null when it is a map of model IDs to a class; names the bad entry.
export function modelClassesProblem(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'modelClasses must be an object of model IDs to classes';
  for (const [model, cls] of Object.entries(value)) {
    if (!model.trim()) return 'modelClasses has an empty model ID';
    if (!MODEL_CLASSES.includes(cls)) return `modelClasses.${model} is ${JSON.stringify(cls)}; use ${MODEL_CLASSES.join(', ')}`;
  }
  return null;
}

// The project's own `modelClasses` (its own manifest file only: no base is resolved, so metrics never needs the network).
// An unreadable manifest gives none; an invalid entry throws, naming it.
export function readProjectModelClasses(project) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(baseManifestPath(project), 'utf8')).modelClasses; } catch { return {}; }
  if (raw === undefined) return {};
  const problem = modelClassesProblem(raw);
  if (problem) throw new Error(problem);
  return raw;
}

// An ID neither table names as given, with a vendor prefix (a Pi step's `openai/gpt-6.3-astra`), takes its bare ID's class (DH-2408).
export function modelClassOf(model, projectClasses = {}) {
  if (typeof model !== 'string') return 'unknown';
  const slash = model.indexOf('/');
  for (const id of slash < 0 ? [model] : [model, model.slice(slash + 1)]) {
    for (const table of [projectClasses, SHIPPED_CLASSES]) if (Object.hasOwn(table, id)) return table[id];
  }
  return 'unknown';
}
