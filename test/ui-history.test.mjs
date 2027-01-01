// DH-1389: the task page's History card reads as a timeline of stage groups, decisions and folded workflow runs, with the
// raw receipts behind a closed "All receipts" disclosure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TYPES } from '../components/backlog/lib/state.mjs';
import { historyCard } from '../src/ui-history.mjs';

const NOW = Date.parse('2026-12-02T12:00:00.000Z');
const RUN1 = '383bdb18-2b1e-4762-8679-05687019154b';
const RUN2 = '48c34919-312c-43d0-ac27-569f710c8281';
let minute = 0;
// One history row as `hb task history --json` gives it, each one minute after the one before.
const row = (type, id, outcome = null) => ({
  type, at: new Date(NOW - (100 - minute++) * 60000).toISOString(), outcome, role: 'r', receipt: `receipts/DH-1/${minute}-${type}.json`,
  actor: { kind: id.startsWith('archon:') ? 'workflow-node' : id.startsWith('human:') ? 'human' : 'agent', id },
});
const node = (run, step) => `archon:${run}:${step}`;
const HISTORY = [
  row('draft', 'claude:dh-coordinator'),
  row('draft', node(RUN1, 'draft-r1')),
  row('grill', node(RUN1, 'grill-structure-r1')),
  row('grill', node(RUN1, 'grill-scope-r1')),
  row('recheck', node(RUN2, 'recheck-r2')),
  row('po-decision', 'claude:dh-coordinator', 'approve'),
  row('claim', 'claude:builder'),
  row('run', 'claude:builder', 'passed'),
  row('checkpoint', 'human:robert'),
  row('review', node(RUN2, 'review-code-r1')),
  row('verify', 'claude:dh-coordinator', 'passed'),
  row('owner-decision', 'human:robert', 'reject'),
  row('claim', 'claude:builder'),
  row('owner-decision', 'human:robert', 'accept'),
];
const html = historyCard(HISTORY, NOW);
const [timeline, raw = ''] = html.split('<details');
const entries = [...timeline.matchAll(/<li class="tl-entry[^"]*">([\s\S]*?)<\/li>/g)].map((m) => m[0]);

test('criterion 1: stage groups follow the receipts in order, a rejection leading back to IMPLEMENTING', () => {
  const headings = [...timeline.matchAll(/<h3 class="tl-heading"><span class="stage-name" title="([A-Z]+)">([^<]*)<span class="sr-only"> \(\1\)<\/span><\/span><\/h3>/g)].map((m) => m[2]);
  assert.deepEqual(headings, ['Refinement', 'Ready', 'Build', 'Review', 'Waiting to land', 'To accept', 'Build', 'Done']);
});

test('criterion 2: decisions and a pause are marked entries naming their outcome', () => {
  const marked = entries.filter((e) => e.startsWith('<li class="tl-entry mark">'));
  for (const word of ['approve', 'accept', 'reject', 'Paused']) {
    assert.ok(marked.some((e) => new RegExp(`\\b${word}\\b`).test(e)), `a marked entry names ${word}`);
  }
  assert.equal(marked.length, 5, 'the po-decision, both owner-decisions, the checkpoint and the landing (DH-2879), nothing else');
});

test('criterion 3: one run and round fold into one plain-words entry; agents and people stay one entry each', () => {
  assert.equal(entries.filter((e) => e.includes('Groom run 383bdb18, round 1: a draft and 2 grills')).length, 1);
  assert.equal(entries.filter((e) => e.includes('Groom run 48c34919, round 2: a recheck')).length, 1, 'a second run is its own entry');
  assert.equal(entries.filter((e) => e.includes('Review run 48c34919, round 1: a review')).length, 1, 'a review step is named Review');
  assert.equal(entries.filter((e) => e.includes('claude:builder')).length, 3, 'two claims and a run, one entry each');
  assert.equal(entries.length, 12, 'fourteen receipts, three of them folded into one entry');
});

test('criterion 4: no full workflow-node id outside the raw list, relative times, and the closed raw list', () => {
  assert.doesNotMatch(timeline, /archon:[0-9a-f-]{36}:/, 'no full workflow-node id in the timeline');
  for (const e of entries) {
    const time = e.match(/<time datetime="([^"]+)" title="([^"]+)">([^<]+)<\/time>/);
    assert.ok(time, `the entry has a time: ${e}`);
    assert.equal(time[1], time[2]);
    assert.match(time[2], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, 'the title is the full ISO time');
    assert.match(time[3], /^(just now|\d+ (min|h|d) ago)$/, 'the text is relative');
  }
  const last = HISTORY.at(-1).at;
  assert.ok(entries.at(-1).includes(`title="${last}">1 h ago</time>`), 'the latest entry carries its own time');
  assert.ok(entries.find((e) => e.includes('383bdb18')).includes(`title="${HISTORY[3].at}"`), "a folded entry shows its latest receipt's time");
  assert.ok(raw.startsWith(' class="all-receipts"><summary>All receipts (14)</summary>'), 'a closed disclosure titled with the count');
  assert.doesNotMatch(raw.slice(0, raw.indexOf('>')), /\bopen\b/, 'the disclosure is closed');
  assert.equal([...raw.matchAll(/<li class="history-row">/g)].length, 14, 'every receipt is a raw row');
  for (const r of HISTORY) assert.ok(raw.includes(`<span class="who">${r.actor.id}</span>`), `the raw list keeps ${r.actor.id}`);
  assert.match(historyCard([], NOW), /No receipts\./, 'an empty history says so');
  assert.doesNotMatch(historyCard([], NOW), /<details/, 'and has no disclosure');
});

test('a relative time reads "5 min ago" against the fixed now', () => {
  const at = new Date(NOW - 5 * 60000).toISOString();
  assert.match(historyCard([{ type: 'claim', at, actor: { kind: 'agent', id: 'claude:x' }, outcome: null }], NOW), new RegExp(`<time datetime="${at}" title="${at}">5 min ago</time>`));
});

// DH-2879: what each entry says. One row with the fields a case needs; a row of an older release lacks them.
const plain = (html) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const lines = (rows, project = 'shop') => {
  const [shown] = historyCard(rows, NOW, project).split('<details class="all-receipts"');
  return { shown, entries: [...shown.matchAll(/<li class="tl-entry[^"]*">([\s\S]*?)<\/li>/g)].map((m) => ({ html: m[0], text: plain(m[1]) })) };
};
const one = (r) => { const { entries } = lines([r]); assert.equal(entries.length, 1); return entries[0]; };

test('DH-2879 verdicts: a review run says approved, asked for changes or recorded no verdict, in every spelling, and links its run', () => {
  const verdictOf = (outcome, type = 'review') => one(row(type, node(RUN2, 'review-code-r1'), outcome));
  for (const word of ['approve', 'APPROVE', 'approved']) assert.match(verdictOf(word).text, /^Review run 48c34919, round 1: a review that approved /, word);
  for (const word of ['changes', 'request_changes', 'request changes', 'request-changes', 'reject', 'REJECT']) assert.match(verdictOf(word).text, /: a review that asked for changes /, word);
  assert.match(verdictOf(null).text, /: a review that recorded no verdict /);
  assert.match(verdictOf('parked').text, /: a review that recorded parked /, 'a word hb does not know is shown as it is');
  assert.match(verdictOf('approve', 'recheck').text, /: a recheck that approved /, 'a recheck of the code that carries a verdict');
  assert.doesNotMatch(verdictOf(null, 'recheck').text, /verdict/, 'a recheck of a task carries none');
  assert.ok(verdictOf('approve').html.includes(`<a href="/p/shop/workflows/run/${RUN2}">48c34919</a>`), verdictOf('approve').html);
  const two = lines([row('review', node(RUN2, 'review-code-r1'), 'approve'), row('review', node(RUN2, 'review-tests-r1'), 'approve'), row('review', node(RUN2, 'review-docs-r1'), 'changes')]).entries;
  assert.equal(two.length, 1);
  assert.match(two[0].text, /: 2 reviews that approved and a review that asked for changes /, 'reviews of one run are counted by verdict');
  assert.match(one(row('review', 'claude:reviewer', 'approve')).text, /^Review: approved claude:reviewer /, 'a review a person or agent recorded');
});

test('DH-2879 reasons: a rejection, a return and a pause say why; one without a reason guesses none', () => {
  const rejection = one({ ...row('owner-decision', 'human:robert', 'reject'), reason: 'The labels are <b>too</b> small', returnTo: 'VERIFY' });
  assert.match(rejection.text, /^Owner decision: reject, back to Waiting to land human:robert .* ago The labels are &lt;b&gt;too&lt;\/b&gt; small$/);
  assert.match(one({ ...row('scope-change', 'human:robert'), reason: 'Two sizes instead of one' }).text, /^Returned: scope change .*Two sizes instead of one$/);
  assert.match(one({ ...row('release', 'codex:w1'), reason: 'Another session goes on', finished: false }).text, /^Returned: claim released .*Another session goes on$/);
  assert.match(one({ ...row('checkpoint', 'human:robert'), reason: 'The shop is closed' }).text, /^Paused human:robert .*The shop is closed$/);
  const long = `Long-Start ${'and so it goes on '.repeat(20)}Long-End`;
  const folded = one({ ...row('checkpoint', 'human:robert'), reason: long }).html;
  assert.ok(folded.indexOf('Long-End') > folded.indexOf('<summary>'), 'a long reason folds');
  assert.match(one(row('po-decision', 'human:robert', 'decline')).text, /^PO decision: decline, no reason recorded /);
  for (const r of [row('owner-decision', 'human:robert', 'reject'), row('scope-change', 'human:robert'), row('checkpoint', 'human:robert')]) assert.doesNotMatch(one(r).html, /tl-reason|undefined|null/, r.type);
});

test('DH-2879 releases: one that ends finished work is no return, and one an older release gives stays neutral', () => {
  assert.match(one({ ...row('release', 'claude:coord'), reason: 'landed', finished: true }).text, /^Claim ended with the work done /);
  const old = one({ ...row('release', 'claude:coord'), reason: 'landed' });
  assert.match(old.text, /^Claim ended claude:coord /);
  assert.doesNotMatch(old.text, /Returned/);
});

test('DH-2879 landing: the landing is a marked entry; a later arrival on another branch reads as that and leaves the stage', () => {
  const { shown, entries } = lines([row('review', 'claude:reviewer', 'approve'), row('verify', 'claude:coord'), row('owner-decision', 'human:robert', 'accept'), row('landing', 'claude:coord')]);
  assert.match(entries[1].html, /^<li class="tl-entry mark"><strong>Landed<\/strong>/);
  assert.match(entries[3].text, /^Later arrival on another branch /);
  assert.deepEqual([...shown.matchAll(/data-stage="([A-Z]+)"/g)].map((m) => m[1]), ['REVIEW', 'VERIFY', 'DONE'], 'the later arrival opens no stage');
  assert.match(one(row('direct', 'claude:coord')).html, /<strong>Landed<\/strong>/, 'work landed directly');
  assert.match(one(row('verify', 'claude:coord', 'passed')).html, /<strong>Landed<\/strong>/, 'an outcome that says the same');
  const failed = one(row('verify', 'claude:coord', 'failed')).text;
  assert.match(failed, /^Landing check: failed /);
  assert.doesNotMatch(failed, /Landed/);
});

test('DH-2879 repeats: equal rows that follow each other are one entry with their number and the time of the last', () => {
  const beats = [row('claim', 'codex:w1'), row('heartbeat', 'codex:w1'), row('heartbeat', 'codex:w1'), row('heartbeat', 'codex:w1'), row('heartbeat', 'codex:w2')];
  const { entries } = lines(beats);
  assert.equal(entries.length, 3);
  assert.match(entries[1].text, /^Still at work × 3 codex:w1 /);
  assert.ok(entries[1].html.includes(`title="${beats[3].at}"`));
  assert.doesNotMatch(entries[2].text, /×/, 'another actor is another entry');
  const pauses = [{ ...row('checkpoint', 'human:robert'), reason: 'One' }, { ...row('checkpoint', 'human:robert'), reason: 'Two' }];
  assert.equal(lines(pauses).entries.length, 2, 'another reason is another entry');
});

// DH-2898: every kind of record hb writes reads in words, never by its bare name.
test('DH-2898: each kind of record hb writes has words of its own, and a build links its run', () => {
  const words = {
    draft: 'Draft written', grill: 'Draft reviewed', adjudication: 'Findings weighed', recheck: 'Rechecked', claim: 'Claimed for building',
    heartbeat: 'Still at work', resume: 'Resumed', release: 'Claim ended', delegation: 'Role lent to an agent', appointment: 'Coordinator appointed',
    handover: 'Handed over to another agent', 'handover-summary': 'Handed over to another agent',
    'handover-open': 'Handed over to another agent', 'handover-open-summary': 'Handed over to another agent',
    'resume-summary': 'Resumed', 'delegation-summary': 'Role lent to an agent', 'po-decision-summary': 'PO decision', 'owner-decision-summary': 'Owner decision',
    'dependency-override': 'Allowed to start before a task it depends on', migrated: 'Taken over from an older backlog',
    'fast-lane': 'Fast lane chosen or declined', 'fast-lane-diff': 'Change confirmed small enough for the fast lane',
    'path-change': 'Planned files changed', 'role-change': 'Roles changed', interpretation: 'Meaning of the task settled',
    close: 'Closed', reopen: 'Reopened', fixes: 'Repairs a defect of another task', answer: "A reviewer's question answered",
    landing: 'Later arrival on another branch', 'groom-hold': 'Hold on refinement set or lifted', 'start-hold': 'Hold on the start set or lifted', 'still-waits': 'Reason to wait checked: it still holds', 'land-yes': 'Yes to landing given or taken back', 'upgrade-accepted': 'Move by an upgrade accepted',
    'repair-owed': 'Repaired merge still fails a check: a build is next',
    evidence: 'Evidence kept', redaction: 'Private details removed from the records',
    review: 'Review: recorded no verdict', verify: 'Landed', direct: 'Landed', checkpoint: 'Paused', 'scope-change': 'Returned: scope change',
  };
  const cases = [...Object.entries(words).map(([type, said]) => [type, null, said]),
    ['goal-fit', 'yes', 'Serves the goal'], ['goal-fit', 'partly', 'Serves the goal in part'], ['goal-fit', 'no', 'Does not serve the goal'],
    ['run', 'passed', 'Build passed'], ['run', 'blocked', 'Build blocked'],
    ['po-decision', 'approve', 'PO decision: approve'], ['owner-decision', 'accept', 'Owner decision: accept']];
  assert.deepEqual([...TYPES].filter((type) => !cases.some(([known]) => known === type)), [], 'no kind is missing here');
  for (const [type, outcome, said] of cases) assert.ok(one(row(type, 'claude:coord', outcome)).text.startsWith(`${said} claude:coord `), `${type}: ${one(row(type, 'claude:coord', outcome)).text}`);
  assert.match(one(row('later-kind', 'claude:coord')).text, /^later-kind claude:coord /, 'a kind this release does not know keeps its name');

  const build = (outcome, session) => { const r = row('run', 'claude:builder', outcome); return { ...r, actor: { ...r.actor, session } }; };
  for (const outcome of ['passed', 'blocked']) assert.ok(one(build(outcome, RUN1)).html.includes(`<a href="/p/shop/workflows/run/${RUN1}">Build ${outcome}</a>`), one(build(outcome, RUN1)).html);
  assert.doesNotMatch(one(build('passed', 'unknown')).html, /<a /, 'a record that names no run links none');
  assert.equal(lines([build('blocked', RUN1), build('blocked', RUN2)]).entries.length, 2, 'two builds are two entries, each with its link');
});

// One record type holds both the choice of the fast lane and its reversal; an older task script does not say which it was.
test('DH-2898: the choice of the fast lane and the way back to the full route read apart and never as one entry', () => {
  const lane = (attestation) => ({ ...row('fast-lane', 'claude:coord'), attestation });
  const { entries } = lines([lane('observable'), lane('full'), lane('full'), row('fast-lane', 'claude:coord')]);
  assert.deepEqual(entries.map((e) => e.text.split(' claude:coord')[0]), ['Put on the fast lane', 'Full route chosen × 2', 'Fast lane chosen or declined']);
});
