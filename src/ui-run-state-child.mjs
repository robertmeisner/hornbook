// DH-1763: one run's `workflow get <id> --verbose --json` for its hb ui page, read in a child of the page server
// (readInChild in src/ui-run-state.mjs) from the Archon home that owns the run (runHomeFor). It writes { detail } or
// { error } to the named file by rename, so the parent never reads half an answer.
import fs from 'node:fs';
import { runHomeFor } from './archon.mjs';

const { dir, runId, timeout, out } = JSON.parse(process.argv[2]);
let answer;
try {
  const found = runHomeFor(dir, runId, { timeout });
  answer = found ? { detail: found.detail } : { error: `no Archon home answered for run ${runId}` };
} catch (e) { answer = { error: String(e?.message ?? e) }; }
fs.writeFileSync(`${out}.part`, JSON.stringify(answer));
fs.renameSync(`${out}.part`, out);
