// DH-1757's in-memory flow fixture, shared by hb brief's flow test and the Overview's Flow row test (DH-1760): receipt
// rows at fixed hours before an injected NOW, and task lists per stage.
export const NOW = '2026-12-09T12:00:00.000Z';
const HOUR = 3600 * 1000;
export const at = (hoursAgo) => new Date(Date.parse(NOW) - hoursAgo * HOUR).toISOString();

// Per window (newest first), `started` first claims and `landed` first verify receipts, each of a task of its own.
export function rows(started, landed) {
  const out = [];
  let n = 0;
  for (const [w, count] of started.entries()) for (let i = 0; i < count; i++) out.push({ task: `S-${n++}`, type: 'claim', at: at(w * 24 + 1) });
  for (const [w, count] of landed.entries()) for (let i = 0; i < count; i++) out.push({ task: `L-${n++}`, type: 'verify', at: at(w * 24 + 2) });
  return out;
}
export const stages = (counts) => Object.entries(counts).flatMap(([stage, count]) => Array.from({ length: count }, (_, i) => ({ id: `${stage}-${i}`, stage })));
export const OPEN = stages({ READY: 10, IMPLEMENTING: 12, REVIEW: 8, VERIFY: 70, DONE: 40 });

// 50 started and 20 landed in each window; one landed task gets a second verify receipt, an older one is outside the
// windows, and a claim older than 3 days is left out.
export const busy = () => {
  const r = rows([50, 50, 50], [20, 20, 20]);
  const landed = r.find((x) => x.type === 'verify');
  return [...r, { ...landed, at: at(0.5) }, { task: 'OLD', type: 'claim', at: at(80) }, { task: 'OLD', type: 'verify', at: at(73) }];
};
// Landing keeps up in the newest window: no `landing behind starts` and no bottleneck.
export const even = () => rows([20, 50, 50], [20, 20, 20]);
