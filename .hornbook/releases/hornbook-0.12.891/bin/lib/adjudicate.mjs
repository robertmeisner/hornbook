// Adjudication proposals: one check for the in-run gate and the task script, so both refuse the same things.
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from './format.mjs';
import { outsideRepository } from './groom.mjs';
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

// The git checkouts beside the project that a task's paths name (DH-2195), as [{ label, dir }]: a path resolved from the
// main checkout that lies in another checkout (`../shared-schema/...`), or one whose first folder is missing in the main
// checkout while a checkout of that name sits beside it (`shared-schema/...` with `../shared-schema`).
export function siblingCheckouts(project, paths) {
  const top = (dir) => {
    // A path the task has yet to create is looked up from its nearest existing folder.
    while (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() && path.dirname(dir) !== dir) dir = path.dirname(dir);
    const res = spawnGit(['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', env: gitEnv(), windowsHide: true }, { allowFail: true });
    return res.status === 0 ? fs.realpathSync(res.stdout.trim()) : null;
  };
  const own = top(project), found = new Map();
  for (const p of Array.isArray(paths) ? paths.filter((x) => typeof x === 'string' && x) : []) {
    let dir = null;
    if (outsideRepository(project, p)) dir = top(path.resolve(project, p));
    else {
      const first = p.split(/[\\/]/)[0], beside = path.resolve(path.dirname(project), first);
      if (first && first !== '.' && !fs.existsSync(path.join(project, first)) && fs.existsSync(beside) && top(beside) === fs.realpathSync(beside)) dir = top(beside);
    }
    if (dir && dir !== own) found.set(dir, { label: path.basename(dir), dir });
  }
  return [...found.values()];
}

// Evidence references are run artifacts ("evidence/<file>"), git blobs ("<commit>:<path>[:<line>]", or "ledger:<path>[:<line>]"
// at the ledger commit in selection.json) or a bare full commit id for a finding about a commit as a whole (issue 292);
// each must resolve. Only a full 40 or 64 character id counts, so an abbreviated one can never be ambiguous.
// A blob or commit is looked up in the repository, then, given the main checkout as project, in each sibling checkout the task's
// paths in the run's evidence/task.json name.
export function evidenceProblems(proposal, { artifacts, repo, project }) {
  const problems = [];
  let places;
  const lookIn = () => {
    if (places) return places;
    let paths = [];
    if (project) try { paths = JSON.parse(fs.readFileSync(path.join(artifacts, 'evidence', 'task.json'), 'utf8')).meta?.paths; } catch { /* no task copy: the project only */ }
    return (places = [{ label: 'the project', dir: repo }, ...(project ? siblingCheckouts(project, paths) : [])]);
  };
  for (const f of proposal.findings ?? []) for (const ref of Array.isArray(f.evidence) ? f.evidence : []) {
    const where = `${key(f)}: evidence ${ref}`;
    if (typeof ref !== 'string') { problems.push(`${key(f)}: evidence must be strings`); continue; }
    if (ref.startsWith('evidence/')) {
      const file = path.resolve(artifacts, ref);
      if (!file.startsWith(path.resolve(artifacts, 'evidence') + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) problems.push(`${where} is not a file in the run's evidence/`);
      continue;
    }
    let cited = ref;
    if (ref.startsWith('ledger:')) {
      // `ledger:<path>[:<line>]` names the ledger commit in the run's selection.json (issue 288).
      let ledger;
      try { ledger = JSON.parse(fs.readFileSync(path.join(artifacts, 'selection.json'), 'utf8')).ledger; } catch { problems.push(`${where}: the run's selection.json cannot be read for its ledger commit`); continue; }
      if (typeof ledger !== 'string' || !/^[0-9a-f]{7,64}$/.test(ledger)) { problems.push(`${where}: the run's selection.json names no hexadecimal ledger commit`); continue; }
      cited = ledger + ref.slice('ledger'.length);
    }
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ref)) {
      const commit = lookIn().some(({ dir }) => spawnGit(['cat-file', '-e', `${ref}^{commit}`], { cwd: dir, env: gitEnv(), windowsHide: true }, { allowFail: true }).status === 0);
      if (!commit) problems.push(`${where} does not resolve in ${lookIn().map((p) => p.label).join(' or in ')}`);
      continue;
    }
    const m = cited.match(/^([0-9a-f]{7,64}):([^:]+?)(?::(\d+))?$/);
    if (!m) { problems.push(`${where} is neither evidence/<file> nor <commit>:<path>[:<line>] nor a full <commit> id`); continue; }
    let blob = null;
    for (const { dir } of lookIn()) {
      const res = spawnGit(['cat-file', 'blob', `${m[1]}:${m[2]}`], { cwd: dir, maxBuffer: 1 << 28, env: gitEnv(), windowsHide: true }, { allowFail: true });
      if (res.status === 0) { blob = res; break; }
    }
    if (!blob) problems.push(`${where} does not resolve in ${lookIn().map((p) => p.label).join(' or in ')}`);
    else if (m[3] && (Number(m[3]) < 1 || Number(m[3]) > blob.stdout.toString('utf8').split('\n').length)) problems.push(`${where}: line ${m[3]} is past the end of the file`);
  }
  return problems;
}
