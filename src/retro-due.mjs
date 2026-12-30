// When the delivery retrospective is due (DH-1459): the first deliveryRetro threshold (hours, accepted tasks, landed
// lanes) reached since the last passed hornbook-retro run, as the run journal records it. The rule is pure; the reader
// takes the facts from the project's run journal, its closed lanes and the ledger.
import { taskScript } from './task-branch.mjs';
import { journalLines } from './verdict-recording.mjs';
import { landedLaneTimes } from './lane.mjs';
import { deliveryRetroSetting, readProjectManifest } from './manifest.mjs';
import { manifestName, manifestPath } from './names.mjs';
import { retroList, waitingCount } from './retro-file.mjs';
import { exists } from './util.mjs';

export const RETRO = 'hornbook-retro';
const HOUR = 3600000;
const ORDER = [['hours', 'everyHours'], ['accepted', 'everyAccepted'], ['landed', 'everyLanded']];

// setting: deliveryRetroSetting's answer. lastRetro, firstRun: ISO times or null; accepted, landed: ISO times of the
// tasks that reached DONE and the integrations that landed; now: ms. The period starts at lastRetro, or at the first
// recorded run when there was none; with neither nothing is due. `reached` names the first threshold met, in ORDER.
export function retroDue(setting, { lastRetro = null, firstRun = null, accepted = [], landed = [], now }) {
  const since = lastRetro ?? firstRun;
  const start = Date.parse(since);
  const count = (times) => (Number.isFinite(start) ? times.filter((t) => Date.parse(t) >= start).length : 0);
  const values = { hours: Number.isFinite(start) ? Math.floor((now - start) / HOUR) : 0, accepted: count(accepted), landed: count(landed) };
  const progress = Object.fromEntries(ORDER.map(([name, key]) => [name, { value: values[name], every: setting[key] }]));
  const reached = setting.off || !Number.isFinite(start) ? null
    : ORDER.map(([name]) => name).find((name) => progress[name].every !== null && progress[name].value >= progress[name].every) ?? null;
  return { due: reached !== null, reached, since: Number.isFinite(start) ? since : null, progress };
}

// From the journal's rows: the end of the last passed retrospective, the first recorded time and the passed integration runs.
export function journalRetroFacts(rows) {
  let lastRetro = null, firstRun = null;
  const integrated = [];
  for (const r of rows) {
    if (!Number.isFinite(Date.parse(r?.at))) continue;
    firstRun ??= r.at;
    if (r.verdict !== 'passed') continue;
    if (r.workflow === RETRO && !(Date.parse(lastRetro) >= Date.parse(r.at))) lastRetro = r.at;
    if (r.workflow === 'hornbook-integrate') integrated.push(r.at);
  }
  return { lastRetro, firstRun, integrated };
}

const acceptedSince = (project, since) => taskScript(project, ['report', '--since', since, '--no-fetch', '--json']).done.map((d) => d.at);

// The facts of a real project, read when the pump or the brief looks: the setting from the project's own manifest (a bad
// value throws, naming its key), and, unless it is off, the journal, the landed lanes and the tasks accepted in the period.
export function readRetroFacts(project, readAccepted = acceptedSince) {
  const setting = deliveryRetroSetting(readProjectManifest(project), manifestName(project));
  if (setting.off) return { setting };
  const { lastRetro, firstRun, integrated } = journalRetroFacts(journalLines(project));
  const since = lastRetro ?? firstRun;
  const accepted = since && setting.everyAccepted !== null ? readAccepted(project, since) : [];
  return { setting, lastRetro, firstRun, accepted, landed: [...integrated, ...landedLaneTimes(project)] };
}

// DH-2941: hb brief's overdue report, { since, first }, or null. A pump starts the report when it is due, so overdue is the
// same rule at twice the project's pace. accepted: the times of the DONE tasks the brief has read already.
export function retroOverdue(project, { now, accepted }) {
  if (!exists(manifestPath(project))) return null;
  const { setting, ...facts } = readRetroFacts(project, () => accepted);
  const twice = { ...setting, ...Object.fromEntries(ORDER.map(([, key]) => [key, setting[key] && setting[key] * 2])) };
  const { due, since } = retroDue(twice, { ...facts, now: Date.parse(now) });
  return due ? { since, first: !facts.lastRetro } : null;
}

// DH-3017: the passed reports of the last seven times 24 hours before now (ms) with proposals nobody has decided on, newest
// first: { run, at, waiting, total }, or { run, at, reason } for one that cannot be read, which is never taken for nothing
// waiting. From the run journal and the run's own files, not the ledger, and whether the cadence is on or off.
export function waitingReports(project, now) {
  const rows = journalLines(project);
  const passed = new Map(rows.filter((r) => r.workflow === RETRO && r.verdict === 'passed' && typeof r.run === 'string' && now - Date.parse(r.at) <= 7 * 24 * HOUR).map((r) => [r.run, r.at]));
  return [...passed].sort(([, a], [, b]) => Date.parse(b) - Date.parse(a)).flatMap(([run, at]) => {
    try {
      const list = retroList(project, run, rows), waiting = waitingCount(list);
      return waiting ? [{ run, at, waiting, total: list.proposals.length }] : [];
    } catch (e) { return [{ run, at, reason: e.message.replace(/^retro: /, '').replace(/\s+/g, ' ') }]; }
  });
}
export const waitingLine = (r) => `delivery report ${r.run} of ${r.at.slice(0, 10)}: ${r.reason
  ? `how many proposals wait is unknown (${r.reason}); look at it with hb retro ${r.run}`
  : `${r.waiting} of ${r.total} proposals wait for a decision; list them with hb retro ${r.run}`}`;
export const unreadLine = (reason) => `the delivery reports of the last seven days could not be read: ${reason}; whether their proposals wait is unknown until they can`;
// The lines of hb brief and hb start for waitingReports' answer, or for { unavailable } when the reports could not be read at all.
export const waitingLines = (reports) => (reports.unavailable ? [unreadLine(reports.unavailable)] : reports.map(waitingLine));
