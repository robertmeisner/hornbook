import fs from 'node:fs';

// One launch turn can contain four fresh starts. Settle them before any refresh or repair.
export function pumpStarts(io, profile) {
  const pending = new Map();
  const pids = new Set();
  return {
    count: workflow => [...pending.values()].filter(job => job.workflow === workflow).length,
    full: () => pending.size >= 4,
    tasks: () => pending.keys(),
    jobs: () => [...pending].map(([task, job]) => ({ task, workflow: job.workflow })),
    has: task => pending.has(task),
    external({ name }) {
      // Detached logs name the launcher, which may be the retained host spawned by hb.
      const pid = Number(name.match(/^last-run-(?:\d+-)?(\d+)(?:-[0-9a-f]+)?\.log$/)?.[1]);
      if (!pid || !pids.size) return true;
      if (pids.has(pid)) return false;
      try {
        const parent = fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/^PPid:\s+(\d+)$/m);
        return !parent || !pids.has(Number(parent[1]));
      } catch { return true; }
    },
    add(workflow, task, finish) {
      const job = { workflow, finish };
      pending.set(task, job);
      job.answer = (async () => {
        try { return await io.start(workflow, task, undefined, profile, undefined, pid => pids.add(pid)); }
        catch (error) { return { error: error.message }; }
      })();
    },
    async drain() {
      await Promise.all([...pending.values()].map(job => job.answer));
      pids.clear();
      for (const [task, job] of pending) {
        pending.delete(task);
        await job.finish(await job.answer);
      }
    },
  };
}
