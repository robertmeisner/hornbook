// DH-1764: the Now and next block of a run in progress's page (DH-1838: the lower part of its header card): its current step against that step's usual time,
// its round, its next two steps, the latest step start, end or log write, one health word, and the hb commands that act
// on the run, to copy, in a closed Commands fold (DH-1885).
// It reads only what the run page has already read (the step graph, the definition, the journal and its run records).
import { decisionWaitOf } from './run-verify.mjs';
import { readStepTiming } from './metrics-timing.mjs';
import { currentWorkflow } from './names.mjs';
import { instant } from './quota-stop.mjs';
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

function retryTime(value) {
  const time = instant(value);
  return time ? `from ${time.slice(0, 19).replace('T', ' ')} UTC` : 'but the retry time is unknown';
}

export function nowNext({ id, status, logTime = -Infinity, workflow, drawn, summary, quota, hasDecisionItems, journal, readRecord, ctx }) {
  const nodes = summary?.graph.nodes ?? [];
  const now = ctx.now;
  const step = summary?.activeStep;
  const usual = step && workflow ? usualStep(journal, readRecord, workflow, base(step.id), ctx.limits?.measured ?? LIMITS.measured) : null;
  const elapsed = step?.startedAt != null ? Math.max(0, now - step.startedAt) : null;
  const rounds = Math.max(0, ...(drawn.definition?.nodes ?? []).map((n) => Number(String(n?.id ?? '').match(ROUND)?.[2] ?? 0)));
  const unread = !nodes.length || summary?.unread || drawn.errors?.some((e) => e.source === "Archon's run state");
  // A running step's duration ticks up, so only a finished step can supply an end.
  const started = Math.max(-Infinity, ...nodes.map((n) => n.startedAt ?? -Infinity));
  const ended = Math.max(-Infinity, ...nodes.filter((n) => ['completed', 'failed', 'skipped', 'stopped'].includes(n.state) && n.startedAt != null && n.durationMs != null).map((n) => n.startedAt + n.durationMs));
  const moved = new Date(unread ? logTime : Math.max(started, ended, logTime));
  const known = Number.isFinite(moved.getTime());
  const movement = [known && !unread && !step && ended >= started && ended >= logTime ? 'Last step ended' : 'Last movement', known ? ago(moved.toISOString(), now, '') : 'Unknown'];
  const health = status === 'paused' ? 'paused' : usual === null || elapsed === null ? null : elapsed > usual ? 'slow' : 'on track';
  const time = elapsed === null ? dash('Archon records no start time for this step') : `${esc(duration(elapsed))}${usual === null ? ', usual time not measured yet' : ` of usual ${esc(duration(usual))}`}`;
  // DH-1838: with no step running or waiting, whether none has started, some are still to run, or none is left.
  const idle = unread ? 'Unavailable' : nodes.every((n) => n.state === 'pending') ? 'no step has started yet' : nodes.some((n) => n.state === 'pending') ? 'between steps' : 'every step has run';
  const stepText = step ? `<code class="now-step">${esc(step.id)}</code> · ${time}${step.round !== null && rounds ? ` · round ${step.round} of ${rounds}` : ''}` : idle;
  const next = nodes.filter((n) => n.state === 'pending').slice(0, 2).map((n) => esc(n.id)).join(', ') || 'no steps left';
  const metadata = objectMeta(drawn.run);
  const answer = status === 'paused' && currentWorkflow(workflow ?? '') === 'hornbook-task' && decisionWaitOf({ metadata });
  const question = typeof metadata.wait?.message === 'string' && metadata.wait.message.trim();
  const prompt = !question ? ' in the run log.' : question.length > 120 ? details('Show question', esc(question)) : ` “${esc(question)}”`;
  const action = quota ? `Wait. Archon retries automatically ${retryTime(quota.resumeAt)}.`
    : status === 'paused' && (answer || hasDecisionItems)
      ? `The coordinator should answer the question${hasDecisionItems ? ' above.' : prompt}`
      : unread || status === 'paused' ? 'The coordinator should check the run log.' : 'Nothing to do.';
  const commands = [
    [`hb run --wait ${id} --as <you>`, 'Use your hb name to wait until the run pauses or finishes and record a result only when it finishes.'],
    [`hb run --cancel ${id}`, 'Stop this run by its ID without supplying a name.'],
  ];
  if (answer) commands.push([`hb run --answer ${id} --as <you>`, 'Resume with the recorded answers using the coordinator’s hb name.']);
  const facts = [['Step', stepText], ['Step health', health ? `<span class="now-health h-${HEALTH[health]}">${esc(health)}</span>` : dash('no usual time or step start to judge by')],
    ...(unread ? [] : [['Next', next]]), movement,
    ['What to do', action]];
  return `<section class="run-now" id="now-next" aria-label="Now and next"><h2>Now and next</h2>
<dl class="now-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
<div data-key="run-commands">${details('Commands', `<ul class="now-commands">${commands.map(([c, description]) => `<li>${description}<div><code class="now-cmd">${esc(c)}</code><button type="button" class="now-copy" aria-label="Copy the command">Copy</button></div></li>`).join('')}</ul>`)}</div>
<script>${COPY}</script><style>${STYLE}</style></section>`;
}

const COPY = `// The live swap tries to focus Copy before it reopens Commands. Retry once after the swap.
document.addEventListener('focusin', (event) => {
  const button = event.target.closest('.now-copy');
  if (!button) return;
  const part = button.closest('[data-live]');
  const command = button.previousElementSibling.textContent;
  const observer = new MutationObserver(() => {
    observer.disconnect();
    if (document.activeElement !== document.body) return;
    const next = [...part.querySelectorAll('.now-copy')].find(b => b.previousElementSibling.textContent === command);
    next?.focus({ preventScroll: true });
  });
  observer.observe(part, { childList: true });
  button.addEventListener('blur', () => queueMicrotask(() => {
    if (button.isConnected) observer.disconnect();
  }), { once: true });
});
document.addEventListener('click', function(event){
  const b = event.target.closest('.now-copy');
  if (!b) return;
  const text = b.previousElementSibling.textContent;
  (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(
    () => { b.textContent = 'Copied'; },
    () => { b.textContent = 'Select and copy'; }
  );
  setTimeout(() => { b.textContent = 'Copy'; }, 1500);
});`;

// The block's own style, so the view's style (read when src/ui-workflows.mjs loads) needs nothing from this module.
const STYLE = `.run-now{margin:12px 0 0;padding-top:12px;border-top:1px solid var(--glass-line)}
.run-now h2{margin:0 0 8px;font-size:var(--text-md)}
.now-facts{display:grid;gap:6px;margin:0;font-size:var(--text-md)}.now-facts div{display:grid;grid-template-columns:110px minmax(0,1fr);gap:0 10px}
.now-facts dt{color:var(--muted);font-weight:600}.now-facts dd{margin:0;overflow-wrap:anywhere}
.now-health{display:inline-block;padding:1px 10px;border-radius:var(--radius-sm);font-size:var(--text-xs);font-weight:600}
.now-health.h-ok{background:var(--ok-bg);color:var(--ok)}.now-health.h-warn{background:var(--warn-bg);color:var(--warn)}
.run-now details.more{margin:8px 0 0}
.now-commands{list-style:none;margin:0;padding:0;display:grid;gap:6px}
.now-commands li{min-width:0}.now-commands li div{display:flex;gap:8px;align-items:center;margin-top:4px}.now-cmd{flex:0 1 auto;min-width:0;overflow-wrap:anywhere;font-size:var(--text-sm)}
.now-copy{flex:none;padding:2px 10px;border:1px solid var(--glass-line);border-radius:var(--radius-sm);background:var(--glass-2);color:var(--text);font-size:var(--text-xs);cursor:pointer}
@media (max-width:760px){.now-facts div{grid-template-columns:minmax(0,1fr)}}
`;
