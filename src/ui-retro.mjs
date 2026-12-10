// DH-1461: the Delivery retrospective section of the hb ui Improvements view: the last passed hornbook-retro run with a
// link to its Workflows page and its proposals by kind and title, the deliveryRetro cadence in words, the progress toward each
// threshold by DH-1459's due rule and how to change it. It reads the project's settings file, run journal and closed
// lanes, the run's proposals.json and one pinned `report` read; it writes nothing and runs nothing. Text is escaped data.
import { journalLines } from './archon.mjs';
import { landedLaneTimes } from './lane.mjs';
import { deliveryRetroSetting, readProjectManifest } from './manifest.mjs';
import { manifestName } from './names.mjs';
import { journalRetroFacts, RETRO, retroDue } from './retro-due.mjs';
import { retroList } from './retro-file.mjs';
import { chip, escapeHtml as esc, howLink, problems } from './ui-components.mjs';
import { runHref } from './ui-workflows.mjs';

const HOUR = 3600000;
const KEYS = ['everyHours', 'everyAccepted', 'everyLanded', 'off'];
const UNITS = { hours: ['everyHours', 'hours'], accepted: ['everyAccepted', 'accepted tasks'], landed: ['everyLanded', 'landed lanes'] };
const oneLine = (e) => String(e?.message ?? e).split('\n').filter(Boolean).at(-1) ?? 'unreadable';
const when = (iso) => (Number.isFinite(Date.parse(iso)) ? `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC` : String(iso));
const dash = (reason) => `<span class="none" title="${esc(reason)}">—</span>`;

// The setting, the journal facts and the latest passed retrospective's run id; each unreadable source is named.
function facts(project) {
  const out = { problems: [] };
  try { out.setting = deliveryRetroSetting(readProjectManifest(project.dir), manifestName(project.dir)); } catch (e) { out.problems.push(`the deliveryRetro setting cannot be read: ${oneLine(e)}`); }
  try {
    const rows = journalLines(project.dir);
    Object.assign(out, journalRetroFacts(rows));
    out.run = rows.findLast((r) => r?.workflow === RETRO && r.verdict === 'passed' && r.at === out.lastRetro)?.run ?? null;
  } catch (e) { out.problems.push(`the run journal cannot be read: ${oneLine(e)}`); }
  return out;
}

// The pinned ledger read for the tasks accepted since the period began, or null when the count is not needed.
function reportArgs(project, f) {
  const since = f.lastRetro ?? f.firstRun;
  return f.setting && !f.setting.off && since && f.setting.everyAccepted !== null ? ['report', '--since', since, '--ref', project.ledger, '--no-fetch'] : null;
}

// What the view's route reads before the page renders, so rendering itself starts no process.
export function retroReads(project) {
  try { const args = reportArgs(project, facts(project)); return args ? [args] : []; } catch { return []; }
}

const cadence = (setting) => {
  if (setting.off) return 'Off: the pump starts no retrospective.';
  const parts = Object.values(UNITS).filter(([key]) => setting[key] !== null).map(([key, unit]) => `${setting[key]} ${unit}`);
  if (!parts.length) return 'No threshold is set, so the pump starts none.';
  return `every ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} or ${parts.at(-1)}` : parts[0]}${parts.length > 1 ? ', whichever comes first' : ''}`;
};

function nextDue(setting, due) {
  if (setting.off) return 'Not while the cadence is off.';
  if (due.due) return `${chip('Due now', 'stage-tag flag')} ${esc(`${due.progress[due.reached].every} ${UNITS[due.reached][1]} reached; the pump starts one when it next looks.`)}`;
  if (!due.since) return 'Not yet counted: the period starts at the first recorded run.';
  const left = Object.entries(UNITS).filter(([name]) => name !== 'hours' && due.progress[name].every !== null)
    .map(([name, [, unit]]) => `${due.progress[name].every - due.progress[name].value} more ${unit}`);
  const latest = setting.everyHours !== null ? `${when(new Date(Date.parse(due.since) + setting.everyHours * HOUR).toISOString())} at the latest` : '';
  return esc([latest, left.length ? `after ${left.join(' or ')}${latest ? ' if sooner' : ''}` : ''].filter(Boolean).join(', or '));
}

export function retroSection(project, { read, now = Date.now() }) {
  const f = facts(project);
  // DH-1832: the Workflows run page reads the whole journal, so it opens a retrospective older than the newest 50 rows.
  const last = f.run ? `${esc(when(f.lastRetro))} · <a href="${runHref(project, f.run)}" title="${esc(f.run)}">${RETRO}</a>` : f.problems.some((p) => p.startsWith('the run journal')) ? dash('The run journal cannot be read') : 'Never run';
  const rows = [['Last run', last]];
  if (f.setting) {
    let accepted = [];
    let acceptedProblem = null;
    const args = reportArgs(project, f);
    if (args) {
      try {
        const done = read(args)?.done;
        if (!Array.isArray(done)) throw new Error('it answered no done list');
        accepted = done.map((d) => d?.at);
      } catch (e) { acceptedProblem = `The accepted tasks cannot be read: ${oneLine(e)}`; }
    }
    let landed = f.integrated ?? [];
    try { landed = [...landed, ...landedLaneTimes(project.dir)]; } catch (e) { f.problems.push(`the landed lanes cannot be read: ${oneLine(e)}`); }
    const due = retroDue(f.setting, { lastRetro: f.lastRetro ?? null, firstRun: f.firstRun ?? null, accepted, landed, now });
    rows.push(['Cadence', esc(cadence(f.setting))]);
    if (!f.setting.off && due.since) {
      const progress = Object.entries(UNITS).filter(([name]) => due.progress[name].every !== null)
        .map(([name, [, unit]]) => (name === 'accepted' && acceptedProblem ? `${dash(acceptedProblem)} of ${due.progress[name].every} ${unit}` : esc(`${due.progress[name].value} of ${due.progress[name].every} ${unit}`)));
      if (progress.length) rows.push(['Progress', `${progress.join(' · ')} <span class="muted">since ${esc(when(due.since))}</span>`]);
    }
    rows.push(['Next due', nextDue(f.setting, due)]);
  }
  const keys = KEYS.map((k) => `<code>deliveryRetro.${k}</code>`);
  rows.push(['Change it', `Set ${keys.slice(0, -1).join(', ')} or ${keys.at(-1)} in the project's <code>${esc(safeName(project.dir))}</code>; start one by hand with <code>${esc('hb run hornbook-retro --as <host>:<name>')}</code>.`]);
  let proposals = '';
  if (f.run) {
    try {
      // DH-1832: each proposal is one row of the page's shared .imp-row layout, its kind beside its title.
      const items = retroList(project.dir, f.run).proposals.map((p) => `<li class="imp-row"><strong class="imp-title">${chip(p.kind || 'unknown')} ${esc(p.title)}</strong></li>`);
      proposals = `<h3>Proposals of the last run</h3>${items.length ? `<ul class="imp-items">${items.join('')}</ul>` : '<p class="empty">No proposals.</p>'}`;
    } catch (e) { f.problems.push(oneLine(e)); }
  }
  return `<section class="imp-card imp-retro"><h2>Delivery retrospective</h2>${howLink(project.key, 'improvements', 'delivery-retrospective')}${problems(f.problems)}<dl class="opt-facts">${rows.map(([dt, dd]) => `<dt>${dt}</dt><dd>${dd}</dd>`).join('')}</dl>${proposals}</section>`;
}

function safeName(dir) {
  try { return manifestName(dir); } catch { return 'hornbook.json'; }
}
