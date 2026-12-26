// The helpers the hb ui views share for a project's task list (DH-1226; the Backlog view itself folded into Tasks,
// DH-1440): the task list read every view shares, the fold, the ledger toggle, a waiting item's sentence, a task's age
// and the error view every ledger-reading view shows for a project that cannot be read.
import { checkText } from '../components/backlog/lib/after-landing-wait.mjs';
import { dateText, escapeHtml as escape } from './ui-components.mjs';
import { fromMemory } from './ui-reads.mjs';

// The task list at the page's ledger revision, one argument list for every view so the page reads it once.
export const listArgs = (project) => ['list', '--ref', project.ledger, '--no-fetch'];

// DH-2897: the titles of a project's tasks by id, from the list of every task the panel keeps; empty until that list is
// there, so no page waits for it.
export async function taskTitles(project, read) {
  if (!read || !project.ledger) return new Map();
  const args = ['list', '--all', '--ref', project.ledger, '--no-fetch'];
  try { return new Map(((await fromMemory(project, read, [], { optional: [args] }))(args)?.tasks ?? []).map((t) => [t.id, t.title])); } catch { return new Map(); }
}

// DH-1320: the cards a list shows before the rest fold away.
export const FOLD_AT = 8;

// shortcut: local stand-in for DH-1312 child 1's shared fold and details helpers; switch to those once they land.
// The first FOLD_AT items, then the rest behind a closed "Show N more" toggle (open when `open`); `wrap` makes a list.
export const fold = (items, wrap, open = false) => (items.length <= FOLD_AT ? wrap(items.join(''))
  : `${wrap(items.slice(0, FOLD_AT).join(''))}<details class="fold"${open ? ' open' : ''}><summary>Show ${items.length - FOLD_AT} more</summary>${wrap(items.slice(FOLD_AT).join(''))}</details>`);

// The ledger revision a page read, inside a toggle, so the lead stays one plain line; the page follows the tip (DH-1399).
export const ledgerToggle = (project) => `<details class="ledger-more"><summary>Ledger</summary>Read at ledger revision ${escape(String(project.ledger).slice(0, 12))}. The page checks the ledger every minute and reads a newer revision in the background.</details>`;

// A waiting item as one plain sentence after its task id: whom it waits on and for what. The report's instruction
// for agents (" — write the decision ... hb task save ...") is cut off; the report itself is unchanged. An item from
// an older task script names no `waitsOn` and reads by role. DH-2984: an item that waits for a check after the landing
// (`check`, or `until` while its time runs) names that check, not the person or agent who cannot act on it yet.
const ASKED = { Decision: 'a decision from the owner or PO', 'PO approval': 'PO approval', Acceptance: 'acceptance by the owner' };
const FOR = { Decision: 'a decision', 'PO approval': 'PO approval', Acceptance: 'acceptance', 'Fast lane': 'the short or the full route', Split: 'a split', 'Pump request': 'the pump' };
export function needsText({ outcome, result, waitsOn, ...item }) {
  if (item.check || item.until) return checkText(item.check ?? item, dateText);
  const what = String(result ?? '').split(' — write the decision')[0];
  if (waitsOn) return `waits on ${waitsOn} for ${FOR[outcome] ?? outcome ?? 'something'}: ${what}`;
  return ASKED[outcome] ? `waits for ${ASKED[outcome]}: ${what}` : `${outcome ?? ''}: ${what}`;
}

const DAY = 86400000;

// `YYYY-MM-DD`, the ledger's UTC `YYYY-MM-DD HH:MM` or an ISO time as an age: days, else hours, else minutes; null when
// unreadable or later than now.
export function age(created, now) {
  const m = /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d))?/.exec(String(created ?? ''));
  const ms = m ? now - Date.parse(`${m[1]}T${m[2] ?? '00:00'}:00Z`) : NaN;
  if (!(ms >= 0)) return null;
  return ms >= DAY ? `${Math.floor(ms / DAY)}d` : ms >= 3600000 ? `${Math.floor(ms / 3600000)}h` : `${Math.floor(ms / 60000)}m`;
}

export function errorView(project, message) {
  return `<h1>${escape(project.name)}</h1>
<p class="lead">This project cannot be read right now.</p>
<div class="needs-you"><h2>Unreadable project</h2><p>${escape(project.name)} cannot be read: ${escape(message)}</p><p class="chat-note">Healthy projects stay served; switch to one in the sidebar.</p></div>`;
}
