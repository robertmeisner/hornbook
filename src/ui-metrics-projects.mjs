// The first-pass build rate, the cost per task and the six-week trend of several projects side by side (DH-1603): the Metrics
// part All projects side by side (DH-2959) draws it. Nobody reads for it before a person opens it.
import { escapeHtml as esc, label, table } from './ui-components.mjs';
import { overviewHeadline, overviewTrend } from './ui-metrics.mjs';

// DH-1470: a read in progress keeps the place of what it will show, so the page does not jump when it lands.
const WAIT = '<span class="ov-value ov-wait" aria-busy="true">Loading…</span>';
const TREND_WAIT = '<div class="ov-trend-wait ov-wait" aria-busy="true">Loading…</div>';

// DH-1523: a figure whose value cannot be read, as the 7-day report's missing rate and cost draw it.
const MISSING = '<span class="gap">missing</span>';

// One project's trend block; a pending or failed read leaves a note and a gap, and never holds the page.
function trendBlock(p, metrics, now, signal) {
  const t = overviewTrend(p, metrics, now, signal);
  const head = `<h4>${esc(p.name)}</h4>`;
  if (t.line) return `<div class="ov-trend">${head}${t.line}${t.pending ? TREND_WAIT : ''}</div>`;
  const figures = t.figures.map((f) => `<div class="ov-trend-figure">${label(f.label)}${f.html}</div>`).join('');
  return `<div class="ov-trend">${head}<p class="ov-trend-cohort">${esc(t.title)}</p>${t.pending ? TREND_WAIT : figures ? `<div class="ov-trend-figures">${figures}</div>` : ''}${t.note}</div>`;
}

// Each project's rate and cost of the last 7 days (read before the trend, which drops a failed read once it has named it),
// then its six-week trend. DH-2965: the table has the phone style of the run lists (ui-run-row.mjs), which hides the header
// row, so each figure has its name beside it there.
export function sideBySide(readable, metrics, now, signal) {
  const rows = readable.map((p) => {
    const h = overviewHeadline(p, metrics, now, signal);
    const value = (v, name, short) => {
      const content = h.pending ? WAIT : v === MISSING ? `<span class="gap">${h.noBuilds ? 'No builds' : 'Cannot read'}</span>`
        : `<a href="/p/${encodeURIComponent(p.key)}/metrics" aria-label="${esc(p.name)}, ${name}, last 7 days, ${esc(v)}">${v}</a>`;
      return `<td class="ov-num">${content}<span class="ov-label"> ${short}, 7 days</span></td>`;
    };
    return `<tr><td class="ov-title run-lead">${esc(p.name)}</td>${value(h.rate, 'First-pass build rate', 'first-pass')}${value(h.cost, 'Cost per task', 'per task')}</tr>`;
  }).join('');
  const rates = `<div class="ov-scroll">${table('ov-table ov-quality-table run-list', ['Project', 'First-pass, 7 days', 'Per task, 7 days'], rows)}</div>`;
  return `${rates}<h3>Trend, last six weeks</h3>${readable.map((p) => trendBlock(p, metrics, now, signal)).join('')}`;
}

export const SIDE_STYLE = `
.ov-quality h3{font-size:var(--text-md);margin:18px 0 8px}
.ov-wait{background:var(--chroma-soft),var(--glass-2);border-radius:var(--radius-sm);opacity:.8}
table.ov-quality-table td.ov-num>:is(a,span){font-family:var(--font-title);font-size:var(--text-lg);font-weight:700;line-height:inherit}
table.ov-quality-table td.ov-num>span:last-child{font:inherit}
table.ov-quality-table td.ov-num,table.ov-quality-table th:not(:first-child){text-align:right;font-variant-numeric:tabular-nums}
table.ov-quality-table td.ov-num a{color:var(--accent);font-family:var(--font-title);font-size:var(--text-lg);font-weight:700;text-decoration:none}
table.ov-quality-table td.ov-num a:hover{text-decoration:underline}
.ov-trend-wait{height:96px;margin:0 0 8px}
.ov-line{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px}
.ov-line>h2{margin:0;font-size:var(--text-lg)}
.ov-trend{margin:0 0 14px}
.ov-trend h4{margin:0 0 2px;font-size:var(--text-md)}
.ov-trend-cohort{margin:0 0 8px;font-size:var(--text-sm);color:var(--muted);overflow-wrap:anywhere}
.ov-trend-figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:0 0 8px}
.ov-trend-figure{display:flex;flex-direction:column;gap:2px;min-width:0;padding:10px 12px;background:var(--glass-2);border:1px solid var(--glass-line);border-radius:var(--radius)}
.ov-trend .trend{margin:0;display:flex;flex-direction:column;gap:2px}
.ov-trend .trend-line{width:100%;height:auto;max-height:56px}
.ov-trend .trend-series{fill:none;stroke:var(--accent);stroke-width:2}
.ov-trend .trend-point{fill:var(--accent)}
.ov-trend .trend-release{stroke:var(--warn)}
.ov-trend .trend-finding{font-size:var(--text-xs);color:var(--muted)}
.ov-trend .trend-note{margin:0 0 6px;font-size:var(--text-sm);color:var(--muted)}
`;
