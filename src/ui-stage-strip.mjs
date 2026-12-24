// DH-1886: the stage strip hb ui draws on a project's Overview (and per project on All projects), one row of tiles IDEA to
// ACCEPTANCE, each the stage's task count and a link to that stage's column on the Tasks board (`?layout=board`, DH-2344). The in-flight stages
// (REFINING to ACCEPTANCE) carry a bar scaled to the largest of their counts, and the stage flow-pace's pileUp names piles
// up with its reason (DH-2196). DH-2876: All projects draws the compact form, one line per project: quiet zeros, no bars, and
// the reason as the mark's hover text. The shell adds STAGE_STRIP_STYLE to every page once, so both views draw it alike.
import { STAGES, escapeHtml as esc } from './ui-components.mjs';

const OPEN = STAGES.slice(0, -1);
const FLIGHT = OPEN.slice(1);

// `list` is the page's task list `{ tasks }`, or `{ error }` when it cannot be read: then the strip says missing with the
// reason, never zeros. `pile` is pileUp's `{ stage, note }`, or null when no stage piles up or the history cannot be read.
export function stageStrip(projectKey, list, pile = null, { compact = false } = {}) {
  if (list.error) return `<p class="strip-none">Tasks per stage: <span class="gap">missing</span> (the task list cannot be read: ${esc(list.error)})</p>`;
  const count = new Map(OPEN.map((s) => [s, 0]));
  for (const t of list.tasks ?? []) if (count.has(t.stage)) count.set(t.stage, count.get(t.stage) + 1);
  const max = Math.max(0, ...FLIGHT.map((s) => count.get(s)));
  const base = `/p/${encodeURIComponent(projectKey)}/tasks?layout=board#stage-`;
  const tiles = OPEN.map((s) => {
    const n = count.get(s), on = s === pile?.stage;
    const bar = !compact && FLIGHT.includes(s) ? `<span class="strip-bar"><span style="width:${max ? Math.round((n / max) * 100) : 0}%"></span></span>` : '';
    const note = !on ? '' : compact ? `<span class="strip-note" title="${esc(pile.note)}">piles up here</span>` : `<span class="strip-note">piles up here</span><span class="strip-why">${esc(pile.note)}</span>`;
    return `<li data-stage="${s}" data-key="${esc(`stage:${projectKey}:${s}`)}"><a class="strip-tile${on ? ' strip-pile' : ''}${compact && !n ? ' strip-zero' : ''}" href="${base}${s}"><span class="strip-name">${s}</span><span class="strip-count">${n}</span>${bar}${note}</a></li>`;
  });
  return `<ol class="stage-strip${compact ? ' strip-compact' : ''}" aria-label="Tasks per stage">${tiles.join('')}</ol>`;
}

// Keep each track inside its tile and let long pile-up reasons wrap without widening the column.
export const STAGE_STRIP_STYLE = `
.stage-strip{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:var(--space-2)}
@media(max-width:760px){.stage-strip{row-gap:var(--space-1)}}
.stage-strip>li{display:flex;flex:1 1 0;min-width:max-content;border-radius:var(--radius)}
.strip-tile{position:relative;flex:1;display:flex;flex-direction:column;gap:4px;padding:10px 12px 12px;background:var(--glass-2);border:1px solid var(--glass-line);border-radius:var(--radius);color:inherit;text-decoration:none;transition:border-color .25s,box-shadow .25s}
.strip-tile:hover{border-color:color-mix(in srgb,var(--dot) 55%,transparent);box-shadow:var(--glow)}
.strip-name{display:flex;align-items:center;gap:5px;font-size:var(--text-xs);font-weight:var(--weight-strong);letter-spacing:.06em;color:var(--muted);white-space:nowrap;overflow-wrap:normal}
.strip-name::before{content:"";flex:none;width:6px;height:6px;border-radius:50%;background:var(--dot)}
.strip-count{color:var(--accent);font-family:var(--font-title);font-size:var(--text-xl);font-weight:var(--weight-title);line-height:1.15;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.strip-bar{display:block;height:4px;margin-top:2px;background:linear-gradient(var(--glass-line),var(--glass-line)) 0 50%/100% 2px no-repeat}
.strip-bar>span{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,transparent,var(--chroma-1) 35%,var(--chroma-2) 70%,var(--chroma-3));box-shadow:0 0 10px color-mix(in srgb,var(--chroma-3) 70%,transparent)}
.strip-pile{border-color:var(--warn);box-shadow:inset 0 -3px 0 var(--warn),0 10px 28px -14px var(--warn)}
.strip-pile .strip-bar>span{background:linear-gradient(90deg,transparent,var(--warn) 60%);box-shadow:0 0 10px color-mix(in srgb,var(--warn) 70%,transparent)}
.strip-note{font-size:var(--text-xs);font-weight:var(--weight-strong);color:var(--warn)}
.strip-why{contain:inline-size;font-size:var(--text-xs);color:var(--muted)}
.strip-compact .strip-tile{flex-direction:row;flex-wrap:wrap;align-items:baseline;gap:2px 4px;padding:6px 8px}
.strip-compact .strip-name{letter-spacing:0}
.strip-compact .strip-note{flex:1 0 100%;contain:inline-size}
.strip-compact .strip-count{font-size:var(--text-md)}
.strip-zero .strip-count{color:var(--muted);font-weight:var(--weight-text)}
.strip-none{margin:0;color:var(--muted)}
`;
