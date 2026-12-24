// DH-2876: the Overview's Flow row in plain sentences, from hb brief's flow facts (flowFacts in src/flow-pace.mjs, whose own
// lines stay as the brief and the pump read them). The stage tiles above it hold every count, so no sentence repeats one.
import { escapeHtml as esc } from './ui-components.mjs';

const many = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

// [the pace and the estimate, then the bottleneck when there is one].
export function flowSentences(f) {
  const { none, hours, days, perDay } = f.estimate;
  const pace = `Last ${f.days} days: ${many(f.started.perDay, 'task')} started and ${f.landed.perDay} landed per day.`;
  const behind = f.behind ? ` Last 24 hours: ${f.started.windows[0]} started and ${f.landed.windows[0]} landed, so landing is behind.` : '';
  const estimate = none === 'no open tasks' ? 'No task is between READY and VERIFY.'
    : none ? `No estimate for the tasks from READY to VERIFY: ${none.replace(/^(\w+) under 1\/day$/, 'fewer than one $1 a day')}.`
      : `At ${perDay} a day, the tasks from READY to VERIFY take about ${hours ? many(hours, 'hour') : many(days, 'day')}.`;
  return [`${pace}${behind} ${estimate}`, ...(f.bottleneck ? ['Bottleneck: landing. Fewer tasks landed than started 2 days running. Land bigger batches (pump.lane in hornbook.json) or start fewer builds (hb pump --builds).'] : [])];
}

export const flowRow = (f) => `<section class="panel ov-flow" aria-label="Flow">${f.unavailable ? `<p class="ov-none">Flow: unavailable (${esc(f.unavailable)})</p>`
  : flowSentences(f).map((line, i) => `<p${i ? ' class="ov-bottleneck"' : ''}>${esc(line)}</p>`).join('')}</section>`;
