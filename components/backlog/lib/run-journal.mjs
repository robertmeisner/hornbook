import fs from 'node:fs';
import { currentWorkflow, statePath, stateRel } from './names.mjs';

const inspect = 'ask the coordinator to inspect the original host records and hb ui privately before retrying';

// Decisions need the whole history. Reporting can still extract intact rows independently.
export function readRunJournal(project, task) {
  const file = stateRel(project, 'runs.jsonl');
  let bytes;
  try { bytes = fs.readFileSync(statePath(project, 'runs.jsonl')); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new Error(`Cannot read ${file}. ${inspect}`);
  }
  const rows = [], pending = new Map();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  for (let start = 0, line = 1; start < bytes.length; line++) {
    const newline = bytes.indexOf(10, start);
    const end = newline < 0 ? bytes.length : newline;
    const entry = bytes.subarray(start, end);
    start = end + 1;
    let row;
    try {
      const text = decoder.decode(entry);
      if (/^[ \t\r]*$/.test(text)) continue;
      row = JSON.parse(text);
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error();
    } catch {
      throw new Error(`Damaged ${file} line ${line} (${entry.length} bytes). ${inspect}`);
    }
    rows.push(row);
    if (task && currentWorkflow(row.workflow) === 'hornbook-task' && row.deliveryLaunch?.task === task) {
      const branch = row.deliveryLaunch.branch;
      if (row.run) pending.delete(branch);
      else pending.set(branch, line);
    }
  }
  if (pending.size) throw new Error(`${file} line ${pending.values().next().value}: a source launch has no run id; ${inspect}`);
  return rows;
}
