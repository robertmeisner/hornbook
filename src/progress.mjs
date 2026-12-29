import { Worker } from 'node:worker_threads';

// A run launch, a preflight or a check says it is still working (DH-995). A step runs synchronously and cannot print while
// it runs, so the line comes before the next network step or task-script call, once the threshold has passed since the
// entry started or since the last line. It is off until an entry switches it on and off again when the entry ends, so a
// command that is none of those entries stays quiet and a long-lived process never prints a stale count.
const STILL_WORKING_MS = 10000;

// HB_STILL_WORKING_MS sets the threshold in whole milliseconds, for tests; any other value is refused.
export function thresholdMs(env = process.env) {
  const raw = env.HB_STILL_WORKING_MS;
  if (raw === undefined || raw === '') return STILL_WORKING_MS;
  if (!/^\d+$/.test(raw)) throw new Error(`HB_STILL_WORKING_MS must be a whole number of milliseconds, not "${raw}"`);
  return Number(raw);
}

let current = null;

// Runs fn, which may return a promise, with the line on. An entry inside another keeps the outer one's clock and step
// list. onSteps, when given, receives the entry's steps when it ends (DH-1611): `{ step, ms }` from each named step's start
// to the next one or the entry's end, after a first `start` for the time before the first named step.
export function withProgress(fn, { now = Date.now, say = (line) => console.error(line), env = process.env, onSteps } = {}) {
  const outer = current;
  if (!outer) {
    const start = now();
    current = { start, last: start, ms: thresholdMs(env), now, say, steps: [] };
  }
  const entry = current;
  const began = outer ? entry.now() : entry.start;
  const from = entry.steps.length;
  const off = () => {
    if (onSteps) onSteps(stepTimes(entry.steps.slice(from), began, entry.now()));
    if (!outer) current = null;
  };
  let out;
  try { out = fn(); } catch (e) { off(); throw e; }
  if (out instanceof Promise) return out.finally(off);
  off();
  return out;
}

function stepTimes(steps, began, end) {
  const marks = [{ step: 'start', at: began }, ...steps];
  return marks.map((mark, i) => ({ step: mark.step, ms: (marks[i + 1]?.at ?? end) - mark.at }));
}

// Called before a network step, a task-script call or an Archon call; `step` names the one about to start. The line also
// names the step that began last, whose time the count mostly is (DH-1611).
export function stillWorking(step) {
  if (!current) return;
  const at = current.now();
  if (at - current.last >= current.ms) {
    const prev = current.steps.at(-1);
    const since = prev ? `; ${Math.floor((at - prev.at) / 1000)} s since ${prev.step} began` : '';
    current.say(`hb: still working: ${step} (${Math.floor((at - current.start) / 1000)} s so far${since})`);
    current.last = at;
  }
  current.steps.push({ step, at });
}

// Synchronous integration work needs a boundary even before the next threshold.
// Callers supply fixed labels or ordinals only, never project text.
export function integrationProgress(label, run) {
  if (!current) return run?.();
  const { now, say, steps } = current;
  const step = `integration ${label}`;
  const at = now();
  steps.push({ step, at });
  if (!run) return say(`hb: ${step}`);
  say(`hb: ${step} started`);
  let passed = false;
  try {
    const record = run();
    passed = record.exitCode === 0 && !record.timedOut && record.cleanupConfirmed !== false;
    return record;
  } finally {
    const end = now();
    steps.push({ step: 'integration follow-up', at: end });
    say(`hb: ${step} ${passed ? 'passed' : 'failed'} (${Math.max(0, end - at)} ms)`);
  }
}

// Nothing in this process runs while it waits for one long Git call, so a thread of its own prints the line then.
const WAITING_LINE = `
  const { parentPort, workerData: { start, ms } } = require('node:worker_threads');
  const { writeSync } = require('node:fs');
  const seconds = from => Math.floor((Date.now() - from) / 1000);
  let current;
  parentPort.on('message', message => { current = message; });
  setInterval(() => {
    if (!current) return;
    try { writeSync(2, 'hb: still working: ' + current.step + ' (' + seconds(start) + ' s so far; ' + seconds(current.at) + ' s in this step)\\n'); } catch { /* nobody reads it */ }
  }, ms);`;

// Runs an async fn whose steps block the process and says on stderr what runs, each time the threshold has passed. fn gets
// the function that names the step about to start, in fixed words only, never project text. The line is a courtesy: neither
// a wrong threshold nor a thread that fails stops the work.
export async function withWaitingLine(fn) {
  let ms = STILL_WORKING_MS;
  try { ms = Math.min(thresholdMs(), 2 ** 31 - 1); } catch { /* the default stays */ }
  const worker = new Worker(WAITING_LINE, { eval: true, execArgv: [], workerData: { start: Date.now(), ms } });
  worker.on('error', () => {});
  try {
    return await fn(step => worker.postMessage({ step, at: Date.now() }));
  } finally {
    await worker.terminate();
  }
}
