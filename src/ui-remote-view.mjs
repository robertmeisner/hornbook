// The same snapshot supplies the status, List and selected task on each look.
import { escapeHtml as esc, panel } from './ui-components.mjs';
import { PLAIN_ID, taskDetail, taskList } from './ui-tasks.mjs';

function freshness({ status, snapshot }) {
  if (!snapshot) return status === 'loading' ? 'Reading remote backlog…' : '<strong class="counter amber">Unavailable</strong> · first read failed';
  const label = status === 'stale' ? '<strong class="counter amber">Stale</strong> · last successful read' : 'Current';
  return [label, `<code>${esc(snapshot.ledger.slice(0, 12))}</code>`, snapshot.incompleteHistory && 'History incomplete',
    snapshot.newer.length && 'Newer records not counted'].filter(Boolean).join(' · ');
}

export function backlogs(sources, localStatus) {
  const links = sources.map(p => {
    const snapshot = p.watch?.state.snapshot;
    const status = p.remote ? freshness(p.watch.state) : esc(localStatus(p));
    const gap = snapshot?.tasks.some(t => t.historicalGaps.length) ? ' · Some branch evidence unavailable' : '';
    return `<li data-key="${esc(p.key)}"><a href="/p/${encodeURIComponent(p.key)}/tasks">${esc(p.name)}</a> <span class="muted">${p.remote ? 'Remote' : 'Local'}</span> <span>${status}${gap}</span></li>`;
  });
  return `<div data-live="backlogs">${panel('Backlogs', `<ul class="backlog-list">${links.join('')}</ul>`)}</div>`;
}

export function remoteTasks(project, parts, query) {
  const id = parts.length === 4 && parts[2] === 'task' ? parts[3]
    : parts.length === 3 && parts[2] === 'tasks' ? query.get('task') : undefined;
  if (id !== null && !PLAIN_ID.test(id ?? '')) return null;
  const state = project.watch.state;
  const { snapshot } = state;
  const tasks = snapshot?.tasks ?? [];
  const allDone = query.get('done') === 'all';
  const href = ({ task = id, allDone: all = allDone }) =>
    `/p/${encodeURIComponent(project.key)}/${task ? 'task/' + encodeURIComponent(task) : 'tasks'}${all ? '?done=all' : ''}`;
  const status = `<div data-live="freshness"><p role="status">${freshness(state)}</p></div>`;
  let pane = tasks.length ? '<p class="empty">Choose a task to see its details.</p>' : '';
  if (id && snapshot) {
    if (tasks.some(t => t.id === id)) {
      const show = snapshot.show(id);
      const gap = show.derived.historicalGaps.length ? 'Branch evidence unavailable. ' : '';
      const footer = `<p class="muted">${gap}Workflow runs and artifacts unavailable.</p>`;
      pane = taskDetail(project, show, href, tasks, { close: true, footer });
    } else pane = `<p class="empty">${esc(id)} is absent from this revision.</p>`;
  }
  return taskList(project, {
    tasks, id, selected: id, href, allDone, status, empty: snapshot ? 'No tasks on the ledger.' : '',
    pane: `<div data-live="remote-pane">${pane}</div>`,
  });
}
