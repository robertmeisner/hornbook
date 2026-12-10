// The History card of a task's page (DH-1389): the rows of `hb task history --json` as a timeline of consecutive stage
// groups, with decisions marked and each workflow run's receipts folded into one plain-words line, and the raw rows
// behind a closed "All receipts" disclosure.
import { ago, dateTime, escapeHtml as esc } from './ui-components.mjs';

// The stage each receipt type moves a task to, as receiptStage in components/backlog/lib/state.mjs, except that an owner's
// acceptance shows as DONE; any other type (recheck, adjudication, checkpoint, ...) stays in the stage before it, since
// history rows carry no subject to tell a task recheck from a code one.
const STAGE_OF = {
  draft: 'REFINING', grill: 'REFINING', 'goal-fit': 'REFINING', 'po-decision': 'READY', claim: 'IMPLEMENTING', heartbeat: 'IMPLEMENTING',
  run: 'IMPLEMENTING', review: 'REVIEW', verify: 'VERIFY', direct: 'VERIFY', landing: 'VERIFY',
};
const stageOf = (r, before) => (r.type === 'owner-decision' ? (r.outcome === 'accept' ? 'DONE' : 'ACCEPTANCE') : STAGE_OF[r.type] ?? before);
const MARKS = { 'po-decision': 'PO decision', 'owner-decision': 'Owner decision', checkpoint: 'Paused' };
const NODE = /^archon:([^:]+):(.+)$/;

const words = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const count = ([type, n]) => (n === 1 ? `${/^[aeiou]/.test(type) ? 'an' : 'a'} ${type}` : `${n} ${type}s`);

// One folded workflow run: "Groom run 383bdb18, round 1: a draft and 2 grills".
function runLine(rows, run, step) {
  const name = /^(draft|grill|recheck)/.test(step) ? 'Groom' : /^review/.test(step) ? 'Review' : 'Workflow';
  const round = step.match(/-r(\d+)$/)?.[1];
  const counts = new Map();
  for (const r of rows) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
  return `<span class="tl-run">${name} run ${esc(run.slice(0, 8))}${round ? `, round ${round}` : ''}: ${esc(words([...counts].map(count)))}</span>`;
}

function entry(rows, now) {
  const [r] = rows;
  const node = r.actor?.id?.match(NODE);
  const when = `<span class="who">${ago(rows.at(-1).at, now)}</span>`;
  if (node) return `<li class="tl-entry">${runLine(rows, node[1], node[2])} ${when}</li>`;
  const mark = MARKS[r.type];
  const what = mark ? `<strong>${mark}: ${esc(r.outcome ?? (r.type === 'checkpoint' ? 'pause' : ''))}</strong>` : `<span class="type">${esc(r.type)}</span>${r.outcome ? ` <span class="outcome">${esc(r.outcome)}</span>` : ''}`;
  return `<li class="tl-entry${mark ? ' mark' : ''}">${what} <span class="who">${esc(r.actor?.id ?? '')}</span> ${when}</li>`;
}

// rows: the history rows in the order they were written; now: the current time in ms. Returns the card's inner HTML.
export function historyCard(rows, now) {
  if (!rows?.length) return '<ul class="history"><li class="empty">No receipts.</li></ul>';
  const groups = [];
  let stage = 'REFINING';
  for (const r of rows) {
    stage = stageOf(r, stage);
    if (groups.at(-1)?.stage !== stage) groups.push({ stage, entries: [] });
    const entries = groups.at(-1).entries;
    const run = r.actor?.id?.match(NODE);
    const last = entries.at(-1)?.[0].actor?.id?.match(NODE);
    // Consecutive receipts of one workflow run and round fold into one entry.
    if (run && last && run[1] === last[1] && run[2].match(/-r\d+$/)?.[0] === last[2].match(/-r\d+$/)?.[0]) entries.at(-1).push(r);
    else entries.push([r]);
  }
  const timeline = groups.map((g) => `<li class="tl-stage" data-stage="${esc(g.stage)}"><h3 class="tl-heading">${esc(g.stage)}</h3><ul class="tl-entries">${g.entries.map((e) => entry(e, now)).join('')}</ul></li>`).join('');
  const raw = rows.map((r) => `<li class="history-row"><span class="type">${esc(r.type)}</span><span class="who">${esc(r.actor?.id ?? '')}</span> <span class="outcome">${esc(r.outcome ?? '')}</span> <span class="who">${dateTime(r.at)}</span></li>`).join('');
  return `<ol class="timeline">${timeline}</ol><details class="all-receipts"><summary>All receipts (${rows.length})</summary><ul class="history">${raw}</ul></details>`;
}

// DH-1735: the workflow runs the History's receipts name, newest first, so the Workflow runs card and History agree: a
// workflow node's run from its actor id, a `run` receipt's from its actor's session. Each is { run, workflow, verdict,
// at }: the workflow its first step shows, the `run` receipt's outcome, the time of its newest receipt.
export function historyRuns(rows) {
  const runs = new Map();
  for (const r of rows ?? []) {
    const node = r.actor?.id?.match(NODE);
    const id = node?.[1] ?? (r.type === 'run' ? r.actor?.session : null);
    if (typeof id !== 'string' || !id) continue;
    const step = node?.[2] ?? 'run';
    const run = runs.get(id) ?? { run: id, workflow: /^(draft|grill|recheck)/.test(step) ? 'hornbook-groom' : /^(review|run$)/.test(step) ? 'hornbook-task' : null, verdict: null, at: null };
    if (r.type === 'run') run.verdict = r.outcome ?? run.verdict;
    run.at = r.at ?? run.at;
    runs.set(id, run);
  }
  return [...runs.values()].reverse();
}
