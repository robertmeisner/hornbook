// Reads and confirms the proposal of an adjudication, a recheck or a try-out.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fetchRouteBranches, routeBranches, staleRefs, tip as routeLedgerTip } from '../components/backlog/lib/ledger.mjs';
import { boundRunMessage } from './run-message-binding.mjs';
import { exists, git, readJson } from './util.mjs';
import { currentWorkflow } from './names.mjs';
import { TRYOUT } from './tryout.mjs';
import { ledgerTip, runRoute, taskScript } from './task-branch.mjs';

export const ADJUDICATE = 'hornbook-adjudicate';
export const RECHECK = 'hornbook-recheck';
// Merges the integration branch into a conflicting task branch (DH-1360); a passed run is delivered as a build is.
export const CONFLICT = 'hornbook-conflict';
// Judges one accepted task's criteria that no test checks (DH-1974); it records no receipt and needs no claim.
export const JUDGE = 'hornbook-judge';
export const sha256 = (b) => createHash('sha256').update(b).digest('hex');

// The exact bytes the coordinator reads; their digest is what a confirmation must name.
// by names the route that proposed them, from the run's jev/route.json when that file is present.
export function inspectProposal(record) {
  if (record.verdict !== 'passed' || !record.artifacts) return null;
  const file = path.join(record.artifacts, 'proposal.json');
  if (!exists(file)) return null;
  const bytes = fs.readFileSync(file);
  const routeFile = path.join(record.artifacts, 'jev/route.json');
  let by = null;
  if (exists(routeFile)) {
    try {
      const r = readJson(routeFile);
      by = r.route === 'jev' && r.model ? { route: 'jev', model: r.model } : { route: 'agent', cause: r.cause ?? 'unknown' };
    } catch { by = { route: 'agent', cause: 'route.json is unreadable' }; }
  }
  return { file, bytes, digest: sha256(bytes), ...(by && { by }) };
}

// The one line the CLI adds to stderr after the digest, so stdout stays exactly the proposal bytes.
export const proposalRouteLine = (by) => (by?.route === 'jev' ? `proposed by: jev ${by.model}` : `proposed by: agent (${by?.cause ?? 'unknown'})`);
// DH-897: a gone worktree can show the stored verdict and note a build record, or retry an unfinished recording.
export const groomCheckLine = (r, actor) => `next: to see this groom again${r.workingPath && !exists(r.workingPath) ? ' (may show the stored verdict or verify and record again; a build record may be noted)' : ' (this check verifies the run and records again)'}: hb run --check ${r.run} --as ${actor ?? '<you>'}`;

// The adjudication receipt of a task that names a run, as { task, receipt, counted }, or null when none names it; counted
// is false once a later reject or reopen set the receipt aside. Read-only: hb task history of that task alone.
export function adjudicationReceipt(project, task, run, { fetch = true } = {}) {
  const { history } = taskScript(project, ['history', '--task', task, ...(fetch ? [] : ['--no-fetch']), '--json']);
  const row = history.findLast((h) => h.type === 'adjudication' && h.run === run);
  return row ? { task, receipt: row.receipt, counted: row.counted !== false } : null;
}

// The receipt an inspected adjudication proposal is already recorded in, from the task the proposal names; a proposal
// naming no task, or a failed ledger read, gives null, and the inspection then reads as before.
export function inspectedReceipt(project, record, proposal) {
  try {
    const task = JSON.parse(proposal.bytes).task;
    return typeof task === 'string' && /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(task) ? adjudicationReceipt(project, task, record.run) : null;
  } catch { return null; }
}

// The receipt that holds the confirmation of a checked tryout, as adjudicationReceipt gives it, or null: none names the run,
// a later reject or reopen set it aside, or it cannot be read. The list then names the command that confirms it.
export function confirmedTryout(project, record) {
  const proposal = currentWorkflow(record.workflow) === TRYOUT && !record.recorded?.receipt ? inspectProposal(record) : null;
  const found = proposal && inspectedReceipt(project, record, proposal);
  return found?.counted ? found : null;
}

export function confirmAdjudication(project, record, detail, actor, digest) {
  if (!actor) throw new Error('name the coordinator with --as');
  if (record.status !== 'completed' || record.verdict !== 'passed') throw new Error(`run ${record.run} is ${record.status}, verdict ${record.verdict}${record.problems.length ? ` (${record.problems.join('; ')})` : ''}; only a completed passing run can be confirmed; nothing recorded`);
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('--digest must be the 64-character lowercase sha256 shown by inspection; nothing recorded');
  // The task and subject come from Archon's record of the run, not from a file inside it; a profile line must bind to the record.
  const m = boundRunMessage(detail.user_message, record, 'adjudicate');
  const file = path.join(record.artifacts, 'proposal.json');
  if (!exists(file) || sha256(fs.readFileSync(file)) !== digest) throw new Error(`the proposal of run ${record.run} no longer has sha256 ${digest}; inspect it again; nothing recorded`);
  const route = runRoute(project);
  if (route.key) { staleRefs(project); fetchRouteBranches(project, route, route.prefix, routeBranches(project, route, routeLedgerTip(project, route))); }
  else git(project, 'fetch', '-q', 'origin');
  const out = taskScript(project, ['adjudicate', m.task, '--run', record.run, '--subject', m.subject, '--proposal', file, '--digest', digest, '--artifacts', record.artifacts, '--as', actor, '--json']);
  return { task: m.task, subject: m.subject, receipt: out.receipt, unchanged: out.unchanged };
}

// A recheck records the reviewer node as its actor and the coordinator who confirmed the digest as confirmedBy.
// The task, subject and captured target come from Archon's record of the run message, not from a file inside it.
export function confirmRecheck(project, record, detail, actor, digest, script) {
  if (!actor) throw new Error('name the coordinator with --as');
  if (record.status !== 'completed' || record.verdict !== 'passed') throw new Error(`run ${record.run} is ${record.status}, verdict ${record.verdict}${record.problems.length ? ` (${record.problems.join('; ')})` : ''}; only a completed passing run can be confirmed; nothing recorded`);
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('--digest must be the 64-character lowercase sha256 shown by inspection; nothing recorded');
  const m = boundRunMessage(detail.user_message, record, 'recheck');
  const file = record.artifacts && path.join(record.artifacts, 'proposal.json');
  if (!file || !exists(file) || sha256(fs.readFileSync(file)) !== digest) throw new Error(`the proposal of run ${record.run} no longer has sha256 ${digest}; inspect it again; nothing recorded`);
  // The protected receipt transaction fetches the ledger and recognizes retries before checking freshness.
  if (!script) ledgerTip(project, runRoute(project));
  const node = 'review';
  const reviewer = nodeActor(record, node);
  const out = taskScript(project, ['confirm-recheck', m.task, '--run', record.run, '--subject', m.subject, '--target', m.target, '--proposal', file, '--digest', digest, '--artifacts', record.artifacts, '--as', actor, '--node', node, '--node-host', reviewer.host, '--node-model', reviewer.model, '--json'], { script });
  return { ...m, receipt: out.receipt, unchanged: out.unchanged };
}

// Unrolled rounds name their nodes <node>-r<n>; each node instance is its own session.
// `ran` is the node that did the work when it is not `node` itself: a round's reviewer ran as its fresh twin (DH-744), and the
// receipt keeps the node's own name so findings are named the same in every round.
export const nodeActor = (record, node, ran = node) => ({
  kind: 'workflow-node', id: `archon:${record.run}:${node}`,
  host: record.bindings?.[ran]?.provider ?? record.provenance?.provider ?? 'unknown',
  model: record.bindings?.[ran]?.requestedModel ?? record.provenance?.requestedModel ?? 'unknown', session: `${record.run}:${node}`,
});

export const actorOf = (id, session) => ({ kind: id.startsWith('human:') ? 'human' : 'agent', id, host: id.split(':')[0], model: 'unknown', session });

export const readDir = (dir) => (exists(dir) ? fs.readdirSync(dir).sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')) || (a < b ? -1 : 1)) : []);
