// A settled groom run's last-round split drafts become child tasks: the gate's evidence is recomputed here, the
// drafts are rewritten with real ids and the receipts are rebuilt as the run's own node actors produced them.
import fs from 'node:fs';
import path from 'node:path';
import { CHECKLIST, appendNote, cardSize, parseTask, setField, sha256, taskFileName, taskVersion } from './format.mjs';
import { currentWorkflow } from './names.mjs';

export const GRILLS = ['grill-structure', 'grill-risk'];

// The gate hashes a file's raw bytes and keeps the first 32 hex characters.
export const hash32 = (bytes) => sha256(bytes).slice(0, 32);

const byNumber = (a, b) => parseInt(a, 10) - parseInt(b, 10) || (a < b ? -1 : 1);

// The files of a round's split/ folder, named and ordered as the gate named them.
export function draftNames(dir) {
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort(byNumber) : [];
}

// The split drafts a task's last groom left at its current version, as { run, count }, or null when there are none or a
// record cannot be read: the latest node draft receipt at that version names the run, whose settled runs.jsonl line
// (found as hb task split finds it) gives the artifacts; the run must have groomed this task, not the parent of a child
// split from it, its run record must say completed, passed and no problems, as hb task split requires (DH-1948), and
// its last saved round must have settled at that version. `read` gives runs.jsonl's text, so a
// caller that asks for many tasks reads the file once.
export function lastGroomSplit(receipts, id, version, runsFile, read = () => fs.readFileSync(runsFile, 'utf8')) {
  const run = receipts.filter((r) => r.type === 'draft' && r.run && r.node && r.taskVersion === version).at(-1)?.run;
  if (!run) return null;
  try {
    const line = read().split('\n').filter((l) => l.includes(run)).map(JSON.parse)
      .filter((r) => r.run === run && currentWorkflow(r.workflow) === 'hornbook-groom' && r.artifacts).at(-1);
    if (JSON.parse(fs.readFileSync(path.join(line.artifacts, 'task.json'), 'utf8')).id !== id) return null;
    const record = JSON.parse(fs.readFileSync(path.join(line.artifacts, 'run-record.json'), 'utf8'));
    if (record.status !== 'completed' || record.verdict !== 'passed' || (record.problems ?? []).length) return null;
    const roundsDir = path.join(line.artifacts, 'rounds');
    const n = Math.max(...fs.readdirSync(roundsDir).filter((d) => /^[1-9]\d*$/.test(d) && fs.existsSync(path.join(roundsDir, d, 'round.json'))).map(Number));
    const round = JSON.parse(fs.readFileSync(path.join(roundsDir, String(n), 'round.json'), 'utf8'));
    const count = round.version === version ? draftNames(path.join(roundsDir, String(n), 'split')).length : 0;
    return count ? { run, count } : null;
  } catch {
    return null; // an unreadable record never blocks the approval
  }
}

// The gate's split hash over rounds/<n>/split/: each name and its raw-byte hash, in order.
export function splitHash(dir, names) {
  return sha256(names.map((f) => `${f}\0${hash32(fs.readFileSync(path.join(dir, f)))}\n`).join('')).slice(0, 32);
}

// What the gate printed for round n, read back from the run record's 200-character output previews:
// "round n: proposal version <v> sha256 <h>", "round n: split <m> sha256 <h>" and each grill's hash. A round whose
// grill-route node printed `combined` ran grill-structure alone (DH-1280), so only that grill is expected.
export function roundEvidence(record, n) {
  const check = String(record?.outputs?.[`check-proposal-r${n}`] ?? '');
  const proposal = check.match(new RegExp(`^round ${n}: proposal version ([0-9a-f]{64}) sha256 ([0-9a-f]{32})$`, 'm'));
  const split = check.match(new RegExp(`^round ${n}: split ([1-9][0-9]*) sha256 ([0-9a-f]{32})$`, 'm'));
  const saved = String(record?.outputs?.[`save-grills-r${n}`] ?? '');
  const grill = (node) => saved.match(new RegExp(`^${node} round ${n} sha256 ([0-9a-f]{32})$`, 'm'))?.[1] ?? null;
  const combined = record?.nodes?.[`grill-route-r${n}`] === 'completed' && String(record?.outputs?.[`grill-route-r${n}`] ?? '').trim() === 'combined';
  return {
    version: proposal?.[1] ?? null,
    proposal: proposal?.[2] ?? null,
    count: split ? Number(split[1]) : null,
    split: split?.[2] ?? null,
    grills: Object.fromEntries((combined ? ['grill-structure'] : GRILLS).map((node) => [node, grill(node)])),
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
// parent link and ledger ordinal in place. No value the draft left empty is filled in. Each question the parent
// (`parentRaw`) has answered is copied, with its decision, into the child's Implementation Notes, so it is not asked again.
export function childTask(raw, { id, parent, ordinal, ids, parentRaw }) {
  const answered = parentRaw ? parseTask(parentRaw).sections.questions.split('\n').map((l) => l.match(CHECKLIST)).filter((m) => m && m[1] !== ' ') : [];
  const noted = answered.reduce((text, m) => appendNote(text, `- Answered on parent ${parent}: ${m[2]}`), raw);
  const rewritten = rewritePlaceholders(noted, parent, ids);
  let text = setField(setField(setField(rewritten, 'id', id), 'parent_task_id', parent), 'ordinal', ordinal);
  // The word taskSize is the parent's: a drafting model never chooses it.
  const size = parentRaw ? cardSize(parseTask(parentRaw).meta) : '';
  if (size || cardSize(parseTask(text).meta)) text = setField(text, 'taskSize', size);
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

// The draft numbers 1..count a finding's text cites as `split/<j>.md`; the digits must end at `.md`, so 1 never matches 10.
export function citedDrafts(text, count) {
  return new Set([...String(text ?? '').matchAll(/split\/([1-9][0-9]*)\.md/g)].map((m) => Number(m[1])).filter((j) => j <= count));
}

// The last round's draft and each of its reviewers' grill receipts, bound to the child's final version. `grills` holds each
// reviewer's findings as the round saved them, one reviewer on the combined grill route; a settled round leaves only nits.
// Child k of `count` keeps a finding that cites its own draft or no draft, so a sibling's finding never reaches it.
export function childReceipts(record, round, version, grills, k, count) {
  const base = { run: record.run, ...(Number.isSafeInteger(record.attempt) && record.attempt > 0 ? { attempt: record.attempt } : {}) };
  const draftNode = `draft-r${round}`;
  const receipts = [{ type: 'draft', role: 'drafter', actor: nodeActor(record, draftNode), fields: { ...base, node: draftNode, taskVersion: version } }];
  for (const reviewer of Object.keys(grills)) {
    const node = `${reviewer}-r${round}`;
    receipts.push({ type: 'grill', role: 'reviewer', actor: nodeActor(record, node), fields: { ...base, node, taskVersion: version, findings: grills[reviewer].filter((f) => { const cited = citedDrafts(f.text, count); return !cited.size || cited.has(k); }), round } });
  }
  return receipts;
}
