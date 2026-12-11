// DH-1764: the Now and next block of a run in progress's page (DH-1838: the lower part of its header card): its current step against that step's usual time,
// its round, its next two steps, when the last step ended (between steps), one health word, and the hb commands that act
// on the run, to copy, in a closed Commands fold (DH-1885).
// It reads only what the run page has already read (the step graph, the definition, the journal and its run records).
import { decisionWaitOf } from './archon.mjs';
import { readStepTiming } from './metrics-timing.mjs';
import { currentWorkflow } from './names.mjs';
import { ago, dash, details, escapeHtml as esc } from './ui-components.mjs';
import { duration } from './ui-flow.mjs';
import { LIMITS, median, objectMeta } from './ui-workflows.mjs';

const ROUND = /^(.*)-r(\d+)$/;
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
  // DH-1885: hb reads no sign of work inside a step, so a step past its usual time is only `slow`, and the newest step end
  // shows only between steps, where it does not tick up while a step is busy.
  const ended = Math.max(-Infinity, ...nodes.filter((n) => ['completed', 'failed', 'skipped'].includes(n.state) && n.startedAt != null && n.durationMs != null).map((n) => n.startedAt + n.durationMs));
  const health = status === 'paused' ? 'paused' : usual === null || elapsed === null ? null : elapsed > usual ? 'slow' : 'on track';
  const time = elapsed === null ? dash('Archon records no start time for this step') : `${esc(duration(elapsed))}${usual === null ? ', usual time not measured yet' : ` of usual ${esc(duration(usual))}`}`;
  // DH-1838: with no step running or waiting, whether none has started, some are still to run, or none is left.
  const idle = nodes.every((n) => n.state === 'pending') ? 'no step has started yet' : nodes.some((n) => n.state === 'pending') ? 'between steps' : 'every step has run';
  const stepText = step ? `<code class="now-step">${esc(step.id)}</code> · ${time}${step.round !== null && rounds ? ` · round ${step.round} of ${rounds}` : ''}` : idle;
  const next = nodes.filter((n) => n.state === 'pending').slice(0, 2).map((n) => esc(n.id)).join(', ') || 'no steps left';
  const answer = status === 'paused' && currentWorkflow(workflow ?? '') === 'hornbook-task' && decisionWaitOf({ metadata: objectMeta(drawn.run) });
  const commands = [`hb run --wait ${id} --as <you>`, `hb run --cancel ${id}`, ...(answer ? [`hb run --answer ${id} --as <you>`] : [])];
  const facts = [['Step', stepText], ['Health', health ? `<span class="now-health h-${HEALTH[health]}">${esc(health)}</span>` : dash('no usual time or step start to judge by')],
    ['Next', next], ...(!step && Number.isFinite(ended) ? [['Last step ended', ago(new Date(ended).toISOString(), now, '')]] : [])];
  return `<section class="run-now" id="now-next" aria-label="Now and next"><h2>Now and next</h2>
<dl class="now-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
${details('Commands', `<ul class="now-commands">${commands.map((c) => `<li><code class="now-cmd">${esc(c)}</code><button type="button" class="now-copy" aria-label="Copy the command">Copy</button></li>`).join('')}</ul>`)}
<script>${COPY}</script><style>${STYLE}</style></section>`;
}

const COPY = `document.querySelectorAll('.now-copy').forEach(function(b){b.onclick=function(){var t=b.previousElementSibling.textContent;
(navigator.clipboard?navigator.clipboard.writeText(t):Promise.reject()).then(function(){b.textContent='Copied'},function(){b.textContent='Select and copy'});setTimeout(function(){b.textContent='Copy'},1500)}})`;

// The block's own style, so the view's style (read when src/ui-workflows.mjs loads) needs nothing from this module.
const STYLE = `.run-now{margin:12px 0 0;padding-top:12px;border-top:1px solid var(--glass-line)}
.run-now h2{margin:0 0 8px;font-size:var(--text-md)}
.now-facts{display:grid;gap:6px;margin:0;font-size:var(--text-md)}.now-facts div{display:grid;grid-template-columns:110px minmax(0,1fr);gap:0 10px}
.now-facts dt{color:var(--muted);font-weight:600}.now-facts dd{margin:0;overflow-wrap:anywhere}
.now-health{display:inline-block;padding:1px 10px;border-radius:var(--radius-sm);font-size:var(--text-xs);font-weight:600}
.now-health.h-ok{background:var(--ok-bg);color:var(--ok)}.now-health.h-warn{background:var(--warn-bg);color:var(--warn)}
.run-now details.more{margin:8px 0 0}
.now-commands{list-style:none;margin:0;padding:0;display:grid;gap:6px}
.now-commands li{display:flex;gap:8px;align-items:center;min-width:0}.now-cmd{flex:0 1 auto;min-width:0;overflow-wrap:anywhere;font-size:var(--text-sm)}
.now-copy{flex:none;padding:2px 10px;border:1px solid var(--glass-line);border-radius:var(--radius-sm);background:var(--glass-2);color:var(--text);font-size:var(--text-xs);cursor:pointer}
@media (max-width:760px){.now-facts div{grid-template-columns:minmax(0,1fr)}}
`;
