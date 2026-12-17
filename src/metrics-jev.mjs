// The Jev advice measure (DH-2314): how often a run's builders and reviewers asked Jev for advice, from the run's
// jev-advice/requests.jsonl. A count only: the answers are advice, so no measure reads what Jev said.
import fs from 'node:fs';
import path from 'node:path';

export const jevCatalogue = {
  'quality.jev_advice': {
    name: 'Jev advice requests',
    definition: 'Jev advice requests that reached the launcher in runs started in the window; notCalled counts the requests that did not, questions the questions the called requests asked; the sample is the runs with a request record',
    unit: 'requests',
    source: 'jev-advice/requests.jsonl in each run\'s artifacts',
  },
};

// The run's request counts, or null when it recorded none. A line that is not a request record counts as invalid.
export function readJevAdvice(artifactsDir) {
  if (!artifactsDir) return null;
  let text;
  try { text = fs.readFileSync(path.join(artifactsDir, 'jev-advice', 'requests.jsonl'), 'utf8'); } catch { return null; }
  const counts = { called: 0, notCalled: 0, questions: 0, invalid: 0 };
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let record;
    try { record = JSON.parse(line); } catch { counts.invalid += 1; continue; }
    if (typeof record?.called !== 'boolean') { counts.invalid += 1; continue; }
    if (record.called) {
      counts.called += 1;
      if (Number.isInteger(record.questions) && record.questions > 0) counts.questions += record.questions;
    } else counts.notCalled += 1;
  }
  return counts;
}

export function jevAdviceRows(sources, [since, until]) {
  const gaps = sources.coverage.journal.status !== 'readable' || sources.coverage.journal.invalid > 0
    || Object.values(sources.coverage.runRecords).some((count) => count > 0);
  const inWindow = sources.runs.filter((run) => since <= run.startedAt && run.startedAt < until);
  const asked = inWindow.map((run) => run.jevAdvice).filter(Boolean);
  const sum = (field) => asked.reduce((total, counts) => total + counts[field], 0);
  const invalid = sum('invalid') > 0;
  return [{
    measureId: 'quality.jev_advice', dimensions: {},
    value: gaps && !asked.length ? null : sum('called'),
    notCalled: sum('notCalled'), questions: sum('questions'),
    sampleSize: asked.length, eligibleCount: gaps ? null : inWindow.length,
    sourceCoverage: gaps || invalid ? (asked.length ? 'partial' : 'unavailable') : 'complete',
  }];
}
