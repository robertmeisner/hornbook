// One private store per watch. Both Git's synchronous config probe and historical
// task derivation run here, away from the server and every other source.
import { parentPort, workerData as address } from 'node:worker_threads';
import { openRemoteBacklog } from './ui-remote-git.mjs';
import { readRemoteLedgerData } from './ui-remote-ledger.mjs';

const lifetime = new AbortController();
let store;
let pending;

async function read(ledger) {
  try {
    let commit;
    if (store) commit = await store.refresh();
    else {
      store = await openRemoteBacklog(address, { signal: lifetime.signal });
      commit = store.commit;
    }
    // Compare with the last published pin. The store itself can point at an unreadable revision.
    const data = commit === ledger ? null : readRemoteLedgerData(store.dir, commit);
    parentPort.postMessage({ source: store.source, data });
  } catch {
    // Neither Git diagnostics nor errors containing card text belong on the page.
    parentPort.postMessage({ failed: true });
  }
}

parentPort.on('message', async ({ ledger, stop }) => {
  if (!stop) {
    pending = read(ledger);
    return;
  }
  lifetime.abort();
  await pending;
  await store?.dispose();
  parentPort.close();
});
