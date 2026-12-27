import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { sha256 } from '../src/util.mjs';

// Drive the real watch through its worker port, without a network or a timer.
export function remoteSources(...remotes) {
  const workers = remotes.map(address => {
    const worker = new EventEmitter();
    const id = sha256(address);
    const source = { id, label: `SSH backlog ${id.slice(0, 10)}` };
    worker.requests = [];
    worker.postMessage = request => {
      worker.requests.push(request);
      if (request.stop) setImmediate(() => worker.emit('exit', 0));
    };
    worker.fail = () => worker.emit('message', { failed: true });
    worker.publish = (title, stage = 'READY', gap = false) => {
      const ledger = sha256(title), id = 'DH-1';
      const common = { ledger, incompleteHistory: gap, newer: gap ? ['Unknown receipt from a newer hb'] : [] };
      const facts = { id, stage, historicalGaps: gap ? ['missing-branch-fact'] : [] };
      const sections = { description: `Discuss ${title}`, acceptance: [{ checked: false, text: 'Show <em>today</em>' }] };
      const task = { ...common, id, meta: { title }, derived: facts, sections };
      const data = { ...common, tasks: [{ ...facts, title }], details: new Map([[id, task]]) };
      worker.emit('message', { source, data });
    };
    return worker;
  });
  const startWorker = address => {
    assert.ok(remotes.includes(address));
    return workers[remotes.indexOf(address)];
  };
  return { workers, options: { remotes, startWorker } };
}
