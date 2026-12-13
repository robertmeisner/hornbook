// One launch turn can contain four fresh starts. Settle them before any refresh or repair.
export function pumpStarts(io, profile) {
  const pending = new Map();
  const pids = new Set();
  return {
    count: workflow => [...pending.values()].filter(job => job.workflow === workflow).length,
    full: () => pending.size >= 4,
    tasks: () => pending.keys(),
    has: task => pending.has(task),
    // The log name carries the hb child pid. The log's supervisor pid can be different.
    external: log => !pids.has(Number(log.name.match(/^last-run-(\d+)(?:-[0-9a-f]+)?\.log$/)?.[1])),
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
