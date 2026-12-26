// A made-up folder of places for long checks under a test's own HB_HOME, with this test process as holder and as waiter.
import fs from 'node:fs';
import path from 'node:path';
import { lockDirectory, processStart, slotName } from '../components/backlog/lib/heavy-checks.mjs';
import { removeFolder } from './remove-folder.mjs';

export function placeFolder(t, home) {
  const dir = lockDirectory({ HB_HOME: home });
  const clear = () => removeFolder(dir, { step: true });
  t.after(() => removeFolder(dir));
  fs.mkdirSync(dir, { recursive: true });
  const me = { pid: process.pid, start: processStart(process.pid) };
  let count = 0;
  const write = (name, data) => fs.writeFileSync(path.join(dir, name), JSON.stringify(data));
  return {
    dir, clear,
    hold: (slot, run, project, extra = {}) => write(slotName(slot), { version: 1, slot, ...me, project, run, at: new Date().toISOString(), ...extra }),
    wait: (run, { at = Date.now(), limit = 1, ...extra } = {}) => write(`wait-${at}-${process.pid}-${count++}.json`, { ...me, project: '/work/this', run, at, limit, ...extra }),
  };
}
