// DH-1278: the markup every hb ui view shares. Each helper escapes the plain text it is given; an argument named `*Html`,
// `head` or `tail` is trusted markup the caller built. Each writes exactly the markup the views wrote by hand before.

// Every value the page takes from a ledger, a manifest or a project is HTML-escaped; a missing value shows as empty.
export const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const esc = escapeHtml;

// The task stages in board order; a stage outside this list follows them.
export const STAGES = ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE'];

// The tasks grouped by stage as a Map in STAGES order, every known stage present even when empty.
export function byStage(tasks) {
  const groups = new Map(STAGES.map((s) => [s, []]));
  for (const t of tasks) {
    if (!groups.has(t.stage)) groups.set(t.stage, []);
    groups.get(t.stage).push(t);
  }
  return groups;
}

export const badge = (text) => `<span class="badge">${esc(text)}</span>`;
export const chip = (text, cls = 'stage-tag') => `<span class="${esc(cls)}">${esc(text)}</span>`;
export const card = ({ head = '', title = '', titleHtml = esc(title), tail = '', cls = 'card' }) => `<li class="${esc(cls)}">${head}<span class="task-title">${titleHtml}</span>${tail}</li>`;
export const table = (cls, headers, rowsHtml, colgroupHtml = '') => `<table class="${esc(cls)}">${colgroupHtml}<thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rowsHtml}</tbody></table>`;
export const bar = (percent, cls) => `<span class="bar"><span class="fill ${esc(cls)}" style="width:${Number(percent).toFixed(1)}%"></span></span>`;
export const problems = (lines, label = 'Not shown') => (lines.length ? `<ul class="source-problems" role="alert">${lines.map((l) => `<li class="source-problem"><strong>${esc(label)}:</strong> ${esc(l)}</li>`).join('')}</ul>` : '');
export const stableLink = (href) => `<p class="stable">Stable link: <a class="stable-link" href="${esc(href)}">${esc(href)}</a></p>`;
export const taskLink = (key, id) => `<a class="task-link" href="/p/${encodeURIComponent(key)}/task/${encodeURIComponent(id)}">${esc(id)}</a>`;
