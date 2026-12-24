// The History card of a task's page (DH-1389): the rows of `hb task history --json` as a timeline of consecutive stage
// groups, with decisions, returns, pauses and the landing marked (DH-2879), each workflow run's receipts folded into one
// plain-words line, and the raw rows behind a closed "All receipts" disclosure.
import { ago, dateTime, escapeHtml as esc } from './ui-components.mjs';
import { itemText } from './ui-long-text.mjs';
import { runHref } from './ui-run-row.mjs';

// The stage each receipt type moves a task to, as receiptStage in components/backlog/lib/state.mjs, except that an owner's
// acceptance shows as DONE; any other type (recheck, adjudication, checkpoint, a later arrival on another branch, ...)
// stays in the stage before it, since history rows carry no subject to tell a task recheck from a code one.
const STAGE_OF = {
  draft: 'REFINING', grill: 'REFINING', 'goal-fit': 'REFINING', 'po-decision': 'READY', claim: 'IMPLEMENTING', heartbeat: 'IMPLEMENTING',
  run: 'IMPLEMENTING', review: 'REVIEW', verify: 'VERIFY', direct: 'VERIFY',
};
const stageOf = (r, before) => (r.type === 'owner-decision' ? (r.outcome === 'accept' ? 'DONE' : 'ACCEPTANCE') : STAGE_OF[r.type] ?? before);
const NODE = /^archon:([^:]+):(.+)$/;

const words = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const count = ([type, n]) => (n === 1 ? `${/^[aeiou]/.test(type) ? 'an' : 'a'} ${type}` : `${n} ${type}s`);

// DH-2879: what a review decided, in words; every spelling the ledger holds reads the same, an unknown word as it is.
export function verdictWords(outcome) {
  if (!outcome) return 'recorded no verdict';
  const word = String(outcome).toLowerCase().replace(/[\s_]+/g, '-');
  if (/^approved?$/.test(word)) return 'approved';
  return /^(request-)?changes$|^reject(ed)?$/.test(word) ? 'asked for changes' : `recorded ${outcome}`;
}
// A task's own recheck carries no verdict, so only one that has a verdict names it.
const verdictOf = (r) => (r.type === 'review' || (r.type === 'recheck' && r.outcome) ? verdictWords(r.outcome) : null);

// One folded workflow run: "Groom run 383bdb18, round 1: a draft and 2 grills". project: its key, for the run's link.
function runLine(rows, run, step, project) {
  const name = /^(draft|grill|recheck)/.test(step) ? 'Groom' : /^review/.test(step) ? 'Review' : 'Workflow';
  const round = step.match(/-r(\d+)$/)?.[1];
  const counts = new Map();
  for (const r of rows) {
    const key = JSON.stringify([r.type, verdictOf(r)]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts = [...counts].map(([key, n]) => {
    const [type, verdict] = JSON.parse(key);
    return `${count([type, n])}${verdict ? ` that ${verdict}` : ''}`;
  });
  const id = esc(run.slice(0, 8));
  const link = project ? `<a href="${esc(runHref({ key: project }, run))}">${id}</a>` : id;
  return `<span class="tl-run">${name} run ${link}${round ? `, round ${round}` : ''}: ${esc(words(parts))}</span>`;
}

// What a marked entry says, and whether its reason belongs to it; null for a receipt that is no decision or turn.
function markOf(r) {
  const outcome = r.outcome ?? '';
  switch (r.type) {
    case 'po-decision': return { text: `PO decision: ${outcome}${outcome === 'decline' && !r.reason ? ', no reason recorded' : ''}`, why: outcome === 'decline' };
    case 'owner-decision': return { text: `Owner decision: ${outcome}${outcome === 'reject' && r.returnTo ? `, back to ${r.returnTo}` : ''}`, why: outcome === 'reject' };
    case 'checkpoint': return { text: 'Paused: pause', why: true };
    case 'scope-change': return { text: 'Returned: scope change', why: true };
    // A release that ended finished work is no return, and an older release does not say which it was.
    case 'release': return r.finished === false ? { text: 'Returned: claim released', why: true } : null;
    // The receipt is written once the change is on the integration branch and holds no outcome of its own.
    case 'verify': return { text: !outcome || outcome === 'passed' ? 'Landed' : `Landing check: ${outcome}` };
    case 'direct': return { text: 'Landed' };
    default: return null;
  }
}

function plainOf(r) {
  if (r.type === 'landing') return '<span class="type">Later arrival on another branch</span>';
  if (r.type === 'release' && r.finished) return '<span class="type">claim ended</span>';
  const verdict = verdictOf(r);
  if (verdict) return `<span class="type">${r.type === 'review' ? 'Review' : 'Recheck'}: ${esc(verdict)}</span>`;
  return `<span class="type">${esc(r.type)}</span>${r.outcome ? ` <span class="outcome">${esc(r.outcome)}</span>` : ''}`;
}

function entry(rows, now, project) {
  const [r] = rows;
  const node = r.actor?.id?.match(NODE);
  const when = `<span class="who">${ago(rows.at(-1).at, now)}</span>`;
  if (node) return `<li class="tl-entry">${runLine(rows, node[1], node[2], project)} ${when}</li>`;
  const mark = markOf(r);
  const times = rows.length > 1 ? ` <span class="tl-times">× ${rows.length}</span>` : '';
  const why = mark?.why && r.reason ? ` <div class="tl-reason">${itemText(r.reason)}</div>` : '';
  return `<li class="tl-entry${mark ? ' mark' : ''}">${mark ? `<strong>${esc(mark.text)}</strong>` : plainOf(r)}${times} <span class="who">${esc(r.actor?.id ?? '')}</span> ${when}${why}</li>`;
}

// Whether two rows of people or agents say the same; the one entry they share then counts them.
const same = (a, b) => ['type', 'outcome', 'reason', 'returnTo', 'finished'].every((k) => (a[k] ?? null) === (b[k] ?? null)) && a.actor?.id === b.actor?.id;

// rows: the history rows in the order they were written; now: the current time in ms; project: its key, for the links
// to its runs. Returns the card's inner HTML.
export function historyCard(rows, now, project = null) {
  if (!rows?.length) return '<ul class="history"><li class="empty">No receipts.</li></ul>';
  const groups = [];
  let stage = 'REFINING';
  for (const r of rows) {
    stage = stageOf(r, stage);
    if (groups.at(-1)?.stage !== stage) groups.push({ stage, entries: [] });
    const entries = groups.at(-1).entries;
    const run = r.actor?.id?.match(NODE);
    const last = entries.at(-1)?.[0].actor?.id?.match(NODE);
    // Consecutive receipts of one workflow run and round fold into one entry, as do equal ones of one person or agent.
    if (run && last && run[1] === last[1] && run[2].match(/-r\d+$/)?.[0] === last[2].match(/-r\d+$/)?.[0]) entries.at(-1).push(r);
    else if (!run && !last && entries.length && same(entries.at(-1)[0], r)) entries.at(-1).push(r);
    else entries.push([r]);
  }
  const timeline = groups.map((g) => `<li class="tl-stage" data-stage="${esc(g.stage)}"><h3 class="tl-heading">${esc(g.stage)}</h3><ul class="tl-entries">${g.entries.map((e) => entry(e, now, project)).join('')}</ul></li>`).join('');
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
