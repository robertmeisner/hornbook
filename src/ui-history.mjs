// The History card of a task's page (DH-1389): the rows of `hb task history --json` as a timeline of consecutive stage
// groups, with decisions, returns, pauses and the landing marked (DH-2879), each workflow run's receipts folded into one
// plain-words line, and the raw rows behind a closed "All receipts" disclosure.
import { ago, dateTime, escapeHtml as esc, stageLabel } from './ui-components.mjs';
import { stageName } from './ui-assets/fun/stage-names.mjs';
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
    case 'owner-decision': return { text: `Owner decision: ${outcome}${outcome === 'reject' && r.returnTo ? `, back to ${stageName(r.returnTo)}` : ''}`, why: outcome === 'reject' };
    case 'checkpoint': return { text: 'Paused', why: true };
    case 'scope-change': return { text: 'Returned: scope change', why: true };
    // A release that ended finished work is no return, and an older release does not say which it was.
    case 'release': return r.finished === false ? { text: 'Returned: claim released', why: true } : null;
    // The receipt is written once the change is on the integration branch and holds no outcome of its own.
    case 'verify': return { text: !outcome || outcome === 'passed' ? 'Landed' : `Landing check: ${outcome}` };
    case 'direct': return { text: 'Landed' };
    // A record of the whole ledger, which moves the task by no receipt of its own.
    case 'upgrade-accepted': return { text: 'Move by an upgrade accepted', why: true };
    default: return null;
  }
}

// DH-2898: what each other kind of record means, in words; a kind this page does not know keeps its own name.
const SAYS = {
  draft: 'Draft written', grill: 'Draft reviewed', adjudication: 'Findings weighed', recheck: 'Rechecked',
  claim: 'Claimed for building', heartbeat: 'Still at work', resume: 'Resumed', release: 'Claim ended',
  delegation: 'Role lent to an agent', appointment: 'Coordinator appointed', 'role-change': 'Roles changed',
  handover: 'Handed over to another agent', 'handover-summary': 'Handed over to another agent',
  'handover-open': 'Handed over to another agent', 'handover-open-summary': 'Handed over to another agent',
  // An hb that keeps no quotations stores a decision under these names and shows it under the ordinary one (DH-2979).
  'resume-summary': 'Resumed', 'delegation-summary': 'Role lent to an agent', 'po-decision-summary': 'PO decision', 'owner-decision-summary': 'Owner decision',
  'dependency-override': 'Allowed to start before a task it depends on', migrated: 'Taken over from an older backlog',
  'fast-lane': 'Fast lane chosen or declined', 'fast-lane-diff': 'Change confirmed small enough for the fast lane',
  'path-change': 'Planned files changed', interpretation: 'Meaning of the task settled', close: 'Closed', reopen: 'Reopened',
  fixes: 'Repairs a defect of another task', answer: "A reviewer's question answered", landing: 'Later arrival on another branch',
  'groom-hold': 'Hold on refinement set or lifted', 'start-hold': 'Hold on the start set or lifted', 'still-waits': 'Reason to wait checked: it still holds', 'land-yes': 'Yes to landing given or taken back', evidence: 'Evidence kept',
  'repair-owed': 'Repaired merge still fails a check: a build is next',
  redaction: 'Private details removed from the records',
};
// The same record type holds the choice of the lane and its reversal; an older task script does not say which it was.
const LANE = { observable: 'Put on the fast lane', full: 'Full route chosen' };
const GOAL = { yes: 'Serves the goal', partly: 'Serves the goal in part', no: 'Does not serve the goal' };
// The run a build's record names, by its session.
const sessionOf = (r) => (r.type === 'run' && /^[0-9a-f-]{32,36}$/i.test(r.actor?.session ?? '') ? r.actor.session : null);

function plainOf(r, project) {
  const verdict = verdictOf(r), type = (text) => `<span class="type">${text}</span>`;
  if (r.type === 'release' && r.finished) return type('Claim ended with the work done');
  if (verdict) return type(`${r.type === 'review' ? 'Review' : 'Recheck'}: ${esc(verdict)}`);
  if (r.type === 'run') {
    const said = `Build ${esc(r.outcome ?? 'ended')}`, id = sessionOf(r);
    return type(id && project ? `<a href="${esc(runHref({ key: project }, id))}">${said}</a>` : said);
  }
  const says = r.type === 'goal-fit' ? GOAL[r.outcome] : r.type === 'fast-lane' && LANE[r.attestation] ? LANE[r.attestation] : Object.hasOwn(SAYS, r.type) ? SAYS[r.type] : null;
  return says ? type(says) : `${type(esc(r.type))}${r.outcome ? ` <span class="outcome">${esc(r.outcome)}</span>` : ''}`;
}

// DH-2898: how a finished task came to its end, from its history: what the review said last, when the change landed and
// when the result was accepted; what no record says is left out, and '' when none does.
export function settledLine(rows, now) {
  const last = (test) => rows?.findLast(test);
  const review = last((r) => (r.type === 'review' || r.type === 'recheck') && r.outcome);
  const landed = last((r) => r.type === 'direct' || (r.type === 'verify' && (!r.outcome || r.outcome === 'passed')));
  const accepted = last((r) => r.type === 'owner-decision' && r.outcome === 'accept');
  const line = [review && `review ${esc(verdictWords(review.outcome))}`, landed && `landed ${ago(landed.at, now)}`, accepted && `accepted ${ago(accepted.at, now)}`].filter(Boolean).join(' · ');
  return line && line[0].toUpperCase() + line.slice(1);
}

function entry(rows, now, project) {
  const [r] = rows;
  const node = r.actor?.id?.match(NODE);
  const when = `<span class="who">${ago(rows.at(-1).at, now)}</span>`;
  if (node) return `<li class="tl-entry">${runLine(rows, node[1], node[2], project)} ${when}</li>`;
  const mark = markOf(r);
  const times = rows.length > 1 ? ` <span class="tl-times">× ${rows.length}</span>` : '';
  const why = mark?.why && r.reason ? ` <div class="tl-reason">${itemText(r.reason)}</div>` : '';
  return `<li class="tl-entry${mark ? ' mark' : ''}">${mark ? `<strong>${esc(mark.text)}</strong>` : plainOf(r, project)}${times} <span class="who">${esc(r.actor?.id ?? '')}</span> ${when}${why}</li>`;
}

// Whether two rows of people or agents say the same; the one entry they share then counts them.
const same = (a, b) => ['type', 'outcome', 'reason', 'returnTo', 'finished', 'attestation'].every((k) => (a[k] ?? null) === (b[k] ?? null)) && a.actor?.id === b.actor?.id && sessionOf(a) === sessionOf(b);

// rows: the history rows in the order they were written; now: the current time in ms; project: its key, for the links
// to its runs; cancelled: whether the build of a `run` row was cancelled, which the timeline then says (DH-2908), while
// the raw list keeps the record's own word. Returns the card's inner HTML.
export function historyCard(rows, now, project = null, cancelled = () => false) {
  if (!rows?.length) return '<ul class="history"><li class="empty">No receipts.</li></ul>';
  const groups = [];
  let stage = 'REFINING';
  for (const row of rows) {
    const r = sessionOf(row) && cancelled(row) ? { ...row, outcome: 'cancelled' } : row;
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
  const timeline = groups.map((g) => `<li class="tl-stage" data-stage="${esc(g.stage)}"><h3 class="tl-heading">${stageLabel(g.stage)}</h3><ul class="tl-entries">${g.entries.map((e) => entry(e, now, project)).join('')}</ul></li>`).join('');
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
