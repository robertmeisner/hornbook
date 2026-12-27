import { Worker } from 'node:worker_threads';
import { withTaskLookup } from './ui-remote-ledger.mjs';

const start = address => new Worker(new URL('./ui-remote-worker.mjs', import.meta.url), {
  workerData: address, execArgv: [],
});

// The dashboard supplies its minute tick and counts launch as a look. Like the local
// watch, rest after five minutes in either direction in case the clock moves back.
export function watchRemoteBacklog(address, { now = Date.now, onUpdate = () => {}, startWorker = start } = {}) {
  let state = { status: 'loading', source: null, snapshot: null };
  let looked = now();
  const active = at => Math.abs(at - looked) <= 5 * 60000;
  let worker;
  let pending = false;
  let stopped = false;
  let exited;

  function publish({ failed, source, data }) {
    pending = false;
    if (stopped) return;
    state = failed
      ? { ...state, status: state.snapshot ? 'stale' : 'unavailable' }
      : { status: 'current', source, snapshot: data ? withTaskLookup(data) : state.snapshot };
    onUpdate(state);
  }

  function refresh() {
    if (stopped || pending) return;
    pending = true;
    if (!worker) {
      try { worker = startWorker(address); } catch {
        queueMicrotask(() => publish({ failed: true }));
        return;
      }
      worker.on('message', publish);
      // An uncaught worker error always ends in exit. Only report the failure once.
      worker.once('error', () => {});
      exited = new Promise(resolve => worker.once('exit', code => {
        worker = null;
        resolve(code);
        if (!stopped) publish({ failed: true });
      }));
    }
    worker.postMessage({ ledger: state.snapshot?.ledger ?? null });
  }

  refresh();
  return {
    get state() { return state; },
    tick() { if (active(now())) refresh(); },
    look() {
      const at = now();
      const rested = !active(at);
      looked = at;
      if (rested) refresh();
    },
    async stop() {
      if (!stopped) {
        stopped = true;
        worker?.postMessage({ stop: true });
      }
      if (worker && await exited !== 0) throw new Error('Could not close the temporary backlog reader.');
    },
  };
}
