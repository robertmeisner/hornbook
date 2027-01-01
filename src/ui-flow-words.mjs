import { stageName } from './ui-assets/fun/stage-names.mjs';

// DH-2876: a project's flow in plain sentences, from hb brief's flow facts (flowFacts in src/flow-pace.mjs, whose own lines
// stay as the brief and the pump read them). Live draws them beside the stations, which hold every count, so none repeats one.
const many = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

const [READY, VERIFY] = ['READY', 'VERIFY'].map((stage) => `“${stageName(stage)}”`);

// [the pace and the estimate, then the bottleneck when there is one].
export function flowSentences(f) {
  const { none, hours, days, perDay } = f.estimate;
  const pace = `Last ${f.days} days: ${many(f.started.perDay, 'task')} started and ${f.landed.perDay} landed per day.`;
  const behind = f.behind ? ` Last 24 hours: ${f.started.windows[0]} started and ${f.landed.windows[0]} landed, so landing is behind.` : '';
  const estimate = none === 'no open tasks' ? `No task is between ${READY} and ${VERIFY}.`
    : none ? `No estimate for the tasks from ${READY} to ${VERIFY}: ${none.replace(/^(\w+) under 1\/day$/, 'fewer than one $1 a day')}.`
      : `At ${perDay} a day, the tasks from ${READY} to ${VERIFY} take about ${hours ? many(hours, 'hour') : many(days, 'day')}.`;
  return [`${pace}${behind} ${estimate}`, ...(f.bottleneck ? ['Bottleneck: landing. Fewer tasks landed than started 2 days running. Land bigger batches (pump.lane in hornbook.json) or start fewer builds (hb pump --builds).'] : [])];
}
