// DH-2878: what a settled run came to, for the card at the head of its page: what its newest review decided, and for a build
// the files it changed. Each fact shows its first words; the findings and the further names are folded below it.
import { changedFiles, changedRange } from './ui-changed-files.mjs';
import { escapeHtml as esc } from './ui-components.mjs';
import { currentWorkflow } from './names.mjs';
import { whyBox } from './ui-run-detail.mjs';
import { newestReview } from './ui-run-reason.mjs';

const FIRST_FILES = 5;
const SAID = { approve: 'approved', changes: 'asked for changes' };
const counted = (n, noun) => `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`;
const fold = (summary, body) => `<details class="more"><summary>${summary}</summary>${body}</details>`;

function reviewFact({ verdict, findings }) {
  const lines = findings.map((f) => {
    const name = [f.severity, f.id].filter((x) => typeof x === 'string' && x).join(' ');
    return `<li>${esc(`${name && `${name}: `}${f.text.trim()}`)}</li>`;
  });
  return `${esc(SAID[verdict] ?? verdict)}${lines.length ? fold(counted(lines.length, 'finding'), whyBox(lines.join(''))) : ''}`;
}

function filesFact({ files, why }) {
  if (!files) return `The changed files cannot be shown: ${why}.`;
  if (!files.length) return 'none';
  const more = files.slice(FIRST_FILES);
  return `${counted(files.length, 'file')}: ${esc(files.slice(0, FIRST_FILES).join(', '))}${more.length ? fold(`${more.length.toLocaleString('en-US')} more`, esc(more.join(', '))) : ''}`;
}

// The facts as [name, HTML]. `sources`: the run's own files (runSources); `git`: the options of changedFiles, for tests.
export async function settledFacts(project, { sources, workflow, git }) {
  const review = newestReview(sources?.dir);
  const facts = review?.verdict ? [['Review', reviewFact(review)]] : [];
  // DH-2897: without its record here, a run's changed files are unknown, and its page says so once.
  if (!sources?.record || currentWorkflow(workflow) !== 'hornbook-task') return facts;
  return [...facts, ['Changed files', filesFact(await changedFiles(project.dir, changedRange(sources.record, review), git))]];
}
