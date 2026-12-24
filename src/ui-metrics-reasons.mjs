// DH-2884: the fold under the Metrics tiles that leads to the builds of the shown group that did not pass at first. The
// report names the runs of the period; why a build did not pass is in its own run record, so the records are read after
// the numbers are drawn, a few at a time, and once per report and group. The words follow stopCause of src/runs.mjs; a
// build without a recorded reason gets none.
import { details, escapeHtml as esc } from './ui-components.mjs';
import { firstTimeRound, readRunJournal, rounds, runJournalRows, runRecordReader, stopCause } from './runs.mjs';
import { cancellation } from './ui-run-reason.mjs';
import { idTitle, runHref } from './ui-run-row.mjs';

const BUILD = 'hornbook-task';
// On a tie the earlier reason comes first.
const REASONS = {
  repair: 'passed after a repair round', checks: 'checks failed', findings: 'review findings left open', question: 'stopped at a question', limit: 'reached a limit',
  unfinished: 'build not finished', harness: 'fault in hb', provider: 'fault at the model provider', cancelled: 'cancelled', interrupted: 'interrupted',
};
const NAMED = 3;
const AT_ONCE = 10;
const pause = () => new Promise((resolve) => setImmediate(resolve));

// The builds among `runs` that did not pass at first, newest first, each `{ run, task, reason }`. Only the record of a
// passed build tells its rounds, so those are read last and only until all `count` builds are found.
async function readMissed(dir, runs, count) {
  await pause();
  const latest = new Map();
  for (const { row } of runJournalRows(readRunJournal(dir))) if (typeof row?.run === 'string' && row.verdict) latest.set(row.run, row);
  const builds = runs.flatMap(({ run, task }) => (latest.has(run) ? [{ run, task, row: latest.get(run) }] : []))
    .sort((a, b) => (a.row.verdict === 'passed') - (b.row.verdict === 'passed') || (Date.parse(b.row.at) || 0) - (Date.parse(a.row.at) || 0));
  const read = runRecordReader(dir), missed = [];
  for (const [i, { run, task, row }] of builds.entries()) {
    const passed = row.verdict === 'passed';
    if (passed && count !== null && missed.length >= count) break;
    if (i % AT_ONCE === AT_ONCE - 1) await pause();
    const { record } = read(row.artifacts);
    // Left out as the rate leaves them out; a passed build without a record tells no round, so it is not called a miss.
    if (record?.checksNotApplicable?.state === 'not-applicable' || (passed && !record) || (record && firstTimeRound(BUILD, row.verdict, rounds(BUILD, record)))) continue;
    const reason = passed ? 'repair' : cancellation(row, record) ? 'cancelled' : record && stopCause(record, row.verdict);
    missed.push({ run, task, reason: Object.hasOwn(REASONS, reason ?? '') ? reason : null });
  }
  return missed;
}

// DH-2897: whether the journal holds an ended run that started in the window, as the report counts runs: by the start in its
// record, else by its first row. A journal that cannot be opened tells nothing, so its runs count as recorded.
export function runRecorded(dir, { since, until }) {
  const from = Date.parse(since), to = Date.parse(until), first = new Map(), ended = new Map();
  let content;
  try { content = readRunJournal(dir); } catch { return true; }
  for (const { row } of runJournalRows(content)) {
    if (typeof row?.run !== 'string') continue;
    if (row.at && !first.has(row.run)) first.set(row.run, row.at);
    if (row.verdict === 'passed' || row.verdict === 'blocked') ended.set(row.run, row);
  }
  const read = runRecordReader(dir);
  return [...ended.values()].some((row) => {
    if (Date.parse(row.at) < from) return false;
    const start = Date.parse(read(row.artifacts).record?.startedAt ?? first.get(row.run));
    return start >= from && start < to;
  });
}

const counted = (n) => `${n} build${n === 1 ? '' : 's'}`;
const line = (n) => (n ? `<p class="missed-line">${counted(n)} did not pass at first</p>` : '');

function fold(project, missed, count) {
  if (!missed.length) return line(count);
  const by = Object.keys(REASONS).map((reason) => ({ words: REASONS[reason], builds: missed.filter((b) => b.reason === reason) }))
    .filter((g) => g.builds.length).sort((a, b) => b.builds.length - a.builds.length);
  const first = by.slice(0, NAMED), all = Math.max(count ?? 0, missed.length);
  // The numbers add up: the builds of the groups left out and those without a reason are the others.
  const others = first.length ? all - first.reduce((sum, g) => sum + g.builds.length, 0) : 0;
  const named = `${first.map((g) => `${g.words} (${g.builds.length})`).join(', ')}${others ? ` and ${others} other${others === 1 ? '' : 's'}` : ''}`;
  const links = (builds) => builds.map((b) => `<a href="${esc(runHref(project, b.run))}" title="${esc(idTitle(b.run))}">${esc(b.task ?? b.run)}</a>`).join(' ');
  const bare = missed.filter((b) => !b.reason);
  const groups = [...by.map((g) => [g.words.charAt(0).toUpperCase() + g.words.slice(1), g.builds]), ...(bare.length ? [[by.length ? 'No reason recorded' : '', bare]] : [])];
  const more = (count ?? 0) - missed.length;
  return details(`${counted(all)} did not pass at first${named ? `: ${named}` : ''}`,
    `${groups.map(([title, builds]) => `${title ? `<h3>${esc(title)}</h3>` : ''}<p class="missed-builds">${links(builds)}</p>`).join('')}${more > 0 ? `<p class="meta">${more} more build${more === 1 ? '' : 's'} cannot be listed</p>` : ''}`);
}

// The fold for cohort `key` of a report's project `p` and `rate`, its first-pass row: `{ pending, html }`. The number is
// there at once; without a readable journal or record it is all there is.
const kept = new WeakMap();
export function missedBuilds(project, p, key, rate) {
  if (typeof rate?.value !== 'number' || rate.value >= 1) return { pending: false, html: '' };
  const count = Number.isInteger(rate.eligibleCount) ? rate.eligibleCount - rate.sampleSize : null;
  const mine = kept.get(p) ?? kept.set(p, new Map()).get(p);
  if (!mine.has(key)) {
    const runs = (p.current.rollups?.runs ?? []).filter((r) => r.cohort === key && r.workflow === BUILD);
    const entry = { missed: runs.length ? null : [] };
    mine.set(key, entry);
    if (runs.length) readMissed(project.dir, runs, count).catch(() => []).then((missed) => { entry.missed = missed; });
  }
  const { missed } = mine.get(key);
  return missed ? { pending: false, html: fold(project, missed, count) } : { pending: true, html: line(count) };
}
