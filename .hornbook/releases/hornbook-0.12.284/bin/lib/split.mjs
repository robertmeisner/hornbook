// A settled groom run's last-round split drafts become child tasks: the gate's evidence is recomputed here, the
// drafts are rewritten with real ids and the receipts are rebuilt as the run's own node actors produced them.
import fs from 'node:fs';
import path from 'node:path';
import { parseTask, setField, sha256, taskFileName, taskVersion } from './format.mjs';

export const GRILLS = ['grill-structure', 'grill-risk'];

// The gate hashes a file's raw bytes and keeps the first 32 hex characters.
export const hash32 = (bytes) => sha256(bytes).slice(0, 32);

const byNumber = (a, b) => parseInt(a, 10) - parseInt(b, 10) || (a < b ? -1 : 1);

// The files of a round's split/ folder, named and ordered as the gate named them.
export function draftNames(dir) {
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort(byNumber) : [];
}

// The gate's split hash over rounds/<n>/split/: each name and its raw-byte hash, in order.
export function splitHash(dir, names) {
  return sha256(names.map((f) => `${f}\0${hash32(fs.readFileSync(path.join(dir, f)))}\n`).join('')).slice(0, 32);
}

// What the gate printed for round n, read back from the run record's 200-character output previews:
// "round n: proposal version <v> sha256 <h>", "round n: split <m> sha256 <h>" and each grill's hash.
export function roundEvidence(record, n) {
  const check = String(record?.outputs?.[`check-proposal-r${n}`] ?? '');
  const proposal = check.match(new RegExp(`^round ${n}: proposal version ([0-9a-f]{64}) sha256 ([0-9a-f]{32})$`, 'm'));
  const split = check.match(new RegExp(`^round ${n}: split ([1-9][0-9]*) sha256 ([0-9a-f]{32})$`, 'm'));
  const saved = String(record?.outputs?.[`save-grills-r${n}`] ?? '');
  const grill = (node) => saved.match(new RegExp(`^${node} round ${n} sha256 ([0-9a-f]{32})$`, 'm'))?.[1] ?? null;
  return {
    version: proposal?.[1] ?? null,
    proposal: proposal?.[2] ?? null,
    count: split ? Number(split[1]) : null,
    split: split?.[2] ?? null,
    grills: Object.fromEntries(GRILLS.map((node) => [node, grill(node)])),
  };
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Replaces every <parent>.<k> placeholder with the k-th new id: longest placeholder first, never inside a longer
// number, so <parent>.10 is one replacement even when <parent>.1 is also a placeholder.
export function rewritePlaceholders(text, parent, ids) {
  if (!ids.length) return text;
  const map = new Map(ids.map((id, i) => [`${parent}.${i + 1}`, id]));
  const keys = [...map.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(?:${keys.map(escape).join('|')})(?![0-9])`, 'g');
  return String(text).replace(pattern, (match) => map.get(match));
}

// The child task a draft becomes: the draft's own text and fields with placeholders rewritten and its real id,
// parent link and ledger ordinal in place. No value the draft left empty is filled in.
export function childTask(raw, { id, parent, ordinal, ids }) {
  const rewritten = rewritePlaceholders(raw, parent, ids);
  const text = setField(setField(setField(rewritten, 'id', id), 'parent_task_id', parent), 'ordinal', ordinal);
  const task = parseTask(text);
  return { text, file: taskFileName(id, task.meta.title ?? ''), version: taskVersion(task) };
}

// The run's receipt actors and sessions: each node instance is its own actor, as the gate's batch recorded it.
const nodeActor = (record, node) => ({
  kind: 'workflow-node', id: `archon:${record.run}:${node}`,
  host: record.bindings?.[node]?.provider ?? record.provenance?.provider ?? 'unknown',
  model: record.bindings?.[node]?.requestedModel ?? record.provenance?.requestedModel ?? 'unknown',
  session: `${record.run}:${node}`,
});

// The last round's draft and both reviewers' grill receipts, bound to the child's final version. `grills` holds each
// reviewer's findings as the round saved them; a settled round leaves only nits.
export function childReceipts(record, round, version, grills) {
  const base = { run: record.run, ...(Number.isSafeInteger(record.attempt) && record.attempt > 0 ? { attempt: record.attempt } : {}) };
  const draftNode = `draft-r${round}`;
  const receipts = [{ type: 'draft', role: 'drafter', actor: nodeActor(record, draftNode), fields: { ...base, node: draftNode, taskVersion: version } }];
  for (const reviewer of GRILLS) {
    const node = `${reviewer}-r${round}`;
    receipts.push({ type: 'grill', role: 'reviewer', actor: nodeActor(record, node), fields: { ...base, node, taskVersion: version, findings: grills[reviewer], round } });
  }
  return receipts;
}
