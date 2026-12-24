// DH-2743: a merge run that passes and whose landing hb then refuses. The run journal holds only "passed"; the refusal
// stands in the run's integration journal, read here alone for every run view of hb ui.
import fs from 'node:fs';
import { checkFailedMessage } from './integrate.mjs';
import { currentWorkflow, statePath } from './names.mjs';

const RUN = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;
const BUILD = 'hornbook-task', MERGE = 'hornbook-integrate';
// The task of each merge journal in its final phase, by file, so a page reads those once.
const landed = new Map();

// Why hb refused, in its own words, and the check that stopped the merge or null. An upgrade that closes a refused merge
// rewrites the refusal's code, message and time, so the check and its time come from the journal's own records.
function refusalOf(j) {
  const { code, message, at } = j.refusal ?? {};
  const said = String(message ?? code ?? 'hb refused the merge');
  const failed = (j.hostChecks ?? []).filter((c) => c.exitCode !== 0 || c.timedOut === true);
  const s = j.hostSetup;
  const setup = Boolean(s) && (s.exitCode !== 0 || s.timedOut === true || s.cleanupConfirmed === false);
  const stopped = code === 'check-failed' || (code === 'closed' && said.includes('[check-failed]'));
  if (setup || (!failed.length && stopped)) {
    const text = 'the checks could not start';
    return { reason: code === 'check-failed' ? said : `${text}; ${said}`, check: { text, at: (setup ? j.at : at) ?? null } };
  }
  if (!failed.length) return { reason: said, check: null };
  return {
    reason: code === 'check-failed' ? said : `${checkFailedMessage(failed)}; ${said}`,
    check: { text: `check ${failed.map((c) => c.name).join(', ')} failed`, at: failed[0].timing?.at ?? at ?? null },
  };
}

// A verdict row as the pages show it. A passed merge run carries its task (`mergeTask`: one started in the foreground has
// no launch row) and, when hb refused it, reads as blocked with `refusal`. No readable journal leaves the row as it is.
export function withMergeRefusal(dir, row, launch) {
  if (row.verdict !== 'passed' || currentWorkflow(row.workflow ?? launch?.workflow ?? '') !== MERGE || !RUN.test(row.run)) return row;
  const file = statePath(dir, 'integration', `${row.run}.json`);
  if (landed.has(file)) return { ...row, mergeTask: landed.get(file) };
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j.v !== 1) return row;
    if (j.phase === 'done') landed.set(file, j.task);
    return { ...row, mergeTask: j.task, ...(j.phase === 'refused' ? { verdict: 'blocked', refusal: refusalOf(j) } : {}) };
  } catch { return row; }
}

// task -> { run, text, at }: each task whose newest build or merge verdict is a merge refused because of a check.
// verdicts: newest first; taskOf: the task of a row that names none itself.
export function refusedMerges({ verdicts, launches }, taskOf) {
  const out = new Map(), seen = new Set();
  let open = verdicts.filter((v) => v.refusal?.check).length;
  for (const v of verdicts) {
    if (!open) break;
    const launch = launches.get(v.run);
    if (v.refusal?.check) open--;
    if (![BUILD, MERGE].includes(currentWorkflow(v.workflow ?? launch?.workflow ?? ''))) continue;
    const task = launch?.task ?? launch?.deliveryLaunch?.task ?? v.mergeTask ?? taskOf(v);
    if (task && !seen.has(task) && v.refusal?.check) out.set(task, { run: v.run, ...v.refusal.check });
    seen.add(task);
  }
  return out;
}
