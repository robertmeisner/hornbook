// DH-3071: Metrics of a project opened by its address: the runs its backlog recorded, per kind of work. `hb metrics` is
// not asked there: its flow measures need every change of the backlog, and only the newest state was fetched.
import { runRecordReader } from './runs.mjs';
import { dash, escapeHtml as esc, panel } from './ui-components.mjs';
import { duration, money, percent, tokens as tokenCount } from './ui-numbers.mjs';
import { median, noRun, NOUN, readJournal, recordedRow } from './ui-workflows.mjs';
import { runList } from './ui-run-row.mjs';

const DAY_MS = 86400000;
const HEADERS = ['Work', 'Runs', 'Passed', 'Median time', 'Tokens', 'Cost'];
const sum = (values) => values.reduce((a, b) => a + b, 0);

// One line of the table. A figure only some of the runs recorded says how many did.
function line(name, runs) {
  const cell = (key, short, figure, why) => {
    const values = runs.map((r) => r[key]).filter((v) => v !== null), value = values.length ? figure(values) : null;
    const some = value !== null && values.length < runs.length ? ` <span class="meta">from ${values.length} of ${runs.length} runs</span>` : '';
    return `<td class="ov-num">${value === null ? dash(why) : value}<span class="ov-label"> ${short}</span>${some}</td>`;
  };
  const passed = runs.filter((r) => r.verdict === 'passed').length;
  return `<tr><td class="ov-title run-lead">${esc(name)}</td><td class="ov-num">${runs.length}<span class="ov-label"> ${runs.length === 1 ? 'run' : 'runs'}</span></td>
<td class="ov-num">${percent((passed / runs.length) * 100)}<span class="ov-label"> passed</span></td>
${cell('durationMs', 'median time', (v) => duration(median(v)), 'fewer than three of these runs recorded a start')}
${cell('tokens', 'tokens', (v) => tokenCount(sum(v)), 'no token count was recorded')}
${cell('usd', 'cost', (v) => esc(money(sum(v))), 'no cost was recorded')}</tr>`;
}

export function recordedMetrics(project, days, now) {
  const journal = readJournal(project.dir), readRecord = runRecordReader(project.dir), kinds = new Map(), all = [];
  for (const v of journal.verdicts) {
    if (!(Date.parse(v.at) > now - days * DAY_MS)) continue;
    const row = recordedRow(v, journal, readRecord), kind = NOUN[row.workflow] ?? row.workflow ?? 'Not recorded';
    kinds.set(kind, [...(kinds.get(kind) ?? []), row]);
    all.push(row);
  }
  const lines = [...kinds].sort((a, b) => b[1].length - a[1].length).map(([kind, runs]) => line(kind, runs));
  if (kinds.size > 1) lines.push(line('All', all));
  const body = all.length ? runList('ov-table', HEADERS, lines, { box: 'ov-scroll' }) : `<p class="empty">${esc(noRun(project, `in the last ${days} days`))}</p>`;
  return `${panel(`Runs of the last ${days} days`, body)}<p class="meta">How long a task takes from idea to done, first-pass builds and the trend need every change of the backlog. Only its newest state is copied here, so they are not known.</p>`;
}
