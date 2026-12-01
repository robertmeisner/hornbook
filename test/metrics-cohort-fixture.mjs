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

// A readable ledger history holding the given tasks (each with a number of acceptance criteria, which sets its size class)
// and one completion each, the shape `readLedgerHistory` returns. In-process tests only: no Git.
export function stubLedger(tasks) {
  const model = { tasks: new Map(), receipts: new Map(), hb: {} };
  const completions = [];
  for (const { id, criteria, doneAt } of tasks) {
    const list = Array.from({ length: criteria }, (_, i) => ({ checked: false, text: `criterion ${i + 1}` }));
    model.tasks.set(id, {
      version: 'v1', meta: { id, title: `Task ${id}`, paths: ['src/a.mjs'], integration: 'main' },
      sections: { description: 'd', scope: 's', excluded: 'e', acceptance: list, dod: [], plan: list.map((_, i) => `${i + 1}. step`).join('\n'), questions: '', notes: '', summary: '' },
    });
    completions.push({ task: id, at: doneAt, commit: 'c'.repeat(40), leadMs: 3600000, cycleMs: 1800000, hasGap: false });
  }
  return {
    coverage: { status: 'readable', tip: null, route: null, commits: 1, incompleteHistory: false, missingObjects: 0, parseErrors: 0, branchFactGaps: 0, authorityGaps: 0, backwardTimestamps: 0 },
    firstCommitAt: 0n, lastCommitAt: null, commits: [], completions, regressions: [], stageIntervals: [], waitIntervals: [],
    dataGapSpans: [], authorityGapSpans: [], branchGapSpans: [], backwardSpans: [], tipModel: model,
  };
}
