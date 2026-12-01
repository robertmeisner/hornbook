// Shared fixture helpers for the cohort tests (DH-1176): a retained release.json that maps a workflow's steps to a model and
// effort. Not a test file; `npm test` runs only files named *.test.mjs.
import fs from 'node:fs';
import path from 'node:path';

export const binding = (provider, model, effort) => ({ provider, model, effort });
// The mapping of a build workflow whose implement and fix steps run at one effort and review at another.
export const buildMapping = (provider, model, { work = 'high', review = 'max' } = {}) => ({
  implement: binding(provider, model, work), fix: binding(provider, model, work), review: binding(provider, model, review),
});

// Retains `<state>/releases/<id>/release.json` with archon.models for the given workflows (and an optional default effort).
export function retainRelease(state, id, models, { effort } = {}) {
  const dir = path.join(state, 'releases', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id, archon: { ...(effort && { effort }), models } }));
}
