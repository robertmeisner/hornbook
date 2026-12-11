// DH-1764: the Now and next block of a run in progress's page (DH-1838: the lower part of its header card): its current step against that step's usual time,
// its round, its next two steps, its last activity, one health word, and the hb commands that act on the run, to copy.
// It reads only what the run page has already read (the step graph, the definition, the journal and its run records).
import { decisionWaitOf } from './archon.mjs';
import { readStepTiming } from './metrics-timing.mjs';
import { currentWorkflow } from './names.mjs';
import { ago, dash, escapeHtml as esc } from './ui-components.mjs';
import { duration } from './ui-flow.mjs';
import { LIMITS, median, objectMeta } from './ui-workflows.mjs';

const ROUND = /^(.*)-r(\d+)$/;
const MIN = 60000;
const base = (id) => id.match(ROUND)?.[1] ?? id;

// The step's usual time: the median of every duration its newest passed runs recorded for it, each round one value, by
// usualFigures' rule (at most LIMITS.measured runs, at least 3 values).
function usualStep(journal, readRecord, workflow, step, max) {
  const values = [];
  let runs = 0;
  for (const v of journal.verdicts) {
    if (runs >= max) break;
    if (v.verdict !== 'passed' || currentWorkflow(v.workflow ?? journal.launches.get(v.run)?.workflow ?? '') !== currentWorkflow(workflow)) continue;
    runs++;
    const record = readRecord(v.artifacts).record;
    if (record && typeof record === 'object') for (const t of readStepTiming(record, [])) if (base(t.node) === step) values.push(t.durationMs);
  }
  return median(values);
}

const HEALTH = { 'on track': 'ok', slow: 'warn', paused: 'warn' };

export function nowNext({ id, status, workflow, drawn, summary, journal, readRecord, ctx }) {
  const nodes = summary?.graph.nodes ?? [];
  const now = ctx.now;
  const step = nodes.find((n) => ['running', 'waiting'].includes(n.state)) ?? null;
  const usual = step && workflow ? usualStep(journal, readRecord, workflow, base(step.id), ctx.limits?.measured ?? LIMITS.measured) : null;
  const elapsed = step?.startedAt != null ? Math.max(0, now - step.startedAt) : null;
  const rounds = Math.max(0, ...(drawn.definition?.nodes ?? []).map((n) => Number(String(n?.id ?? '').match(ROUND)?.[2] ?? 0)));
  const last = Math.max(-Infinity, ...nodes.flatMap((n) => (n.startedAt == null ? [] : [n.startedAt, ...(['completed', 'failed', 'skipped'].includes(n.state) && n.durationMs != null ? [n.startedAt + n.durationMs] : [])])));
  const quiet = Number.isFinite(last) ? now - last : null;
  const health = status === 'paused' ? 'paused' : usual === null || elapsed === null ? null
    : quiet > 2 * usual ? `quiet for ${Math.floor(quiet / MIN)} min` : elapsed > usual ? 'slow' : 'on track';
  const time = elapsed === null ? dash('Archon records no start time for this step') : `${esc(duration(elapsed))}${usual === null ? ', usual time not measured yet' : ` of usual ${esc(duration(usual))}`}`;
  // DH-1838: with no step running or waiting, whether none has started, some are still to run, or none is left.
  const idle = nodes.every((n) => n.state === 'pending') ? 'no step has started yet' : nodes.some((n) => n.state === 'pending') ? 'between steps' : 'every step has run';
  const stepText = step ? `<code class="now-step">${esc(step.id)}</code> · ${time}${step.round !== null && rounds ? ` · round ${step.round} of ${rounds}` : ''}` : idle;
  const next = nodes.filter((n) => n.state === 'pending').slice(0, 2).map((n) => esc(n.id)).join(', ') || 'no steps left';
  const answer = status === 'paused' && currentWorkflow(workflow ?? '') === 'hornbook-task' && decisionWaitOf({ metadata: objectMeta(drawn.run) });
  const commands = [`hb run --wait ${id} --as <you>`, `hb run --cancel ${id}`, ...(answer ? [`hb run --answer ${id} --as <you>`] : [])];
  const facts = [['Step', stepText], ['Health', health ? `<span class="now-health h-${HEALTH[health] ?? 'bad'}">${esc(health)}</span>` : dash('no usual time or step start to judge by')],
    ['Next', next], ['Last activity', quiet === null ? dash('no step time recorded') : ago(new Date(last).toISOString(), now, '')]];
  return `<section class="run-now" id="now-next" aria-label="Now and next"><h2>Now and next</h2>
<dl class="now-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
<ul class="now-commands">${commands.map((c) => `<li><code class="now-cmd">${esc(c)}</code><button type="button" class="now-copy" aria-label="Copy the command">Copy</button></li>`).join('')}</ul>
<script>${COPY}</script><style>${STYLE}</style></section>`;
}

const COPY = `document.querySelectorAll('.now-copy').forEach(function(b){b.onclick=function(){var t=b.previousElementSibling.textContent;
(navigator.clipboard?navigator.clipboard.writeText(t):Promise.reject()).then(function(){b.textContent='Copied'},function(){b.textContent='Select and copy'});setTimeout(function(){b.textContent='Copy'},1500)}})`;

// The block's own style, so the view's style (read when src/ui-workflows.mjs loads) needs nothing from this module.
const STYLE = `.run-now{margin:12px 0 0;padding-top:12px;border-top:1px solid var(--glass-line)}
.run-now h2{margin:0 0 8px;font-size:15px}
.now-facts{display:grid;gap:6px;margin:0;font-size:14px}.now-facts div{display:grid;grid-template-columns:110px minmax(0,1fr);gap:0 10px}
.now-facts dt{color:var(--muted);font-weight:650}.now-facts dd{margin:0;overflow-wrap:anywhere}
.now-health{display:inline-block;padding:1px 10px;border-radius:7px;font-size:12px;font-weight:650}
.now-health.h-ok{background:var(--ok-bg);color:var(--ok)}.now-health.h-warn{background:var(--warn-bg);color:var(--warn)}.now-health.h-bad{background:var(--bad-bg);color:var(--bad)}
.now-commands{list-style:none;margin:10px 0 0;padding:0;display:grid;gap:6px}
.now-commands li{display:flex;gap:8px;align-items:center;min-width:0}.now-cmd{flex:0 1 auto;min-width:0;overflow-wrap:anywhere;font-size:13px}
.now-copy{flex:none;padding:2px 10px;border:1px solid var(--glass-line);border-radius:7px;background:var(--glass-2);color:var(--text);font-size:12px;cursor:pointer}
@media (max-width:760px){.now-facts div{grid-template-columns:minmax(0,1fr)}}
`;
