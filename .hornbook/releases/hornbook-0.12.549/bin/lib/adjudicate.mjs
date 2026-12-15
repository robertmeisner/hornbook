// Adjudication proposals: one check for the in-run gate and the task script, so both refuse the same things.
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from './format.mjs';
import { gitEnv, spawnGit } from './ledger.mjs';
import { DISPOSITIONS, STAGE } from './state.mjs';

export const SUBJECTS = ['task', 'code'];
export const DIGEST = /^[0-9a-f]{64}$/;
export const key = (f) => `${f.receipt}#${f.finding}`;
// Fields a proposal copies from the selection; the proposer cannot restate them.
const BOUND = ['hash', 'severity', 'text', 'head'];

// Task findings before IMPLEMENTING, code findings from IMPLEMENTING on, unless the caller names one.
export function selectSubject(stage, subject) {
  if (subject === undefined || subject === true) return STAGE[stage] >= STAGE.IMPLEMENTING ? 'code' : 'task';
  if (!SUBJECTS.includes(subject)) throw new Error(`--subject must be task or code, not ${subject}`);
  return subject;
}

// The findings an adjudication weighs: the open ones, and for code the accepted ones still owed repair evidence, so a
// finding whose repair is not code can be rejected again (the last disposition wins).
export function selectionOf(derived, subject) {
  if (subject !== 'code') return derived.open[subject];
  const listed = new Set(derived.open.code.map(key));
  return [...derived.open.code, ...derived.open.owed.filter((e) => !listed.has(key(e)))];
}

// Merges the proposer's dispositions with the selection; the proposer names only receipt, finding, disposition, reason, evidence.
export function buildProposal(selection, output, run, { onDrop, normalizeReference } = {}) {
  const byKey = new Map(selection.findings.map((f) => [key(f), f]));
  const findings = [];
  for (const d of Array.isArray(output?.findings) ? output.findings : []) {
    const id = key(d ?? {});
    const f = byKey.get(id);
    if (!f) { onDrop?.(id); continue; }
    const evidence = normalizeReference && Array.isArray(d.evidence) ? d.evidence.map(normalizeReference) : d.evidence;
    findings.push({ receipt: d.receipt, finding: d.finding, ...Object.fromEntries(BOUND.map((k) => [k, f[k] ?? null])), disposition: d.disposition, reason: d.reason, evidence });
  }
  const proposal = { run, task: selection.id, subject: selection.subject, taskVersion: selection.taskVersion, ledger: selection.ledger, findings };
  return Buffer.from(`${JSON.stringify(proposal, null, 2)}\n`);
}

// Returns { proposal, digest, problems }. The selection is the current open material findings for the subject.
export function checkProposal(bytes, { run, task, subject, taskVersion, selection }) {
  const digest = sha256(bytes);
  let proposal;
  try { proposal = JSON.parse(bytes.toString('utf8')); } catch (e) { return { digest, problems: [`the proposal is not JSON: ${e.message}`] }; }
  const problems = [];
  if (!proposal || typeof proposal !== 'object' || !Array.isArray(proposal.findings)) return { digest, problems: ['the proposal needs a findings list'] };
  for (const [k, want] of Object.entries({ run, task, subject, taskVersion })) if (proposal[k] !== want) problems.push(`the proposal names ${k} ${proposal[k]}, expected ${want}`);
  if (!selection.length) problems.push('no open material findings remain for this subject');
  const want = new Map(selection.map((f) => [key(f), f]));
  const seen = new Set();
  for (const f of proposal.findings) {
    const k = key(f ?? {});
    if (seen.has(k)) { problems.push(`${k} appears twice`); continue; }
    seen.add(k);
    const s = want.get(k);
    if (!s) { problems.push(`${k} is not an open material finding for this subject`); continue; }
    for (const b of BOUND) if ((f[b] ?? null) !== (s[b] ?? null)) problems.push(`${k}: ${b} differs from the selection`);
    if (!DISPOSITIONS.includes(f.disposition)) problems.push(`${k}: disposition must be one of ${DISPOSITIONS.join(', ')}`);
    if (typeof f.reason !== 'string' || !f.reason.trim()) problems.push(`${k}: the reason is empty`);
    if (!Array.isArray(f.evidence) || !f.evidence.length || f.evidence.some((e) => typeof e !== 'string' || !e.trim())) problems.push(`${k}: evidence must be a non-empty list of references`);
  }
  for (const k of want.keys()) if (!seen.has(k)) problems.push(`${k} has no disposition`);
  return { proposal, digest, problems };
}

// Evidence references are run artifacts ("evidence/<file>") or git blobs ("<commit>:<path>[:<line>]"); each must resolve.
export function evidenceProblems(proposal, { artifacts, repo }) {
  const problems = [];
  for (const f of proposal.findings ?? []) for (const ref of Array.isArray(f.evidence) ? f.evidence : []) {
    const where = `${key(f)}: evidence ${ref}`;
    if (typeof ref !== 'string') { problems.push(`${key(f)}: evidence must be strings`); continue; }
    if (ref.startsWith('evidence/')) {
      const file = path.resolve(artifacts, ref);
      if (!file.startsWith(path.resolve(artifacts, 'evidence') + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) problems.push(`${where} is not a file in the run's evidence/`);
      continue;
    }
    const m = ref.match(/^([0-9a-f]{7,64}):([^:]+?)(?::(\d+))?$/);
    if (!m) { problems.push(`${where} is neither evidence/<file> nor <commit>:<path>[:<line>]`); continue; }
    const blob = spawnGit(['cat-file', 'blob', `${m[1]}:${m[2]}`], { cwd: repo, maxBuffer: 1 << 28, env: gitEnv(), windowsHide: true }, { allowFail: true });
    if (blob.status !== 0) problems.push(`${where} does not resolve`);
    else if (m[3] && (Number(m[3]) < 1 || Number(m[3]) > blob.stdout.toString('utf8').split('\n').length)) problems.push(`${where}: line ${m[3]} is past the end of the file`);
  }
  return problems;
}
